export type ParsedTraceparent = {
  traceId: string;
  parentSpanId: string;
  traceFlags: string;
};

export type TraceContext = {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  traceFlags: string;
  traceparent: string;
};

export type TelemetrySource =
  | "web_api"
  | "worker"
  | "ai_provider"
  | "feature_flag";

export type TelemetryEventSource = TelemetrySource | "system";

export type TelemetrySeverity = "info" | "warn" | "error" | "critical";

export type TelemetryRollupPayload = {
  bucket_start: string;
  source: TelemetrySource;
  metric_key: string;
  flag_key: string;
  total_count: number;
  error_count: number;
  client_error_count: number;
  duration_sum_ms: number;
  duration_max_ms: number;
  duration_p95_ms: number;
  meta: Record<string, unknown>;
};

export type TelemetryEventPayload = {
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  source: TelemetryEventSource;
  severity: TelemetrySeverity;
  event_name: string;
  flag_key?: string | null;
  route_or_job?: string | null;
  status_code?: number | null;
  duration_ms?: number | null;
  user_id?: string | null;
  error_type?: string | null;
  message?: string;
  attributes?: Record<string, unknown>;
  created_at?: string;
};

export type WorkerHealthItem = {
  id: string;
  ai_provider: string;
  chat_fallback_enabled: boolean;
  last_seen: string;
  online: boolean;
  metrics: Record<string, unknown>;
};

export type QueueKindHealth = {
  kind: string;
  queued: number;
  running: number;
  completed: number;
  failed: number;
  avg_processing_ms: number;
};

export type QueueHealth = {
  queued: number;
  running: number;
  completed_window: number;
  failed_window: number;
  by_kind: QueueKindHealth[];
};

export type ApiRouteMetric = {
  metric_key: string;
  total_count: number;
  error_count: number;
  client_error_count: number;
  avg_duration_ms: number;
  max_duration_ms: number;
  p95_duration_ms: number;
};

export type ApiSummary = {
  total_requests: number;
  server_errors: number;
  client_errors: number;
  error_rate: number;
  avg_duration_ms: number;
  max_duration_ms: number;
  p95_duration_ms: number;
  top_routes: ApiRouteMetric[];
};

export type ProviderMetric = {
  metric_key: string;
  total_count: number;
  error_count: number;
  error_rate: number;
  avg_duration_ms: number;
  max_duration_ms: number;
  p95_duration_ms: number;
};

export type FlagSummary = {
  total: number;
  enabled: number;
  disabled: number;
  tripped: number;
  stale: number;
  evaluations_window: number;
};

export type TraceEventRow = {
  id: number;
  trace_id: string;
  span_id: string;
  parent_span_id: string;
  source: TelemetryEventSource;
  severity: TelemetrySeverity;
  event_name: string;
  flag_key: string | null;
  route_or_job: string | null;
  status_code: number | null;
  duration_ms: number | null;
  user_id: string | null;
  error_type: string | null;
  message: string;
  attributes: Record<string, unknown>;
  created_at: string;
};

export type ObservabilityOverview = {
  window_hours: number;
  worker_health: WorkerHealthItem[];
  queue_health: QueueHealth;
  api_summary: ApiSummary;
  provider_summary: ProviderMetric[];
  flag_summary: FlagSummary;
  recent_events: TraceEventRow[];
};
