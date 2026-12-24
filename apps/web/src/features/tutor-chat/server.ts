import { z } from "zod";
import {
  callDeployDirect,
  classifyChatRouteTier0,
  DeployDirectError,
  isDirectDeployConfigured,
  isStructuredStudyPrompt,
  validateImageAttachment,
  type DirectChatChunk,
  type DirectChatHistoryItem,
  type DirectChatRecentImage,
} from "@/core/deploy-direct";
import { attachJobTrace, telemetry } from "@/core/observability/telemetry";
import { keySchema, messageSchema, uuid } from "@/core/validation";
import {
  ApiError,
  check,
  checkRepository,
  imageBinaryResponse,
  json,
  rateLimitResponse,
  type ApiContext,
} from "@/features/shared/api-context";

const FILTERED_BURST_MS = 3_000;
const FILTERED_BURST_MAX_KEYS = 1_000;
const filteredBurstTimestamps = new Map<string, number>();

function checkFilteredBurst(userId: string): boolean {
  const now = Date.now();
  const prev = filteredBurstTimestamps.get(userId);
  if (prev !== undefined && now - prev < FILTERED_BURST_MS) {
    return false;
  }
  if (filteredBurstTimestamps.size >= FILTERED_BURST_MAX_KEYS) {
    for (const [key, ts] of filteredBurstTimestamps) {
      if (now - ts >= FILTERED_BURST_MS) {
        filteredBurstTimestamps.delete(key);
      }
    }
    if (filteredBurstTimestamps.size >= FILTERED_BURST_MAX_KEYS) {
      const oldestKey = filteredBurstTimestamps.keys().next().value;
      if (oldestKey !== undefined) filteredBurstTimestamps.delete(oldestKey);
    }
  }
  filteredBurstTimestamps.set(userId, now);
  return true;
}

const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    unread: z.boolean().optional(),
  })
  .strict()
  .refine((val) => val.title !== undefined || val.pinned !== undefined || val.unread !== undefined, {
    message: "Cần ít nhất một thông tin để cập nhật.",
  });

async function callDeployChatTracked(params: Parameters<typeof callDeployDirect>[0]) {
  const startedAt = Date.now();
  try {
    const result = await callDeployDirect(params);
    telemetry.recordMetric({
      source: "ai_provider",
      metricKey: "deploy_direct_chat",
      flagKey: "ops.direct_deploy_chat",
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    const isClientError = error instanceof DeployDirectError && error.status >= 400 && error.status < 500;
    telemetry.recordMetric({
      source: "ai_provider",
      metricKey: "deploy_direct_chat",
      flagKey: "ops.direct_deploy_chat",
      durationMs: Date.now() - startedAt,
      isServerError: !isClientError,
      isClientError,
    });
    throw error;
  }
}

export async function handleTutorChatApi(ctx: ApiContext): Promise<Response | null> {
  const { db, user, resource, rawId, action, parts, method, body } = ctx;

  if (resource === "conversations") {
    if (method === "GET" && parts.length === 1) {
      const { data, error } = await db
        .from("conversations")
        .select("id,title,created_at,pinned_at,unread")
        .eq("user_id", user.id)
        .is("temporary_until", null)
        .order("pinned_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(100);
      check(error);
      return json(data);
    }
    if (method === "PATCH" && parts.length === 2) {
      const value = updateConversationSchema.parse(await body());
      const { data, error } = await db.rpc("app_update_conversation", {
        p_conversation: uuid.parse(rawId),
        p_title: value.title ?? null,
        p_pinned: value.pinned ?? null,
        p_unread: value.unread ?? null,
      });
      check(error);
      return json(data);
    }
    if (method === "POST" && parts.length === 1) {
      const { key, temporary } = keySchema.extend({ temporary: z.boolean().optional() }).parse(await body());
      const { data, error } = await db.rpc(
        temporary ? "app_create_temporary_conversation" : "app_create_conversation",
        { p_key: key },
      );
      check(error);
      return json({ id: data }, 201);
    }
    if (method === "DELETE" && parts.length <= 2) {
      const { data, error } = await db.rpc("app_delete_chat", {
        p_conversation: rawId ? uuid.parse(rawId) : null,
      });
      check(error);
      return json({ deleted: data });
    }
    if (action === "messages" && parts.length === 5 && parts[4] === "image" && method === "GET") {
      const { data, error } = await db.rpc("app_get_chat_message_image", {
        p_conversation: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
      });
      check(error);
      return imageBinaryResponse(data);
    }
    if (action === "messages" && parts.length === 3) {
      const id = uuid.parse(rawId);
      if (method === "GET") {
        const { data: conversation, error: convError } = await db
          .from("conversations")
          .select("id")
          .eq("id", id)
          .eq("user_id", user.id)
          .or(`temporary_until.is.null,temporary_until.gt.${new Date().toISOString()}`)
          .maybeSingle();
        check(convError);
        if (!conversation) throw new ApiError(404, "Không tìm thấy hội thoại.");
        const { data, error } = await db
          .from("messages")
          .select("*,message_sources(*)")
          .eq("conversation_id", id)
          .order("sequence");
        check(error);
        return json(data);
      }
      if (method === "POST") {
        const value = messageSchema.parse(await body());
        if (value.image) {
          await ctx.requireFlag("ops.question_image_ocr");
          validateImageAttachment(value.image);
        }
        if (value.mode === "search") {
          await ctx.requireFlag("ops.chat_web_search");
        }
        const retrievalMode = value.mode === "search" ? "search" : value.documentIds.length ? "documents" : "library";
        const directConfigured = isDirectDeployConfigured();
        const directFlagEnabled = directConfigured
          ? await ctx.isFlagEnabled("ops.direct_deploy_chat")
          : false;
        const directEnabled = directConfigured && directFlagEnabled;
        const promptIsStructured = !value.image && isStructuredStudyPrompt(value.question);
        const isStructured = Boolean(value.structured) && promptIsStructured;
        let useDirectServerless = Boolean(value.image) || (directEnabled && isStructured);
        if (!useDirectServerless && directEnabled) {
          const { data: localOnline, error: onlineError } = await db.rpc("app_worker_online");
          check(onlineError);
          useDirectServerless = !localOnline;
        }

        if (useDirectServerless) {
          if (!directConfigured) {
            throw new ApiError(
              503,
              "Chế độ gửi ảnh trực tiếp và trả lời không cần worker cần biến DEPLOY_API_KEY trên máy chủ.",
              "WORKER_OFFLINE",
            );
          }
          if (!directFlagEnabled) {
            await ctx.requireFlag("ops.direct_deploy_chat");
          }
          ctx.setTelemetryFlag("ops.direct_deploy_chat");

          const preflight =
            !value.image && value.documentIds.length === 0 && !isStructured
              ? classifyChatRouteTier0({
                  question: value.question,
                  history: [],
                  hasImage: false,
                  hasSelectedDocuments: false,
                  retrievalMode,
                  subject: value.subject ?? null,
                  isStructured: false,
                  wantsVisual: false,
                })
              : null;
          if (preflight?.directReply) {
            if (!checkFilteredBurst(user.id)) {
              return json(
                {
                  code: "RATE_LIMIT_BURST",
                  message: "Vui lòng đợi vài giây trước khi gửi tin nhắn tiếp theo.",
                },
                429,
              );
            }
            const { data: began, error: beginError } = await db.rpc("app_begin_direct_chat", {
              p_conversation: id,
              p_question: value.question,
              p_documents: value.documentIds,
              p_key: value.key,
              p_mode: retrievalMode,
              p_subject: value.subject ?? null,
              p_has_image: false,
              p_skip_quota: true,
            });
            if (beginError) {
              const limited = await rateLimitResponse(db, beginError);
              if (limited) return limited;
            }
            check(beginError);
            const begun = began as { id: string; already_exists?: boolean };
            if (begun.already_exists) return json(begun, 202);
            const { data: finished, error: finishError } = await db.rpc("app_complete_direct_chat", {
              p_job: begun.id,
              p_content: preflight.directReply,
              p_status: "completed",
              p_error: null,
              p_sources: [],
            });
            check(finishError);
            return json(finished, 202);
          }

          const { data: began, error: beginError } = await db.rpc("app_begin_direct_chat", {
            p_conversation: id,
            p_question: value.question,
            p_documents: value.documentIds,
            p_key: value.key,
            p_mode: retrievalMode,
            p_subject: value.subject ?? null,
            p_has_image: Boolean(value.image),
            ...(isStructured ? { p_skip_quota: true } : {}),
            ...(value.image
              ? {
                  p_image_base64: value.image.base64,
                  p_image_mime: value.image.mime,
                  ...(value.image.name ? { p_image_name: value.image.name } : {}),
                }
              : {}),
          });
          if (beginError) {
            const limited = await rateLimitResponse(db, beginError);
            if (limited) return limited;
          }
          check(beginError);
          const begun = began as { id: string; already_exists?: boolean; user_message_id?: string };
          if (begun.already_exists) return json(begun, 202);

          try {
            const { data: ctxData, error: ctxError } = await db.rpc("app_fetch_direct_chat_context", {
              p_conversation: id,
              p_documents: value.documentIds,
              p_query: value.question,
              p_subject: value.subject ?? null,
              p_exclude_message: begun.user_message_id ?? null,
              p_include_recent_image: !Boolean(value.image) && !isStructured,
            });
            check(ctxError);
            const chatCtx = (ctxData ?? {}) as {
              history?: DirectChatHistoryItem[];
              chunks?: DirectChatChunk[];
              recent_image?: DirectChatRecentImage | null;
            };
            const generated = await callDeployChatTracked({
              question: value.question,
              history: Array.isArray(chatCtx.history) ? chatCtx.history : [],
              chunks: Array.isArray(chatCtx.chunks) ? chatCtx.chunks : [],
              subject: value.subject ?? null,
              image: value.image,
              recentImage: chatCtx.recent_image ?? undefined,
              structured: isStructured,
              excludeMessageId: begun.user_message_id,
              retrievalMode,
              hasSelectedDocuments: value.documentIds.length > 0,
            });
            const { data: finished, error: finishError } = await db.rpc("app_complete_direct_chat", {
              p_job: begun.id,
              p_content: generated.content,
              p_status: "completed",
              p_error: null,
              p_sources: generated.usedSources,
            });
            check(finishError);
            return json(finished, 202);
          } catch (directError) {
            const errorMessage =
              directError instanceof Error ? directError.message : "API Deploy chưa hoàn tất yêu cầu.";
            try {
              await db.rpc("app_complete_direct_chat", {
                p_job: begun.id,
                p_content: "",
                p_status: "failed",
                p_error: errorMessage.slice(0, 300),
                p_sources: [],
              });
            } catch {
              // Ignore cleanup failure so original error reaches caller.
            }
            throw directError;
          }
        }

        const { data, error } = await db.rpc("app_send_message", {
          p_conversation: id,
          p_question: value.question,
          p_documents: value.documentIds,
          p_key: value.key,
          ...(value.subject || isStructured ? { p_subject: value.subject ?? null } : {}),
          ...(value.subject || retrievalMode !== "documents" || isStructured ? { p_mode: retrievalMode } : {}),
          ...(isStructured ? { p_skip_quota: true } : {}),
        });
        if (error) {
          const limited = await rateLimitResponse(db, error);
          if (limited) return limited;
        }
        check(error);
        const jobId = data && typeof data === "object" && typeof (data as { id?: unknown }).id === "string"
          ? (data as { id: string }).id
          : null;
        if (jobId) {
          void attachJobTrace(jobId, ctx.trace.traceparent);
        }
        return json(data, 202);
      }
    }
    return null;
  }

  if (resource === "jobs") {
    if (action === "stop" && method === "POST" && parts.length === 3) {
      const { data, error } = await db.rpc("app_stop_chat", { p_job: uuid.parse(rawId) });
      check(error);
      return json({ status: data });
    }
    if (method === "GET" && parts.length === 2) {
      const { data, error } = await db
        .from("jobs")
        .select("id,kind,status,attempts,error,created_at,started_at,finished_at")
        .eq("id", uuid.parse(rawId))
        .maybeSingle();
      check(error);
      if (!data) throw new ApiError(404, "Không tìm thấy tác vụ.");
      return json(data);
    }
    return null;
  }

  if (resource === "sources" && method === "GET" && parts.length === 2) {
    const { data: source, error } = await db
      .from("message_sources")
      .select("*")
      .eq("id", uuid.parse(rawId))
      .maybeSingle();
    check(error);
    if (!source) throw new ApiError(404, "Không tìm thấy nguồn.");
    const { data: doc, error: docError } = await db.rpc("app_get_document", {
      p_id: source.document_id,
      p_chunk: source.chunk_id,
    });
    if (docError?.message.includes("NOT_FOUND")) return json({ ...source, available: false });
    checkRepository(docError);
    if (!source.chunk_id || doc?.status !== "ready" || !doc.requested_chunk_available) {
      return json({ ...source, available: false });
    }
    const page = doc.excerpt?.page ?? source.page;
    const file = `/api/documents/${doc.id}/file`;
    const url = doc.file_type === "pdf" && page ? `${file}?page=${page}` : file;
    return json({
      ...source,
      document_id: doc.id,
      document_name: doc.name,
      page,
      available: true,
      url,
      ...(doc.can_view_ocr ? { content: doc.excerpt?.content } : {}),
    });
  }

  return null;
}
