import hashlib
import json
from types import SimpleNamespace

import pytest

from study_worker import main as worker_main
from study_worker.observability import (
    FEATURE_FLAG_KEYS,
    TRACEPARENT_RE,
    WorkerFeatureFlagRegistry,
    WorkerTelemetryCollector,
    build_otlp_logs_payload,
    build_otlp_traces_payload,
    compute_p95,
    compute_rollout_bucket,
    create_trace_context,
    evaluate_flag_rule,
    extract_job_trace,
    parse_env_flag_overrides,
    parse_traceparent,
)
from study_worker.openrouter import ProviderError
from study_worker.runtime import build_worker_metrics_snapshot


def test_w3c_traceparent_parsing_and_job_extraction():
    valid = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    assert parse_traceparent(valid) == (
        "4bf92f3577b34da6a3ce929d0e0e4736",
        "00f067aa0ba902b7",
        "01",
    )
    assert parse_traceparent("invalid") is None
    assert parse_traceparent(f"00-{'0' * 32}-00f067aa0ba902b7-01") is None
    assert parse_traceparent(f"00-4bf92f3577b34da6a3ce929d0e0e4736-{'0' * 16}-01") is None

    ctx = extract_job_trace({"id": "j1", "payload": {"traceparent": valid}})
    assert ctx.trace_id == "4bf92f3577b34da6a3ce929d0e0e4736"
    assert ctx.parent_span_id == "00f067aa0ba902b7"
    assert ctx.span_id != "00f067aa0ba902b7"
    assert TRACEPARENT_RE.match(ctx.traceparent)

    fallback = create_trace_context(None)
    assert fallback.parent_span_id == ""
    assert TRACEPARENT_RE.match(fallback.traceparent)


def test_rollout_bucket_sha256_parity_and_env_overrides():
    assert len(FEATURE_FLAG_KEYS) == 17
    for flag_key, uid in (
        ("feature.study_studio", "11111111-1111-1111-1111-111111111111"),
        ("ops.direct_deploy_chat", "22222222-2222-2222-2222-222222222222"),
        ("feature.study_groups", None),
    ):
        digest = hashlib.sha256(f"{flag_key}:{uid or ''}".encode("utf-8")).digest()
        expected = int.from_bytes(digest[:4], "big") % 100
        assert compute_rollout_bucket(flag_key, uid) == expected

    parsed = parse_env_flag_overrides(
        {
            "FEATURE_FLAGS_OVERRIDE": json.dumps(
                {"ops.studio_video": False, "ops.chat_web_search": True, "unknown.flag": False}
            ),
            "FEATURE_FLAG_OPS_CHAT_WEB_SEARCH": "0",
        }
    )
    assert parsed == {"ops.studio_video": False, "ops.chat_web_search": False}

    malformed = parse_env_flag_overrides({"FEATURE_FLAGS_OVERRIDE": "{bad"})
    assert malformed == {}


def test_evaluate_flag_rule_precedence_and_registry_cache():
    user_a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    bucket_a = compute_rollout_bucket("ops.studio_video", user_a)

    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "tripped_at": "2026-12-23T00:00:00Z", "enabled": False},
        "ops.studio_video",
        user_id=user_a,
        env_overrides={"ops.studio_video": True},
    ) == (True, "ENV_OVERRIDE")

    assert evaluate_flag_rule(None, "ops.studio_video", user_id=user_a) == (True, "FALLBACK_DEFAULT")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "tripped_at": "2026-12-23T00:00:00Z", "enabled": True},
        "ops.studio_video",
        user_id=user_a,
    ) == (False, "AUTO_KILL_SWITCH")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "enabled": False, "allow_user_ids": [user_a]},
        "ops.studio_video",
        user_id=user_a,
    ) == (False, "DISABLED")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "enabled": True, "allow_user_ids": [user_a], "deny_user_ids": [user_a]},
        "ops.studio_video",
        user_id=user_a,
    ) == (False, "DENY_LIST")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "enabled": True, "allow_user_ids": [user_a], "allowed_roles": ["lecturer"]},
        "ops.studio_video",
        user_id=user_a,
        roles=[],
    ) == (True, "ALLOW_LIST")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "enabled": True, "allowed_roles": ["lecturer"]},
        "ops.studio_video",
        user_id=user_a,
        roles=[],
    ) == (False, "ROLE_MISMATCH")
    assert evaluate_flag_rule(
        {"key": "ops.studio_video", "enabled": True, "rollout_percentage": min(99, bucket_a + 1)},
        "ops.studio_video",
        user_id=user_a,
    ) == (True, "ROLLOUT_INCLUDED")
    if bucket_a > 0:
        assert evaluate_flag_rule(
            {"key": "ops.studio_video", "enabled": True, "rollout_percentage": bucket_a},
            "ops.studio_video",
            user_id=user_a,
        ) == (False, "ROLLOUT_EXCLUDED")

    calls = 0

    class FakeConn:
        def execute(self, _sql):
            nonlocal calls
            calls += 1
            return SimpleNamespace(
                fetchone=lambda: {"rules": [{"key": "ops.studio_video", "enabled": False, "version": 3}]}
            )

    now = [100.0]
    registry = WorkerFeatureFlagRegistry(ttl_seconds=15.0, clock=lambda: now[0], env_provider=lambda: {})
    assert registry.sync_from_conn(FakeConn()) is True
    assert registry.snapshot_version == 3
    assert registry.is_enabled("ops.studio_video") is False
    registry.sync_if_stale(FakeConn())
    assert calls == 1
    registry.invalidate()
    registry.sync_if_stale(FakeConn())
    assert calls == 2

    class BrokenConn:
        def execute(self, _sql):
            raise RuntimeError("DB down")

    assert registry.sync_from_conn(BrokenConn()) is False
    assert registry.is_enabled("ops.studio_video") is False


def test_telemetry_collector_flush_otlp_and_trip_callback():
    assert compute_p95([]) == 0
    assert compute_p95([10, 20, 30, 40, 100]) == 100

    tripped = []
    collector = WorkerTelemetryCollector(
        on_flags_tripped=lambda keys: tripped.extend(keys),
        clock=lambda: 1700000012.0,
    )
    trace = create_trace_context("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
    collector.record_metric("worker", "chat", duration_ms=100, is_client_error=True)
    collector.record_metric("worker", "chat", duration_ms=500, is_server_error=True)
    collector.record_flag_evaluation("ops.studio_video", True, "DEFAULT_ON")
    collector.record_event(
        "worker",
        "error",
        "worker.provider_failed",
        trace=trace,
        flag_key="ops.studio_video",
        route_or_job="video",
        duration_ms=500,
        error_type="ProviderError",
        message="render failed",
        attributes={"variant": "enabled"},
    )

    executed = []
    posted = []

    class FakeConn:
        def execute(self, sql, params=()):
            executed.append((sql, params))
            return SimpleNamespace(
                fetchone=lambda: {
                    "result": {
                        "rollups_upserted": 2,
                        "events_inserted": 1,
                        "tripped_flags": ["ops.studio_video"],
                    }
                }
            )

    def fake_post(url, **kwargs):
        posted.append((url, kwargs))
        return SimpleNamespace(status_code=200)

    res = collector.flush_to_conn(
        FakeConn(),
        prune=True,
        otlp_endpoint="https://otel.example.com/",
        otlp_headers="Authorization=Bearer tok",
        http_post=fake_post,
    )
    assert res["tripped_flags"] == ["ops.studio_video"]
    assert tripped == ["ops.studio_video"]
    assert len(executed) == 1
    assert "app_ingest_telemetry_batch" in executed[0][0]

    assert [u for u, _ in posted] == [
        "https://otel.example.com/v1/logs",
        "https://otel.example.com/v1/traces",
    ]
    sample_events = posted[0][1]["json"]["resourceLogs"][0]["scopeLogs"][0]["logRecords"][0]["attributes"]
    assert {"key": "feature_flag.key", "value": {"stringValue": "ops.studio_video"}} in sample_events
    assert {"key": "feature_flag.provider.name", "value": {"stringValue": "learnstep-supabase"}} in sample_events
    assert build_otlp_logs_payload([])["resourceLogs"][0]["scopeLogs"][0]["logRecords"] == []
    assert build_otlp_traces_payload([])["resourceSpans"][0]["scopeSpans"][0]["spans"] == []


def test_heartbeat_writes_metrics_snapshot_when_provider_set(monkeypatch):
    seen = []

    class FakeConn:
        closed = False

        def execute(self, sql, params=()):
            if "insert into public.worker_heartbeats" in sql:
                seen.append((sql, params))
            return SimpleNamespace(fetchone=lambda: None)

        def close(self):
            self.closed = True

    monkeypatch.setattr(worker_main, "connect", lambda _s, **_kw: FakeConn())

    class TickStop:
        def __init__(self):
            self.remaining = 1

        def is_set(self):
            return self.remaining <= 0

        def wait(self, _s):
            self.remaining -= 1
            return self.remaining <= 0

    hb = worker_main.Heartbeat(
        SimpleNamespace(database_url="db", ai_provider="deploy", chat_fallback="ollama")
    )
    hb.set_metrics_provider(
        lambda: build_worker_metrics_snapshot(
            lane_active={"fast": 1, "ingest": 0, "video": 0},
            lane_limits={"fast": 4, "ingest": 1, "video": 1},
            gpu_slots=1,
            jobs_completed=5,
            jobs_failed=1,
            flag_version=2,
        )
    )
    hb.stopped = TickStop()
    hb.run()

    assert len(seen) == 1
    assert "metrics" in seen[0][0]
    assert len(seen[0][1]) == 4
    assert seen[0][1][3].obj["jobs_completed"] == 5


def test_pipeline_video_respects_ops_studio_video_kill_switch(monkeypatch):
    monkeypatch.setattr(worker_main, "guard", lambda *_a, **_kw: None)
    flags = WorkerFeatureFlagRegistry(env_provider=lambda: {"FEATURE_FLAG_OPS_STUDIO_VIDEO": "false"})

    class FakeConn:
        def execute(self, _sql, _params=()):
            return SimpleNamespace(fetchone=lambda: {"id": "item-1", "status": "queued"})

    pipeline = worker_main.Pipeline.__new__(worker_main.Pipeline)
    pipeline.settings = SimpleNamespace(r2_configured=True, video_pipeline_quality="m")
    pipeline.conn = FakeConn()
    pipeline.r2 = object()
    pipeline.flags = flags
    pipeline.telemetry = WorkerTelemetryCollector()

    with pytest.raises(ProviderError, match="tạm ngưng"):
        pipeline.video(
            {
                "id": "job-1",
                "user_id": "u1",
                "kind": "video",
                "payload": {"studio_item_id": "item-1", "topic": "Đạo hàm"},
            }
        )
