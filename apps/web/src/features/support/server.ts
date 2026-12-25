import { z } from "zod";
import {
  AI_FEEDBACK_RATINGS,
  AI_FEEDBACK_REASONS,
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_SEVERITIES,
} from "@/core/support-types";
import { uuid } from "@/core/validation";
import {
  ApiError,
  check,
  json,
  type ApiContext,
} from "@/features/shared/api-context";

const TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const createTicketSchema = z
  .object({
    key: z.string().trim().min(8).max(80).optional(),
    category: z.enum(SUPPORT_TICKET_CATEGORIES),
    severity: z.enum(SUPPORT_TICKET_SEVERITIES).optional(),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(4000),
    expectedBehavior: z.string().trim().max(1500).nullable().optional(),
    stepsToReproduce: z.string().trim().max(2000).nullable().optional(),
    pagePath: z.string().trim().max(200).nullable().optional(),
    traceId: z
      .string()
      .trim()
      .regex(TRACE_ID_RE)
      .nullable()
      .optional(),
    diagnostics: z
      .record(z.string().max(40), z.unknown())
      .optional(),
  })
  .strict();

const aiFeedbackSchema = z
  .object({
    messageId: uuid,
    rating: z.enum(AI_FEEDBACK_RATINGS),
    reason: z.enum(AI_FEEDBACK_REASONS).nullable().optional(),
    comment: z.string().trim().max(1000).nullable().optional(),
    traceId: z
      .string()
      .trim()
      .regex(TRACE_ID_RE)
      .nullable()
      .optional(),
  })
  .strict();

function checkSupportRpc(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(
      503,
      "Chức năng hỗ trợ chưa được cấu hình. Vui lòng áp dụng migration hỗ trợ.",
    );
  }
  check(error);
}

function sanitizeDiagnostics(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {};
  const serialized = JSON.stringify(input);
  if (serialized.length > 3500) {
    throw new ApiError(400, "Dữ liệu chẩn đoán vượt quá giới hạn cho phép.", "INVALID_INPUT");
  }
  return input;
}

export async function handleSupportApi(ctx: ApiContext): Promise<Response> {
  const { db, request, parts, rawId, action, method, body } = ctx;

  if (rawId === "tickets") {
    await ctx.requireFlag("feature.support_center");

    if (method === "GET" && parts.length === 2) {
      const rawLimit = request.nextUrl.searchParams.get("limit");
      const limit =
        rawLimit === null
          ? 20
          : z.coerce.number().int().min(1).max(50).parse(rawLimit);
      const { data, error } = await db.rpc("app_list_my_support_tickets", {
        p_limit: limit,
      });
      checkSupportRpc(error);
      return json(data ?? []);
    }

    if (method === "POST" && parts.length === 2) {
      const value = createTicketSchema.parse(await body());
      const diagnostics = sanitizeDiagnostics(value.diagnostics);
      const { data, error } = await db.rpc("app_create_support_ticket", {
        p_category: value.category,
        p_title: value.title,
        p_description: value.description,
        p_severity: value.severity ?? "medium",
        p_expected_behavior: value.expectedBehavior ?? null,
        p_steps_to_reproduce: value.stepsToReproduce ?? null,
        p_page_path: value.pagePath ?? null,
        p_trace_id: value.traceId ?? null,
        p_diagnostics: diagnostics,
        p_idempotency_key: value.key ?? null,
      });
      checkSupportRpc(error);
      return json(data, 201);
    }
  }

  if (rawId === "ai-feedback") {
    await ctx.requireFlag("feature.ai_message_feedback");

    if (method === "GET" && parts.length === 2) {
      const conversationId = uuid.parse(
        request.nextUrl.searchParams.get("conversationId"),
      );
      const { data, error } = await db.rpc("app_list_conversation_ai_feedback", {
        p_conversation_id: conversationId,
      });
      checkSupportRpc(error);
      return json(data ?? []);
    }

    if (method === "POST" && parts.length === 2) {
      const value = aiFeedbackSchema.parse(await body());
      const { data, error } = await db.rpc("app_submit_ai_message_feedback", {
        p_message_id: value.messageId,
        p_rating: value.rating,
        p_reason: value.rating === "helpful" ? null : (value.reason ?? null),
        p_comment: value.comment ?? null,
        p_trace_id: value.traceId ?? null,
      });
      checkSupportRpc(error);
      return json(data);
    }

    if (method === "DELETE" && parts.length === 3 && action) {
      const messageId = uuid.parse(action);
      const { data, error } = await db.rpc("app_delete_ai_message_feedback", {
        p_message_id: messageId,
      });
      checkSupportRpc(error);
      return json({ deleted: Boolean(data) });
    }
  }

  if (rawId === "announcements" && method === "GET" && parts.length === 2) {
    const enabled = await ctx.isFlagEnabled("feature.system_announcements");
    if (!enabled) {
      return json([]);
    }
    const { data, error } = await db.rpc("app_public_system_status");
    if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
      return json([]);
    }
    check(error);
    const announcements =
      data && typeof data === "object" && Array.isArray((data as { announcements?: unknown }).announcements)
        ? (data as { announcements: unknown[] }).announcements
        : [];
    return json(announcements);
  }

  throw new ApiError(404, "Không tìm thấy API.");
}
