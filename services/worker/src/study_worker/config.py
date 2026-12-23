from dataclasses import dataclass, field, replace
import os
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

CHAT_INPUT_TOKENS = 4800
SEARCH_INPUT_TOKENS = 5400
HISTORY_INPUT_TOKENS = 2400
DEPLOY_CHAT_INPUT_TOKENS = 9600
DEPLOY_HISTORY_INPUT_TOKENS = 4800
SOURCE_RESERVE_TOKENS = 1400
RESEARCH_INPUT_TOKENS = 6200
RESEARCH_OUTPUT_TOKENS = 5000
RESEARCH_CONTEXT_TOKENS = 16384
DEPLOY_CHAT_OUTPUT_TOKENS = 4096
DEPLOY_RESEARCH_OUTPUT_TOKENS = 8192
DEPLOY_STRUCTURED_OUTPUT_TOKENS = 16384

DEEPSEEK_FLASH = "deepseek-ai/deepseek-v4.1-flash-1214"
VALID_DEPLOY_REASONING_EFFORTS = ("none", "low", "medium", "high", "max")
VALID_VIDEO_QUALITIES = ("l", "m", "h")
REPO_ROOT = Path(__file__).resolve().parents[4]


def is_qwen35_model(model: str) -> bool:
    name = (model or "").strip().lower()
    return "qwen3.5" in name


def resolve_local_path(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        return ""
    candidate = Path(value).expanduser()
    if candidate.is_absolute() or candidate.exists():
        return str(candidate)
    repo_candidate = REPO_ROOT / candidate
    if repo_candidate.exists():
        return str(repo_candidate)
    return value


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    supabase_url: str
    supabase_key: str = field(repr=False)
    qdrant_url: str
    qdrant_key: str = field(repr=False)
    collection: str = "study_bge_m3_v1"
    ollama_url: str = "http://127.0.0.1:11434"
    chat_model: str = "qwen3.5:4b-q4_K_M"
    embed_model: str = "bge-m3"
    tokenizer_model: str = "Qwen/Qwen3-4B"
    tokenizer_path: str = ""
    min_score: float = 0.35
    ai_provider: str = "ollama"
    openrouter_key: str = field(default="", repr=False)
    rerank_model: str = ""
    api_request_interval: float = 3.2
    chat_fallback: str = "none"
    fallback_chat_model: str = "nvidia/nemotron-3.5-lightning:free"
    cloud_embedding_url: str = ""
    cloud_embedding_key: str = field(default="", repr=False)
    cloud_embedding_model: str = "BAAI/bge-m3"
    deploy_api_key: str = field(default="", repr=False)

    searxng_url: str = ""
    thinking_model: str = "qwen3.5:4b-q4_K_M"
    mineru_python: str = ""
    mineru_model: str = ""
    r2_account_id: str = ""
    r2_bucket: str = ""
    r2_access_key_id: str = field(default="", repr=False)
    r2_secret_access_key: str = field(default="", repr=False)
    r2_endpoint: str = ""
    deploy_chat_model: str = DEEPSEEK_FLASH
    deploy_chat_url: str = ""
    deploy_reasoning_effort: str = "medium"
    deploy_cb_failure_threshold: int = 3
    deploy_cb_cooldown_seconds: float = 45.0
    video_pipeline_python: str = ""
    video_pipeline_quality: str = ""
    worker_fast_concurrency: int = 4
    worker_ingest_concurrency: int = 1
    worker_video_concurrency: int = 1
    worker_gpu_slots: int = 1
    otel_otlp_endpoint: str = ""
    otel_otlp_headers: str = field(default="", repr=False)
    otel_service_name: str = "learnstep-worker"

    @property
    def r2_configured(self):
        return bool(self.r2_endpoint and self.r2_bucket and self.r2_access_key_id and self.r2_secret_access_key)

    @property
    def mineru_available(self):
        return (bool(self.mineru_python and self.mineru_model) and Path(self.mineru_python).is_file()
                and (Path(self.mineru_model) / "config.json").is_file())

    @property
    def question_vision_ocr_available(self):
        return self.ai_provider in ("ollama", "deploy") and is_qwen35_model(self.chat_model)

    @property
    def question_ocr_available(self):
        return self.question_vision_ocr_available or self.mineru_available

    def fallback_settings(self):
        # Only the chat model is used in fallback mode. Embedding identity is unchanged.
        return replace(self, ai_provider="openrouter", chat_model=self.fallback_chat_model, rerank_model="",
                       chat_fallback="none")

    @property
    def embedding_profile(self):
        if self.cloud_embedding_url:
            return "ollama:bge-m3"
        if self.ai_provider == "deploy":
            return f"ollama:{self.embed_model}"
        suffix = ":retrieval-v1" if self.ai_provider == "openrouter" else ""
        return f"{self.ai_provider}:{self.embed_model}{suffix}"

    @classmethod
    def load(cls):
        load_dotenv()
        provider = os.getenv("AI_PROVIDER", "ollama").strip()
        if provider not in ("ollama", "openrouter", "deploy"):
            raise ValueError("AI_PROVIDER must be ollama, openrouter, or deploy.")
        remote = provider == "openrouter"
        deploy_mode = provider == "deploy"
        chat_model = os.getenv("CHAT_MODEL", DEEPSEEK_FLASH if remote else "qwen3.5:4b-q4_K_M").strip()
        deploy_api_key = os.getenv("DEPLOY_API_KEY", "").strip()
        deploy_chat_model = os.getenv("DEPLOY_CHAT_MODEL", DEEPSEEK_FLASH).strip() or DEEPSEEK_FLASH
        deploy_chat_url = os.getenv("DEPLOY_CHAT_URL", "").strip().rstrip("/")
        deploy_reasoning_effort = (os.getenv("DEPLOY_REASONING_EFFORT", "medium").strip().lower() or "medium")
        if deploy_reasoning_effort not in VALID_DEPLOY_REASONING_EFFORTS:
            raise ValueError(
                f"DEPLOY_REASONING_EFFORT must be one of {VALID_DEPLOY_REASONING_EFFORTS}."
            )
        deploy_cb_failure_threshold = int(os.getenv("DEPLOY_CB_FAILURE_THRESHOLD", "3"))
        deploy_cb_cooldown_seconds = float(os.getenv("DEPLOY_CB_COOLDOWN_SECONDS", "45"))
        raw_vp_python = os.getenv("VIDEO_PIPELINE_PYTHON", "").strip()
        if raw_vp_python:
            video_pipeline_python = resolve_local_path(raw_vp_python)
        else:
            default_vp = next(
                (
                    candidate
                    for candidate in (
                        REPO_ROOT / "services" / "video_pipeline" / ".venv" / "Scripts" / "python.exe",
                        REPO_ROOT / "services" / "video_pipeline" / ".venv" / "bin" / "python",
                    )
                    if candidate.is_file()
                ),
                None,
            )
            video_pipeline_python = str(default_vp) if default_vp else ""
        video_pipeline_quality = os.getenv("VIDEO_PIPELINE_QUALITY", "").strip().lower()
        if video_pipeline_quality and video_pipeline_quality not in VALID_VIDEO_QUALITIES:
            raise ValueError(f"VIDEO_PIPELINE_QUALITY must be one of {VALID_VIDEO_QUALITIES}.")
        worker_fast_concurrency = int(os.getenv("WORKER_FAST_CONCURRENCY", "4"))
        worker_ingest_concurrency = int(os.getenv("WORKER_INGEST_CONCURRENCY", "1"))
        worker_video_concurrency = int(os.getenv("WORKER_VIDEO_CONCURRENCY", "1"))
        worker_gpu_slots = int(os.getenv("WORKER_GPU_SLOTS", "1"))
        if remote and chat_model in ("deepseek/deepseek-v4.1-flash-1017", "deepseek-ai/deepseek-v4.1-flash-1017"):
            if not deploy_api_key:
                raise ValueError("CHAT_MODEL is the legacy DeepSeek ID. Set DEPLOY_API_KEY to use Deploy.com.")
            chat_model = DEEPSEEK_FLASH
        names = ["DATABASE_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "QDRANT_URL"]
        if any(not os.getenv(name) for name in names):
            raise ValueError("Missing configuration. Copy .env.example to .env and fill all required values.")
        qdrant_key = os.getenv("QDRANT_API_KEY", "")
        if not qdrant_key and urlparse(os.environ["QDRANT_URL"]).hostname not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError("QDRANT_API_KEY is required for remote Qdrant.")
        r2_account_id = os.getenv("R2_ACCOUNT_ID", "").strip()
        r2_bucket = os.getenv("R2_BUCKET", "").strip()
        r2_access_key_id = os.getenv("R2_ACCESS_KEY_ID", "").strip()
        r2_secret_access_key = os.getenv("R2_SECRET_ACCESS_KEY", "").strip()
        r2_endpoint = (
            os.getenv("R2_ENDPOINT", "").strip()
            or (f"https://{r2_account_id}.r2.cloudflarestorage.com" if r2_account_id else "")
        ).rstrip("/")
        default_fallback = "ollama" if deploy_mode else "none"
        chat_fallback = (os.getenv("CHAT_FALLBACK_PROVIDER") or "").strip() or default_fallback
        settings = cls(
            *[os.environ[name] for name in names],
            qdrant_key=qdrant_key,
            collection=os.getenv("QDRANT_COLLECTION", "study_bge_m3_v1"),
            ollama_url=os.getenv("OLLAMA_URL", "http://127.0.0.1:11434"),
            chat_model=chat_model,
            embed_model=os.getenv("EMBED_MODEL", "nvidia/nemotron-3-embed-1b:free" if remote else "bge-m3").strip(),
            tokenizer_model=os.getenv("TOKENIZER_MODEL", "Qwen/Qwen3-4B"),
            tokenizer_path=resolve_local_path(os.getenv("TOKENIZER_PATH", "")),
            min_score=float(os.getenv("RETRIEVAL_MIN_SCORE", "0.35")),
            ai_provider=provider,
            openrouter_key=os.getenv("OPENROUTER_API_KEY", ""),
            rerank_model=os.getenv("RERANK_MODEL", "").strip(),
            api_request_interval=float(os.getenv("OPENROUTER_REQUEST_INTERVAL", "3.2")),
            chat_fallback=chat_fallback,
            fallback_chat_model=os.getenv("OPENROUTER_CHAT_MODEL", "nvidia/nemotron-3.5-lightning:free"),
            cloud_embedding_url=os.getenv("BGE_EMBEDDINGS_URL", ""),
            cloud_embedding_key=os.getenv("BGE_EMBEDDINGS_KEY", ""),
            cloud_embedding_model=os.getenv("BGE_EMBEDDINGS_MODEL", "BAAI/bge-m3"),
            deploy_api_key=deploy_api_key,
            thinking_model=os.getenv("OLLAMA_THINKING_MODEL", chat_model if not remote and is_qwen35_model(chat_model) else "").strip(),
            searxng_url=os.getenv("SEARXNG_URL", "" if remote else "http://127.0.0.1:8888").strip().rstrip("/"),
            mineru_python=resolve_local_path(os.getenv("MINERU_PYTHON", "")),
            mineru_model=resolve_local_path(os.getenv("MINERU_MODEL_PATH", "")),
            r2_account_id=r2_account_id,
            r2_bucket=r2_bucket,
            r2_access_key_id=r2_access_key_id,
            r2_secret_access_key=r2_secret_access_key,
            r2_endpoint=r2_endpoint,
            deploy_chat_model=deploy_chat_model,
            deploy_chat_url=deploy_chat_url,
            deploy_reasoning_effort=deploy_reasoning_effort,
            deploy_cb_failure_threshold=deploy_cb_failure_threshold,
            deploy_cb_cooldown_seconds=deploy_cb_cooldown_seconds,
            video_pipeline_python=video_pipeline_python,
            video_pipeline_quality=video_pipeline_quality,
            worker_fast_concurrency=worker_fast_concurrency,
            worker_ingest_concurrency=worker_ingest_concurrency,
            worker_video_concurrency=worker_video_concurrency,
            worker_gpu_slots=worker_gpu_slots,
            otel_otlp_endpoint=os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "").strip().rstrip("/"),
            otel_otlp_headers=os.getenv("OTEL_EXPORTER_OTLP_HEADERS", "").strip(),
            otel_service_name=os.getenv("OTEL_SERVICE_NAME", "learnstep-worker").strip() or "learnstep-worker",
        )
        if settings.r2_configured:
            parsed_r2 = urlparse(settings.r2_endpoint)
            if parsed_r2.scheme != "https" or not parsed_r2.hostname:
                raise ValueError("R2_ENDPOINT must use HTTPS.")
        if settings.deploy_chat_url:
            parsed_deploy = urlparse(settings.deploy_chat_url)
            if (
                parsed_deploy.scheme != "https"
                or not parsed_deploy.hostname
                or parsed_deploy.username
                or parsed_deploy.password
                or parsed_deploy.query
                or parsed_deploy.fragment
            ):
                raise ValueError("DEPLOY_CHAT_URL must use HTTPS.")
        if settings.deploy_cb_failure_threshold < 1:
            raise ValueError("DEPLOY_CB_FAILURE_THRESHOLD must be at least 1.")
        if settings.deploy_cb_cooldown_seconds < 5:
            raise ValueError("DEPLOY_CB_COOLDOWN_SECONDS must be at least 5 seconds.")
        if not 1 <= settings.worker_fast_concurrency <= 16:
            raise ValueError("WORKER_FAST_CONCURRENCY must be between 1 and 16.")
        if not 1 <= settings.worker_ingest_concurrency <= 4:
            raise ValueError("WORKER_INGEST_CONCURRENCY must be between 1 and 4.")
        if not 1 <= settings.worker_video_concurrency <= 2:
            raise ValueError("WORKER_VIDEO_CONCURRENCY must be between 1 and 2.")
        if not 1 <= settings.worker_gpu_slots <= 2:
            raise ValueError("WORKER_GPU_SLOTS must be between 1 and 2.")
        if settings.searxng_url:
            search_url = urlparse(settings.searxng_url)
            local_search = search_url.hostname in ("localhost", "127.0.0.1", "::1")
            if (not search_url.hostname or search_url.username or search_url.password
                    or search_url.query or search_url.fragment
                    or (search_url.scheme != "https" and not (local_search and search_url.scheme == "http"))):
                raise ValueError("SEARXNG_URL must use HTTPS or point to a loopback HTTP service.")
        if settings.cloud_embedding_url:
            endpoint = urlparse(settings.cloud_embedding_url)
            if not remote or endpoint.scheme != "https" or not endpoint.hostname or not settings.cloud_embedding_key:
                raise ValueError("Cloud embedding requires OpenRouter and an authenticated HTTPS embedding endpoint.")
            if os.getenv("BGE_COMPATIBILITY_VERIFIED") != "1":
                raise ValueError("Verify BGE-M3 embedding parity before sharing the Ollama collection.")
        if not remote and urlparse(settings.ollama_url).hostname not in ("localhost", "127.0.0.1", "::1"):
            raise ValueError("Ollama must stay on localhost.")
        if not 0 <= settings.min_score <= 1:
            raise ValueError("RETRIEVAL_MIN_SCORE must be between 0 and 1.")
        if settings.chat_fallback not in ("none", "openrouter", "ollama"):
            raise ValueError("CHAT_FALLBACK_PROVIDER must be none, openrouter, or ollama.")
        if remote and settings.chat_fallback != "none":
            raise ValueError("Chat fallback requires AI_PROVIDER=ollama or deploy.")
        if provider == "ollama" and settings.chat_fallback == "ollama":
            raise ValueError("CHAT_FALLBACK_PROVIDER=ollama requires AI_PROVIDER=deploy.")
        if deploy_mode:
            if settings.chat_fallback == "openrouter":
                raise ValueError("AI_PROVIDER=deploy only supports CHAT_FALLBACK_PROVIDER=ollama or none.")
            if not settings.deploy_api_key:
                raise ValueError("DEPLOY_API_KEY is required when AI_PROVIDER=deploy.")
            if not settings.deploy_chat_model:
                raise ValueError("DEPLOY_CHAT_MODEL must not be empty.")
        if settings.chat_fallback == "openrouter" and not settings.fallback_chat_model:
            raise ValueError("OPENROUTER_CHAT_MODEL must be an explicit NVIDIA free model ID.")
        if remote or settings.chat_fallback == "openrouter":
            if not settings.openrouter_key:
                raise ValueError("OPENROUTER_API_KEY is required on the worker.")
            selected_models = (
                {"CHAT_MODEL": settings.chat_model,
                 "EMBED_MODEL": settings.embed_model if not settings.cloud_embedding_url else "",
                 "RERANK_MODEL": settings.rerank_model} if remote
                else {"OPENROUTER_CHAT_MODEL": settings.fallback_chat_model}
            )
            if remote and not settings.cloud_embedding_url and not settings.embed_model:
                raise ValueError("EMBED_MODEL is empty. Set nvidia/nemotron-3-embed-1b:free.")
            for name, model in selected_models.items():
                if name == "CHAT_MODEL" and model == DEEPSEEK_FLASH:
                    continue
                if model and (not model.startswith("nvidia/") or not model.endswith(":free")):
                    raise ValueError(f"{name} must be an explicit nvidia/...:free model ID for OpenRouter.")
            if not 3.2 <= settings.api_request_interval <= 60:
                raise ValueError("OPENROUTER_REQUEST_INTERVAL must be between 3.2 and 60 seconds.")
        if not remote and settings.rerank_model:
            raise ValueError("RERANK_MODEL currently requires AI_PROVIDER=openrouter.")
        return settings
