import base64
import json
import logging
import os
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
import queue
import re
import shutil
import signal
import subprocess
import threading
import time
from contextlib import closing, suppress
from datetime import datetime, timezone
from uuid import uuid4

import httpx
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .config import (
    DEEPSEEK_FLASH,
    DEPLOY_CHAT_INPUT_TOKENS,
    DEPLOY_HISTORY_INPUT_TOKENS,
    REPO_ROOT,
    Settings,
)
from .documents import InvalidDocument, chunk_sections, extract
from .figures import FIGURE_REF_RE, extract_pdf_figures, pages_with_figure_refs, select_document_figures
from .question_image import extract_question_image, is_question_image, ollama_question_image
from .r2 import R2Client
from .models import create_models, VectorStore
from .observability import (
    WorkerFeatureFlagRegistry,
    WorkerTelemetryCollector,
    extract_job_trace,
)
from .openrouter import OutputLimit, ProviderError
from .runtime import (
    _StreamProgressFlusher,  # noqa: F401 - re-exported for existing tests
    build_worker_metrics_snapshot,
    job_lane,
)
from .rag import (
    ILLUSTRATION_REQUEST,
    NO_EVIDENCE,
    OUT_OF_SCOPE_MESSAGE,
    PROMPT_INJECTION_MESSAGE,
    STUDENT_WORK_CHECK,
    SUBJECTS,
    allows_general_knowledge,
    build_prompt,
    close_visual_block,
    concept_request,
    contextualize_search_question,
    detect_answer_leakage,
    explicit_web_request,
    first_image_hint,
    follow_up_history,
    follow_up_query,
    image_transcription,
    is_analogous_example_request,
    is_bare_answer_guess,
    is_out_of_academic_scope,
    is_prompt_injection_block,
    is_scope_refusal,
    is_structured_study_request,
    match_greeting_or_meta_reply,
    normalize_citation_marks,
    resolve_help_level,
    review_missing_citations,
    rewrite_to_socratic_guidance,
    should_reason,
    should_stream_thinking,
    strict_document_query,
    structured_study_difficulty,
    structured_study_topic,
    validate_citations,
)
from .retrieval import (
    clean_retrieval_query,
    curriculum_covers_query,
    detect_explicit_subject,
    expand_stub_chunks,
    extract_search_terms,
    is_meta_document_query,
    lexical_search_chunks,
    rerank_curriculum_candidates,
)
from .web_search import extract_topic_phrase, search_illustrations, search_web

LOG = logging.getLogger("study_worker")
LOCK_ID = 706294811
LEASE_SECONDS = 120


class Cancelled(Exception):
    pass


class LostLease(Exception):
    pass


class IndexMismatch(Exception):
    pass


def connect(settings, *, lock_timeout=None, statement_timeout=None):
    conn = psycopg.connect(
        settings.database_url,
        autocommit=True,
        row_factory=dict_row,
        connect_timeout=15,
        keepalives=1,
        keepalives_idle=30,
        keepalives_interval=10,
        keepalives_count=3,
    )
    try:
        conn.execute("select set_config('idle_in_transaction_session_timeout', '30s', false)")
        if lock_timeout is not None:
            conn.execute("select set_config('lock_timeout', %s, false)", (lock_timeout,))
        if statement_timeout is not None:
            conn.execute("select set_config('statement_timeout', %s, false)", (statement_timeout,))
    except Exception:
        with suppress(Exception):
            conn.close()
        raise
    return conn


class ChatStopped(Exception):
    pass


def guard(conn, job):
    row = conn.execute("select lease_token,status,error from public.jobs where id=%s for update", (job["id"],)).fetchone()
    if job.get("kind") in ("chat", "video") and (not row or row.get("error") == "USER_STOPPED"):
        raise ChatStopped()
    if not row or row["lease_token"] != job["lease_token"] or row["status"] != "running":
        raise LostLease()


class Heartbeat(threading.Thread):
    def __init__(self, settings):
        super().__init__(daemon=True)
        self.settings = settings
        self.stopped = threading.Event()
        self.lost = threading.Event()
        self.lock = threading.Lock()
        self.active = None
        self._active_jobs = {}
        self.worker_id = "learnstep-worker"
        self._metrics_provider = None

    def set_metrics_provider(self, provider):
        self._metrics_provider = provider

    def set_active(self, job):
        with self.lock:
            self.active = job
            self.lost.clear()
            self._active_jobs.clear()
            if job is not None:
                self._active_jobs[str(job["id"])] = (job, self.lost)

    def register_active(self, job):
        job_lost = threading.Event()
        with self.lock:
            self._active_jobs[str(job["id"])] = (job, job_lost)
        return job_lost

    def unregister_active(self, job_id):
        with self.lock:
            self._active_jobs.pop(str(job_id), None)
            if self.active and str(self.active.get("id")) == str(job_id):
                self.active = None

    def is_job_lost(self, job_id=None):
        if self.lost.is_set():
            return True
        if job_id is None:
            return False
        with self.lock:
            entry = self._active_jobs.get(str(job_id))
            return bool(entry and entry[1].is_set())

    def run(self):
        conn = None
        while not self.stopped.is_set():
            try:
                if conn is None or conn.closed:
                    conn = connect(self.settings, lock_timeout="5s", statement_timeout="15s")
                with self.lock:
                    tracked = list(self._active_jobs.values())
                    if self.active is not None and str(self.active.get("id")) not in self._active_jobs:
                        tracked.append((self.active, self.lost))
                # Keep the heartbeat upsert autocommitted so a dropped socket cannot hold a row lock.
                if callable(self._metrics_provider):
                    try:
                        metrics_snapshot = self._metrics_provider() or {}
                    except Exception:
                        metrics_snapshot = {}
                    try:
                        conn.execute(
                            """insert into public.worker_heartbeats(id,last_seen,ai_provider,chat_fallback_enabled,metrics)
                            values(%s,now(),%s,%s,%s) on conflict(id) do update set
                            last_seen=excluded.last_seen,ai_provider=excluded.ai_provider,
                            chat_fallback_enabled=excluded.chat_fallback_enabled,
                            metrics=excluded.metrics""",
                            (
                                self.worker_id,
                                self.settings.ai_provider,
                                self.settings.chat_fallback in ("openrouter", "ollama"),
                                Jsonb(metrics_snapshot),
                            ),
                        )
                    except Exception:
                        conn.execute(
                            """insert into public.worker_heartbeats(id,last_seen,ai_provider,chat_fallback_enabled)
                            values(%s,now(),%s,%s) on conflict(id) do update set
                            last_seen=excluded.last_seen,ai_provider=excluded.ai_provider,
                            chat_fallback_enabled=excluded.chat_fallback_enabled""",
                            (
                                self.worker_id,
                                self.settings.ai_provider,
                                self.settings.chat_fallback in ("openrouter", "ollama"),
                            ),
                        )
                else:
                    conn.execute(
                        """insert into public.worker_heartbeats(id,last_seen,ai_provider,chat_fallback_enabled)
                        values(%s,now(),%s,%s) on conflict(id) do update set
                        last_seen=excluded.last_seen,ai_provider=excluded.ai_provider,
                        chat_fallback_enabled=excluded.chat_fallback_enabled""",
                        (self.worker_id, self.settings.ai_provider, self.settings.chat_fallback in ("openrouter", "ollama")),
                    )
                for job, job_lost in tracked:
                    with conn.transaction():
                        current = conn.execute(
                            "select id from public.jobs where id=%s and lease_token=%s and status='running' for update",
                            (job["id"], job["lease_token"]),
                        ).fetchone()
                        if current:
                            conn.execute("select pgmq.set_vt('study_jobs',%s,%s)", (job["queue_id"], LEASE_SECONDS))
                        else:
                            job_lost.set()
            except Exception as exc:
                self.lost.set()
                with self.lock:
                    for _, job_lost in self._active_jobs.values():
                        job_lost.set()
                if conn:
                    with suppress(Exception):
                        conn.close()
                conn = None
                LOG.warning("heartbeat_failed error_type=%s", type(exc).__name__)
            self.stopped.wait(15)
        if conn:
            with suppress(Exception):
                conn.execute("delete from public.worker_heartbeats where id=%s", (self.worker_id,))
            with suppress(Exception):
                conn.close()


def _is_lease_lost(heartbeat, job=None):
    if heartbeat is None:
        return False
    checker = getattr(heartbeat, "is_job_lost", None)
    if callable(checker) and job is not None and job.get("id") is not None:
        return bool(checker(job["id"]))
    return bool(heartbeat.lost.is_set())


def _job_lane(kind):
    return job_lane(kind)


def claim_batch(conn, lane_capacity, *, mineru_available=False, limit=None):
    remaining = {
        lane: max(0, int(lane_capacity.get(lane, 0)))
        for lane in ("fast", "ingest", "video")
    }
    total = sum(remaining.values())
    if limit is not None:
        total = min(total, max(0, int(limit)))
    if total <= 0:
        return []

    claimed = []
    with conn.transaction():
        cursor = conn.execute("select * from pgmq.read('study_jobs',%s,%s)", (LEASE_SECONDS, total))
        if hasattr(cursor, "fetchall"):
            messages = cursor.fetchall()
        else:
            row = cursor.fetchone()
            messages = [row] if row else []
        if not messages:
            return []
        for message in messages:
            job = conn.execute(
                "select * from public.jobs where id=%s for update", (message["message"]["job_id"],)
            ).fetchone()
            if not job or job["status"] in ("completed", "failed"):
                conn.execute("select pgmq.archive('study_jobs',%s)", (message["msg_id"],))
                continue
            lane = _job_lane(job.get("kind"))
            if remaining.get(lane, 0) <= 0:
                # Re-expose quickly so busy lanes do not head-of-line block free lanes.
                conn.execute("select pgmq.set_vt('study_jobs',%s,5)", (message["msg_id"],))
                continue
            if not mineru_available and job["kind"] == "ingest":
                doc = conn.execute("select name,file_type from public.documents where id=%s", (job["document_id"],)).fetchone()
                if doc and is_question_image(doc):
                    # Let the OCR worker take this job when it next holds the queue lock.
                    conn.execute("select pgmq.set_vt('study_jobs',%s,15)", (message["msg_id"],))
                    continue
            exhausted = job["attempts"] >= 3
            token = uuid4()
            job = conn.execute(
                """update public.jobs set status='running', attempts=least(attempts+1,3),lease_token=%s,
                started_at=coalesce(started_at,now()),error=null where id=%s
                returning *, (select scope from app_private.chat_document_scopes where job_id=jobs.id) as document_scope""",
                (token, job["id"]),
            ).fetchone()
            # The public job contains selections, never the internal index IDs.
            if scope := job.get("document_scope"):
                job["selected_ids"] = job["payload"]["document_ids"]
                job["payload"].update(scope)
            if job["message_id"] and not exhausted:
                conn.execute("delete from public.message_sources where message_id=%s", (job["message_id"],))
                conn.execute(
                    """update public.messages set content='',status='generating',generation_provider=null,
                       thinking_started_at=clock_timestamp(),thinking_ms=null,thinking_content=null where id=%s and user_id=%s""",
                    (job["message_id"], job["user_id"]),
                )
            job["queue_id"] = message["msg_id"]
            job["exhausted"] = exhausted
            remaining[lane] -= 1
            claimed.append(job)
    return claimed


def claim(conn, *, mineru_available=False):
    jobs = claim_batch(conn, {"fast": 1, "ingest": 1, "video": 1}, mineru_available=mineru_available, limit=1)
    return jobs[0] if jobs else None


_DEFAULT_CLAIM = claim


def finish(conn, job):
    with conn.transaction():
        guard(conn, job)
        conn.execute(
            "update public.jobs set status='completed',finished_at=now(),lease_token=null where id=%s", (job["id"],)
        )
        conn.execute("select pgmq.archive('study_jobs',%s)", (job["queue_id"],))


def fail(conn, job, message, permanent=False, retry_seconds=10):
    terminal = permanent or job["attempts"] >= 3
    with conn.transaction():
        try:
            guard(conn, job)
        except ChatStopped:
            return
        conn.execute(
            "update public.jobs set status=%s,error=%s,finished_at=%s,lease_token=null where id=%s",
            ("failed" if terminal else "queued", message, datetime.now(timezone.utc) if terminal else None, job["id"]),
        )
        if job["message_id"]:
            conn.execute(
                "update public.messages set status=%s where id=%s",
                ("failed" if terminal else "interrupted", job["message_id"]),
            )
        if job["kind"] == "ingest":
            conn.execute(
                """update public.documents set status=%s,error=%s where id=%s
                and status not in ('deleting','deleted') and index_version=%s""",
                ("failed" if terminal else "queued", message, job["document_id"], job["payload"]["index_version"]),
            )
        if job["kind"] == "delete":
            conn.execute(
                "update public.documents set error=%s where id=%s and status='deleting'", (message, job["document_id"])
            )
        if job["kind"] == "video":
            item_id = (job.get("payload") or {}).get("studio_item_id")
            if item_id:
                conn.execute(
                    """update public.studio_items set status=%s,progress_message=%s,error=%s,updated_at=now()
                    where id=%s and user_id=%s and status in ('queued','running')""",
                    (
                        "failed" if terminal else "queued",
                        None if terminal else "Kết nối gián đoạn, đang thử lại...",
                        message if terminal else None,
                        item_id,
                        job["user_id"],
                    ),
                )
        if terminal:
            conn.execute("select pgmq.archive('study_jobs',%s)", (job["queue_id"],))
        else:
            conn.execute("select pgmq.set_vt('study_jobs',%s,%s)", (job["queue_id"], retry_seconds))


def merge_curriculum_and_web(candidates, web, mode):
    """Keep university curriculum chunks ahead of external web supplements."""
    image_items = [item for item in candidates if item.get("question_image")]
    doc_items = [item for item in candidates if not item.get("question_image")]
    if mode == "research":
        return image_items + doc_items[:4] + web[:4] + doc_items[4:] + web[4:]
    if mode == "search":
        return image_items + doc_items[:3] + web[:2] + doc_items[3:] + web[2:]
    if not doc_items and not image_items:
        return web[:2]
    return candidates


class Pipeline:
    def __init__(
        self,
        settings,
        conn,
        models,
        vectors,
        heartbeat,
        *,
        gpu_semaphore=None,
        storage=None,
        r2=None,
        owns_clients=True,
        flags=None,
        telemetry=None,
    ):
        self.settings, self.conn = settings, conn
        self.models, self.vectors, self.heartbeat = models, vectors, heartbeat
        self.gpu_semaphore = gpu_semaphore
        self.flags = flags
        self.telemetry = telemetry
        self._stream_conn = None
        self._owns_clients = owns_clients
        if storage is not None:
            self.storage = storage
        else:
            storage_headers = {"apikey": settings.supabase_key}
            if not settings.supabase_key.startswith("sb_secret_"):
                storage_headers["Authorization"] = f"Bearer {settings.supabase_key}"
            self.storage = httpx.Client(
                base_url=settings.supabase_url.rstrip("/"),
                timeout=60,
                headers=storage_headers,
            )
        if r2 is not None or not owns_clients:
            self.r2 = r2
        else:
            self.r2 = (
                R2Client(
                    settings.r2_endpoint,
                    settings.r2_bucket,
                    settings.r2_access_key_id,
                    settings.r2_secret_access_key,
                    timeout=60.0,
                )
                if getattr(settings, "r2_configured", False)
                else None
            )

    def _flag_enabled(self, key: str, user_id=None) -> bool:
        flags = getattr(self, "flags", None)
        if flags is None:
            return True
        enabled, reason = flags.evaluate(key, user_id=str(user_id) if user_id else None)
        telemetry = getattr(self, "telemetry", None)
        if telemetry is not None:
            telemetry.record_flag_evaluation(key, enabled, reason)
        return enabled

    def _consume_r2_op(self, kind: str, count: int = 1):
        if isinstance(self.conn, psycopg.Connection):
            with self.conn.transaction():
                self.conn.execute("select app_private.consume_storage_op(%s, %s)", (kind, count))

    def _consume_r2_class_b(self):
        self._consume_r2_op("class_b", 1)

    def _consume_r2_class_a(self):
        self._consume_r2_op("class_a", 1)

    def _open_document_stream(self, doc):
        if doc.get("storage_provider") == "r2":
            if self.r2 is None:
                raise RuntimeError("Cloudflare R2 is required to read this document.")
            self._consume_r2_class_b()
            return self.r2.stream_get(doc["storage_path"])
        return self.storage.stream(
            "GET", f"/storage/v1/object/authenticated/documents/{doc['storage_path']}"
        )

    def _delete_document_object(self, doc):
        if doc.get("storage_provider") == "r2":
            if self.r2 is None:
                raise RuntimeError("Cloudflare R2 is required to delete this document.")
            self.r2.delete(doc["storage_path"])
            return
        response = self.storage.request(
            "DELETE", "/storage/v1/object/documents", json={"prefixes": [doc["storage_path"]]}
        )
        if response.status_code != 404:
            response.raise_for_status()

    def _upload_figure_bytes(self, storage_path: str, data: bytes, mime_type: str) -> str:
        if self.r2 is not None:
            self._consume_r2_class_a()
            self.r2.put_bytes(storage_path, data, mime_type)
            return "r2"
        response = self.storage.post(
            f"/storage/v1/object/documents/{storage_path}",
            content=data,
            headers={"content-type": mime_type, "x-upsert": "true"},
        )
        response.raise_for_status()
        return "supabase"

    def _delete_figure_objects(self, rows) -> None:
        r2_keys = [row["storage_path"] for row in rows if row.get("storage_provider") == "r2" and row.get("storage_path")]
        sb_keys = [row["storage_path"] for row in rows if row.get("storage_provider") != "r2" and row.get("storage_path")]
        if r2_keys and self.r2 is not None:
            for key in r2_keys:
                with suppress(Exception):
                    self.r2.delete(key)
        if sb_keys:
            for start in range(0, len(sb_keys), 50):
                with suppress(Exception):
                    self.storage.request(
                        "DELETE", "/storage/v1/object/documents", json={"prefixes": sb_keys[start : start + 50]}
                    )

    def _prepare_pdf_figures(self, doc, pdf_bytes: bytes, chunks: list[dict]) -> list[dict]:
        extracted = extract_pdf_figures(pdf_bytes, chunk_figure_pages=pages_with_figure_refs(chunks))
        if not extracted:
            return []
        captions_idx = [i for i, item in enumerate(extracted) if item.get("caption")]
        embeddings_by_idx: dict[int, list[float]] = {}
        if captions_idx and hasattr(self.models, "embed"):
            for start in range(0, len(captions_idx), 8):
                batch_indices = captions_idx[start : start + 8]
                batch_texts = [extracted[i]["caption"] for i in batch_indices]
                vecs = self.models.embed(batch_texts)
                for idx, vec in zip(batch_indices, vecs):
                    embeddings_by_idx[idx] = [float(v) for v in vec]

        prepared = []
        uploaded = []
        try:
            for idx, item in enumerate(extracted):
                fig_id = str(uuid4())
                ext = "jpg" if item["mime_type"] == "image/jpeg" else "png"
                storage_path = f"figures/{doc['id']}/{fig_id}.{ext}"
                provider = self._upload_figure_bytes(storage_path, item["data"], item["mime_type"])
                uploaded.append({"storage_path": storage_path, "storage_provider": provider})
                prepared.append({
                    "id": fig_id,
                    "document_id": doc["id"],
                    "user_id": doc["user_id"],
                    "index_version": doc["index_version"],
                    "page": item["page"],
                    "ordinal": item["ordinal"],
                    "kind": item["kind"],
                    "figure_label": item["figure_label"],
                    "caption": item["caption"],
                    "storage_path": storage_path,
                    "storage_provider": provider,
                    "mime_type": item["mime_type"],
                    "width": item["width"],
                    "height": item["height"],
                    "embedding": embeddings_by_idx.get(idx),
                })
        except Exception:
            self._delete_figure_objects(uploaded)
            raise
        return prepared

    def _get_stream_conn(self):
        stream_conn = getattr(self, "_stream_conn", None)
        if stream_conn is None or stream_conn.closed:
            stream_conn = connect(self.settings)
            self._stream_conn = stream_conn
        return stream_conn

    def close_stream_conn(self):
        stream_conn = getattr(self, "_stream_conn", None)
        if stream_conn is not None:
            with suppress(Exception):
                stream_conn.close()
            self._stream_conn = None

    def document(self, job):
        if _is_lease_lost(self.heartbeat, job):
            raise LostLease()
        doc = self.conn.execute(
            "select * from public.documents where id=%s and user_id=%s", (job["document_id"], job["user_id"])
        ).fetchone()
        if (
            not doc
            or doc["status"] in ("deleting", "deleted")
            or doc["index_version"] != job["payload"]["index_version"]
        ):
            raise Cancelled()
        return doc

    def ingest(self, job):
        doc = self.document(job)
        with self.conn.transaction():
            guard(self.conn, job)
            self.conn.execute(
                "update public.documents set status='processing',error=null where id=%s and status in ('queued','processing')",
                (doc["id"],),
            )
        with self._open_document_stream(doc) as response:
            response.raise_for_status()
            data = bytearray()
            for block in response.iter_bytes(65536):
                data.extend(block)
                if len(data) > 20 * 1024 * 1024:
                    raise InvalidDocument("File vượt quá 20 MB.")
        if len(data) != doc["size_bytes"]:
            raise InvalidDocument("Dung lượng file không khớp với thông tin đã đăng ký.")
        question_image = is_question_image(doc)
        if question_image:
            local = getattr(self.models, "local", getattr(self.models, "primary", self.models))
            if self.settings.ai_provider in ("ollama", "deploy"):
                if not getattr(self.settings, "question_vision_ocr_available", False):
                    local.unload(self.settings.chat_model)
                local.unload(self.settings.embed_model)
            sections = extract_question_image(bytes(data), self.settings, lambda: self.document(job))
        else:
            sections = extract(bytes(data), doc["file_type"])
        chunks = chunk_sections(sections, self.models.tokenizer, str(doc["id"]), doc["index_version"])
        if not chunks:
            raise InvalidDocument("Không tìm thấy đoạn văn bản có thể sử dụng.")
        if not question_image:
            # Remove the old namespace before recording a new one, including failed attempts.
            self.vectors.delete(job["user_id"], doc["id"], doc["vector_collection"])
        with self.conn.transaction():
            guard(self.conn, job)
            self.conn.execute("select id from public.documents where id=%s for update", (doc["id"],))
            self.document(job)
            self.conn.execute(
                "update public.documents set vector_collection=%s,embedding_profile=%s where id=%s and user_id=%s",
                (self.vectors.collection, self.settings.embedding_profile, doc["id"], job["user_id"]),
            )
        if not question_image:
            # Rebuild deterministically; cleans up vectors from a previous failed version.
            self.vectors.delete(job["user_id"], doc["id"])
            for start in range(0, len(chunks), 8):
                self.document(job)
                batch = chunks[start : start + 8]
                embeddings = self.models.embed([chunk["content"] for chunk in batch])
                self.document(job)
                self.vectors.upsert(job["user_id"], doc["id"], doc["index_version"], batch, embeddings)
        prepared_figures = []
        if doc["file_type"] == "pdf" and not question_image:
            try:
                self.document(job)
                prepared_figures = self._prepare_pdf_figures(doc, bytes(data), chunks)
            except Cancelled:
                raise
            except Exception as exc:
                LOG.warning("pdf_figure_extract_failed doc_id=%s error_type=%s", doc["id"], type(exc).__name__)
                prepared_figures = []
        old_figure_objects = []
        try:
            with self.conn.transaction():
                guard(self.conn, job)
                self.conn.execute("select id from public.documents where id=%s for update", (doc["id"],))
                self.document(job)
                old_figure_objects = self.conn.execute(
                    "select storage_path,storage_provider from public.document_figures where document_id=%s",
                    (doc["id"],),
                ).fetchall()
                self.conn.execute("delete from public.document_figures where document_id=%s", (doc["id"],))
                self.conn.execute("delete from public.document_chunks where document_id=%s", (doc["id"],))
                for chunk in chunks:
                    self.conn.execute(
                        """insert into public.document_chunks(id,document_id,user_id,index_version,ordinal,content,page,section,paragraph)
                        values(%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                        (
                            chunk["id"],
                            doc["id"],
                            job["user_id"],
                            doc["index_version"],
                            chunk["ordinal"],
                            chunk["content"],
                            chunk["page"],
                            chunk["section"],
                            chunk["paragraph"],
                        ),
                    )
                for fig in prepared_figures:
                    self.conn.execute(
                        """insert into public.document_figures(
                            id,document_id,user_id,index_version,page,ordinal,kind,figure_label,
                            caption,storage_path,storage_provider,mime_type,width,height,embedding
                        ) values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                        (
                            fig["id"],
                            fig["document_id"],
                            fig["user_id"],
                            fig["index_version"],
                            fig["page"],
                            fig["ordinal"],
                            fig["kind"],
                            fig["figure_label"],
                            fig["caption"],
                            fig["storage_path"],
                            fig["storage_provider"],
                            fig["mime_type"],
                            fig["width"],
                            fig["height"],
                            fig["embedding"],
                        ),
                    )
                self.conn.execute("update public.documents set status='ready',error=null where id=%s", (doc["id"],))
                finish(self.conn, job)
        except Cancelled:
            if prepared_figures:
                self._delete_figure_objects(prepared_figures)
            if not question_image:
                self.vectors.delete(job["user_id"], doc["id"])
            raise
        if old_figure_objects:
            self._delete_figure_objects(old_figure_objects)

    def delete(self, job):
        doc = self.conn.execute(
            "select * from public.documents where id=%s and user_id=%s", (job["document_id"], job["user_id"])
        ).fetchone()
        if not doc:
            finish(self.conn, job)
            return
        self.vectors.delete(job["user_id"], doc["id"], doc["vector_collection"])
        self._delete_document_object(doc)
        figure_rows = self.conn.execute(
            "select storage_path,storage_provider from public.document_figures where document_id=%s",
            (doc["id"],),
        ).fetchall()
        if figure_rows:
            self._delete_figure_objects(figure_rows)
        with self.conn.transaction():
            guard(self.conn, job)
            self.conn.execute("select id from public.documents where id=%s for update", (doc["id"],))
            self.conn.execute("delete from public.document_figures where document_id=%s", (doc["id"],))
            self.conn.execute("delete from public.document_chunks where document_id=%s", (doc["id"],))
            self.conn.execute("update public.documents set status='deleted',error=null where id=%s", (doc["id"],))
            finish(self.conn, job)

    def sweep_deleted_uploads(self):
        # A signed upload URL can outlive deletion and recreate an object.
        # Re-sweep tombstones until the last possible upload token has expired,
        # then do one final durable cleanup even after a long worker outage.
        rows = self.conn.execute(
            "select id,storage_path,storage_provider,upload_cleanup_after from public.documents where status='deleted' and not upload_cleanup_done limit 100"
        ).fetchall()
        for row in rows:
            self._delete_document_object(row)
            self.conn.execute(
                "update public.documents set upload_cleanup_done=true where id=%s and status='deleted' and upload_cleanup_after<now()",
                (row["id"],),
            )
        try:
            with self.conn.transaction():
                pending = self.conn.execute(
                    "select id,storage_path,storage_provider from app_private.pending_storage_deletions order by created_at asc limit 100"
                ).fetchall()
        except Exception as exc:
            if type(exc).__name__ == "UndefinedTable":
                return
            raise
        for row in pending:
            try:
                self._delete_document_object(row)
            except Exception as exc:
                LOG.warning("pending_storage_delete_failed error_type=%s", type(exc).__name__)
                continue
            self.conn.execute(
                "delete from app_private.pending_storage_deletions where id=%s",
                (row["id"],),
            )

    def _check_job_row(self, job, row):
        if job.get("kind") == "chat" and (not row or row.get("error") == "USER_STOPPED"):
            raise ChatStopped()
        if not row or row["lease_token"] != job["lease_token"] or row["status"] != "running":
            raise LostLease()

    def chat_documents_on(self, conn, job, lock=False):
        ids = job["payload"]["document_ids"]
        if not ids and job["payload"].get("mode") in ("search", "research", "library"):
            if _is_lease_lost(self.heartbeat, job):
                raise LostLease()
            return
        selected = job.get("selected_ids", ids)
        if (not 1 <= len(selected) <= 5 or len(set(selected)) != len(selected)
                or not set(selected).issubset(ids) or len(set(ids)) != len(ids)):
            raise Cancelled()
        owners = job["payload"].get("owners") or {str(doc_id): str(job["user_id"]) for doc_id in ids}
        query = (
            "select id,user_id,name,file_type,status,index_version,embedding_profile,vector_collection from public.documents d "
            "where (user_id=%s or exists(select 1 from public.knowledge_documents k where k.document_id=d.id)) "
            "and id=any(%s::uuid[]) order by id" + (" for share" if lock else "")
        )
        rows = conn.execute(
            query,
            (job["user_id"], ids),
        ).fetchall()
        if len(rows) != len(ids) or any(
            row["status"] != "ready" or row["index_version"] != job["payload"]["versions"][str(row["id"])]
            or str(row["user_id"]) != owners.get(str(row["id"]))
            for row in rows
        ):
            raise Cancelled()
        if any(
            row["embedding_profile"] != self.settings.embedding_profile
            or row["vector_collection"] != self.vectors.collection for row in rows
        ):
            raise IndexMismatch()
        if _is_lease_lost(self.heartbeat, job):
            raise LostLease()

        return [str(row["id"]) for row in rows
                if str(row["user_id"]) == str(job["user_id"]) and is_question_image(row)]

    def chat_documents(self, job, lock=False):
        return self.chat_documents_on(getattr(self, "conn", None), job, lock=lock)

    def _save_partial_on(self, conn, job, content):
        if _is_lease_lost(self.heartbeat, job):
            raise LostLease()
        preserve_thinking = not content and getattr(self, "_preserve_reset_thinking", False)
        reset_thinking = not content and not preserve_thinking
        if (
            isinstance(conn, psycopg.Connection)
            and not job["payload"]["document_ids"]
            and job["payload"].get("mode") in ("search", "research", "library")
        ):
            row = conn.execute(
                """with active_job as (
                       select lease_token, status, error
                       from public.jobs
                       where id = %s
                       for update
                   ),
                   updated as (
                       update public.messages m
                       set content = %s,
                           status = 'generating',
                           thinking_started_at = case when %s then clock_timestamp() else coalesce(m.thinking_started_at, m.created_at, clock_timestamp()) end,
                           thinking_ms = case when %s then null
                               else coalesce(m.thinking_ms, greatest(0, round(extract(epoch from (clock_timestamp() - coalesce(m.thinking_started_at, m.created_at, clock_timestamp()))) * 1000))::integer) end,
                           thinking_content = case when %s then null else m.thinking_content end
                       from active_job j
                       where m.id = %s
                         and m.user_id = %s
                         and j.lease_token = %s
                         and j.status = 'running'
                         and coalesce(j.error, '') <> 'USER_STOPPED'
                       returning m.id
                   )
                   select lease_token, status, error from active_job""",
                (
                    job["id"],
                    content,
                    reset_thinking,
                    not content,
                    reset_thinking,
                    job["message_id"],
                    job["user_id"],
                    job["lease_token"],
                ),
            ).fetchone()
            self._check_job_row(job, row)
            return
        with conn.transaction():
            guard(conn, job)
            self.chat_documents_on(conn, job, lock=True)
            conn.execute(
                """update public.messages set content=%s,status='generating',
                   thinking_started_at=case when %s then clock_timestamp() else coalesce(thinking_started_at, created_at, clock_timestamp()) end,
                   thinking_ms=case when %s then null
                     else coalesce(thinking_ms, greatest(0, round(extract(epoch from (clock_timestamp() - coalesce(thinking_started_at, created_at, clock_timestamp()))) * 1000))::integer) end,
                   thinking_content=case when %s then null else thinking_content end
                   where id=%s and user_id=%s""",
                (content, reset_thinking, not content, reset_thinking, job["message_id"], job["user_id"]),
            )

    def save_partial(self, job, content):
        self._save_partial_on(self.conn, job, content)

    def _save_thinking_on(self, conn, job, elapsed, content=None):
        if _is_lease_lost(self.heartbeat, job):
            raise LostLease()
        clipped = content[:64000] if content else None
        elapsed_val = None if elapsed is None else max(0, int(elapsed))
        if (
            isinstance(conn, psycopg.Connection)
            and not job["payload"]["document_ids"]
            and job["payload"].get("mode") in ("search", "research", "library")
        ):
            row = conn.execute(
                """with active_job as (
                       select lease_token, status, error
                       from public.jobs
                       where id = %s
                       for update
                   ),
                   updated as (
                       update public.messages m
                       set thinking_started_at = coalesce(m.thinking_started_at, clock_timestamp()),
                           thinking_ms = case when %s::integer is null then null else %s::integer end,
                           thinking_content = coalesce(%s, m.thinking_content)
                       from active_job j
                       where m.id = %s
                         and m.user_id = %s
                         and m.role = 'assistant'
                         and m.status = 'generating'
                         and (%s::integer is null or m.thinking_started_at is not null)
                         and j.lease_token = %s
                         and j.status = 'running'
                         and coalesce(j.error, '') <> 'USER_STOPPED'
                       returning m.id
                   )
                   select lease_token, status, error from active_job""",
                (
                    job["id"],
                    elapsed_val,
                    elapsed_val,
                    clipped,
                    job["message_id"],
                    job["user_id"],
                    elapsed_val,
                    job["lease_token"],
                ),
            ).fetchone()
            self._check_job_row(job, row)
            return
        with conn.transaction():
            guard(conn, job)
            self.chat_documents_on(conn, job, lock=True)
            if elapsed_val is None:
                conn.execute(
                    """update public.messages
                       set thinking_started_at=coalesce(thinking_started_at, clock_timestamp()),
                           thinking_ms=null,
                           thinking_content=coalesce(%s, thinking_content)
                       where id=%s and user_id=%s and role='assistant' and status='generating'""",
                    (clipped, job["message_id"], job["user_id"]),
                )
            else:
                conn.execute(
                    """update public.messages
                       set thinking_ms=%s,
                           thinking_content=coalesce(%s, thinking_content)
                       where id=%s and user_id=%s and role='assistant' and status='generating'
                         and thinking_started_at is not null""",
                    (elapsed_val, clipped, job["message_id"], job["user_id"]),
                )

    def save_thinking(self, job, elapsed, content=None):
        self._save_thinking_on(self.conn, job, elapsed, content)

    def follow_up_images(self, job, user_message_id):
        rows = self.conn.execute(
            """select d.id,d.index_version from public.jobs j
            join public.messages a on a.id=j.message_id and a.user_id=j.user_id
            join public.documents d on d.user_id=j.user_id
              and (j.payload->'document_ids') ? d.id::text
            where j.user_id=%s and j.kind='chat' and a.conversation_id=%s
              and j.payload->>'user_message_id'=%s
              and d.status='ready' and d.file_type in ('pdf','png','jpg','jpeg','webp') and d.name like 'Ảnh câu hỏi - %%'
              and j.payload->'versions'->>d.id::text=d.index_version::text
            order by d.id for share of d""",
            (job["user_id"], job["payload"]["conversation_id"], str(user_message_id)),
        ).fetchall()
        return {str(row["id"]): row["index_version"] for row in rows}

    def follow_up_direct_images(self, job, thread_history):
        if not thread_history:
            return []
        msg_ids = [str(msg["id"]) for msg in reversed(thread_history) if msg.get("role") == "user" and msg.get("id")]
        if not msg_ids:
            return []
        try:
            cursor = self.conn.execute(
                """select img.image_mime, img.image_data
                from public.chat_message_images img
                join public.messages m on m.id = img.message_id
                where img.message_id = any(%s::uuid[])
                  and m.conversation_id = %s
                  and img.user_id = %s
                  and m.user_id = %s
                order by m.sequence desc
                limit 1""",
                (msg_ids, job["payload"]["conversation_id"], job["user_id"], job["user_id"]),
            )
            row = cursor.fetchone() if cursor is not None and hasattr(cursor, "fetchone") else None
        except Exception:
            return []
        if not row or not row.get("image_data"):
            return []
        raw_bytes = bytes(row["image_data"])
        mime = row.get("image_mime") or "image/jpeg"
        return [(base64.b64encode(raw_bytes).decode("ascii"), mime)]

    def question_vision(self, job, image_versions):
        if not self._flag_enabled("ops.question_image_ocr", job.get("user_id")):
            return []
        rows = self.conn.execute(
            """select id,index_version,storage_path,storage_provider from public.documents where id=any(%s::uuid[]) and user_id=%s
               and status='ready' and file_type in ('pdf','png','jpg','jpeg','webp') and name like 'Ảnh câu hỏi - %%' order by id""",
            (list(image_versions), job["user_id"]),
        ).fetchall()
        images = []
        for doc in rows[:1]:
            if image_versions.get(str(doc["id"])) != doc["index_version"]:
                continue
            guard(self.conn, job)
            try:
                data = bytearray()
                with self._open_document_stream(doc) as response:
                    response.raise_for_status()
                    for block in response.iter_bytes(65536):
                        data.extend(block)
                        if len(data) > 3 * 1024 * 1024:
                            raise InvalidDocument("Ảnh câu hỏi quá lớn.")
                images.append(ollama_question_image(bytes(data)))
            except (httpx.HTTPError, InvalidDocument):
                LOG.info("question_vision_used_ocr_fallback job_id=%s", job["id"])
        guard(self.conn, job)
        return images

    def carry_over_chunks(
        self,
        job,
        thread_history,
        non_image_doc_ids,
        non_image_owners,
        non_image_versions,
        using_shared_catalog,
        effective_subject=None,
    ):
        if not thread_history or not non_image_doc_ids:
            return []
        assistant_ids = [
            str(msg["id"])
            for msg in reversed(thread_history)
            if msg.get("role") == "assistant" and msg.get("id")
        ][:2]
        if not assistant_ids:
            return []
        cursor = self.conn.execute(
            """select c.id,c.document_id,c.user_id,c.index_version,c.ordinal,c.content,
                    c.page+d.page_offset as page,c.section,c.paragraph,d.name as document_name,d.subject
            from public.message_sources ms
            join public.document_chunks c on c.id=ms.chunk_id and c.document_id=ms.document_id
            join app_private.document_index d on d.id=c.document_id
            where ms.message_id=any(%s::uuid[])
              and ms.user_id=%s
              and c.document_id=any(%s::uuid[])
              and d.status='ready'
              and c.user_id=d.user_id
              and c.index_version=d.index_version
              and d.name not like 'Ảnh câu hỏi - %%'
              and ((not %s and d.user_id=%s) or exists(select 1 from public.knowledge_documents k where k.document_id=d.id))
            order by array_position(%s::uuid[], ms.message_id), ms.label
            limit 4""",
            (
                assistant_ids,
                job["user_id"],
                non_image_doc_ids,
                using_shared_catalog,
                job["user_id"],
                assistant_ids,
            ),
        )
        rows = cursor.fetchall() if cursor is not None and hasattr(cursor, "fetchall") else []
        carried = []
        seen = set()
        for row in rows:
            doc_id = str(row.get("document_id") or "")
            chunk_id = str(row.get("id") or "")
            if (
                not doc_id
                or not chunk_id
                or (doc_id, chunk_id) in seen
                or doc_id not in non_image_owners
                or str(row.get("user_id") or "") != str(non_image_owners[doc_id])
                or row.get("index_version") != non_image_versions.get(doc_id)
                or (effective_subject and row.get("subject") and row.get("subject") != effective_subject)
            ):
                continue
            seen.add((doc_id, chunk_id))
            carried.append(dict(row))
            if len(carried) == 2:
                break
        return carried

    def chat(self, job):
        payload = job["payload"]
        mode = payload.get("mode", "documents")
        subject = payload.get("subject")
        question = payload["question"]
        structured_study = is_structured_study_request(question)
        explicit_subject = detect_explicit_subject(question)
        effective_subject = subject or explicit_subject
        guard(self.conn, job)
        image_documents = self.chat_documents(job)
        image_doc_set = set(image_documents or ())
        document_ids = payload["document_ids"]
        versions = payload["versions"]
        owners = payload.get("owners") or {str(doc_id): str(job["user_id"]) for doc_id in document_ids}
        raw_history = self.conn.execute(
            """select role,content,id,status from public.messages
            where conversation_id=%s and user_id=%s
            and status in ('completed','stopped','interrupted') and sequence <
            (select sequence from public.messages where id=%s and conversation_id=%s and user_id=%s)
            order by sequence desc limit 24""",
            (
                payload["conversation_id"],
                job["user_id"],
                payload["user_message_id"],
                payload["conversation_id"],
                job["user_id"],
            ),
        ).fetchall()[::-1]
        instant_reply = None
        if not image_documents and not document_ids:
            if is_prompt_injection_block(question):
                instant_reply = PROMPT_INJECTION_MESSAGE
            elif is_out_of_academic_scope(question, raw_history):
                instant_reply = OUT_OF_SCOPE_MESSAGE
            else:
                instant_reply = match_greeting_or_meta_reply(question, raw_history)
        if instant_reply is not None:
            with self.conn.transaction():
                guard(self.conn, job)
                self.chat_documents(job, lock=True)
                self.conn.execute(
                    "update public.messages set content=%s,status='completed',generation_provider=%s where id=%s",
                    (instant_reply, self.settings.ai_provider, job["message_id"]),
                )
                finish(self.conn, job)
            return
        using_shared_catalog = not document_ids and mode in ("library", "search", "research")
        if using_shared_catalog:
            catalog = self.conn.execute(
                """select d.id,d.user_id,d.index_version from public.knowledge_documents k
                join public.documents d on d.id=k.document_id where d.status='ready'
                and d.embedding_profile=%s and d.vector_collection=%s
                and (%s::text is null or d.subject=%s)""",
                (self.settings.embedding_profile, self.vectors.collection, effective_subject, effective_subject),
            ).fetchall()
            document_ids = [str(row["id"]) for row in catalog]
            versions = {str(row["id"]): row["index_version"] for row in catalog}
            owners = {str(row["id"]): str(row["user_id"]) for row in catalog}
        non_image_doc_ids = [doc_id for doc_id in document_ids if str(doc_id) not in image_doc_set]
        non_image_owners = {str(doc_id): owners[str(doc_id)] for doc_id in non_image_doc_ids if str(doc_id) in owners}
        non_image_versions = {str(doc_id): versions[str(doc_id)] for doc_id in non_image_doc_ids if str(doc_id) in versions}
        history = follow_up_history(question, raw_history)
        anchor = history[0] if history and history[0]["role"] == "user" else None
        prior_images = self.follow_up_images(job, anchor["id"]) if (anchor and not image_documents) else {}
        prior_direct_images = (
            self.follow_up_direct_images(job, history)
            if (history and not image_documents and not prior_images and not structured_study)
            else []
        )
        query = follow_up_query(question, history, self.models.count)
        extracted_topic = structured_study_topic(question) if structured_study else ""
        search_query = (
            clean_retrieval_query(extracted_topic)
            if extracted_topic
            else (clean_retrieval_query(query) or query)
        )
        live_thinking = (
            getattr(self.models, "supports_thinking_progress", False)
            and getattr(self.models, "supports_thinking_stream", False)
            and should_stream_thinking(question, has_image=bool(image_documents))
        )
        trace_steps: list[str] = []

        def format_thinking_payload(reasoning_body: str = "") -> str | None:
            body = (reasoning_body or "").strip()
            if trace_steps and body:
                return ("[trace]\n" + "\n".join(trace_steps) + "\n\n---\n\n" + body)[:32000]
            if trace_steps:
                return ("[trace]\n" + "\n".join(trace_steps))[:32000]
            return body[:32000] if body else None

        def emit_trace(step_line: str) -> None:
            if not live_thinking or not step_line:
                return
            trace_steps.append(step_line)
            if _is_lease_lost(self.heartbeat, job):
                guard(self.conn, job)
                raise LostLease()
            self.save_thinking(job, None, format_thinking_payload())

        candidates = []
        vector_scores = {}
        carried_chunks = []
        query_vector = None
        if non_image_doc_ids:
            emit_trace(
                f"Đang tra cứu kho học liệu ({SUBJECTS[effective_subject]})…"
                if effective_subject in SUBJECTS
                else "Đang tra cứu kho học liệu…"
            )
            vector = self.models.embed([search_query], query=True)[0]
            query_vector = vector
            hits = self.vectors.search(job["user_id"], non_image_doc_ids, non_image_versions, vector, non_image_owners)
            for hit in hits:
                point = hit.payload or {}
                # Verify vector payload against the canonical owner, document and version in Postgres.
                if (
                    point.get("document_id") not in non_image_owners
                    or point.get("user_id") != non_image_owners[point["document_id"]]
                ):
                    continue
                row = self.conn.execute(
                    """select c.id,c.document_id,c.user_id,c.index_version,c.ordinal,c.content,
                    c.page+d.page_offset as page,c.section,c.paragraph,d.name as document_name,d.subject from public.document_chunks c
                    join app_private.document_index d on d.id=c.document_id where c.id=%s and c.user_id=%s
                    and c.document_id=%s and d.user_id=%s and d.status='ready'
                    and c.index_version=d.index_version and c.index_version=%s
                    and (%s::text is null or d.subject=%s)
                    and ((not %s and d.user_id=%s) or exists(select 1 from public.knowledge_documents k where k.document_id=d.id))""",
                    (
                        point.get("chunk_id"),
                        point.get("user_id"),
                        point.get("document_id"),
                        point.get("user_id"),
                        non_image_versions.get(point.get("document_id")),
                        effective_subject, effective_subject,
                        using_shared_catalog,
                        job["user_id"],
                    ),
                ).fetchone()
                if row:
                    hit_score = getattr(hit, "score", None)
                    key = (str(row.get("document_id") or ""), str(row.get("id") or ""))
                    vector_scores[key] = float(hit_score) if isinstance(hit_score, (int, float)) else 0.65
                    candidates.append(row)
            lexical_hits = lexical_search_chunks(
                self.conn,
                job["user_id"],
                non_image_doc_ids,
                effective_subject,
                using_shared_catalog,
                non_image_owners,
                non_image_versions,
                search_query,
                limit=12,
            )
            candidates.extend(lexical_hits)
            guard(self.conn, job)
            self.chat_documents(job)
            if candidates:
                candidates = expand_stub_chunks(
                    self.conn, candidates, using_shared_catalog, job["user_id"], non_image_owners, non_image_versions
                )
                candidates = rerank_curriculum_candidates(
                    search_query,
                    candidates,
                    subject=effective_subject,
                    min_score=getattr(self.settings, "min_score", 0.35),
                    vector_scores=vector_scores,
                )
                if candidates:
                    candidates = self.models.rerank(search_query, candidates[:12])
                    candidates = rerank_curriculum_candidates(
                        search_query,
                        candidates,
                        subject=effective_subject,
                        min_score=getattr(self.settings, "min_score", 0.35),
                        vector_scores=vector_scores,
                    )
            question_subject = detect_explicit_subject(question)
            should_carry_over = (
                bool(history)
                and (
                    query != question
                    or bool(STUDENT_WORK_CHECK.search(question))
                    or not extract_topic_phrase(question)
                )
                and question_subject in (None, effective_subject)
            )
            if should_carry_over:
                carried_chunks = self.carry_over_chunks(
                    job,
                    history,
                    non_image_doc_ids,
                    non_image_owners,
                    non_image_versions,
                    using_shared_catalog,
                    effective_subject=effective_subject,
                )
                if carried_chunks:
                    seen_keys = {(str(item.get("document_id") or ""), str(item.get("id") or "")) for item in candidates}
                    extras = [
                        item for item in carried_chunks
                        if (str(item.get("document_id") or ""), str(item.get("id") or "")) not in seen_keys
                    ]
                    candidates = [*candidates[:3], *extras[:2], *candidates[3:]]
        image_versions = (
            {doc_id: payload["versions"][doc_id] for doc_id in image_documents}
            if image_documents
            else prior_images
        )
        if image_versions:
            image_chunks = self.conn.execute(
                """select c.*, d.name as document_name from public.documents d
                cross join lateral (
                    select * from public.document_chunks
                    where document_id=d.id and user_id=d.user_id and index_version=d.index_version
                    order by ordinal limit 2
                ) c
                where d.id=any(%s::uuid[]) and d.user_id=%s and d.status='ready'
                order by d.id,c.ordinal limit 5""",
                (list(image_versions), job["user_id"]),
            ).fetchall()
            image_chunks = [
                {**row, "question_image": True} for row in image_chunks
                if row["index_version"] == image_versions.get(str(row["document_id"]))
            ]
            image_ids = {row["id"] for row in image_chunks}
            candidates = image_chunks + [item for item in candidates if item["id"] not in image_ids]
        web_search_enabled = self._flag_enabled("ops.chat_web_search", job.get("user_id"))
        external_search = web_search_enabled and mode in ("search", "research")
        notices = (
            ["Tìm kiếm web đang tạm ngưng bảo trì; hệ thống chỉ dùng kho tài liệu đã kiểm chứng."]
            if mode in ("search", "research") and not web_search_enabled
            else []
        )
        illustrations = []
        did_web_search = False
        topic_question = contextualize_search_question(question, history)
        has_topic = bool(extract_topic_phrase(topic_question))
        explicit_illustration = bool(ILLUSTRATION_REQUEST.search(question))
        want_illustrations = (
            web_search_enabled
            and not structured_study
            and has_topic
            and (
                explicit_illustration
                if history
                else (explicit_illustration or concept_request(question))
            )
        )
        can_expand_web = (
            web_search_enabled
            and not structured_study
            and mode in ("documents", "library")
            and has_topic
            and not image_versions
            and not prior_direct_images
            and not strict_document_query(question)
            and not is_meta_document_query(topic_question)
        )
        if external_search and has_topic:
            did_web_search = True
            emit_trace("Đang tìm kiếm nguồn học thuật bổ trợ…")
            terms = f"{topic_question} {SUBJECTS[effective_subject]}" if effective_subject in SUBJECTS else topic_question
            results, notices = search_web(
                terms,
                mode,
                self.settings.searxng_url,
                image_question=topic_question if (mode == "search" and want_illustrations) else "",
            )
            illustrations = [source for source in results if source["kind"] == "image"]
            web = [source for source in results if source["kind"] != "image"]
            if web:
                emit_trace(f"Đã thu thập {len(web)} nguồn tham khảo học thuật.")
            candidates = merge_curriculum_and_web(candidates, web, mode)
        elif can_expand_web:
            explicit_web = explicit_web_request(question)
            carried_for_work_check = bool(carried_chunks and STUDENT_WORK_CHECK.search(question))
            curriculum_sufficient = carried_for_work_check or curriculum_covers_query(
                topic_question, candidates, vector_scores=vector_scores
            )
            if curriculum_sufficient and candidates:
                emit_trace(f"Đã đối chiếu {len(candidates)} đoạn từ kho học liệu.")
            need_web_text = explicit_web or (
                not curriculum_sufficient
                and bool(extract_search_terms(search_query))
            )
            if need_web_text:
                did_web_search = True
                emit_trace(
                    "Đang tra cứu thêm nguồn học thuật theo yêu cầu…"
                    if explicit_web
                    else "Kho học liệu chưa có đoạn khớp trực tiếp · Đang mở rộng tìm kiếm nguồn học thuật…"
                )
                terms = (
                    f"{topic_question} {SUBJECTS[effective_subject]}"
                    if effective_subject in SUBJECTS
                    else topic_question
                )
                results, web_notices = search_web(
                    terms,
                    "search",
                    self.settings.searxng_url,
                    image_question=topic_question if (want_illustrations or (explicit_web and not history)) else "",
                )
                illustrations = [source for source in results if source["kind"] == "image"]
                web = [source for source in results if source["kind"] != "image"]
                if web:
                    emit_trace(f"Đã thu thập {len(web)} nguồn tham khảo bổ trợ.")
                    candidates = merge_curriculum_and_web(candidates, web, "search")
                if explicit_web:
                    notices = web_notices
            elif want_illustrations:
                illustrations = search_illustrations(
                    topic_question,
                    self.settings.searxng_url,
                    subject_label=SUBJECTS.get(effective_subject, ""),
                )
        guard(self.conn, job)
        self.chat_documents(job)
        reason = should_reason(question, mode, has_image=bool(image_versions or prior_direct_images), has_sources=bool(candidates))
        use_deploy_budget = self.settings.ai_provider == "deploy" and mode in ("documents", "library")
        prompt, selected = build_prompt(
            question,
            history,
            candidates,
            self.models.count,
            mode,
            subject=effective_subject,
            reasoning=(reason or external_search) and not image_versions and not prior_direct_images,
            conversation_history=raw_history,
            new_question_image=bool(image_documents),
            has_prior_direct_image=bool(prior_direct_images),
            input_budget_override=DEPLOY_CHAT_INPUT_TOKENS if use_deploy_budget else None,
            history_budget_override=DEPLOY_HISTORY_INPUT_TOKENS if use_deploy_budget else None,
        )
        answer, used = NO_EVIDENCE, []
        if external_search and not selected:
            answer = "Mình chưa tìm thấy nguồn phù hợp. Hãy thử từ khóa cụ thể hơn."
        allow_uncited = allows_general_knowledge(mode)
        generated = bool(selected) or allow_uncited
        if image_versions and not any(item.get("question_image") for item in selected):
            answer = "Mình chưa nhận được nội dung đọc được từ ảnh đính kèm. Hãy dán lại ảnh rõ hơn."
            generated = False
        if generated:
            answer = ""
            thinking_text = ""
            flusher = _StreamProgressFlusher(self, job)

            def reset_answer():
                nonlocal answer, thinking_text
                flusher.drain()
                answer = ""
                self._preserve_reset_thinking = bool(thinking_text or trace_steps)
                try:
                    self.save_partial(job, answer)
                finally:
                    self._preserve_reset_thinking = False
                flusher.start()

            options = {"research": True} if mode == "research" else {}
            if structured_study and getattr(self.models, "supports_structured_study", False):
                options["structured"] = True
                options["structured_difficulty"] = structured_study_difficulty(question)
            if (reason or live_thinking) and getattr(self.models, "supports_thinking_progress", False):
                def on_thinking(elapsed):
                    flusher.push_thinking(elapsed, format_thinking_payload(thinking_text), force=True)

                options["on_thinking"] = on_thinking
                if getattr(self.models, "supports_thinking_stream", False):
                    def on_thinking_token(piece):
                        nonlocal thinking_text
                        if not piece:
                            return
                        was_empty = not thinking_text
                        if len(thinking_text) < 64000:
                            thinking_text = (thinking_text + piece)[:64000]
                        flusher.push_thinking(None, format_thinking_payload(thinking_text), force=was_empty)

                    options["on_thinking_token"] = on_thinking_token
            if image_versions and getattr(self.models, "supports_question_vision", False):
                images = self.question_vision(job, image_versions)
                if images:
                    options["question_images"] = images
            elif prior_direct_images and getattr(self.models, "supports_question_vision", False):
                options["question_images"] = prior_direct_images
            try:
                for attempt in range(2 if external_search else 1):
                    truncated = False
                    if attempt:
                        reset_answer()
                        prompt[-1]["content"] += (
                            "\n\nViết lại câu trả lời. Gắn trích dẫn đúng nhãn từ danh sách nguồn ngay sau "
                            "nhận định được hỗ trợ. Dùng nguồn có liên quan và bỏ các nhận định thiếu cơ sở."
                        )
                    flusher.start()
                    try:
                        with closing(self.models.generate(prompt, on_reset=reset_answer, **options)) as tokens:
                            for token in tokens:
                                flusher.raise_if_failed()
                                answer += token
                                if token and not image_documents:
                                    flusher.push_partial(answer)
                                else:
                                    flusher.touch_guard()
                    except OutputLimit:
                        truncated = True
                        LOG.info("chat_output_limit job_id=%s", job["id"])
                    finally:
                        flusher.drain()
                    if (
                        image_documents
                        and not concept_request(question, history)
                        and not (history and STUDENT_WORK_CHECK.search(question))
                    ):
                        answer = first_image_hint(answer)
                    is_work_check = bool(STUDENT_WORK_CHECK.search(question))
                    is_bare_guess = is_bare_answer_guess(question, history)
                    allow_analogous = is_analogous_example_request(question)
                    original_problem_context = (
                        f"{anchor['content']}\n{question}"
                        if (anchor and anchor.get("content") and anchor.get("content") != question)
                        else question
                    )
                    is_concept_turn = (not prior_direct_images and not image_documents and concept_request(question, history))
                    if (
                        answer.strip()
                        and not structured_study
                        and not is_concept_turn
                        and not image_transcription(question)
                        and mode != "research"
                        and not is_scope_refusal(answer)
                    ):
                        turn_help_level = resolve_help_level(question, history, is_work_check)
                        leak = detect_answer_leakage(
                            answer,
                            is_work_check=is_work_check,
                            is_bare_guess=is_bare_guess,
                            help_level=turn_help_level,
                            allow_analogous=allow_analogous,
                            original_question=original_problem_context,
                        )
                        if leak["leaked"]:
                            LOG.info("socratic_guard_triggered job_id=%s level=%s reasons=%s", job["id"], turn_help_level, ",".join(leak["reasons"]))
                            answer = rewrite_to_socratic_guidance(
                                original_problem_context,
                                answer,
                                self.models,
                                help_level=turn_help_level,
                                reasons=leak["reasons"],
                                is_work_check=is_work_check,
                                is_bare_guess=is_bare_guess,
                                allow_analogous=allow_analogous,
                                original_question=original_problem_context,
                                check_active=lambda: guard(self.conn, job),
                            )
                    answer = close_visual_block(answer, question)
                    answer = normalize_citation_marks(answer)
                    has_text_sources = any(not item.get("question_image") for item in selected)
                    if answer.strip() and has_text_sources and not structured_study and not re.search(r"\[S\d+\]", answer):
                        last_review_check = time.monotonic()

                        def check_review_active():
                            nonlocal last_review_check
                            now = time.monotonic()
                            if _is_lease_lost(self.heartbeat, job) or now - last_review_check >= 1:
                                guard(self.conn, job)
                                last_review_check = now

                        answer = review_missing_citations(
                            question,
                            answer,
                            selected,
                            self.models,
                            check_review_active,
                        )
                    answer, used = validate_citations(answer, selected, allow_uncited=allow_uncited)
                    if (
                        not used
                        and can_expand_web
                        and not did_web_search
                        and not is_scope_refusal(answer)
                        and bool(extract_search_terms(search_query))
                    ):
                        did_web_search = True
                        terms = (
                            f"{topic_question} {SUBJECTS[effective_subject]}"
                            if effective_subject in SUBJECTS
                            else topic_question
                        )
                        results, _ = search_web(
                            terms,
                            "search",
                            self.settings.searxng_url,
                            image_question=topic_question if (want_illustrations and not illustrations) else "",
                        )
                        web = [source for source in results if source["kind"] != "image"]
                        if not illustrations:
                            illustrations = [source for source in results if source["kind"] == "image"]
                        if web:
                            candidates = merge_curriculum_and_web(candidates, web, "search")
                            prompt, selected = build_prompt(
                                question,
                                history,
                                candidates,
                                self.models.count,
                                mode,
                                subject=effective_subject,
                                reasoning=reason and not image_versions,
                                conversation_history=raw_history,
                                new_question_image=bool(image_documents),
                            )
                            reset_answer()
                            try:
                                with closing(self.models.generate(prompt, on_reset=reset_answer, **options)) as tokens:
                                    for token in tokens:
                                        flusher.raise_if_failed()
                                        answer += token
                                        if token and not image_documents:
                                            flusher.push_partial(answer)
                                        else:
                                            flusher.touch_guard()
                            except OutputLimit:
                                truncated = True
                            finally:
                                flusher.drain()
                            answer = close_visual_block(answer, question)
                            answer = normalize_citation_marks(answer)
                            if answer.strip() and not re.search(r"\[S\d+\]", answer):
                                answer = review_missing_citations(question, answer, selected, self.models)
                            answer, used = validate_citations(answer, selected, allow_uncited=allow_uncited)
                    if is_scope_refusal(answer):
                        illustrations = []
                    if answer != NO_EVIDENCE:
                        if truncated:
                            answer += "\n\n*Đã chạm giới hạn độ dài. Bạn có thể hỏi tiếp về phần còn lại.*"
                        break
            except ChatStopped:
                if answer.strip() and not image_documents:
                    with suppress(Exception):
                        self.conn.execute(
                            "update public.messages set content=%s where id=%s and user_id=%s and status=%s",
                            (answer, job["message_id"], job["user_id"], "stopped"),
                        )
                raise
            if external_search and answer == NO_EVIDENCE:
                answer = "Mình tìm thấy nguồn nhưng chưa tổng hợp được câu trả lời có trích dẫn hợp lệ."
                used = [source for source in selected if "url" in source]
                if used:
                    answer += " Bạn có thể mở các nguồn tìm được bên dưới."
        if notices:
            answer += "\n\n*" + " ".join(notices) + "*"
        with self.conn.transaction():
            guard(self.conn, job)
            self.chat_documents(job, lock=True)
            if prior_images and any(item.get("question_image") for item in selected):
                if self.follow_up_images(job, anchor["id"]) != prior_images:
                    raise Cancelled()
            shared_source_ids = {
                str(item["document_id"])
                for item in selected
                if item.get("document_id") and not item.get("question_image")
            }
            if using_shared_catalog and shared_source_ids:
                current = self.conn.execute(
                    """select d.id,d.index_version from public.documents d
                    join public.knowledge_documents k on k.document_id=d.id
                    where d.id=any(%s::uuid[]) and d.status='ready'
                    order by d.id for share of d,k""",
                    (sorted(shared_source_ids),),
                ).fetchall()
                if {str(row["id"]): row["index_version"] for row in current} != {
                    doc_id: versions[doc_id] for doc_id in shared_source_ids
                }:
                    raise Cancelled()
            self.conn.execute(
                "update public.messages set content=%s,status='completed',generation_provider=%s where id=%s",
                (answer, getattr(self.models, "last_generation_provider", self.settings.ai_provider) if generated else None,
                 job["message_id"]),
            )
            used_web = [item for item in used if "url" in item]
            if mode == "search" and generated and answer != NO_EVIDENCE and not used_web:
                used_web = [item for item in selected if "url" in item][:2]
            web_sources = [
                {
                    **{key: item[key] for key in ("label", "title", "url")},
                    "kind": item.get("kind"),
                    **({"provider": item["provider"]} if item.get("provider") else {}),
                }
                for item in used_web
            ]
            if not generated or answer == NO_EVIDENCE or is_scope_refusal(answer):
                illustrations = []
            else:
                cited_curriculum = [item for item in used if not item.get("url") and not item.get("question_image")]
                figure_ref_hit = bool(
                    FIGURE_REF_RE.search(answer)
                    or any(FIGURE_REF_RE.search(item.get("content") or "") for item in cited_curriculum[:4])
                )
                if not structured_study and cited_curriculum and (want_illustrations or figure_ref_hit):
                    try:
                        doc_figures = select_document_figures(
                            self.conn,
                            topic_question or question,
                            cited_curriculum,
                            query_embedding=query_vector,
                            limit=2,
                        )
                    except Exception as exc:
                        LOG.warning("select_document_figures_failed error_type=%s", type(exc).__name__)
                        doc_figures = []
                    if doc_figures:
                        combined_images = []
                        seen_thumbs = set()
                        for img in doc_figures + illustrations:
                            thumb = img.get("thumbnail")
                            if not thumb or thumb in seen_thumbs:
                                continue
                            seen_thumbs.add(thumb)
                            combined_images.append({**img, "label": f"I{len(combined_images) + 1}"})
                            if len(combined_images) >= 2:
                                break
                        illustrations = combined_images
            if web_sources or illustrations or mode in ("search", "research"):
                self.conn.execute(
                    "update public.messages set web_sources=%s where id=%s",
                    (Jsonb(web_sources + illustrations), job["message_id"]),
                )
            for item in used:
                if "url" in item:
                    continue
                self.conn.execute(
                    """insert into public.message_sources(message_id,chunk_id,document_id,user_id,label,document_name,page,section,paragraph)
                    values(%s,%s,%s,%s,%s,%s,%s,%s,%s) on conflict(message_id,label) do nothing""",
                    (
                        job["message_id"],
                        item["id"],
                        item["document_id"],
                        job["user_id"],
                        item["label"],
                        item["document_name"],
                        item["page"],
                        item["section"],
                        item["paragraph"],
                    ),
                )
            finish(self.conn, job)

    def _update_video_progress(self, item_id: str, user_id: str, *, status: str | None = None, progress_message: str | None = None):
        if status is not None:
            self.conn.execute(
                """update public.studio_items set status=%s,progress_message=%s,error=null,updated_at=now()
                where id=%s and user_id=%s and status in ('queued','running')""",
                (status, progress_message, item_id, user_id),
            )
            return
        self.conn.execute(
            """update public.studio_items set progress_message=%s,updated_at=now()
            where id=%s and user_id=%s and status in ('queued','running')""",
            (progress_message, item_id, user_id),
        )

    def video(self, job):
        payload = job.get("payload") or {}
        item_id = payload.get("studio_item_id")
        topic = str(payload.get("topic") or "").strip()
        subject = payload.get("subject")
        quality = str(payload.get("quality") or getattr(self.settings, "video_pipeline_quality", "") or "m").strip().lower()
        theme = str(payload.get("theme") or "dark").strip().lower()
        voice = str(payload.get("voice") or "").strip()

        if not item_id or not topic:
            finish(self.conn, job)
            return

        row = self.conn.execute(
            "select id, status from public.studio_items where id=%s and user_id=%s",
            (item_id, job["user_id"]),
        ).fetchone()
        if not row:
            finish(self.conn, job)
            return

        guard(self.conn, job)

        if not self._flag_enabled("ops.studio_video", job.get("user_id")):
            raise ProviderError(
                "Tính năng tạo video bài giảng Studio đang tạm ngưng bảo trì.",
                permanent=True,
            )

        if self.r2 is None or not getattr(self.settings, "r2_configured", False):
            raise ProviderError("Worker chưa cấu hình Cloudflare R2 để lưu video.", permanent=True)

        vp_python = _resolve_video_pipeline_python(self.settings)
        if not vp_python:
            raise ProviderError(
                "Máy xử lý chưa sẵn sàng pipeline tạo video (services/video_pipeline/.venv).",
                permanent=True,
            )

        self._update_video_progress(
            item_id,
            job["user_id"],
            status="running",
            progress_message="[1/5] Đang chuẩn bị kịch bản bài giảng...",
        )

        prompt_text = f"Môn {SUBJECTS[subject]}: {topic}" if subject in SUBJECTS else topic
        run_dir = REPO_ROOT / "output" / "video_pipeline" / f"studio-{item_id}-{job.get('attempts', 1)}"
        cmd = [
            vp_python,
            "-m",
            "video_pipeline.cli",
            "generate",
            "--output-dir",
            str(run_dir),
        ]
        if quality in ("l", "m", "h"):
            cmd.extend(["--quality", quality])
        if theme in ("dark", "light"):
            cmd.extend(["--theme", theme])
        if voice and not str(voice).startswith("-"):
            cmd.extend(["--voice", str(voice)])
        # Terminate option parsing before user-controlled topic text.
        cmd.extend(["--", prompt_text])

        # Never forward worker secrets (DATABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
        # R2_*, QDRANT_*, OPENROUTER_API_KEY) into the LLM-generated Manim subprocess.
        allowed_env_keys = (
            "PATH",
            "PATHEXT",
            "SYSTEMROOT",
            "COMSPEC",
            "WINDIR",
            "TEMP",
            "TMP",
            "TMPDIR",
            "HOME",
            "USERPROFILE",
            "HOMEDRIVE",
            "HOMEPATH",
            "LOCALAPPDATA",
            "APPDATA",
            "PROGRAMDATA",
            "CUDA_VISIBLE_DEVICES",
            "NVIDIA_VISIBLE_DEVICES",
            "CUDA_PATH",
            "HF_HOME",
            "TORCH_HOME",
            "XDG_CACHE_HOME",
            "XDG_CONFIG_HOME",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "SSL_CERT_FILE",
            "REQUESTS_CA_BUNDLE",
            "TEXMFHOME",
            "TEXMFVAR",
            "TEXMFCACHE",
            "VIDEO_VIENEU_DEVICE",
            "VIDEO_VIENEU_BATCH_SIZE",
            "VIDEO_ENCODER",
        )
        env = {k: os.environ[k] for k in allowed_env_keys if k in os.environ}
        env["VIDEO_LLM_BASE_URL"] = _deploy_openai_base_url(getattr(self.settings, "deploy_chat_url", ""))
        env["VIDEO_LLM_API_KEY"] = getattr(self.settings, "deploy_api_key", "") or ""
        env["VIDEO_LLM_MODEL"] = getattr(self.settings, "deploy_chat_model", "") or DEEPSEEK_FLASH
        env["VIDEO_LLM_REASONING_EFFORT"] = getattr(self.settings, "deploy_reasoning_effort", "medium") or "medium"
        env["VIDEO_TTS_PROVIDER"] = "vieneu"
        env.setdefault("VIDEO_VIENEU_DEVICE", "cuda")
        env.setdefault("VIDEO_VIENEU_BATCH_SIZE", "8")
        env.setdefault("VIDEO_ENCODER", "auto")
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"

        gpu_sem = getattr(self, "gpu_semaphore", None)
        models_obj = getattr(self, "models", None)
        gpu_held = False

        def _release_gpu_slot():
            nonlocal gpu_held
            if gpu_held and gpu_sem is not None:
                gpu_held = False
                gpu_sem.release()

        if gpu_sem is not None:
            last_wait_guard = time.monotonic()
            while not gpu_sem.acquire(timeout=1.0):
                if _is_lease_lost(self.heartbeat, job):
                    raise LostLease()
                if time.monotonic() - last_wait_guard >= 3.0:
                    guard(self.conn, job)
                    last_wait_guard = time.monotonic()
            gpu_held = True

        proc = None
        cleanup = False
        try:
            releaser = getattr(models_obj, "release_gpu", None)
            if callable(releaser):
                releaser()

            line_queue: queue.Queue[str | None] = queue.Queue()
            proc = subprocess.Popen(
                cmd,
                cwd=str(REPO_ROOT / "services" / "video_pipeline") if (REPO_ROOT / "services" / "video_pipeline").is_dir() else None,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )

            def _reader():
                try:
                    if proc.stdout is not None:
                        for raw in proc.stdout:
                            line_queue.put(raw.rstrip())
                finally:
                    line_queue.put(None)

            reader_thread = threading.Thread(target=_reader, daemon=True)
            reader_thread.start()

            tail_lines: list[str] = []
            last_progress: str | None = None
            last_guard = time.monotonic()
            deadline = time.monotonic() + 720.0
            eof_seen = False

            while not eof_seen or proc.poll() is None:
                if _is_lease_lost(self.heartbeat, job):
                    _terminate_process(proc)
                    raise LostLease()
                if time.monotonic() > deadline:
                    _terminate_process(proc)
                    raise ProviderError(
                        "Tạo video vượt quá thời gian cho phép. Hãy thu hẹp chủ đề rồi thử lại.",
                        permanent=True,
                    )
                try:
                    line = line_queue.get(timeout=1.0)
                except queue.Empty:
                    line = ""
                    if time.monotonic() - last_guard >= 3.0:
                        try:
                            guard(self.conn, job)
                        except (ChatStopped, LostLease):
                            _terminate_process(proc)
                            raise
                        last_guard = time.monotonic()
                    continue

                if line is None:
                    eof_seen = True
                    continue

                if line:
                    tail_lines.append(line)
                    if len(tail_lines) > 25:
                        tail_lines.pop(0)
                    if line.startswith("[timing]"):
                        LOG.info("video_pipeline_timing job_id=%s %s", job["id"], line)
                    if "[3/5]" in line and gpu_held:
                        _release_gpu_slot()
                        LOG.info("video_gpu_slot_released job_id=%s stage=3_manim", job["id"])
                    mapped = _video_progress_from_line(line)
                    if mapped and mapped != last_progress:
                        last_progress = mapped
                        self._update_video_progress(item_id, job["user_id"], progress_message=mapped)

                if time.monotonic() - last_guard >= 3.0:
                    try:
                        guard(self.conn, job)
                    except (ChatStopped, LostLease):
                        _terminate_process(proc)
                        raise
                    last_guard = time.monotonic()

            reader_thread.join(timeout=5.0)
            returncode = proc.wait()
            if returncode != 0:
                LOG.warning("video_pipeline_failed job_id=%s code=%s tail=%s", job["id"], returncode, " | ".join(tail_lines[-4:]))
                raise ProviderError(
                    "Không thể dựng video từ chủ đề này. Hãy thử diễn đạt cụ thể hơn.",
                    permanent=True,
                )

            final_mp4 = run_dir / "final.mp4"
            if not final_mp4.is_file():
                raise ProviderError("Không tìm thấy tệp video sau khi dựng.", permanent=True)
            size_bytes = final_mp4.stat().st_size
            if size_bytes < 1 or size_bytes > 157_286_400:
                raise ProviderError("Video tạo ra không hợp lệ hoặc vượt quá 150 MB.", permanent=True)

            duration_seconds = _read_video_duration(run_dir / "actual_timeline.json")

            guard(self.conn, job)

            self._update_video_progress(
                item_id,
                job["user_id"],
                progress_message="[5/5] Đang lưu video lên máy chủ...",
            )

            if isinstance(self.conn, psycopg.Connection):
                with self.conn.transaction():
                    self.conn.execute("select app_private.check_r2_storage_capacity(%s)", (size_bytes,))

            video_key = f"studio-videos/{job['user_id']}/{item_id}.mp4"
            self._consume_r2_class_a()
            uploaded_size = self.r2.put_file(video_key, final_mp4, "video/mp4")

            subtitle_key = None
            subtitle_file = run_dir / "subtitles.srt"
            if subtitle_file.is_file() and subtitle_file.stat().st_size > 0:
                subtitle_key = f"studio-videos/{job['user_id']}/{item_id}.srt"
                self._consume_r2_class_a()
                self.r2.put_file(subtitle_key, subtitle_file, "text/plain; charset=utf-8")

            guard(self.conn, job)
            self.conn.execute(
                """update public.studio_items set
                   status='ready', storage_provider='r2', storage_path=%s, subtitle_path=%s,
                   duration_seconds=%s, size_bytes=%s, progress_message=null, error=null, updated_at=now()
                   where id=%s and user_id=%s""",
                (video_key, subtitle_key, duration_seconds, uploaded_size, item_id, job["user_id"]),
            )
            finish(self.conn, job)
            cleanup = True
        except Exception:
            if proc is not None and proc.poll() is None:
                _terminate_process(proc)
            raise
        finally:
            _release_gpu_slot()
            if cleanup:
                shutil.rmtree(run_dir, ignore_errors=True)


def _resolve_video_pipeline_python(settings) -> str | None:
    configured = getattr(settings, "video_pipeline_python", "")
    if configured:
        candidate = Path(configured)
        return str(candidate) if candidate.is_file() else None
    for candidate in (
        REPO_ROOT / "services" / "video_pipeline" / ".venv" / "Scripts" / "python.exe",
        REPO_ROOT / "services" / "video_pipeline" / ".venv" / "bin" / "python",
    ):
        if candidate.is_file():
            return str(candidate)
    return None


def _deploy_openai_base_url(deploy_chat_url: str) -> str:
    cleaned = (deploy_chat_url or "").strip().rstrip("/")
    if not cleaned:
        return "https://api-cdn.deploy.com/api/v1"
    if cleaned.endswith("/chat/completions"):
        return cleaned[: -len("/chat/completions")]
    return cleaned


def _video_progress_from_line(line: str) -> str | None:
    if "[1.5/5]" in line:
        return "[1/5] Đang rà soát nội dung và bố cục video..."
    if "[1/5]" in line:
        return "[1/5] Đang viết kịch bản Manim và thuyết minh..."
    if "[2/5]" in line:
        return "[2/5] Đang tạo giọng đọc VieNeuTTS..."
    if "[3/5]" in line:
        if "repair" in line.lower() or "ritl" in line.lower():
            return "[3/5] Đang tinh chỉnh cảnh quay Manim..."
        return "[3/5] Đang dựng hình ảnh Manim..."
    if "[4/5]" in line:
        return "[4/5] Đang tạo phụ đề đồng bộ..."
    if "[5/5]" in line:
        return "[5/5] Đang ghép âm thanh và xuất tệp MP4..."
    return None


def _read_video_duration(timeline_path: Path) -> float | None:
    if not timeline_path.is_file():
        return None
    try:
        data = json.loads(timeline_path.read_text(encoding="utf-8"))
        segments = data.get("segments") if isinstance(data, dict) else None
        if not isinstance(segments, list) or not segments:
            return None
        end_times = [float(item["end_time"]) for item in segments if isinstance(item, dict) and item.get("end_time") is not None]
        return max(end_times) if end_times else None
    except (OSError, ValueError, TypeError):
        return None


def _terminate_process(proc: subprocess.Popen) -> None:
    with suppress(Exception):
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def cleanup_abandoned(conn):
    with conn.transaction():
        rows = conn.execute("""update public.documents set status='deleting' where status='uploading'
            and created_at<now()-interval '24 hours' returning id,user_id""").fetchall()
        for doc in rows:
            job = conn.execute(
                "insert into public.jobs(user_id,kind,document_id,request_key) values(%s,'delete',%s,%s) returning id",
                (doc["user_id"], doc["id"], uuid4()),
            ).fetchone()
            conn.execute("select pgmq.send('study_jobs',%s)", (Jsonb({"job_id": str(job["id"])}),))


def serve(settings, *, stopped=None, idle_seconds=None, worker_id=None):
    if stopped is None:
        stopped = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stopped.set())
    with connect(settings) as conn:
        if not conn.execute("select pg_try_advisory_lock(%s) as acquired", (LOCK_ID,)).fetchone()["acquired"]:
            raise RuntimeError("Another worker holds the queue lock. Use a session connection, not transaction pooling.")
        conn.execute("select embedding_profile,vector_collection from public.documents limit 0")
        conn.execute("select document_id from public.knowledge_documents limit 0")
        conn.execute("select original_id from app_private.document_index limit 0")
        conn.execute("select scope from app_private.chat_document_scopes limit 0")
        conn.execute("select ai_provider,chat_fallback_enabled from public.worker_heartbeats limit 0")
        conn.execute("select generation_provider,thinking_started_at,thinking_ms,thinking_content from public.messages limit 0")
        models = create_models(settings)
        try:
            models.prepare()
            vectors = VectorStore(settings, models.dimensions)
            try:
                vectors.setup()
            except Exception:
                vectors.client.close()
                raise
        except Exception:
            models.close()
            raise
        ocr_available = (
            getattr(settings, "question_ocr_available", getattr(settings, "mineru_available", False))
            and worker_id is None
        )
        gpu_slots = max(1, int(getattr(settings, "worker_gpu_slots", 1)))
        gpu_semaphore = threading.Semaphore(gpu_slots)
        if callable(getattr(models, "set_gpu_semaphore", None)):
            models.set_gpu_semaphore(gpu_semaphore)

        heartbeat = Heartbeat(settings)
        if ocr_available:
            heartbeat.worker_id = "learnstep-mineru"
        if worker_id:
            heartbeat.worker_id = worker_id
        flag_registry = WorkerFeatureFlagRegistry()
        telemetry = WorkerTelemetryCollector(on_flags_tripped=lambda _keys: flag_registry.invalidate())
        flag_registry.sync_from_conn(conn)

        metrics_lock = threading.Lock()
        jobs_completed = 0
        jobs_failed = 0

        lane_limits = {
            "fast": max(1, int(getattr(settings, "worker_fast_concurrency", 4))),
            "ingest": max(1, int(getattr(settings, "worker_ingest_concurrency", 1))),
            "video": max(1, int(getattr(settings, "worker_video_concurrency", 1))),
        }
        max_workers = max(1, sum(lane_limits.values()))
        lane_active = {"fast": 0, "ingest": 0, "video": 0}
        in_flight = {}

        if callable(getattr(heartbeat, "set_metrics_provider", None)):
            heartbeat.set_metrics_provider(
                lambda: build_worker_metrics_snapshot(
                    lane_active=dict(lane_active),
                    lane_limits=lane_limits,
                    gpu_slots=gpu_slots,
                    jobs_completed=jobs_completed,
                    jobs_failed=jobs_failed,
                    flag_version=flag_registry.snapshot_version,
                    circuit_open=bool(getattr(models, "_circuit_open_until", 0.0) > time.monotonic()),
                )
            )
        heartbeat.start()

        maintenance_pipeline = Pipeline(
            settings,
            conn,
            models,
            vectors,
            heartbeat,
            gpu_semaphore=gpu_semaphore,
            flags=flag_registry,
            telemetry=telemetry,
        )
        shared_storage = maintenance_pipeline.storage
        shared_r2 = maintenance_pipeline.r2

        def _execute_job(job):
            nonlocal jobs_completed, jobs_failed
            started = time.monotonic()
            trace = extract_job_trace(job)
            job_kind = str(job.get("kind") or "unknown")
            job_flag_key = "ops.studio_video" if job_kind == "video" else ""
            with connect(settings) as job_conn:
                job_pipeline = Pipeline(
                    settings,
                    job_conn,
                    models,
                    vectors,
                    heartbeat,
                    gpu_semaphore=gpu_semaphore,
                    storage=shared_storage,
                    r2=shared_r2,
                    owns_clients=False,
                    flags=flag_registry,
                    telemetry=telemetry,
                )
                register_fn = getattr(heartbeat, "register_active", None)
                unregister_fn = getattr(heartbeat, "unregister_active", None)
                if callable(register_fn):
                    register_fn(job)
                else:
                    heartbeat.set_active(job)
                try:
                    if job["exhausted"]:
                        fail(job_conn, job, "Công việc đã gián đoạn quá nhiều lần. Vui lòng thử lại.", permanent=True)
                        with metrics_lock:
                            jobs_failed += 1
                    else:
                        getattr(job_pipeline, job["kind"])(job)
                        with metrics_lock:
                            jobs_completed += 1
                    elapsed_ms = int(round((time.monotonic() - started) * 1000))
                    telemetry.record_metric(
                        "worker",
                        job_kind,
                        flag_key=job_flag_key,
                        duration_ms=elapsed_ms,
                    )
                    if job_kind == "chat":
                        provider_name = getattr(models, "last_generation_provider", None) or settings.ai_provider
                        telemetry.record_metric(
                            "ai_provider",
                            f"worker_{provider_name}",
                            duration_ms=elapsed_ms,
                        )
                    LOG.info(
                        json.dumps(
                            {
                                "job_id": str(job["id"]),
                                "event": "job_finished",
                                "kind": job_kind,
                                "seconds": round(elapsed_ms / 1000.0, 2),
                                "trace_id": trace.trace_id,
                                "span_id": trace.span_id,
                                "parent_span_id": trace.parent_span_id or None,
                            }
                        )
                    )
                except Cancelled:
                    fail(job_conn, job, "Tài liệu đã bị xóa hoặc thay đổi. Hãy chọn lại tài liệu.", permanent=True)
                except InvalidDocument as exc:
                    fail(job_conn, job, str(exc), permanent=True)
                except IndexMismatch:
                    fail(job_conn, job, "Tài liệu dùng model embedding cũ. Hãy xóa và tải lại để lập chỉ mục.", permanent=True)
                except ProviderError as exc:
                    elapsed_ms = int(round((time.monotonic() - started) * 1000))
                    with metrics_lock:
                        jobs_failed += 1
                    telemetry.record_metric(
                        "worker",
                        job_kind,
                        flag_key=job_flag_key,
                        duration_ms=elapsed_ms,
                        is_server_error=True,
                    )
                    if job_kind == "chat":
                        telemetry.record_metric(
                            "ai_provider",
                            f"worker_{settings.ai_provider}",
                            duration_ms=elapsed_ms,
                            is_server_error=True,
                        )
                    telemetry.record_event(
                        "worker",
                        "error",
                        "worker.provider_failed",
                        trace=trace,
                        flag_key=job_flag_key or None,
                        route_or_job=job_kind,
                        duration_ms=elapsed_ms,
                        user_id=job.get("user_id"),
                        error_type="ProviderError",
                        message=str(exc),
                        attributes={"permanent": bool(exc.permanent)},
                    )
                    LOG.warning(
                        "provider_failed job_id=%s permanent=%s trace_id=%s",
                        str(job["id"]),
                        exc.permanent,
                        trace.trace_id,
                    )
                    fail(job_conn, job, str(exc), permanent=exc.permanent, retry_seconds=exc.retry_after)
                except ChatStopped:
                    job_conn.execute("select pgmq.archive('study_jobs',%s)", (job["queue_id"],))
                    LOG.info("chat_stopped job_id=%s trace_id=%s", job["id"], trace.trace_id)
                except LostLease:
                    LOG.warning("lease_lost job_id=%s trace_id=%s", job["id"], trace.trace_id)
                except Exception as exc:
                    elapsed_ms = int(round((time.monotonic() - started) * 1000))
                    with metrics_lock:
                        jobs_failed += 1
                    telemetry.record_metric(
                        "worker",
                        job_kind,
                        flag_key=job_flag_key,
                        duration_ms=elapsed_ms,
                        is_server_error=True,
                    )
                    if job_kind == "chat":
                        telemetry.record_metric(
                            "ai_provider",
                            f"worker_{settings.ai_provider}",
                            duration_ms=elapsed_ms,
                            is_server_error=True,
                        )
                    telemetry.record_event(
                        "worker",
                        "error",
                        "worker.job_failed",
                        trace=trace,
                        flag_key=job_flag_key or None,
                        route_or_job=job_kind,
                        duration_ms=elapsed_ms,
                        user_id=job.get("user_id"),
                        error_type=type(exc).__name__,
                        message="Job execution failed",
                    )
                    log_payload = {
                        "job_id": str(job["id"]),
                        "event": "job_failed",
                        "error_type": type(exc).__name__,
                        "trace_id": trace.trace_id,
                        "span_id": trace.span_id,
                    }
                    if isinstance(exc, httpx.HTTPStatusError):
                        log_payload["status_code"] = exc.response.status_code
                        if exc.request is not None:
                            log_payload["path"] = exc.request.url.path
                    LOG.warning(json.dumps(log_payload))
                    fail(job_conn, job, "Kết nối xử lý bị gián đoạn. Hệ thống tự thử lại tối đa 3 lần.")
                finally:
                    if callable(unregister_fn):
                        unregister_fn(job["id"])
                    else:
                        heartbeat.set_active(None)
                    job_pipeline.close_stream_conn()

        maintenance_at = 0
        maintenance_ticks = 0
        idle_since = time.monotonic()
        executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="learnstep-job")
        LOG.info(
            "worker_ready fast=%d ingest=%d video=%d gpu_slots=%d",
            lane_limits["fast"],
            lane_limits["ingest"],
            lane_limits["video"],
            gpu_slots,
        )
        try:
            while not stopped.is_set():
                done_futures = [fut for fut in list(in_flight) if fut.done()]
                for fut in done_futures:
                    _job_id, lane = in_flight.pop(fut)
                    lane_active[lane] = max(0, lane_active[lane] - 1)
                    idle_since = time.monotonic()
                    try:
                        fut.result()
                    except Exception as exc:
                        LOG.warning("worker_task_unhandled error_type=%s", type(exc).__name__)

                if time.monotonic() - maintenance_at > 60:
                    maintenance_ticks += 1
                    if settings.ai_provider in ("ollama", "deploy") and maintenance_at:
                        models.prepare()
                    try:
                        cleanup_abandoned(conn)
                        maintenance_pipeline.sweep_deleted_uploads()
                        flag_registry.sync_from_conn(conn)
                        telemetry.flush_to_conn(
                            conn,
                            prune=(maintenance_ticks % 30 == 0),
                            otlp_endpoint=getattr(settings, "otel_otlp_endpoint", ""),
                            otlp_headers=getattr(settings, "otel_otlp_headers", ""),
                            service_name=getattr(settings, "otel_service_name", "learnstep-worker"),
                        )
                    except Exception as exc:
                        LOG.warning("maintenance_failed error_type=%s", type(exc).__name__)
                    maintenance_at = time.monotonic()

                free_capacity = {
                    lane: max(0, lane_limits[lane] - lane_active[lane])
                    for lane in lane_limits
                }
                if claim is not _DEFAULT_CLAIM:
                    single_job = claim(conn, mineru_available=ocr_available) if sum(free_capacity.values()) > 0 else None
                    claimed_jobs = [single_job] if single_job else []
                elif sum(free_capacity.values()) > 0:
                    claimed_jobs = claim_batch(conn, free_capacity, mineru_available=ocr_available)
                else:
                    claimed_jobs = []
                for job in claimed_jobs:
                    lane = _job_lane(job.get("kind"))
                    lane_active[lane] += 1
                    fut = executor.submit(_execute_job, job)
                    in_flight[fut] = (str(job["id"]), lane)
                    idle_since = time.monotonic()

                if not claimed_jobs:
                    if not in_flight:
                        if idle_seconds is not None and time.monotonic() - idle_since >= idle_seconds:
                            break
                        stopped.wait(2)
                    else:
                        wait(list(in_flight), timeout=0.5, return_when=FIRST_COMPLETED)
        finally:
            executor.shutdown(wait=True)
            with suppress(Exception):
                telemetry.flush_to_conn(
                    conn,
                    otlp_endpoint=getattr(settings, "otel_otlp_endpoint", ""),
                    otlp_headers=getattr(settings, "otel_otlp_headers", ""),
                    service_name=getattr(settings, "otel_service_name", "learnstep-worker"),
                )
            heartbeat.stopped.set()
            heartbeat.join(timeout=20)
            maintenance_pipeline.close_stream_conn()
            if shared_r2 is not None:
                with suppress(Exception):
                    shared_r2.close()
            with suppress(Exception):
                shared_storage.close()
            models.close()
            vectors.client.close()


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # Suppress HTTP library logs: request URLs can carry private object paths.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    try:
        serve(Settings.load())
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        LOG.error(
            "worker_stopped error_type=%s; verify local configuration and service availability", type(exc).__name__
        )
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
