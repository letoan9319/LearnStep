import { exportExternalTelemetry } from "./otlp";
import type {
  TelemetryEventPayload,
  TelemetryRollupPayload,
  TelemetrySource,
} from "./types";

const MAX_LATENCY_SAMPLES = 64;

type RollupAccumulator = {
  bucket_start: string;
  source: TelemetrySource;
  metric_key: string;
  flag_key: string;
  total_count: number;
  error_count: number;
  client_error_count: number;
  duration_sum_ms: number;
  duration_max_ms: number;
  samples: number[];
  meta: Record<string, unknown>;
};

export type MetricInput = {
  source: TelemetrySource;
  metricKey: string;
  flagKey?: string;
  durationMs?: number;
  isServerError?: boolean;
  isClientError?: boolean;
  meta?: Record<string, unknown>;
  atMs?: number;
};

export type TelemetryFlushResult = {
  rollupsUpserted: number;
  eventsInserted: number;
  trippedFlags: string[];
};

export type TelemetryIngestSink = (
  rollups: TelemetryRollupPayload[],
  events: TelemetryEventPayload[],
  prune: boolean,
) => Promise<TelemetryFlushResult>;

export type TelemetryCollectorOptions = {
  flushIntervalMs?: number;
  maxRollupKeys?: number;
  maxBufferedEvents?: number;
  maxStoredEvents?: number;
  now?: () => number;
  ingestSink?: TelemetryIngestSink;
  externalExporter?: (events: ReadonlyArray<TelemetryEventPayload>) => Promise<void>;
  onFlagsTripped?: (keys: string[]) => void;
  logToConsole?: boolean;
};

export function computeP95(samples: ReadonlyArray<number>): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return Math.max(0, Math.round(sorted[idx]));
}

function minuteBucketIso(ms: number): string {
  return new Date(Math.floor(ms / 60_000) * 60_000).toISOString();
}

async function defaultIngestSink(
  rollups: TelemetryRollupPayload[],
  events: TelemetryEventPayload[],
  prune: boolean,
): Promise<TelemetryFlushResult> {
  if (process.env.VITEST === "true" && process.env.LEARNSTEP_ENABLE_TEST_TELEMETRY !== "1") {
    return { rollupsUpserted: 0, eventsInserted: 0, trippedFlags: [] };
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { rollupsUpserted: 0, eventsInserted: 0, trippedFlags: [] };
  }
  const { serviceClient } = await import("@/core/supabase-server");
  const { data, error } = await serviceClient().rpc("app_ingest_telemetry_batch", {
    p_rollups: rollups,
    p_events: events,
    p_prune: prune,
  });
  if (error) throw error;
  const payload = (data ?? {}) as {
    rollups_upserted?: number;
    events_inserted?: number;
    tripped_flags?: string[];
  };
  return {
    rollupsUpserted: typeof payload.rollups_upserted === "number" ? payload.rollups_upserted : 0,
    eventsInserted: typeof payload.events_inserted === "number" ? payload.events_inserted : 0,
    trippedFlags: Array.isArray(payload.tripped_flags)
      ? payload.tripped_flags.filter((item): item is string => typeof item === "string")
      : [],
  };
}

export class TelemetryCollector {
  private readonly flushIntervalMs: number;
  private readonly maxRollupKeys: number;
  private readonly maxBufferedEvents: number;
  private readonly maxStoredEvents: number;
  private readonly now: () => number;
  private readonly ingestSink: TelemetryIngestSink;
  private readonly externalExporter: (events: ReadonlyArray<TelemetryEventPayload>) => Promise<void>;
  private readonly logToConsole: boolean;
  private onFlagsTripped?: (keys: string[]) => void;

  private rollups = new Map<string, RollupAccumulator>();
  private events: TelemetryEventPayload[] = [];
  private lastFlushAt: number;
  private inflightFlush: Promise<TelemetryFlushResult> | null = null;

  constructor(options: TelemetryCollectorOptions = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? 15_000;
    this.maxRollupKeys = options.maxRollupKeys ?? 25;
    this.maxBufferedEvents = options.maxBufferedEvents ?? 20;
    this.maxStoredEvents = options.maxStoredEvents ?? 100;
    this.now = options.now ?? Date.now;
    this.ingestSink = options.ingestSink ?? defaultIngestSink;
    this.externalExporter = options.externalExporter ?? ((items) => exportExternalTelemetry(items));
    this.onFlagsTripped = options.onFlagsTripped;
    this.logToConsole = options.logToConsole ?? process.env.VITEST !== "true";
    this.lastFlushAt = this.now();
  }

  setOnFlagsTripped(handler: (keys: string[]) => void): void {
    this.onFlagsTripped = handler;
  }

  recordMetric(input: MetricInput): void {
    const ms = input.atMs ?? this.now();
    const bucket = minuteBucketIso(ms);
    const flagKey = (input.flagKey ?? "").slice(0, 80);
    const metricKey = input.metricKey.slice(0, 120);
    const key = `${bucket}|${input.source}|${metricKey}|${flagKey}`;
    const duration = Math.max(0, Math.round(input.durationMs ?? 0));

    let acc = this.rollups.get(key);
    if (!acc) {
      acc = {
        bucket_start: bucket,
        source: input.source,
        metric_key: metricKey,
        flag_key: flagKey,
        total_count: 0,
        error_count: 0,
        client_error_count: 0,
        duration_sum_ms: 0,
        duration_max_ms: 0,
        samples: [],
        meta: {},
      };
      this.rollups.set(key, acc);
    }

    acc.total_count += 1;
    if (input.isServerError) acc.error_count += 1;
    if (input.isClientError) acc.client_error_count += 1;
    acc.duration_sum_ms += duration;
    if (duration > acc.duration_max_ms) acc.duration_max_ms = duration;
    if (duration > 0) {
      if (acc.samples.length < MAX_LATENCY_SAMPLES) {
        acc.samples.push(duration);
      } else {
        acc.samples[acc.total_count % MAX_LATENCY_SAMPLES] = duration;
      }
    }
    if (input.meta) {
      acc.meta = { ...acc.meta, ...input.meta };
    }
  }

  recordFlagEvaluation(
    flagKey: string,
    enabled: boolean,
    reason: string,
    atMs?: number,
  ): void {
    this.recordMetric({
      source: "feature_flag",
      metricKey: enabled ? "enabled" : "disabled",
      flagKey,
      meta: { last_reason: reason },
      atMs,
    });
  }

  recordEvent(event: TelemetryEventPayload): void {
    const normalized: TelemetryEventPayload = {
      ...event,
      created_at: event.created_at ?? new Date(this.now()).toISOString(),
      message: (event.message ?? "").slice(0, 500),
      attributes: event.attributes ?? {},
    };

    if (this.events.length >= this.maxStoredEvents) {
      this.events.shift();
    }
    this.events.push(normalized);

    if (this.logToConsole) {
      const logLine = JSON.stringify({
        ts: normalized.created_at,
        source: normalized.source,
        severity: normalized.severity,
        event: normalized.event_name,
        trace_id: normalized.trace_id || undefined,
        span_id: normalized.span_id || undefined,
        flag_key: normalized.flag_key || undefined,
        route_or_job: normalized.route_or_job || undefined,
        status_code: normalized.status_code ?? undefined,
        duration_ms: normalized.duration_ms ?? undefined,
        error_type: normalized.error_type || undefined,
        message: normalized.message || undefined,
      });
      if (normalized.severity === "error" || normalized.severity === "critical") {
        console.error(logLine);
      } else if (normalized.severity === "warn") {
        console.warn(logLine);
      }
    }
  }

  async flush(options: { force?: boolean; prune?: boolean } = {}): Promise<TelemetryFlushResult> {
    if (this.rollups.size === 0 && this.events.length === 0) {
      return { rollupsUpserted: 0, eventsInserted: 0, trippedFlags: [] };
    }
    if (this.inflightFlush && !options.force) {
      return this.inflightFlush;
    }

    const drainedRollups: TelemetryRollupPayload[] = [];
    for (const acc of this.rollups.values()) {
      drainedRollups.push({
        bucket_start: acc.bucket_start,
        source: acc.source,
        metric_key: acc.metric_key,
        flag_key: acc.flag_key,
        total_count: acc.total_count,
        error_count: acc.error_count,
        client_error_count: acc.client_error_count,
        duration_sum_ms: acc.duration_sum_ms,
        duration_max_ms: acc.duration_max_ms,
        duration_p95_ms: computeP95(acc.samples),
        meta: acc.meta,
      });
    }
    const drainedEvents = this.events.splice(0, this.events.length);
    this.rollups.clear();
    this.lastFlushAt = this.now();

    const run = async (): Promise<TelemetryFlushResult> => {
      const [ingestOutcome] = await Promise.allSettled([
        this.ingestSink(drainedRollups, drainedEvents, Boolean(options.prune)),
        this.externalExporter(drainedEvents),
      ]);
      if (ingestOutcome.status === "fulfilled") {
        if (ingestOutcome.value.trippedFlags.length > 0) {
          this.onFlagsTripped?.(ingestOutcome.value.trippedFlags);
        }
        return ingestOutcome.value;
      }
      return { rollupsUpserted: 0, eventsInserted: 0, trippedFlags: [] };
    };

    const promise = run().finally(() => {
      if (this.inflightFlush === promise) {
        this.inflightFlush = null;
      }
    });
    this.inflightFlush = promise;
    return promise;
  }

  flushIfDue(): void {
    const dueByTime = this.now() - this.lastFlushAt >= this.flushIntervalMs;
    const dueByRollups = this.rollups.size >= this.maxRollupKeys;
    const dueByEvents = this.events.length >= this.maxBufferedEvents;
    if (dueByTime || dueByRollups || dueByEvents) {
      void this.flush().catch(() => undefined);
    }
  }
}

export function createTelemetryCollector(
  options: TelemetryCollectorOptions = {},
): TelemetryCollector {
  return new TelemetryCollector(options);
}

export async function attachJobTrace(jobId: string, traceparent: string): Promise<boolean> {
  if (process.env.VITEST === "true" && process.env.LEARNSTEP_ENABLE_TEST_TELEMETRY !== "1") {
    return false;
  }
  if (!jobId || !traceparent) return false;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return false;
  }
  try {
    const { serviceClient } = await import("@/core/supabase-server");
    const { data, error } = await serviceClient().rpc("app_attach_job_trace", {
      p_job_id: jobId,
      p_traceparent: traceparent,
    });
    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
}

export const telemetry = createTelemetryCollector();
