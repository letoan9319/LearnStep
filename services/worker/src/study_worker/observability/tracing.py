from dataclasses import dataclass
import re
import secrets

TRACEPARENT_RE = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
_ZERO_TRACE_ID = "0" * 32
_ZERO_SPAN_ID = "0" * 16


@dataclass(frozen=True)
class TraceContext:
    trace_id: str
    span_id: str
    parent_span_id: str
    trace_flags: str
    traceparent: str


def _random_hex(byte_length: int) -> str:
    value = secrets.token_hex(byte_length)
    if value == "0" * (byte_length * 2):
        return value[:-2] + "01"
    return value


def parse_traceparent(header: str | None) -> tuple[str, str, str] | None:
    if not header or not isinstance(header, str):
        return None
    match = TRACEPARENT_RE.match(header.strip().lower())
    if not match:
        return None
    trace_id, parent_span_id, trace_flags = match.groups()
    if trace_id == _ZERO_TRACE_ID or parent_span_id == _ZERO_SPAN_ID:
        return None
    return trace_id, parent_span_id, trace_flags


def create_trace_context(incoming: str | None = None) -> TraceContext:
    parsed = parse_traceparent(incoming)
    if parsed is not None:
        trace_id, parent_span_id, trace_flags = parsed
    else:
        trace_id = _random_hex(16)
        parent_span_id = ""
        trace_flags = "01"
    span_id = _random_hex(8)
    return TraceContext(
        trace_id=trace_id,
        span_id=span_id,
        parent_span_id=parent_span_id,
        trace_flags=trace_flags,
        traceparent=f"00-{trace_id}-{span_id}-{trace_flags}",
    )


def extract_job_trace(job: dict | None) -> TraceContext:
    if not isinstance(job, dict):
        return create_trace_context(None)
    payload = job.get("payload")
    raw = payload.get("traceparent") if isinstance(payload, dict) else None
    return create_trace_context(raw if isinstance(raw, str) else None)
