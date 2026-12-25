export type RecentTraceEntry = {
  traceId: string;
  method: string;
  path: string;
  status: number;
  recordedAt: string;
};

const MAX_RECENT_TRACES = 5;
const TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const buffer: RecentTraceEntry[] = [];

export function sanitizeTracePath(rawUrl: string): string {
  const withoutQuery = rawUrl.split("?")[0]?.split("#")[0] ?? "";
  const normalized = withoutQuery
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/+/, "")
    .replace(/^api\//i, "")
    .replace(UUID_RE, ":id")
    .slice(0, 120);
  return `/api/${normalized}`;
}

export function recordRecentTrace(entry: {
  traceId: string | null | undefined;
  method: string;
  url: string;
  status: number;
}): void {
  const cleanId = typeof entry.traceId === "string" ? entry.traceId.trim() : "";
  if (!cleanId || !TRACE_ID_RE.test(cleanId)) return;

  buffer.unshift({
    traceId: cleanId,
    method: entry.method.toUpperCase().slice(0, 10),
    path: sanitizeTracePath(entry.url),
    status: entry.status,
    recordedAt: new Date().toISOString(),
  });
  if (buffer.length > MAX_RECENT_TRACES) {
    buffer.length = MAX_RECENT_TRACES;
  }
}

export function getRecentTraces(): RecentTraceEntry[] {
  return buffer.map((item) => ({ ...item }));
}

export function getLatestErrorTrace(): RecentTraceEntry | null {
  const found = buffer.find((item) => item.status >= 400);
  return found ? { ...found } : null;
}

export function getLatestTraceId(): string | null {
  const errorTrace = getLatestErrorTrace();
  if (errorTrace) return errorTrace.traceId;
  return buffer[0]?.traceId ?? null;
}

export function clearRecentTraces(): void {
  buffer.length = 0;
}

export function collectOptInDiagnostics(context: {
  pagePath?: string | null;
  flagVersion?: number | null;
  activeView?: string | null;
} = {}): Record<string, unknown> {
  const viewport =
    typeof window !== "undefined"
      ? `${window.innerWidth}x${window.innerHeight}`
      : "unknown";
  const language =
    typeof navigator !== "undefined" && typeof navigator.language === "string"
      ? navigator.language.slice(0, 20)
      : "vi";
  const recent = getRecentTraces().slice(0, 3).map((item) => ({
    trace_id: item.traceId,
    method: item.method,
    path: item.path,
    status: item.status,
  }));

  return {
    viewport,
    language,
    ...(context.pagePath ? { page_path: context.pagePath.slice(0, 160) } : {}),
    ...(context.activeView ? { active_view: context.activeView.slice(0, 40) } : {}),
    ...(typeof context.flagVersion === "number" ? { flag_version: context.flagVersion } : {}),
    recent_traces: recent,
  };
}
