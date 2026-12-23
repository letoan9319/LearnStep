import type { ParsedTraceparent, TraceContext } from "./types";

export const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  // W3C Trace Context forbids all-zero trace-id and span-id values.
  if (/^0+$/.test(out)) {
    bytes[bytes.length - 1] = 1;
    out = `${out.slice(0, -2)}01`;
  }
  return out;
}

export function parseTraceparent(header?: string | null): ParsedTraceparent | null {
  if (!header) return null;
  const trimmed = header.trim().toLowerCase();
  const match = TRACEPARENT_RE.exec(trimmed);
  if (!match) return null;
  const [, traceId, parentSpanId, traceFlags] = match;
  if (traceId === ZERO_TRACE_ID || parentSpanId === ZERO_SPAN_ID) {
    return null;
  }
  return { traceId, parentSpanId, traceFlags };
}

export function createTraceContext(incomingHeader?: string | null): TraceContext {
  const parsed = parseTraceparent(incomingHeader);
  const traceId = parsed ? parsed.traceId : randomHex(16);
  const parentSpanId = parsed ? parsed.parentSpanId : "";
  const traceFlags = parsed ? parsed.traceFlags : "01";
  const spanId = randomHex(8);
  return {
    traceId,
    spanId,
    parentSpanId,
    traceFlags,
    traceparent: `00-${traceId}-${spanId}-${traceFlags}`,
  };
}

export function createChildSpan(parent: TraceContext): TraceContext {
  const spanId = randomHex(8);
  return {
    traceId: parent.traceId,
    spanId,
    parentSpanId: parent.spanId,
    traceFlags: parent.traceFlags,
    traceparent: `00-${parent.traceId}-${spanId}-${parent.traceFlags}`,
  };
}

export function formatTraceHeaders(ctx: TraceContext): Record<string, string> {
  return {
    "X-Trace-Id": ctx.traceId,
    traceparent: ctx.traceparent,
  };
}
