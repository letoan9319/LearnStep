import { NextRequest, NextResponse } from "next/server";
import { createTraceContext, formatTraceHeaders } from "@/core/observability";
import { getPublicSystemStatus } from "@/core/public-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest): Promise<Response> {
  const trace = createTraceContext(request.headers.get("traceparent"));
  const status = await getPublicSystemStatus();
  const traceHeaders = formatTraceHeaders(trace);

  return NextResponse.json(status, {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=15, stale-while-revalidate=30",
      "X-Trace-Id": traceHeaders["X-Trace-Id"],
      traceparent: traceHeaders.traceparent,
    },
  });
}
