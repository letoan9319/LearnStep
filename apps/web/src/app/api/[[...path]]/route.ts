import { NextRequest } from "next/server";
import { z } from "zod";
import { DeployDirectError } from "@/core/deploy-direct";
import { MAX_PLAN_JSON_BYTES } from "@/core/learning-plan";
import { createTraceContext } from "@/core/observability";
import { telemetry } from "@/core/observability/telemetry";
import { checkMutationRequest, RequestError } from "@/core/request-security";
import { sessionClient } from "@/core/supabase-server";
import { handleAccountApi } from "@/features/account/server";
import { handleAdminApi } from "@/features/admin/server";
import { handleClassroomApi } from "@/features/classroom/server";
import { handleCommunityApi } from "@/features/community/server";
import { handleCourseApi } from "@/features/course/server";
import { handleDocumentsApi } from "@/features/documents/server";
import {
  ApiError,
  createApiContext,
  json,
  LESSON_JSON_BYTES,
  normalizeMetricRoute,
  withTraceHeaders,
  type ApiContext,
} from "@/features/shared/api-context";
import { handleStudioApi } from "@/features/studio/server";
import { handleStudyToolsApi } from "@/features/study-tools/server";
import { handleSupportApi } from "@/features/support/server";
import { handleTutorChatApi } from "@/features/tutor-chat/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 90;

function resolveBodyLimit(request: NextRequest): number | undefined {
  const path = request.nextUrl.pathname;
  if (request.method === "POST" && /^\/api\/(?:groups|direct)\/[^/]+\/images\/?$/.test(path)) {
    return 710_000;
  }
  if (request.method === "POST" && /^\/api\/conversations\/[^/]+\/messages\/?$/.test(path)) {
    return 4_600_000;
  }
  if (
    request.method === "POST" &&
    /^\/api\/(?:course\/manage|practice|cards|studio\/items|studio\/[^/]+\/update)\/?$/.test(path)
  ) {
    return LESSON_JSON_BYTES;
  }
  if (request.method === "POST" && /^\/api\/learning-plans\/?$/.test(path)) {
    return MAX_PLAN_JSON_BYTES;
  }
  if (request.method === "POST" && /^\/api\/groups\/[^/]+\/resources\/?$/.test(path)) {
    return 100_000;
  }
  if (request.method === "PATCH" && /^\/api\/admin\/flags\/[^/]+\/?$/.test(path)) {
    return 32_000;
  }
  if (
    (request.method === "POST" || request.method === "PATCH") &&
    /^\/api\/(?:support|admin\/support)\//.test(path)
  ) {
    return 24_000;
  }
  return undefined;
}

async function dispatchFeature(ctx: ApiContext): Promise<Response | null> {
  switch (ctx.resource) {
    case "admin":
      return handleAdminApi(ctx);
    case "flags":
    case "consent":
    case "profile":
    case "streak":
    case "status":
    case "quota":
      return handleAccountApi(ctx);
    case "learning-plans":
    case "practice":
    case "cards":
    case "exams":
    case "insights":
    case "focus":
      return handleStudyToolsApi(ctx);
    case "course":
      return handleCourseApi(ctx);
    case "sections":
      return handleClassroomApi(ctx);
    case "groups":
    case "direct":
    case "notifications":
      return handleCommunityApi(ctx);
    case "documents":
    case "knowledge":
      return handleDocumentsApi(ctx);
    case "conversations":
    case "jobs":
    case "sources":
      return handleTutorChatApi(ctx);
    case "studio":
      return handleStudioApi(ctx);
    case "support":
      return handleSupportApi(ctx);
    default:
      return null;
  }
}

async function handle(request: NextRequest): Promise<Response> {
  const startedAt = Date.now();
  const trace = createTraceContext(request.headers.get("traceparent"));
  const parts = request.nextUrl.pathname
    .replace(/^\/api\/?/, "")
    .split("/")
    .filter(Boolean);
  const metricRoute = normalizeMetricRoute(request.method, parts);

  let ctx: ApiContext | null = null;
  let response: Response;
  let capturedError: { type: string; message: string } | null = null;

  try {
    if (
      !process.env.NEXT_PUBLIC_SUPABASE_URL ||
      !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      throw new ApiError(
        503,
        "Hệ thống chưa được cấu hình Supabase. Xem hướng dẫn cài đặt.",
      );
    }

    const bodyLimit = resolveBodyLimit(request);
    if (request.method !== "GET") {
      checkMutationRequest(request, bodyLimit);
    }

    const db = await sessionClient();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) {
      throw new ApiError(401, "Vui lòng đăng nhập.", "UNAUTHORIZED");
    }

    ctx = createApiContext({
      request,
      db,
      user,
      parts,
      bodyLimit,
      trace,
    });

    const dispatched = await dispatchFeature(ctx);
    if (!dispatched) {
      throw new ApiError(404, "Không tìm thấy API.");
    }
    response = dispatched;
  } catch (error) {
    if (error instanceof z.ZodError) {
      response = json(
        {
          error:
            "Dữ liệu không hợp lệ. Kiểm tra định dạng, dung lượng và số tài liệu đã chọn.",
        },
        400,
      );
    } else if (
      error instanceof ApiError ||
      error instanceof RequestError ||
      error instanceof DeployDirectError
    ) {
      if (error.status >= 500) {
        capturedError = {
          type: error.constructor.name,
          message: "code" in error && error.code ? `${error.code}: ${error.message}` : error.message,
        };
      }
      response = json(
        {
          error: error.message,
          ...("code" in error && error.code ? { code: error.code } : {}),
        },
        error.status,
      );
    } else {
      capturedError = {
        type: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message.slice(0, 300) : "Unhandled exception",
      };
      response = json(
        { error: "Dịch vụ tạm thời không khả dụng. Vui lòng thử lại." },
        500,
      );
    }
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  const status = response.status;
  const flagKey = ctx?.getTelemetryFlag() ?? "";

  telemetry.recordMetric({
    source: "web_api",
    metricKey: metricRoute,
    flagKey,
    durationMs,
    isServerError: status >= 500,
    isClientError: status >= 400 && status < 500,
  });

  if (status >= 500 || capturedError) {
    telemetry.recordEvent({
      trace_id: trace.traceId,
      span_id: trace.spanId,
      parent_span_id: trace.parentSpanId,
      source: "web_api",
      severity: "error",
      event_name: "api.request.error",
      flag_key: flagKey || null,
      route_or_job: metricRoute,
      status_code: status,
      duration_ms: durationMs,
      user_id: ctx?.user.id ?? null,
      error_type: capturedError?.type ?? "Http5xxError",
      message: capturedError?.message ?? `HTTP ${status}`,
    });
    void telemetry.flush();
  } else {
    telemetry.flushIfDue();
  }

  return withTraceHeaders(response, trace);
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
