"""Unit tests for worker Studio video rendering jobs."""

from dataclasses import replace
import json
from pathlib import Path
import shutil
import threading
from types import SimpleNamespace
from uuid import uuid4

import pytest

from study_worker.config import Settings
from study_worker.main import ChatStopped, Pipeline
from study_worker.openrouter import ProviderError


@pytest.fixture
def sandbox_dir():
    base = Path(__file__).resolve().parents[1] / ".pytest_cache" / f"video_{uuid4().hex[:8]}"
    base.mkdir(parents=True, exist_ok=True)
    try:
        yield base
    finally:
        shutil.rmtree(base, ignore_errors=True)


def _base_settings(**kwargs):
    return replace(
        Settings(
            "db",
            "https://example.supabase.co",
            "service-placeholder",
            "https://qdrant.example",
            "qdrant-placeholder",
            r2_account_id="acct",
            r2_bucket="learnstep-documents",
            r2_access_key_id="key",
            r2_secret_access_key="secret",
            r2_endpoint="https://acct.r2.cloudflarestorage.com",
            deploy_api_key="deploy-key",
            **kwargs,
        )
    )


class _FakeConn:
    def __init__(self, *, item_exists=True):
        self.item_exists = item_exists
        self.queries = []

    def execute(self, sql, params=None):
        self.queries.append((sql, params))
        if "from public.studio_items" in sql:
            return SimpleNamespace(fetchone=lambda: {"id": "item-1", "status": "queued"} if self.item_exists else None)
        return SimpleNamespace(fetchone=lambda: None)


class _FakeR2:
    def __init__(self):
        self.uploads = []

    def put_file(self, key: str, path: Path, content_type: str, *, timeout: float = 180.0) -> int:
        data = path.read_bytes()
        self.uploads.append((key, content_type, len(data), timeout))
        return len(data)


def test_video_job_runs_pipeline_uploads_r2_and_cleans_up(sandbox_dir: Path, monkeypatch):
    vp_python = sandbox_dir / "vp_python.exe"
    vp_python.write_text("stub", encoding="utf-8")

    monkeypatch.setattr("study_worker.main.REPO_ROOT", sandbox_dir)
    monkeypatch.setattr("study_worker.main.guard", lambda *_args, **_kwargs: None)
    monkeypatch.setenv("DATABASE_URL", "postgres://secret-user:secret-pass@db.internal/app")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "sb-service-role-secret")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "r2-top-secret")
    monkeypatch.setenv("QDRANT_API_KEY", "qdrant-top-secret")
    finished = []
    monkeypatch.setattr("study_worker.main.finish", lambda _conn, job: finished.append(job["id"]))

    def fake_popen(cmd, **kwargs):
        out_dir = Path(cmd[cmd.index("--output-dir") + 1])
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "final.mp4").write_bytes(b"mp4-binary-data")
        (out_dir / "subtitles.srt").write_text("1\n00:00:00,000 --> 00:00:03,000\nXin chào\n", encoding="utf-8")
        (out_dir / "actual_timeline.json").write_text(
            json.dumps({"segments": [{"id": "seg_1", "end_time": 12.5}]}),
            encoding="utf-8",
        )
        assert "--" in cmd
        assert cmd[cmd.index("--") + 1] == "Môn Giải tích: Đạo hàm tại một điểm"
        assert kwargs["env"]["VIDEO_LLM_MODEL"] == "deepseek-ai/deepseek-v4.1-flash-1214"
        assert kwargs["env"]["VIDEO_LLM_REASONING_EFFORT"] == "medium"
        assert kwargs["env"]["VIDEO_TTS_PROVIDER"] == "vieneu"
        for secret_key in ("DATABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "R2_SECRET_ACCESS_KEY", "QDRANT_API_KEY"):
            assert secret_key not in kwargs["env"]

        return SimpleNamespace(
            stdout=iter([
                "[1/5] Generating Manim script...\n",
                "[2/5] Synthesizing TTS audio...\n",
                "[3/5] Building and rendering Manim scene...\n",
                "[4/5] Generating aligned Vietnamese subtitles...\n",
                "[5/5] Building synchronized master audio...\n",
            ]),
            poll=lambda: 0,
            wait=lambda timeout=None: 0,
            returncode=0,
        )

    monkeypatch.setattr("study_worker.main.subprocess.Popen", fake_popen)

    pipeline = Pipeline.__new__(Pipeline)
    pipeline.settings = _base_settings(video_pipeline_python=str(vp_python))
    pipeline.conn = _FakeConn()
    pipeline.r2 = _FakeR2()
    pipeline.heartbeat = SimpleNamespace(lost=threading.Event())

    job = {
        "id": "job-1",
        "kind": "video",
        "user_id": "user-1",
        "attempts": 1,
        "payload": {
            "studio_item_id": "item-1",
            "topic": "Đạo hàm tại một điểm",
            "subject": "calculus",
            "quality": "m",
            "voice": "Trúc Ly",
        },
    }
    pipeline.video(job)

    assert finished == ["job-1"]
    assert [u[:2] for u in pipeline.r2.uploads] == [
        ("studio-videos/user-1/item-1.mp4", "video/mp4"),
        ("studio-videos/user-1/item-1.srt", "text/plain; charset=utf-8"),
    ]
    assert not (sandbox_dir / "output" / "video_pipeline" / "studio-item-1-1").exists()
    ready_updates = [p for sql, p in pipeline.conn.queries if "status='ready'" in sql]
    assert len(ready_updates) == 1
    assert ready_updates[0][:4] == (
        "studio-videos/user-1/item-1.mp4",
        "studio-videos/user-1/item-1.srt",
        12.5,
        len(b"mp4-binary-data"),
    )


def test_video_job_terminates_subprocess_on_user_stop(sandbox_dir: Path, monkeypatch):
    vp_python = sandbox_dir / "vp_python.exe"
    vp_python.write_text("stub", encoding="utf-8")
    terminated = []

    monkeypatch.setattr("study_worker.main.REPO_ROOT", sandbox_dir)

    class _Proc:
        stdout = iter([])
        returncode = None

        def poll(self):
            return self.returncode

        def terminate(self):
            self.returncode = -15
            terminated.append("terminate")

        def wait(self, timeout=None):
            return self.returncode or 0

    monkeypatch.setattr("study_worker.main.subprocess.Popen", lambda *_a, **_kw: _Proc())

    calls = 0

    def fake_guard(_conn, _job):
        nonlocal calls
        calls += 1
        if calls >= 2:
            raise ChatStopped()

    monkeypatch.setattr("study_worker.main.guard", fake_guard)
    # Force guard check on every loop tick.
    mono = iter([0.0, 0.0, 4.0, 4.0, 4.0])
    monkeypatch.setattr("study_worker.main.time.monotonic", lambda: next(mono, 10.0))

    pipeline = Pipeline.__new__(Pipeline)
    pipeline.settings = _base_settings(video_pipeline_python=str(vp_python))
    pipeline.conn = _FakeConn()
    pipeline.r2 = _FakeR2()
    pipeline.heartbeat = SimpleNamespace(lost=threading.Event())

    with pytest.raises(ChatStopped):
        pipeline.video({
            "id": "job-stop",
            "kind": "video",
            "user_id": "user-1",
            "attempts": 1,
            "payload": {"studio_item_id": "item-1", "topic": "Tích phân"},
        })

    assert terminated == ["terminate"]


def test_video_job_fails_permanently_without_r2_or_venv(sandbox_dir: Path, monkeypatch):
    monkeypatch.setattr("study_worker.main.REPO_ROOT", sandbox_dir)
    monkeypatch.setattr("study_worker.main.guard", lambda *_args, **_kwargs: None)

    pipeline = Pipeline.__new__(Pipeline)
    pipeline.settings = _base_settings()
    pipeline.conn = _FakeConn()
    pipeline.r2 = None
    pipeline.heartbeat = SimpleNamespace(lost=threading.Event())

    job = {
        "id": "job-err",
        "kind": "video",
        "user_id": "user-1",
        "attempts": 1,
        "payload": {"studio_item_id": "item-1", "topic": "Ma trận"},
    }
    with pytest.raises(ProviderError, match="Cloudflare R2") as exc_r2:
        pipeline.video(job)
    assert exc_r2.value.permanent is True

    pipeline.r2 = _FakeR2()
    with pytest.raises(ProviderError, match="pipeline tạo video") as exc_venv:
        pipeline.video(job)
    assert exc_venv.value.permanent is True


def test_video_job_releases_ollama_gpu_and_frees_semaphore_at_manim_stage(sandbox_dir: Path, monkeypatch):
    vp_python = sandbox_dir / "vp_python.exe"
    vp_python.write_text("stub", encoding="utf-8")

    monkeypatch.setattr("study_worker.main.REPO_ROOT", sandbox_dir)
    monkeypatch.setattr("study_worker.main.guard", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("study_worker.main.finish", lambda *_args, **_kwargs: None)

    events = []
    sem = threading.Semaphore(1)

    class FakeModels:
        def release_gpu(self):
            # Must still hold the GPU semaphore while releasing Ollama VRAM.
            assert sem.acquire(blocking=False) is False
            events.append("release_gpu")

    def fake_popen(cmd, **kwargs):
        out_dir = Path(cmd[cmd.index("--output-dir") + 1])
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "final.mp4").write_bytes(b"mp4-binary-data")
        (out_dir / "actual_timeline.json").write_text(
            json.dumps({"segments": [{"id": "seg_1", "end_time": 8.0}]}),
            encoding="utf-8",
        )
        assert kwargs["env"]["VIDEO_VIENEU_DEVICE"] == "cuda"
        assert kwargs["env"]["VIDEO_VIENEU_BATCH_SIZE"] == "8"
        assert kwargs["env"]["VIDEO_ENCODER"] == "auto"

        def _lines():
            yield "[1/5] Generating Manim script...\n"
            yield "[2/5] Synthesizing TTS audio...\n"
            # Semaphore is still held while VieNeu-TTS CUDA runs.
            assert sem.acquire(blocking=False) is False
            yield "[3/5] Building and rendering Manim scene...\n"
            # Wait briefly for reader + main loop to process [3/5] and release GPU slot.
            for _ in range(50):
                if sem.acquire(blocking=False):
                    sem.release()
                    events.append("gpu_freed_before_manim_done")
                    break
                threading.Event().wait(0.02)
            yield "[5/5] Muxing...\n"

        return SimpleNamespace(
            stdout=_lines(),
            poll=lambda: 0,
            wait=lambda timeout=None: 0,
            returncode=0,
        )

    monkeypatch.setattr("study_worker.main.subprocess.Popen", fake_popen)

    pipeline = Pipeline.__new__(Pipeline)
    pipeline.settings = _base_settings(video_pipeline_python=str(vp_python))
    pipeline.conn = _FakeConn()
    pipeline.r2 = _FakeR2()
    pipeline.heartbeat = SimpleNamespace(lost=threading.Event())
    pipeline.gpu_semaphore = sem
    pipeline.models = FakeModels()

    pipeline.video({
        "id": "job-gpu",
        "kind": "video",
        "user_id": "user-1",
        "attempts": 1,
        "payload": {"studio_item_id": "item-1", "topic": "Tích phân", "quality": "m"},
    })

    assert "release_gpu" in events
    assert "gpu_freed_before_manim_done" in events
    # Semaphore is available after pipeline.video finishes.
    assert sem.acquire(blocking=False) is True
    sem.release()


def test_video_job_forwards_light_theme_flag(sandbox_dir: Path, monkeypatch):
    vp_python = sandbox_dir / "vp_python.exe"
    vp_python.write_text("stub", encoding="utf-8")

    monkeypatch.setattr("study_worker.main.REPO_ROOT", sandbox_dir)
    monkeypatch.setattr("study_worker.main.guard", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("study_worker.main.finish", lambda *_args, **_kwargs: None)

    seen_cmd: list[str] = []

    def fake_popen(cmd, **kwargs):
        seen_cmd.extend(cmd)
        out_dir = Path(cmd[cmd.index("--output-dir") + 1])
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "final.mp4").write_bytes(b"mp4-binary-data")
        (out_dir / "subtitles.srt").write_text("1\n00:00:00,000 --> 00:00:02,000\nXin chào\n", encoding="utf-8")
        (out_dir / "actual_timeline.json").write_text(
            json.dumps({"segments": [{"id": "seg_outro", "end_time": 4.2}]}),
            encoding="utf-8",
        )
        return SimpleNamespace(
            stdout=iter(["[1/5] Generating Manim script...\n"]),
            poll=lambda: 0,
            wait=lambda timeout=None: 0,
            returncode=0,
        )

    monkeypatch.setattr("study_worker.main.subprocess.Popen", fake_popen)

    pipeline = Pipeline.__new__(Pipeline)
    pipeline.settings = _base_settings(video_pipeline_python=str(vp_python))
    pipeline.conn = _FakeConn()
    pipeline.r2 = _FakeR2()
    pipeline.heartbeat = SimpleNamespace(lost=threading.Event())

    pipeline.video({
        "id": "job-light",
        "kind": "video",
        "user_id": "user-1",
        "attempts": 1,
        "payload": {
            "studio_item_id": "item-1",
            "topic": "Ý nghĩa đạo hàm",
            "subject": "calculus",
            "quality": "l",
            "theme": "light",
        },
    })

    theme_idx = seen_cmd.index("--theme")
    assert seen_cmd[theme_idx + 1] == "light"
