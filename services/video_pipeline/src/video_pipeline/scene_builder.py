"""AST safety validator and Manim Scene code generator with dynamic self.wait timing."""

import ast
import json
import re
import textwrap

from .models import SegmentSpec, VideoScript
from .prompts import (
    DEFAULT_FONT,
    get_theme_palette,
)

OUTRO_SEGMENT_ID = "seg_outro"
OUTRO_NARRATION = "Cảm ơn bạn đã theo dõi bài giảng của LearnStep. Chúc bạn học tập thật hiệu quả!"
OUTRO_CODE = """if self.mobjects:
    self.play(*[FadeOut(m) for m in list(self.mobjects)], run_time=0.5)
thanks = Text("Cảm ơn bạn đã theo dõi!", font_size=40, color=COLOR_TITLE).move_to(UP * 0.65)
accent = Line(LEFT * 2.8, RIGHT * 2.8, color=COLOR_PRIMARY, stroke_width=4).next_to(thanks, DOWN, buff=0.35)
tagline = Text("LearnStep - Chúc bạn học tập thật hiệu quả", font_size=24, color=COLOR_BODY).next_to(accent, DOWN, buff=0.35)
self.play(FadeIn(thanks, shift=UP * 0.15), Create(accent), run_time=0.9)
self.play(FadeIn(tagline, shift=UP * 0.12), run_time=0.7)"""

UNICODE_TEXT_MAP = {
    "\u2080": "0",
    "\u2081": "1",
    "\u2082": "2",
    "\u2083": "3",
    "\u2084": "4",
    "\u2085": "5",
    "\u2086": "6",
    "\u2087": "7",
    "\u2088": "8",
    "\u2089": "9",
    "\u2093": "x",
    "\u2099": "n",
    "\u1d62": "i",
    "\u2070": "^0",
    "\u00b9": "^1",
    "\u00b2": "^2",
    "\u00b3": "^3",
    "\u2074": "^4",
    "\u2075": "^5",
    "\u2076": "^6",
    "\u2077": "^7",
    "\u2078": "^8",
    "\u2079": "^9",
    "\u207a": "+",
    "\u207b": "-",
    "\u2212": "-",
    "\u2013": "-",
    "\u2014": "-",
    "\u00d7": "x",
    "\u00f7": "/",
    "\u2192": "->",
    "\u2190": "<-",
    "\u21d2": "=>",
    "\u21d4": "<=>",
    "\u2264": "<=",
    "\u2265": ">=",
    "\u2260": "!=",
    "\u2248": "~=",
    "\u221e": "vo cuc",
    "\u0394": "Delta ",
    "\u03c0": "pi",
}
_UNICODE_TRANS = str.maketrans(UNICODE_TEXT_MAP)

_SAFE_SEGMENT_ID_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")
_DANGEROUS_TEX_RE = re.compile(
    r"\\(?:write18|immediate|openin|openout|closein|closeout|input|include|read|catcode|newwrite|newread)\b",
    re.IGNORECASE,
)

FORBIDDEN_CALLS = frozenset(
    {
        "eval",
        "exec",
        "compile",
        "__import__",
        "open",
        "input",
        "breakpoint",
        "exit",
        "quit",
        "globals",
        "locals",
        "vars",
        "dir",
        "getattr",
        "setattr",
        "delattr",
        "hasattr",
        "type",
        "object",
        "super",
        "memoryview",
        "help",
        "classmethod",
        "staticmethod",
        "property",
        "Path",
    }
)

FORBIDDEN_ATTRS = frozenset(
    {
        "__subclasses__",
        "__builtins__",
        "__globals__",
        "__code__",
        "__closure__",
        "__class__",
        "__bases__",
        "__mro__",
        "__dict__",
        "__loader__",
        "__spec__",
        "__import__",
        "gi_frame",
        "gi_code",
        "cr_frame",
        "cr_code",
        "ag_frame",
        "ag_code",
        "tb_frame",
        "f_globals",
        "f_locals",
        "f_builtins",
        "f_code",
        "f_back",
        "func_globals",
        "func_code",
        "system",
        "popen",
        "spawn",
        "execv",
        "execve",
        "fork",
        "kill",
        "remove",
        "unlink",
        "rmdir",
        "rename",
        "replace",
        "chmod",
        "chown",
        "symlink",
        "link",
        "mkdir",
        "makedirs",
        "open",
        "read_text",
        "read_bytes",
        "write_text",
        "write_bytes",
        "iterdir",
        "glob",
        "rglob",
        "environ",
        "getenv",
        "putenv",
        "os",
        "sys",
        "subprocess",
        "shutil",
        "socket",
        "http",
        "urllib",
        "httpx",
        "requests",
        "ctypes",
        "importlib",
        "builtins",
        "pathlib",
    }
)

FORBIDDEN_NAMES = frozenset(
    {
        "__builtins__",
        "__import__",
        "Path",
        "os",
        "sys",
        "subprocess",
        "shutil",
        "socket",
        "builtins",
        "importlib",
        "ctypes",
        "pathlib",
        "json",
        "open",
        "eval",
        "exec",
        "compile",
        "globals",
        "locals",
        "vars",
        "dir",
        "getattr",
        "setattr",
        "delattr",
        "hasattr",
        "type",
        "object",
        "super",
        "breakpoint",
        "input",
        "exit",
        "quit",
    }
)


class ValidationError(RuntimeError):
    """Raised when generated Manim segment code fails syntax or AST safety checks."""


def sanitize_manim_text(text: str) -> str:
    """Replace Unicode subscripts/superscripts/operators prone to missing-glyph tofu boxes."""
    return str(text).translate(_UNICODE_TRANS)


def validate_segment_code(seg_id: str, code: str) -> list[str]:
    """Return a list of syntax or AST safety violations for one segment's code."""
    if not _SAFE_SEGMENT_ID_RE.fullmatch(seg_id or ""):
        return [f"[{seg_id}] Invalid segment identifier."]
    cleaned = textwrap.dedent(code).strip("\r\n")
    if not cleaned.strip():
        return [f"[{seg_id}] Segment code is empty."]

    try:
        tree = ast.parse(cleaned)
    except SyntaxError as exc:
        return [f"[{seg_id}] SyntaxError at line {exc.lineno}: {exc.msg}"]

    issues: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            issues.append(f"[{seg_id}] Line {node.lineno}: import statements are not allowed in segment code.")
        elif isinstance(node, ast.ClassDef):
            issues.append(f"[{seg_id}] Line {node.lineno}: class definitions are not allowed in segment code.")
        elif isinstance(node, (ast.Global, ast.Nonlocal, ast.Delete)):
            issues.append(f"[{seg_id}] Line {node.lineno}: global/nonlocal/del statements are not allowed in segment code.")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "construct":
            issues.append(f"[{seg_id}] Line {node.lineno}: defining construct() inside a segment is not allowed.")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALLS:
            issues.append(f"[{seg_id}] Line {node.lineno}: call to {node.func.id}() is not allowed.")
        elif isinstance(node, ast.Attribute) and (
            node.attr in FORBIDDEN_ATTRS
            or (node.attr.startswith("__") and node.attr.endswith("__"))
        ):
            issues.append(f"[{seg_id}] Line {node.lineno}: access to .{node.attr} is not allowed.")
        elif isinstance(node, ast.Name) and (
            node.id in FORBIDDEN_NAMES
            or (node.id.startswith("__") and node.id.endswith("__"))
        ):
            issues.append(f"[{seg_id}] Line {node.lineno}: reference to {node.id} is not allowed.")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and _DANGEROUS_TEX_RE.search(node.value):
            issues.append(f"[{seg_id}] Line {node.lineno}: unsafe TeX directive is not allowed in string literals.")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "to_edge":
            edge_arg = node.args[0] if node.args else None
            if edge_arg is None:
                for kw in node.keywords:
                    if kw.arg == "edge":
                        edge_arg = kw.value
                        break
            if isinstance(edge_arg, ast.Name) and edge_arg.id == "DOWN":
                issues.append(
                    f"[{seg_id}] Line {node.lineno}: .to_edge(DOWN, ...) is not allowed because the bottom area "
                    "is reserved for burned-in subtitles; place content at y >= -2.3."
                )

    return issues


def validate_script(script: VideoScript) -> None:
    """Validate all segments in a VideoScript and raise ValidationError on any failure."""
    all_issues: list[str] = []
    for seg in script.segments:
        all_issues.extend(validate_segment_code(seg.id, seg.code))
    if all_issues:
        raise ValidationError("\n".join(all_issues))


def append_outro_segment(script: VideoScript) -> VideoScript:
    """Append a standardized LearnStep thank-you outro segment if not already present."""
    if any(seg.id == OUTRO_SEGMENT_ID for seg in script.segments):
        return script
    return script.model_copy(
        update={
            "segments": [
                *script.segments,
                SegmentSpec(id=OUTRO_SEGMENT_ID, narration=OUTRO_NARRATION, code=OUTRO_CODE),
            ]
        }
    )


def build_scene_source(
    script: VideoScript,
    timings_filename: str = "timings.json",
    actual_timeline_filename: str = "actual_timeline.json",
    *,
    theme: str = "dark",
) -> str:
    """Assemble the complete Manim Scene Python source for all validated segments."""
    validate_script(script)
    palette = get_theme_palette(theme)

    call_lines: list[str] = []
    method_blocks: list[str] = []
    for seg in script.segments:
        method_name = f"_segment_{seg.id}"
        call_lines.append(f"        self._run_segment({json.dumps(seg.id)}, self.{method_name})")

        dedented_code = textwrap.dedent(seg.code).strip("\r\n")
        indented_body = textwrap.indent(dedented_code, "        ")
        method_blocks.append(f"    def {method_name}(self):\n{indented_body}")

    safe_title = script.title.replace('"""', "'").replace("\r", " ").replace("\n", " ").strip()
    header = f'''"""Auto-generated Manim scene for: {safe_title}"""

import math

import numpy as np
from manim import *

DEFAULT_FONT = {json.dumps(DEFAULT_FONT)}
BG_COLOR = {json.dumps(palette["BG_COLOR"])}
COLOR_TITLE = {json.dumps(palette["COLOR_TITLE"])}
COLOR_BODY = {json.dumps(palette["COLOR_BODY"])}
COLOR_PRIMARY = {json.dumps(palette["COLOR_PRIMARY"])}
COLOR_ACCENT = {json.dumps(palette["COLOR_ACCENT"])}
COLOR_RESULT = {json.dumps(palette["COLOR_RESULT"])}
COLOR_AUX = {json.dumps(palette["COLOR_AUX"])}
TIMINGS_FILENAME = {json.dumps(timings_filename)}
ACTUAL_TIMELINE_FILENAME = {json.dumps(actual_timeline_filename)}

_UNICODE_TRANS = str.maketrans({json.dumps(UNICODE_TEXT_MAP, ensure_ascii=True)})
_RAW_MANIM_TEXT = Text


def sanitize_manim_text(text: str) -> str:
    return str(text).translate(_UNICODE_TRANS)


def Text(text, *args, **kwargs):
    kwargs.setdefault("font", DEFAULT_FONT)
    return _RAW_MANIM_TEXT(sanitize_manim_text(text), *args, **kwargs)


def fit_in_box(mobject, box, pad=0.35):
    max_w = max(0.2, float(box.width) - pad)
    max_h = max(0.2, float(box.height) - pad)
    if mobject.width > max_w:
        mobject.scale_to_fit_width(max_w)
    if mobject.height > max_h:
        mobject.scale_to_fit_height(max_h)
    mobject.move_to(box.get_center())
    return mobject


class GeneratedLessonScene(Scene):
    """Lesson scene that dynamically aligns segment durations to measured TTS audio."""

    def construct(self):
        import json as _ls_json
        from pathlib import Path as _ls_Path

        self.camera.background_color = BG_COLOR
        base_dir = _ls_Path(__file__).resolve().parent
        timings_data = _ls_json.loads((base_dir / TIMINGS_FILENAME).read_text(encoding="utf-8"))
        self.segment_targets = {{
            item["id"]: float(item["target_duration"])
            for item in timings_data["segments"]
        }}
        self.state = {{}}
        self.actual_timeline = []

{chr(10).join(call_lines)}

        (base_dir / ACTUAL_TIMELINE_FILENAME).write_text(
            _ls_json.dumps({{"segments": self.actual_timeline}}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def _run_segment(self, seg_id: str, fn):
        start = float(self.time)
        fn()
        after_anim = float(self.time)
        anim_dur = max(0.0, after_anim - start)
        target = float(self.segment_targets[seg_id])
        wait_needed = round(target - anim_dur, 4)
        wait_added = 0.0
        if wait_needed > 0.02:
            self.wait(wait_needed)
            wait_added = max(0.0, round(float(self.time) - after_anim, 4))
        end = float(self.time)
        self.actual_timeline.append(
            {{
                "id": seg_id,
                "start_time": round(start, 4),
                "end_time": round(end, 4),
                "animation_duration": round(anim_dur, 4),
                "wait_added": wait_added,
                "target_duration": round(target, 4),
            }}
        )
'''

    source = header + "\n" + "\n\n".join(method_blocks) + "\n"
    try:
        ast.parse(source)
    except SyntaxError as exc:
        raise ValidationError(f"Assembled scene.py has a syntax error at line {exc.lineno}: {exc.msg}") from exc
    return source
