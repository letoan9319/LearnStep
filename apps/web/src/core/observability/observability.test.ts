import { describe, expect, it, vi } from "vitest";
import {
  buildOtlpLogsPayload,
  buildOtlpTracesPayload,
  exportExternalTelemetry,
  parseOtlpHeaders,
  parseSentryDsn,
} from "./otlp";
import { computeP95, createTelemetryCollector } from "./telemetry";
import {
  createChildSpan,
  createTraceContext,
  formatTraceHeaders,
  parseTraceparent,
  TRACEPARENT_RE,
} from "./trace";
import type { TelemetryEventPayload } from "./types";

describe("W3C trace context", () => {
  it("parses valid traceparent and rejects malformed or all-zero IDs", () => {
    const valid = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    expect(parseTraceparent(valid)).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      parentSpanId: "00f067aa0ba902b7",
      traceFlags: "01",
    });

    expect(parseTraceparent("invalid")).toBeNull();
    expect(parseTraceparent(`00-${"0".repeat(32)}-00f067aa0ba902b7-01`)).toBeNull();
    expect(parseTraceparent(`00-4bf92f3577b34da6a3ce929d0e0e4736-${"0".repeat(16)}-01`)).toBeNull();
  });

  it("propagates traceId, creates child spans, and formats headers", () => {
    const root = createTraceContext("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
    expect(root.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(root.parentSpanId).toBe("00f067aa0ba902b7");
    expect(root.spanId).not.toBe("00f067aa0ba902b7");
    expect(TRACEPARENT_RE.test(root.traceparent)).toBe(true);

    const child = createChildSpan(root);
    expect(child.traceId).toBe(root.traceId);
    expect(child.parentSpanId).toBe(root.spanId);
    expect(child.spanId).not.toBe(root.spanId);

    const headers = formatTraceHeaders(child);
    expect(headers["X-Trace-Id"]).toBe(root.traceId);
    expect(headers.traceparent).toBe(child.traceparent);

    const generated = createTraceContext(null);
    expect(generated.parentSpanId).toBe("");
    expect(TRACEPARENT_RE.test(generated.traceparent)).toBe(true);
  });
});

describe("TelemetryCollector", () => {
  it("computes p95, aggregates 1-minute buckets, separates 4xx vs 5xx, and notifies tripped flags", async () => {
    expect(computeP95([])).toBe(0);
    expect(computeP95([10, 20, 30, 40, 100])).toBe(100);

    let clock = Date.parse("2026-12-23T04:05:12.000Z");
    const ingestSink = vi.fn(async () => ({
      rollupsUpserted: 2,
      eventsInserted: 1,
      trippedFlags: ["ops.direct_deploy_chat"],
    }));
    const externalExporter = vi.fn(async () => undefined);
    const onFlagsTripped = vi.fn();

    const collector = createTelemetryCollector({
      now: () => clock,
      ingestSink,
      externalExporter,
      onFlagsTripped,
      logToConsole: false,
    });

    collector.recordMetric({
      source: "web_api",
      metricKey: "POST /api/conversations/:id/messages",
      flagKey: "ops.direct_deploy_chat",
      durationMs: 100,
      isClientError: true,
    });
    collector.recordMetric({
      source: "web_api",
      metricKey: "POST /api/conversations/:id/messages",
      flagKey: "ops.direct_deploy_chat",
      durationMs: 500,
      isServerError: true,
    });
    clock += 20_000;
    collector.recordFlagEvaluation("ops.direct_deploy_chat", true, "DEFAULT_ON");
    collector.recordEvent({
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "00f067aa0ba902b7",
      source: "web_api",
      severity: "error",
      event_name: "api.request.error",
      flag_key: "ops.direct_deploy_chat",
      status_code: 502,
      duration_ms: 500,
      message: "upstream error",
    });

    const result = await collector.flush({ prune: true });
    expect(result).toEqual({
      rollupsUpserted: 2,
      eventsInserted: 1,
      trippedFlags: ["ops.direct_deploy_chat"],
    });
    expect(onFlagsTripped).toHaveBeenCalledWith(["ops.direct_deploy_chat"]);

    const [rollups, events, prune] = ingestSink.mock.calls[0] as unknown as [
      Array<{
        bucket_start: string;
        source: string;
        total_count: number;
        error_count: number;
        client_error_count: number;
        duration_max_ms: number;
        duration_p95_ms: number;
      }>,
      TelemetryEventPayload[],
      boolean,
    ];
    expect(prune).toBe(true);
    expect(events).toHaveLength(1);
    const apiRollup = rollups.find((r) => r.source === "web_api");
    expect(apiRollup).toMatchObject({
      bucket_start: "2026-12-23T04:05:00.000Z",
      total_count: 2,
      error_count: 1,
      client_error_count: 1,
      duration_max_ms: 500,
      duration_p95_ms: 500,
    });
    expect(externalExporter).toHaveBeenCalledTimes(1);

    // Subsequent empty flush is a no-op.
    await collector.flush();
    expect(ingestSink).toHaveBeenCalledTimes(1);
  });

  it("never throws when ingestSink or externalExporter fails", async () => {
    const collector = createTelemetryCollector({
      ingestSink: vi.fn(async () => {
        throw new Error("DB down");
      }),
      externalExporter: vi.fn(async () => {
        throw new Error("OTLP down");
      }),
      logToConsole: false,
    });
    collector.recordMetric({ source: "web_api", metricKey: "GET /api/status", durationMs: 25 });
    const result = await collector.flush();
    expect(result).toEqual({ rollupsUpserted: 0, eventsInserted: 0, trippedFlags: [] });
  });
});

describe("OTLP, PostHog and Sentry exporters", () => {
  const sampleEvents: TelemetryEventPayload[] = [
    {
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "00f067aa0ba902b7",
      source: "web_api",
      severity: "info",
      event_name: "feature_flag.evaluation",
      flag_key: "ops.direct_deploy_chat",
      route_or_job: "POST /api/conversations/:id/messages",
      status_code: 202,
      duration_ms: 120,
      attributes: { variant: "enabled" },
      created_at: "2026-12-23T04:05:00.000Z",
    },
    {
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "11f067aa0ba902b8",
      source: "ai_provider",
      severity: "error",
      event_name: "provider.timeout",
      flag_key: "ops.direct_deploy_chat",
      error_type: "TimeoutError",
      message: "Deploy timed out",
      created_at: "2026-12-23T04:05:02.000Z",
    },
  ];

  it("parses OTLP headers and Sentry DSN safely", () => {
    expect(parseOtlpHeaders("Authorization=Bearer tok, x-custom=abc=123")).toEqual({
      Authorization: "Bearer tok",
      "x-custom": "abc=123",
    });
    expect(parseSentryDsn("https://pub123@o1.ingest.sentry.io/42")).toEqual({
      envelopeUrl: "https://o1.ingest.sentry.io/api/42/envelope/",
      publicKey: "pub123",
    });
    expect(parseSentryDsn("not-a-dsn")).toBeNull();
  });

  it("builds OTLP payloads with OpenTelemetry feature_flag semantic conventions", () => {
    const logs = buildOtlpLogsPayload(sampleEvents, "learnstep-web", "production");
    const firstAttrs = logs.resourceLogs[0].scopeLogs[0].logRecords[0].attributes;
    expect(firstAttrs).toContainEqual({
      key: "feature_flag.key",
      value: { stringValue: "ops.direct_deploy_chat" },
    });
    expect(firstAttrs).toContainEqual({
      key: "feature_flag.provider.name",
      value: { stringValue: "learnstep-supabase" },
    });
    expect(firstAttrs).toContainEqual({
      key: "feature_flag.variant",
      value: { stringValue: "enabled" },
    });

    const traces = buildOtlpTracesPayload(sampleEvents, "learnstep-web", "production");
    // Only the event with duration_ms produces a span.
    expect(traces.resourceSpans[0].scopeSpans[0].spans).toHaveLength(1);
    expect(traces.resourceSpans[0].scopeSpans[0].spans[0].traceId).toBe(
      "4bf92f3577b34da6a3ce929d0e0e4736",
    );
  });

  it("no-ops when env vars are unset and dispatches configured sinks without throwing", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    await exportExternalTelemetry(sampleEvents, { env: {}, fetchImpl: fetchMock as typeof fetch });
    expect(fetchMock).not.toHaveBeenCalled();

    await exportExternalTelemetry(sampleEvents, {
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com/",
        OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer secret",
        POSTHOG_API_KEY: "phc_test",
        SENTRY_DSN: "https://pub123@o1.ingest.sentry.io/42",
      },
      fetchImpl: fetchMock as typeof fetch,
    });

    const calledUrls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(calledUrls).toContain("https://otel.example.com/v1/logs");
    expect(calledUrls).toContain("https://otel.example.com/v1/traces");
    expect(calledUrls).toContain("https://us.i.posthog.com/batch/");
    // Sentry only receives error/critical events (1 of 2).
    const sentryCalls = calledUrls.filter((u) => u === "https://o1.ingest.sentry.io/api/42/envelope/");
    expect(sentryCalls).toHaveLength(1);
  });
});
