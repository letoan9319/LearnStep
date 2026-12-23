import type { TelemetryEventPayload, TelemetrySeverity } from "./types";

type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { boolValue: boolean };

type OtlpAttribute = {
  key: string;
  value: OtlpAnyValue;
};

export type ExternalExportOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof globalThis.fetch;
  serviceName?: string;
  environment?: string;
  timeoutMs?: number;
};

export function parseOtlpHeaders(raw?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) return headers;
  for (const part of raw.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key && value) {
      headers[key] = value;
    }
  }
  return headers;
}

function toOtlpValue(value: unknown): OtlpAnyValue | null {
  if (typeof value === "string") return { stringValue: value.slice(0, 500) };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return { intValue: String(Math.round(value)) };
  }
  return null;
}

function buildEventAttributes(event: TelemetryEventPayload): OtlpAttribute[] {
  const attrs: OtlpAttribute[] = [
    { key: "learnstep.source", value: { stringValue: event.source } },
    { key: "event.name", value: { stringValue: event.event_name } },
  ];

  if (event.flag_key) {
    // OpenTelemetry Feature Flag Semantic Conventions.
    attrs.push(
      { key: "feature_flag.key", value: { stringValue: event.flag_key } },
      { key: "feature_flag.provider.name", value: { stringValue: "learnstep-supabase" } },
    );
    const variant = event.attributes?.variant;
    if (variant !== undefined) {
      const ov = toOtlpValue(variant);
      if (ov) attrs.push({ key: "feature_flag.variant", value: ov });
    }
  }

  if (event.route_or_job) {
    attrs.push({ key: "url.path", value: { stringValue: event.route_or_job } });
  }
  if (typeof event.status_code === "number") {
    attrs.push({ key: "http.response.status_code", value: { intValue: String(event.status_code) } });
  }
  if (event.error_type) {
    attrs.push({ key: "error.type", value: { stringValue: event.error_type } });
  }
  if (event.attributes) {
    for (const [key, val] of Object.entries(event.attributes)) {
      if (key === "variant") continue;
      const ov = toOtlpValue(val);
      if (ov) attrs.push({ key, value: ov });
    }
  }
  return attrs;
}

function severityToOtlp(severity: TelemetrySeverity): { severityNumber: number; severityText: string } {
  switch (severity) {
    case "critical":
      return { severityNumber: 21, severityText: "FATAL" };
    case "error":
      return { severityNumber: 17, severityText: "ERROR" };
    case "warn":
      return { severityNumber: 13, severityText: "WARN" };
    default:
      return { severityNumber: 9, severityText: "INFO" };
  }
}

function toUnixNano(iso?: string): string {
  const ms = iso ? Date.parse(iso) : Date.now();
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return `${Math.round(safeMs)}000000`;
}

function buildResource(serviceName: string, environment: string) {
  return {
    attributes: [
      { key: "service.name", value: { stringValue: serviceName } },
      { key: "deployment.environment.name", value: { stringValue: environment } },
    ],
  };
}

export function buildOtlpLogsPayload(
  events: ReadonlyArray<TelemetryEventPayload>,
  serviceName = "learnstep-web",
  environment = "production",
) {
  return {
    resourceLogs: [
      {
        resource: buildResource(serviceName, environment),
        scopeLogs: [
          {
            scope: { name: "learnstep.observability" },
            logRecords: events.map((event) => {
              const sev = severityToOtlp(event.severity);
              return {
                timeUnixNano: toUnixNano(event.created_at),
                severityNumber: sev.severityNumber,
                severityText: sev.severityText,
                body: { stringValue: event.message || event.event_name },
                attributes: buildEventAttributes(event),
                ...(event.trace_id ? { traceId: event.trace_id } : {}),
                ...(event.span_id ? { spanId: event.span_id } : {}),
              };
            }),
          },
        ],
      },
    ],
  };
}

export function buildOtlpTracesPayload(
  events: ReadonlyArray<TelemetryEventPayload>,
  serviceName = "learnstep-web",
  environment = "production",
) {
  const spanEvents = events.filter(
    (event) => Boolean(event.trace_id) && typeof event.duration_ms === "number" && event.duration_ms >= 0,
  );
  return {
    resourceSpans: [
      {
        resource: buildResource(serviceName, environment),
        scopeSpans: [
          {
            scope: { name: "learnstep.observability" },
            spans: spanEvents.map((event) => {
              const endMs = event.created_at ? Date.parse(event.created_at) : Date.now();
              const safeEndMs = Number.isFinite(endMs) ? endMs : Date.now();
              const startMs = Math.max(0, safeEndMs - Math.round(event.duration_ms ?? 0));
              const isError = event.severity === "error" || event.severity === "critical";
              return {
                traceId: event.trace_id,
                spanId: event.span_id || "0000000000000001",
                ...(event.parent_span_id ? { parentSpanId: event.parent_span_id } : {}),
                name: event.route_or_job || event.event_name,
                kind: 2,
                startTimeUnixNano: `${Math.round(startMs)}000000`,
                endTimeUnixNano: `${Math.round(safeEndMs)}000000`,
                attributes: buildEventAttributes(event),
                status: { code: isError ? 2 : 1 },
                traceFlags: 1,
              };
            }),
          },
        ],
      },
    ],
  };
}

export function parseSentryDsn(dsn: string): { envelopeUrl: string; publicKey: string } | null {
  try {
    const parsed = new URL(dsn.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const publicKey = parsed.username;
    const projectId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
    if (!publicKey || !projectId || !parsed.host) return null;
    return {
      envelopeUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

export async function exportExternalTelemetry(
  events: ReadonlyArray<TelemetryEventPayload>,
  options: ExternalExportOptions = {},
): Promise<void> {
  if (events.length === 0) return;

  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return;

  const serviceName = options.serviceName ?? env.OTEL_SERVICE_NAME?.trim() ?? "learnstep-web";
  const environment = options.environment ?? env.VERCEL_ENV?.trim() ?? env.NODE_ENV?.trim() ?? "development";
  const timeoutMs = options.timeoutMs ?? 3000;

  const tasks: Promise<unknown>[] = [];

  const otlpEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/+$/, "");
  if (otlpEndpoint) {
    const otlpHeaders = {
      "Content-Type": "application/json",
      ...parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
    };
    tasks.push(
      fetchImpl(`${otlpEndpoint}/v1/logs`, {
        method: "POST",
        headers: otlpHeaders,
        body: JSON.stringify(buildOtlpLogsPayload(events, serviceName, environment)),
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
    const tracePayload = buildOtlpTracesPayload(events, serviceName, environment);
    if (tracePayload.resourceSpans[0].scopeSpans[0].spans.length > 0) {
      tasks.push(
        fetchImpl(`${otlpEndpoint}/v1/traces`, {
          method: "POST",
          headers: otlpHeaders,
          body: JSON.stringify(tracePayload),
          signal: AbortSignal.timeout(timeoutMs),
        }),
      );
    }
  }

  const posthogKey = env.POSTHOG_API_KEY?.trim();
  if (posthogKey) {
    const posthogHost = (env.POSTHOG_HOST?.trim() || "https://us.i.posthog.com").replace(/\/+$/, "");
    tasks.push(
      fetchImpl(`${posthogHost}/batch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: posthogKey,
          batch: events.map((event) => ({
            event: event.event_name,
            distinct_id: event.user_id || serviceName,
            timestamp: event.created_at || new Date().toISOString(),
            properties: {
              source: event.source,
              severity: event.severity,
              trace_id: event.trace_id || undefined,
              route_or_job: event.route_or_job || undefined,
              status_code: event.status_code ?? undefined,
              duration_ms: event.duration_ms ?? undefined,
              ...(event.flag_key ? { "feature_flag.key": event.flag_key } : {}),
              ...event.attributes,
            },
          })),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
  }

  const sentryDsnRaw = env.SENTRY_DSN?.trim();
  if (sentryDsnRaw) {
    const sentryTarget = parseSentryDsn(sentryDsnRaw);
    const errorEvents = events.filter((event) => event.severity === "error" || event.severity === "critical");
    if (sentryTarget && errorEvents.length > 0) {
      for (const event of errorEvents.slice(0, 10)) {
        const envelopeHeader = JSON.stringify({ sent_at: new Date().toISOString() });
        const itemHeader = JSON.stringify({ type: "event" });
        const itemPayload = JSON.stringify({
          level: event.severity === "critical" ? "fatal" : "error",
          platform: "javascript",
          environment,
          logger: serviceName,
          message: event.message || event.event_name,
          tags: {
            source: event.source,
            ...(event.trace_id ? { trace_id: event.trace_id } : {}),
            ...(event.flag_key ? { flag_key: event.flag_key } : {}),
            ...(event.error_type ? { error_type: event.error_type } : {}),
          },
          extra: {
            route_or_job: event.route_or_job ?? null,
            status_code: event.status_code ?? null,
            duration_ms: event.duration_ms ?? null,
            attributes: event.attributes ?? {},
          },
        });
        tasks.push(
          fetchImpl(sentryTarget.envelopeUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/x-sentry-envelope",
              "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${sentryTarget.publicKey}`,
            },
            body: `${envelopeHeader}\n${itemHeader}\n${itemPayload}`,
            signal: AbortSignal.timeout(timeoutMs),
          }),
        );
      }
    }
  }

  if (tasks.length === 0) return;
  await Promise.allSettled(tasks);
}
