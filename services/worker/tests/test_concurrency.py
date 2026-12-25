from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
import threading

import pytest

from study_worker import main as worker_main
from study_worker.config import Settings
from study_worker.fallback import DeployFallbackModels


def _deploy_settings(**kwargs):
    return Settings(
        "postgresql://postgres:secret@db.example:5432/postgres",
        "https://example.supabase.co",
        "service-placeholder",
        "https://qdrant.example",
        "qdrant-placeholder",
        ai_provider="deploy",
        chat_fallback="ollama",
        deploy_api_key="deploy-placeholder",
        **kwargs,
    )


def test_deploy_last_generation_provider_is_thread_local(monkeypatch):
    barrier = threading.Barrier(2)

    def fake_deploy(_api_key, messages, **_kwargs):
        tag = messages[0]["content"]
        if tag == "use-local":
            raise RuntimeError("transient error")
        barrier.wait(timeout=3)
        yield "deploy-ok"

    monkeypatch.setattr("study_worker.deploy_chat.generate", fake_deploy)

    models = DeployFallbackModels.__new__(DeployFallbackModels)
    models.settings = _deploy_settings()
    models.local = SimpleNamespace(
        generate=lambda *_a, **_kw: iter(["local-ok"]),
        supports_question_vision=False,
        supports_thinking_stream=False,
        dimensions=1024,
        tokenizer=object(),
        embed=lambda *_, **__: [[0.0] * 1024],
        count=lambda text: len(text),
        close=lambda: None,
    )
    models.http = SimpleNamespace()
    models.tokenizer = models.local.tokenizer
    models.dimensions = 1024
    models._clock = lambda: 0.0
    models._consecutive_failures = 0
    models._circuit_open_until = 0.0

    def _run_case(prompt_text):
        out = "".join(models.generate([{"role": "user", "content": prompt_text}]))
        if prompt_text == "use-local":
            barrier.wait(timeout=3)
        return out, models.last_generation_provider

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_deploy = pool.submit(_run_case, "use-deploy")
        f_local = pool.submit(_run_case, "use-local")
        assert f_deploy.result(timeout=5) == ("deploy-ok", "deploy")
        assert f_local.result(timeout=5) == ("local-ok", "ollama")


def test_claim_batch_defers_full_lane_and_claims_free_lane():
    set_vt_calls = []

    class FakeConn:
        @contextmanager
        def transaction(self):
            yield

        def execute(self, sql, params=()):
            normalized = " ".join(sql.split())
            if "pgmq.read" in normalized:
                assert params[1] == 2  # fast(2) + ingest(0) + video(0)
                return SimpleNamespace(
                    fetchall=lambda: [
                        {"msg_id": 11, "message": {"job_id": "job-video"}},
                        {"msg_id": 12, "message": {"job_id": "job-chat"}},
                    ]
                )
            if "select * from public.jobs where id=%s for update" in normalized:
                jid = params[0]
                if jid == "job-video":
                    return SimpleNamespace(
                        fetchone=lambda: {
                            "id": "job-video",
                            "kind": "video",
                            "status": "queued",
                            "attempts": 0,
                            "user_id": "u1",
                            "message_id": None,
                            "document_id": None,
                            "payload": {},
                        }
                    )
                return SimpleNamespace(
                    fetchone=lambda: {
                        "id": "job-chat",
                        "kind": "chat",
                        "status": "queued",
                        "attempts": 0,
                        "user_id": "u2",
                        "message_id": None,
                        "document_id": None,
                        "payload": {"document_ids": []},
                    }
                )
            if "pgmq.set_vt" in normalized:
                set_vt_calls.append((normalized, params))
                return SimpleNamespace(fetchone=lambda: None)
            if normalized.startswith("update public.jobs set status='running'"):
                return SimpleNamespace(
                    fetchone=lambda: {
                        "id": params[1],
                        "kind": "chat",
                        "status": "running",
                        "attempts": 1,
                        "lease_token": params[0],
                        "user_id": "u2",
                        "message_id": None,
                        "document_id": None,
                        "document_scope": None,
                        "payload": {"document_ids": []},
                    }
                )
            return SimpleNamespace(fetchone=lambda: None)

    claimed = worker_main.claim_batch(FakeConn(), {"fast": 2, "ingest": 0, "video": 0})
    assert [job["id"] for job in claimed] == ["job-chat"]
    assert claimed[0]["queue_id"] == 12
    assert set_vt_calls == [("select pgmq.set_vt('study_jobs',%s,5)", (11,))]


def test_serve_runs_multiple_fast_jobs_concurrently(monkeypatch):
    barrier = threading.Barrier(2)
    started_threads = []
    finished = []
    lock = threading.Lock()
    stopped = threading.Event()

    class FakeConn:
        closed = False

        def execute(self, sql, _params=()):
            if "pg_try_advisory_lock" in sql:
                return SimpleNamespace(fetchone=lambda: {"acquired": True})
            return SimpleNamespace(fetchone=lambda: None)

        def close(self):
            self.closed = True

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            self.close()

    queued = [
        {"id": "chat-1", "kind": "chat", "exhausted": False, "queue_id": 1, "payload": {}},
        {"id": "chat-2", "kind": "chat", "exhausted": False, "queue_id": 2, "payload": {}},
    ]

    observed_capacities = []

    def fake_claim_batch(_conn, capacity, **_kw):
        assert 0 <= capacity["fast"] <= 2
        assert capacity["ingest"] == 1
        assert capacity["video"] == 1
        with lock:
            observed_capacities.append(dict(capacity))
            batch = list(queued)
            queued.clear()
            return batch

    class FakeHeartbeat:
        def __init__(self, _settings):
            self.stopped = threading.Event()
            self.lost = threading.Event()
            self.worker_id = "w"

        def start(self):
            pass

        def join(self, timeout=None):
            pass

        def register_active(self, _job):
            return threading.Event()

        def unregister_active(self, _job_id):
            pass

    class FakePipeline:
        def __init__(self, *_a, **_kw):
            self.storage = SimpleNamespace(close=lambda: None)
            self.r2 = None

        def close_stream_conn(self):
            pass

        def sweep_deleted_uploads(self):
            pass

        def chat(self, job):
            with lock:
                started_threads.append(threading.get_ident())
            # Both chat jobs must enter simultaneously before either can exit.
            barrier.wait(timeout=3)
            with lock:
                finished.append(job["id"])
                if len(finished) == 2:
                    stopped.set()

    fake_models = SimpleNamespace(
        dimensions=1024,
        prepare=lambda: None,
        close=lambda: None,
        set_gpu_semaphore=lambda _s: None,
    )
    fake_vectors = SimpleNamespace(
        setup=lambda: None,
        client=SimpleNamespace(close=lambda: None),
    )

    monkeypatch.setattr(worker_main, "connect", lambda *_a, **_kw: FakeConn())
    monkeypatch.setattr(worker_main, "create_models", lambda _s: fake_models)
    monkeypatch.setattr(worker_main, "VectorStore", lambda *_a: fake_vectors)
    monkeypatch.setattr(worker_main, "Heartbeat", FakeHeartbeat)
    monkeypatch.setattr(worker_main, "Pipeline", FakePipeline)
    monkeypatch.setattr(worker_main, "claim_batch", fake_claim_batch)
    monkeypatch.setattr(worker_main, "cleanup_abandoned", lambda _c: None)

    settings = _deploy_settings(worker_fast_concurrency=2, worker_ingest_concurrency=1, worker_video_concurrency=1)
    worker_main.serve(settings, stopped=stopped, idle_seconds=0.1)

    assert observed_capacities[0] == {"fast": 2, "ingest": 1, "video": 1}
    assert sorted(finished) == ["chat-1", "chat-2"]
    assert len(set(started_threads)) == 2


def test_worker_concurrency_settings_validation(monkeypatch):
    monkeypatch.setattr("study_worker.config.load_dotenv", lambda *_: None)
    for name in ("DATABASE_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "QDRANT_URL", "QDRANT_API_KEY", "DEPLOY_API_KEY"):
        monkeypatch.setenv(name, "placeholder")
    monkeypatch.setenv("AI_PROVIDER", "deploy")
    monkeypatch.setenv("WORKER_FAST_CONCURRENCY", "17")
    with pytest.raises(ValueError, match="WORKER_FAST_CONCURRENCY"):
        Settings.load()
