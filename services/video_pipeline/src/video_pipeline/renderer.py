"""Manim CLI renderer wrapper and timeline loader."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from .models import RenderedSegmentTiming

QUALITY_FLAGS = {
    "l": "-ql",
    "m": "-qm",
    "h": "-qh",
}

_SENSITIVE_ENV_TOKENS = (
    "KEY",
    "SECRET",
    "TOKEN",
    "PASSWORD",
    "DATABASE_URL",
    "SUPABASE_",
    "R2_",
    "QDRANT_",
    "VIDEO_LLM_",
    "OPENROUTER_",
    "DEPLOY_",
)


def _sanitized_render_env() -> dict[str, str]:
    """Return a clean environment for Manim rendering without credentials and with TeX hardened."""
    env = {
        k: v
        for k, v in os.environ.items()
        if not any(tok in k.upper() for tok in _SENSITIVE_ENV_TOKENS)
    }
    env["openin_any"] = "p"
    env["openout_any"] = "p"
    env["TEXMF_SHELL_ESCAPE"] = "0"
    return env


class RenderError(RuntimeError):
    """Raised when Manim CLI rendering fails or produces incomplete outputs."""


def _find_rendered_mp4(media_dir: Path, output_name: str = "raw_video.mp4") -> Path | None:
    videos_dir = media_dir / "videos"
    if not videos_dir.is_dir():
        return None
    candidates = [
        path
        for path in videos_dir.rglob(output_name)
        if path.is_file() and "partial_movie_files" not in path.parts
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def render_scene(
    scene_path: Path,
    run_dir: Path,
    quality: str = "l",
    timeout_sec: int = 240,
) -> tuple[Path, list[RenderedSegmentTiming]]:
    """Render GeneratedLessonScene via Manim CLI and load actual_timeline.json."""
    if quality not in QUALITY_FLAGS:
        raise RenderError(f"Unsupported quality {quality!r}; expected one of {tuple(QUALITY_FLAGS)}.")

    media_dir = run_dir / "media"
    timeline_path = run_dir / "actual_timeline.json"
    if timeline_path.exists():
        timeline_path.unlink()

    cmd = [
        sys.executable,
        "-m",
        "manim",
        "render",
        QUALITY_FLAGS[quality],
        "--format",
        "mp4",
        "--max-inflight-encoders",
        "4",
        "--progress_bar",
        "none",
        "--media_dir",
        str(media_dir),
        "--output_file",
        "raw_video.mp4",
        str(scene_path),
        "GeneratedLessonScene",
    ]
    try:
        proc = subprocess.run(
            cmd,
            cwd=run_dir,
            env=_sanitized_render_env(),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_sec,
        )
    except subprocess.TimeoutExpired as exc:
        raise RenderError(f"Manim render timed out after {timeout_sec}s.") from exc

    combined_log = "\n".join(part for part in (proc.stdout, proc.stderr) if part).strip()
    if proc.returncode != 0:
        tail = "\n".join(combined_log.splitlines()[-60:])
        raise RenderError(f"Manim exited with code {proc.returncode}.\n{tail}")

    rendered_file = _find_rendered_mp4(media_dir, "raw_video.mp4")
    if rendered_file is None:
        tail = "\n".join(combined_log.splitlines()[-40:])
        raise RenderError(f"Manim finished without producing raw_video.mp4.\n{tail}")

    raw_video_path = run_dir / "raw_video.mp4"
    shutil.copy2(rendered_file, raw_video_path)

    if not timeline_path.is_file():
        raise RenderError(f"Manim finished without writing {timeline_path.name}.")

    try:
        timeline_data = json.loads(timeline_path.read_text(encoding="utf-8"))
        timeline = [RenderedSegmentTiming.model_validate(item) for item in timeline_data["segments"]]
    except Exception as exc:
        raise RenderError(f"Invalid actual_timeline.json produced during render: {exc}") from exc

    if not timeline:
        raise RenderError("actual_timeline.json contains no rendered segments.")

    return raw_video_path, timeline
