import logging
import threading
import time

import psycopg

LOG = logging.getLogger("study_worker")


class _StreamProgressFlusher:
    """Coalesce thinking and partial-answer DB writes off the model token reader thread."""

    def __init__(self, pipeline, job, *, async_enabled=None):
        self.pipeline = pipeline
        self.job = job
        self.async_enabled = (
            isinstance(getattr(pipeline, "conn", None), psycopg.Connection)
            if async_enabled is None
            else bool(async_enabled)
        )
        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._closing = threading.Event()
        self._thinking = None
        self._partial = None
        self._need_guard = False
        self._fatal = None
        self._thread = None
        self._last_sync_think = 0.0
        self._last_sync_partial = time.monotonic()

    def start(self):
        if self.async_enabled and self._thread is None:
            self._closing.clear()
            self._thread = threading.Thread(target=self._run, daemon=True)
            self._thread.start()
        return self

    def raise_if_failed(self):
        from .. import main as worker_main

        if worker_main._is_lease_lost(self.pipeline.heartbeat, self.job):
            if not self.async_enabled:
                worker_main.guard(self.pipeline.conn, self.job)
            raise worker_main.LostLease()
        with self._lock:
            err = self._fatal
        if err is not None:
            raise err

    def push_thinking(self, elapsed, content, *, force=False):
        self.raise_if_failed()
        if not self.async_enabled:
            now = time.monotonic()
            if force or elapsed is not None or now - self._last_sync_think >= 0.6:
                self.pipeline.save_thinking(self.job, elapsed, content)
                self._last_sync_think = time.monotonic()
            return
        with self._lock:
            prev = self._thinking
            merged_elapsed = (
                prev[0] if (prev is not None and prev[0] is not None and elapsed is None) else elapsed
            )
            self._thinking = (merged_elapsed, content)
            self._wakeup.set()

    def push_partial(self, content):
        self.raise_if_failed()
        if not self.async_enabled:
            if time.monotonic() - self._last_sync_partial >= 0.5:
                self.pipeline.save_partial(self.job, content)
                self._last_sync_partial = time.monotonic()
            return
        with self._lock:
            self._partial = content
            self._wakeup.set()

    def touch_guard(self):
        from .. import main as worker_main

        self.raise_if_failed()
        if not self.async_enabled:
            if time.monotonic() - self._last_sync_partial >= 0.5:
                worker_main.guard(self.pipeline.conn, self.job)
                self._last_sync_partial = time.monotonic()
            return
        with self._lock:
            self._need_guard = True
            self._wakeup.set()

    def drain(self):
        if not self.async_enabled:
            self.raise_if_failed()
            return
        self._closing.set()
        self._wakeup.set()
        thread = self._thread
        if thread is not None:
            thread.join(timeout=15)
            self._thread = None
        self.raise_if_failed()

    def _run(self):
        from .. import main as worker_main

        while True:
            self._wakeup.wait(timeout=0.25)
            with self._lock:
                self._wakeup.clear()
                thinking_item = self._thinking
                partial_item = self._partial
                need_guard = self._need_guard
                closing_now = self._closing.is_set()
                self._thinking = None
                self._partial = None
                self._need_guard = False
                if self._fatal is not None:
                    return
            if thinking_item is None and partial_item is None and not need_guard:
                if closing_now:
                    return
                continue
            try:
                conn = self.pipeline._get_stream_conn()
                if thinking_item is not None:
                    self.pipeline._save_thinking_on(conn, self.job, thinking_item[0], thinking_item[1])
                if partial_item is not None:
                    self.pipeline._save_partial_on(conn, self.job, partial_item)
                elif thinking_item is None and need_guard:
                    worker_main.guard(conn, self.job)
            except (
                worker_main.ChatStopped,
                worker_main.LostLease,
                worker_main.Cancelled,
                worker_main.IndexMismatch,
            ) as exc:
                with self._lock:
                    self._fatal = exc
                return
            except Exception as exc:
                LOG.warning("stream_flush_failed error_type=%s", type(exc).__name__)
                self.pipeline.close_stream_conn()
            if not closing_now:
                self._closing.wait(0.15)
