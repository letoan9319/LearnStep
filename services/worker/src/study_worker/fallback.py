"""Fallback adapters for chat generation while keeping BGE-M3 retrieval local."""

import logging
import math
import threading
import time

import httpx

from . import deploy_chat
from .config import DEPLOY_STRUCTURED_OUTPUT_TOKENS
from .models import LocalModels
from .openrouter import OpenRouterModels, OutputLimit, ProviderError

LOG = logging.getLogger("study_worker")


class ChatFallbackModels:
    supports_thinking_progress = True

    def __init__(self, settings):
        self.settings = settings
        self.primary = LocalModels(settings)
        self.remote = None
        self.http = self.primary.http
        self.tokenizer = self.primary.tokenizer
        self.dimensions = self.primary.dimensions
        self._tls = threading.local()
        self.last_generation_provider = None

    def _tls_obj(self):
        tls = getattr(self, "_tls", None)
        if tls is None:
            tls = threading.local()
            self._tls = tls
        return tls

    @property
    def last_generation_provider(self):
        return getattr(self._tls_obj(), "last_generation_provider", None)

    @last_generation_provider.setter
    def last_generation_provider(self, value):
        self._tls_obj().last_generation_provider = value

    def set_gpu_semaphore(self, semaphore):
        setter = getattr(self.primary, "set_gpu_semaphore", None)
        if callable(setter):
            setter(semaphore)

    def release_gpu(self):
        releaser = getattr(self.primary, "release_gpu", None)
        if callable(releaser):
            releaser()

    @property
    def supports_question_vision(self):
        return self.primary.supports_question_vision

    @property
    def supports_thinking_stream(self):
        return getattr(self.primary, "supports_thinking_stream", False)

    def prepare(self):
        # Missing Qwen is allowed; BGE and the Ollama server are still required.
        self.primary.prepare(require_chat=False)

    def count(self, text):
        return self.primary.count(text)

    def embed(self, texts, *, query=False):
        return self.primary.embed(texts, query=query)

    def rerank(self, query, candidates):
        return candidates

    def generate(self, messages, *, on_reset=None, research=False, on_thinking=None, on_thinking_token=None, question_images=()):
        self.last_generation_provider = "ollama"
        # Callers that cannot reset their output (evaluation/benchmark) receive
        # local content only after the whole primary attempt succeeds.
        options = {"research": True} if research else {}
        buffered = []
        saw_content = False
        try:
            local_options = dict(options)
            if on_thinking is not None:
                local_options["on_thinking"] = on_thinking
            if on_thinking_token is not None and self.supports_thinking_stream:
                local_options["on_thinking_token"] = on_thinking_token
            if question_images:
                local_options["question_images"] = question_images
            for token in self.primary.generate(messages, **local_options):
                if token:
                    saw_content = True
                if on_reset is not None:
                    yield token
                else:
                    buffered.append(token)
            if not saw_content:
                raise RuntimeError("Local generation returned no answer")
        except (httpx.HTTPError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            # Never log exception text: upstream responses can contain prompts.
            LOG.warning("chat_fallback provider=openrouter error_type=%s", type(exc).__name__)
        else:
            if on_reset is None:
                yield from buffered
            return

        self.last_generation_provider = "openrouter"
        if on_reset is not None:
            # The callback rechecks job lease/document ownership before any API call.
            on_reset()
        if self.remote is None:
            candidate = OpenRouterModels(self.settings.fallback_settings(), tokenizer=self.tokenizer)
            try:
                # No embedding probe, rerank call or eager API traffic on startup.
                candidate.prepare(chat_only=True)
            except ValueError:
                candidate.close()
                raise ProviderError("Model dự phòng không khả dụng hoặc không còn miễn phí. Kiểm tra cấu hình.",
                                    permanent=True) from None
            except Exception:
                candidate.close()
                raise
            self.remote = candidate
        yield from self.remote.generate(messages, **options)

    def close(self):
        self.primary.close()
        if self.remote is not None:
            self.remote.close()


class DeployFallbackModels:
    """Use Deploy.com API for chat generation and fall back to local Ollama on rejection."""

    supports_thinking_progress = True
    supports_structured_study = True

    def __init__(self, settings, *, clock=None):
        self.settings = settings
        self.local = LocalModels(settings)
        self.http = self.local.http
        self.tokenizer = self.local.tokenizer
        self.dimensions = self.local.dimensions
        self._tls = threading.local()
        self.last_generation_provider = None
        self._clock = clock or time.monotonic
        self._cb_lock = threading.Lock()
        self._consecutive_failures = 0
        self._circuit_open_until = 0.0

    def _tls_obj(self):
        tls = getattr(self, "_tls", None)
        if tls is None:
            tls = threading.local()
            self._tls = tls
        return tls

    def _cb_lock_obj(self):
        lock = getattr(self, "_cb_lock", None)
        if lock is None:
            lock = threading.Lock()
            self._cb_lock = lock
        return lock

    @property
    def last_generation_provider(self):
        return getattr(self._tls_obj(), "last_generation_provider", None)

    @last_generation_provider.setter
    def last_generation_provider(self, value):
        self._tls_obj().last_generation_provider = value

    def set_gpu_semaphore(self, semaphore):
        setter = getattr(self.local, "set_gpu_semaphore", None)
        if callable(setter):
            setter(semaphore)

    def release_gpu(self):
        releaser = getattr(self.local, "release_gpu", None)
        if callable(releaser):
            releaser()

    @property
    def supports_question_vision(self):
        return bool(self.settings.deploy_api_key) or self.local.supports_question_vision

    @property
    def supports_thinking_stream(self):
        return getattr(self.local, "supports_thinking_stream", False)

    def prepare(self):
        self.local.prepare(require_chat=False)
        if self.settings.chat_fallback == "ollama":
            installed = getattr(self.local, "_installed_models", None)
            chat_model = getattr(self.settings, "chat_model", "")
            if (
                installed is not None
                and chat_model
                and chat_model not in installed
                and f"{chat_model}:latest" not in installed
            ):
                LOG.warning("deploy_local_fallback_model_missing model=%s", chat_model)

    def count(self, text):
        return self.local.count(text)

    def embed(self, texts, *, query=False):
        return self.local.embed(texts, query=query)

    def rerank(self, query, candidates):
        return candidates

    def _record_deploy_failure(self, exc):
        with self._cb_lock_obj():
            self._consecutive_failures += 1
            is_rate_or_permanent = isinstance(exc, ProviderError) and (
                exc.permanent or "HTTP 429" in str(exc) or exc.retry_after != 60
            )
            if is_rate_or_permanent:
                cooldown = min(300.0, max(15.0, float(exc.retry_after)))
                self._circuit_open_until = max(self._circuit_open_until, self._clock() + cooldown)
            elif self._consecutive_failures >= self.settings.deploy_cb_failure_threshold:
                cooldown = float(self.settings.deploy_cb_cooldown_seconds)
                self._circuit_open_until = max(self._circuit_open_until, self._clock() + cooldown)
            failures = self._consecutive_failures
        LOG.warning(
            "deploy_chat_fallback provider=ollama error_type=%s failures=%d",
            type(exc).__name__,
            failures,
        )

    def generate(
        self,
        messages,
        *,
        on_reset=None,
        research=False,
        structured=False,
        structured_difficulty="medium",
        reasoning_effort=None,
        max_output_tokens=None,
        on_thinking=None,
        on_thinking_token=None,
        question_images=(),
    ):
        local_options = {"research": True} if research else {}
        if on_reset is not None:
            local_options["on_reset"] = on_reset
        if on_thinking is not None:
            local_options["on_thinking"] = on_thinking
        if on_thinking_token is not None and self.supports_thinking_stream:
            local_options["on_thinking_token"] = on_thinking_token
        if question_images:
            local_options["question_images"] = question_images

        def _run_local():
            self.last_generation_provider = "ollama"
            yield from self.local.generate(messages, **local_options)

        now = self._clock()
        with self._cb_lock_obj():
            open_until = self._circuit_open_until
        if self.settings.chat_fallback == "ollama" and now < open_until:
            remaining_s = max(1, math.ceil(open_until - now))
            LOG.warning("deploy_circuit_open_fallback provider=ollama remaining_s=%d", remaining_s)
            yield from _run_local()
            return

        self.last_generation_provider = "deploy"
        buffered = []
        saw_content = False
        if structured:
            diff = (structured_difficulty or "medium").strip().lower()
            if diff == "easy" or self.settings.deploy_reasoning_effort == "none":
                selected_effort = "none"
            elif diff == "hard":
                selected_effort = "medium"
            else:
                selected_effort = "low"
            selected_max_tokens = DEPLOY_STRUCTURED_OUTPUT_TOKENS
        else:
            selected_effort = reasoning_effort or self.settings.deploy_reasoning_effort
            selected_max_tokens = max_output_tokens
        try:
            for chunk in deploy_chat.generate(
                self.settings.deploy_api_key,
                messages,
                research=research,
                model=self.settings.deploy_chat_model,
                chat_url=self.settings.deploy_chat_url or None,
                reasoning_effort=selected_effort,
                max_output_tokens=selected_max_tokens,
                question_images=question_images,
            ):
                if chunk:
                    saw_content = True
                if on_reset is not None:
                    yield chunk
                else:
                    buffered.append(chunk)
            if not saw_content:
                raise ProviderError("Deploy.com trả về nội dung rỗng.")
        except OutputLimit:
            if saw_content:
                with self._cb_lock_obj():
                    self._consecutive_failures = 0
                    self._circuit_open_until = 0.0
                if on_reset is None:
                    yield from buffered
                raise
            exc = ProviderError("Deploy.com đạt giới hạn token trước khi trả nội dung.")
            self._record_deploy_failure(exc)
            if self.settings.chat_fallback != "ollama":
                raise exc from None
            if on_reset is not None:
                on_reset()
            yield from _run_local()
            return
        except (ProviderError, httpx.HTTPError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            self._record_deploy_failure(exc)
            if self.settings.chat_fallback != "ollama":
                raise
            if on_reset is not None:
                on_reset()
            yield from _run_local()
            return

        with self._cb_lock_obj():
            self._consecutive_failures = 0
            self._circuit_open_until = 0.0
        if on_reset is None:
            yield from buffered

    def close(self):
        self.local.close()
