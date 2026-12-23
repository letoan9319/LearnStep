import { NextResponse } from "next/server";
import { z } from "zod";
import { attachJobTrace } from "@/core/observability/telemetry";
import {
  createR2SignedDownloadUrl,
  deleteR2Object,
  isR2Configured,
} from "@/core/r2-storage";
import { subjectSchema, uuid } from "@/core/validation";
import {
  ApiError,
  checkStudio,
  consumeR2Op,
  emptyBodySchema,
  json,
  rateLimitResponse,
  type ApiContext,
} from "@/features/shared/api-context";

const STUDIO_PAYLOAD_MAX_BYTES = 150_000;
const studioPayloadSchema = z.record(z.string(), z.unknown()).refine(
  (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= STUDIO_PAYLOAD_MAX_BYTES,
  "Nội dung quá lớn.",
);
const studioVideoSchema = z
  .object({
    conversationId: uuid.nullable().optional(),
    topic: z.string().trim().min(1).max(500),
    title: z.string().trim().min(1).max(180).optional(),
    subject: subjectSchema.nullable().optional(),
    documentIds: z.array(uuid).max(5).refine((ids) => new Set(ids).size === ids.length).optional(),
    quality: z.enum(["l", "m", "h"]).optional(),
    theme: z.enum(["dark", "light"]).optional(),
    voice: z.string().trim().max(64).nullable().optional(),
    key: uuid,
  })
  .strict();
const studioCreateItemSchema = z
  .object({
    conversationId: uuid.nullable().optional(),
    kind: z.enum(["flashcards", "quiz", "mindmap"]),
    title: z.string().trim().min(1).max(180),
    topic: z.string().trim().min(1).max(500),
    subject: subjectSchema.nullable().optional(),
    payload: studioPayloadSchema,
    sourceCount: z.number().int().min(0).max(50).optional(),
    key: uuid,
  })
  .strict();
const studioUpdateItemSchema = z
  .object({
    payload: studioPayloadSchema,
    title: z.string().trim().min(1).max(180).optional(),
  })
  .strict();

export async function handleStudioApi(ctx: ApiContext): Promise<Response | null> {
  await ctx.requireFlag("feature.study_studio");
  const { db, user, request, rawId, action, parts, method, body } = ctx;

  if (method === "GET" && parts.length === 1) {
    const convParam = request.nextUrl.searchParams.get("conversation");
    let query = db
      .from("studio_items")
      .select("id,user_id,conversation_id,kind,title,topic,subject,status,progress_message,error,payload,source_count,storage_provider,storage_path,subtitle_path,duration_seconds,size_bytes,job_id,created_at,updated_at")
      .eq("user_id", user.id);
    if (convParam !== null) {
      query = query.eq("conversation_id", uuid.parse(convParam));
    }
    const { data, error } = await query.order("created_at", { ascending: false }).limit(50);
    checkStudio(error);
    return json(data ?? []);
  }
  if (method === "POST" && rawId === "video" && parts.length === 2) {
    await ctx.requireFlag("ops.studio_video");
    const value = studioVideoSchema.parse(await body());
    const resolvedTitle = (value.title || value.topic).slice(0, 180).trim();
    const { data, error } = await db.rpc("app_enqueue_studio_video", {
      p_conversation: value.conversationId ?? null,
      p_title: resolvedTitle,
      p_topic: value.topic,
      p_subject: value.subject ?? null,
      p_document_ids: value.documentIds ?? [],
      p_quality: value.quality ?? "m",
      p_voice: value.voice ?? null,
      p_key: value.key,
      p_theme: value.theme ?? "dark",
    });
    if (error) {
      const limited = await rateLimitResponse(db, error);
      if (limited) return limited;
    }
    checkStudio(error);
    const jobPayload = data && typeof data === "object" ? (data as { job_id?: unknown; id?: unknown }) : null;
    const traceJobId =
      typeof jobPayload?.job_id === "string"
        ? jobPayload.job_id
        : typeof jobPayload?.id === "string"
          ? jobPayload.id
          : null;
    if (traceJobId) {
      void attachJobTrace(traceJobId, ctx.trace.traceparent);
    }
    return json(data, 202);
  }
  if (method === "POST" && rawId === "items" && parts.length === 2) {
    const value = studioCreateItemSchema.parse(await body());
    const { data, error } = await db.rpc("app_create_studio_item", {
      p_conversation: value.conversationId ?? null,
      p_kind: value.kind,
      p_title: value.title,
      p_topic: value.topic,
      p_subject: value.subject ?? null,
      p_payload: value.payload,
      p_source_count: value.sourceCount ?? 0,
      p_key: value.key,
    });
    checkStudio(error);
    return json(data, 201);
  }
  if (method === "POST" && rawId && action === "update" && parts.length === 3) {
    const value = studioUpdateItemSchema.parse(await body());
    const { data, error } = await db.rpc("app_update_studio_item", {
      p_id: uuid.parse(rawId),
      p_payload: value.payload,
      p_title: value.title ?? null,
    });
    checkStudio(error);
    return json(data);
  }
  if (method === "POST" && rawId && action === "stop" && parts.length === 3) {
    emptyBodySchema.parse(await body());
    const { data, error } = await db.rpc("app_stop_studio_video", { p_item: uuid.parse(rawId) });
    checkStudio(error);
    return json(data);
  }
  if (method === "GET" && rawId && action === "video" && parts.length === 3) {
    const itemId = uuid.parse(rawId);
    const { data: item, error } = await db
      .from("studio_items")
      .select("id,kind,title,status,storage_provider,storage_path")
      .eq("id", itemId)
      .eq("user_id", user.id)
      .maybeSingle();
    checkStudio(error);
    if (!item) throw new ApiError(404, "Không tìm thấy video.");
    if (item.kind !== "video" || item.status !== "ready" || item.storage_provider !== "r2" || !item.storage_path) {
      throw new ApiError(409, "Video chưa sẵn sàng để phát.");
    }
    if (!isR2Configured()) {
      throw new ApiError(503, "Dịch vụ lưu trữ video R2 chưa được cấu hình.");
    }
    await consumeR2Op("class_b", 1);
    const download = request.nextUrl.searchParams.get("download") === "1";
    const safeBase = (item.title || "learnstep-video")
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "learnstep-video";
    const signedUrl = createR2SignedDownloadUrl(item.storage_path, {
      expiresSeconds: 3600,
      ...(download ? { downloadName: `${safeBase}.mp4` } : {}),
    });
    return NextResponse.redirect(signedUrl, {
      status: 307,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (method === "DELETE" && rawId && parts.length === 2) {
    const { data, error } = await db.rpc("app_delete_studio_item", { p_id: uuid.parse(rawId) });
    checkStudio(error);
    if (data?.storage_provider === "r2" && isR2Configured()) {
      const keys = [data.storage_path, data.subtitle_path].filter(
        (key): key is string => typeof key === "string" && key.length > 0,
      );
      await Promise.all(keys.map((key) => deleteR2Object(key).catch(() => undefined)));
    }
    return json({ deleted: true });
  }

  return null;
}
