from collections.abc import Callable, Sequence
from datetime import datetime, timezone
import math
import threading
import time

import httpx
from psycopg.types.json import Jsonb

from .tracing import TraceContext

_MAX_LATENCY_SAMPLES = 64
_MAX_STORED_EVENTS = 100


def compute_p95(samples: Sequence[int]) -> int:
    if not samples:
        return 0
    ordered = sorted(samples)
    idx = min(len(ordered) - 1, max(0, math.ceil(len(ordered) * 0.95) - 1))
    return max(0, int(round(ordered[idx])))


def parse_otlp_headers(raw: str | None) -> dict[str, str]:
    headers: dict[str, str] = {}
    if not raw:
        return headers
    for part in raw.split(","):
        if "=" not in part:
            continue
        key, value = part.split("=", 1)
        key = key.strip()
        value = value.strip()
        if key and value:
            headers[key] = value
    return headers


def _minute_bucket_iso(ts: float) -> str:
    bucket_sec = math.floor(ts / 60.0) * 60
    return datetime.fromtimestamp(bucket_sec, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _to_otlp_value(value: object) -> dict | None:
    if isinstance(value, bool):
        return {"boolValue": value}
    if isinstance(value, str):
        return {"stringValue": value[:500]}
    if isinstance(value, (int, float)) and math.isfinite(value):
        return {"intValue": str(int(round(value)))}
    return None


def _build_event_attributes(event: dict) -> list[dict]:
    attrs = [
        {"key": "learnstep.source", "value": {"stringValue": str(event.get("source") or "worker")}},
        {"key": "event.name", "value": {"stringValue": str(event.get("event_name") or "")}},
    ]
    flag_key = event.get("flag_key")
    if flag_key:
        attrs.extend(
            [
                {"key": "feature_flag.key", "value": {"stringValue": str(flag_key)}},
                {"key": "feature_flag.provider.name", "value": {"stringValue": "learnstep-supabase"}},
            ]
        )
        raw_attrs = event.get("attributes") or {}
        if isinstance(raw_attrs, dict) and "variant" in raw_attrs:
            ov = _to_otlp_value(raw_attrs["variant"])
            if ov is not None:
                attrs.append({"key": "feature_flag.variant", "value": ov})
    if event.get("route_or_job"):
        attrs.append({"key": "learnstep.job", "value": {"stringValue": str(event["route_or_job"])}})
    if event.get("error_type"):
        attrs.append({"key": "error.type", "value": {"stringValue": str(event["error_type"])}})
    raw_attrs = event.get("attributes") or {}
    if isinstance(raw_attrs, dict):
        for key, value in raw_attrs.items():
            if key == "variant":
                continue
            ov = _to_otlp_value(value)
            if ov is not None:
                attrs.append({"key": str(key), "value": ov})
    return attrs


def _severity_to_otlp(severity: str) -> tuple[int, str]:
    if severity == "critical":
        return 21, "FATAL"
    if severity == "error":
        return 17, "ERROR"
    if severity == "warn":
        return 13, "WARN"
    return 9, "INFO"


def _to_unix_nano(iso_ts: str | None) -> str:
    try:
        ms = int(datetime.fromisoformat((iso_ts or "").replace("Z", "+00:00")).timestamp() * 1000)
    except Exception:
        ms = int(time.time() * 1000)
    return f"{ms}000000"


def _resource(service_name: str, environment: str) -> dict:
    return {
        "attributes": [
            {"key": "service.name", "value": {"stringValue": service_name}},
            {"key": "deployment.environment.name", "value": {"stringValue": environment}},
        ]
    }


def build_otlp_logs_payload(
    events: Sequence[dict],
    service_name: str = "learnstep-worker",
    environment: str = "production",
) -> dict:
    records = []
    for event in events:
        sev_num, sev_text = _severity_to_otlp(str(event.get("severity") or "info"))
        record = {
            "timeUnixNano": _to_unix_nano(event.get("created_at")),
            "severityNumber": sev_num,
            "severityText": sev_text,
            "body": {"stringValue": str(event.get("message") or event.get("event_name") or "")},
            "attributes": _build_event_attributes(event),
        }
        if event.get("trace_id"):
            record["traceId"] = event["trace_id"]
        if event.get("span_id"):
            record["spanId"] = event["span_id"]
        records.append(record)
    return {
        "resourceLogs": [
            {
                "resource": _resource(service_name, environment),
                "scopeLogs": [{"scope": {"name": "learnstep.worker.observability"}, "logRecords": records}],
            }
        ]
    }


def build_otlp_traces_payload(
    events: Sequence[dict],
    service_name: str = "learnstep-worker",
    environment: str = "production",
) -> dict:
    spans = []
    for event in events:
        trace_id = event.get("trace_id")
        duration_ms = event.get("duration_ms")
        if not trace_id or duration_ms is None:
            continue
        try:
            end_ms = int(datetime.fromisoformat(str(event.get("created_at") or "").replace("Z", "+00:00")).timestamp() * 1000)
        except Exception:
            end_ms = int(time.time() * 1000)
        dur = max(0, int(duration_ms))
        start_ms = max(0, end_ms - dur)
        is_error = event.get("severity") in ("error", "critical")
        span = {
            "traceId": trace_id,
            "spanId": event.get("span_id") or "0000000000000001",
            "name": str(event.get("route_or_job") or event.get("event_name") or "worker.job"),
            "kind": 5,
            "startTimeUnixNano": f"{start_ms}000000",
            "endTimeUnixNano": f"{end_ms}000000",
            "attributes": _build_event_attributes(event),
            "status": {"code": 2 if is_error else 1},
            "traceFlags": 1,
        }
        if event.get("parent_span_id"):
            span["parentSpanId"] = event["parent_span_id"]
        spans.append(span)
    return {
        "resourceSpans": [
            {
                "resource": _resource(service_name, environment),
                "scopeSpans": [{"scope": {"name": "learnstep.worker.observability"}, "spans": spans}],
            }
        ]
    }


class WorkerTelemetryCollector:
    def __init__(
        self,
        *,
        on_flags_tripped: Callable[[list[str]], None] | None = None,
        clock: Callable[[], float] = time.time,
        max_events: int = _MAX_STORED_EVENTS,
    ):
        self._lock = threading.Lock()
        self._on_flags_tripped = on_flags_tripped
        self._clock = clock
        self._max_events = max_events
        self._rollups: dict[tuple[str, str, str, str], dict] = {}
        self._events: list[dict] = []

    def record_metric(
        self,
        source: str,
        metric_key: str,
        *,
        flag_key: str = "",
        duration_ms: int = 0,
        is_server_error: bool = False,
        is_client_error: bool = False,
        meta: dict | None = None,
        at_ts: float | None = None,
    ) -> None:
        bucket = _minute_bucket_iso(self._clock() if at_ts is None else at_ts)
        clean_flag = str(flag_key or "")[:80]
        clean_metric = str(metric_key)[:120]
        dur = max(0, int(duration_ms))
        key = (bucket, source, clean_metric, clean_flag)
        with self._lock:
            acc = self._rollups.get(key)
            if acc is None:
                acc = {
                    "bucket_start": bucket,
                    "source": source,
                    "metric_key": clean_metric,
                    "flag_key": clean_flag,
                    "total_count": 0,
                    "error_count": 0,
                    "client_error_count": 0,
                    "duration_sum_ms": 0,
                    "duration_max_ms": 0,
                    "samples": [],
                    "meta": {},
                }
                self._rollups[key] = acc
            acc["total_count"] += 1
            if is_server_error:
                acc["error_count"] += 1
            if is_client_error:
                acc["client_error_count"] += 1
            acc["duration_sum_ms"] += dur
            if dur > acc["duration_max_ms"]:
                acc["duration_max_ms"] = dur
            if dur > 0:
                if len(acc["samples"]) < _MAX_LATENCY_SAMPLES:
                    acc["samples"].append(dur)
                else:
                    acc["samples"][acc["total_count"] % _MAX_LATENCY_SAMPLES] = dur
            if meta:
                acc["meta"].update(meta)

    def record_flag_evaluation(
        self,
        flag_key: str,
        enabled: bool,
        reason: str,
        *,
        at_ts: float | None = None,
    ) -> None:
        self.record_metric(
            "feature_flag",
            "enabled" if enabled else "disabled",
            flag_key=flag_key,
            meta={"last_reason": reason},
            at_ts=at_ts,
        )

    def record_event(
        self,
        source: str,
        severity: str,
        event_name: str,
        *,
        trace: TraceContext | None = None,
        flag_key: str | None = None,
        route_or_job: str | None = None,
        status_code: int | None = None,
        duration_ms: int | None = None,
        user_id: str | None = None,
        error_type: str | None = None,
        message: str = "",
        attributes: dict | None = None,
    ) -> None:
        now_iso = datetime.fromtimestamp(self._clock(), tz=timezone.utc).isoformat().replace("+00:00", "Z")
        entry = {
            "trace_id": trace.trace_id if trace else "",
            "span_id": trace.span_id if trace else "",
            "parent_span_id": trace.parent_span_id if trace else "",
            "source": source,
            "severity": severity,
            "event_name": str(event_name)[:120],
            "flag_key": str(flag_key)[:80] if flag_key else None,
            "route_or_job": str(route_or_job)[:160] if route_or_job else None,
            "status_code": status_code,
            "duration_ms": max(0, int(duration_ms)) if duration_ms is not None else None,
            "user_id": str(user_id) if user_id else None,
            "error_type": str(error_type)[:120] if error_type else None,
            "message": str(message or "")[:500],
            "attributes": attributes if isinstance(attributes, dict) else {},
            "created_at": now_iso,
        }
        with self._lock:
            if len(self._events) >= self._max_events:
                self._events.pop(0)
            self._events.append(entry)

    def _drain(self) -> tuple[list[dict], list[dict]]:
        with self._lock:
            rollups = []
            for acc in self._rollups.values():
                rollups.append(
                    {
                        "bucket_start": acc["bucket_start"],
                        "source": acc["source"],
                        "metric_key": acc["metric_key"],
                        "flag_key": acc["flag_key"],
                        "total_count": acc["total_count"],
                        "error_count": acc["error_count"],
                        "client_error_count": acc["client_error_count"],
                        "duration_sum_ms": acc["duration_sum_ms"],
                        "duration_max_ms": acc["duration_max_ms"],
                        "duration_p95_ms": compute_p95(acc["samples"]),
                        "meta": acc["meta"],
                    }
                )
            events = list(self._events)
            self._rollups.clear()
            self._events.clear()
            return rollups, events

    def flush_to_conn(
        self,
        conn,
        *,
        prune: bool = False,
        otlp_endpoint: str = "",
        otlp_headers: str = "",
        service_name: str = "learnstep-worker",
        environment: str = "production",
        http_post=None,
    ) -> dict:
        rollups, events = self._drain()
        if not rollups and not events:
            return {"rollups_upserted": 0, "events_inserted": 0, "tripped_flags": []}

        result = {"rollups_upserted": 0, "events_inserted": 0, "tripped_flags": []}
        try:
            row = conn.execute(
                "select public.app_ingest_telemetry_batch(%s::jsonb, %s::jsonb, %s) as result",
                (Jsonb(rollups), Jsonb(events), bool(prune)),
            ).fetchone()
            payload = row.get("result") if isinstance(row, dict) else None
            if isinstance(payload, dict):
                tripped = [str(item) for item in (payload.get("tripped_flags") or [])]
                result = {
                    "rollups_upserted": int(payload.get("rollups_upserted") or 0),
                    "events_inserted": int(payload.get("events_inserted") or 0),
                    "tripped_flags": tripped,
                }
                if tripped and self._on_flags_tripped is not None:
                    self._on_flags_tripped(tripped)
        except Exception:
            pass

        endpoint = (otlp_endpoint or "").strip().rstrip("/")
        if endpoint and events:
            poster = http_post or httpx.post
            headers = {"Content-Type": "application/json", **parse_otlp_headers(otlp_headers)}
            try:
                poster(
                    f"{endpoint}/v1/logs",
                    headers=headers,
                    json=build_otlp_logs_payload(events, service_name, environment),
                    timeout=3.0,
                )
            except Exception:
                pass
            trace_payload = build_otlp_traces_payload(events, service_name, environment)
            if trace_payload["resourceSpans"][0]["scopeSpans"][0]["spans"]:
                try:
                    poster(
                        f"{endpoint}/v1/traces",
                        headers=headers,
                        json=trace_payload,
                        timeout=3.0,
                    )
                except Exception:
                    pass

        return result
