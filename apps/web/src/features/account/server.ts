import { z } from "zod";
import { isDirectDeployConfigured } from "@/core/deploy-direct";
import { featureFlags } from "@/core/feature-flags/server";
import {
  DEFAULT_LEARNING_CONSENT,
  learningConsentUpdateSchema,
  LEARNING_CONSENT_VERSION,
} from "@/core/learning-consent";
import { avatarIds } from "@/core/pixel-packs";
import { profileSchema, USERNAME_HELP } from "@/core/profile";
import {
  ApiError,
  check,
  checkCourse,
  emptyBodySchema,
  isAiQuota,
  json,
  rateLimitHeaders,
  type ApiContext,
} from "@/features/shared/api-context";

export async function handleAccountApi(ctx: ApiContext): Promise<Response | null> {
  const { db, user, resource, rawId, parts, method, body } = ctx;

  if (resource === "flags" && method === "GET" && parts.length === 1) {
    await featureFlags.getRules();
    const roles = featureFlags.requiresRoles() ? await ctx.getRoles() : [];
    const evaluated = await featureFlags.evaluateAll({ userId: user.id, roles });
    return json(evaluated);
  }

  if (resource === "consent") {
    if (method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_get_learning_consent");
      if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
        return json(DEFAULT_LEARNING_CONSENT);
      }
      check(error);
      return json(data ?? DEFAULT_LEARNING_CONSENT);
    }
    if (method === "POST" && parts.length === 1) {
      const value = learningConsentUpdateSchema.parse(await body());
      const { data, error } = await db.rpc("app_set_learning_consent", {
        p_enabled: value.enabled,
        p_version: value.version ?? LEARNING_CONSENT_VERSION,
      });
      checkCourse(error, "Điều khoản dữ liệu học tập");
      return json(data);
    }
    if (method === "DELETE" && parts.length === 2 && rawId === "data") {
      const { data, error } = await db.rpc("app_clear_learning_confidence_data");
      checkCourse(error, "Xóa dữ liệu độ tự tin");
      return json(data);
    }
  }

  if (resource === "profile" && method === "POST" && parts.length === 2 && rawId === "avatar") {
    const value = z.object({ avatar: z.enum(avatarIds).nullable() }).strict().parse(await body());
    const { data, error } = await db.rpc("app_set_avatar", { p_avatar: value.avatar });
    if (error && ["PGRST202", "42703"].includes(error.code)) {
      throw new ApiError(503, "Dịch vụ hồ sơ tài khoản chưa sẵn sàng.");
    }
    check(error);
    return json({ avatar: data });
  }

  if (resource === "profile" && method === "POST" && parts.length === 1) {
    const parsed = profileSchema.safeParse(await body());
    if (!parsed.success) throw new ApiError(400, USERNAME_HELP);
    const { data, error } = await db.rpc("app_set_username", { p_username: parsed.data.username });
    if (error && ["PGRST202", "PGRST205", "42P01"].includes(error.code)) {
      throw new ApiError(503, "Dịch vụ hồ sơ tài khoản chưa sẵn sàng. Vui lòng liên hệ quản trị viên.");
    }
    check(error);
    return json({ username: data });
  }

  if (resource === "streak") {
    if (method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_get_streak");
      if (error && ["PGRST202", "PGRST205", "42P01"].includes(error.code)) {
        throw new ApiError(503, "Chuỗi ngày học chưa sẵn sàng. Vui lòng liên hệ quản trị viên.");
      }
      check(error);
      return json(data);
    }
    if (method === "POST" && parts.length === 2 && rawId === "freeze") {
      emptyBodySchema.parse(await body());
      const { data, error } = await db.rpc("app_apply_streak_freeze");
      checkCourse(error, "Khiên bảo vệ chuỗi học");
      return json(data);
    }
    if (method === "POST" && parts.length === 2 && rawId === "recover") {
      emptyBodySchema.parse(await body());
      const { data, error } = await db.rpc("app_recover_streak");
      checkCourse(error, "Khôi phục chuỗi học");
      return json(data);
    }
  }

  if (resource === "status" && method === "GET" && parts.length === 1) {
    // Issue independent status lookups in parallel (preserving RPC call order for mocks).
    const [onlineResult, providerResult, ocrResult, activeResult] = await Promise.all([
      db.rpc("app_worker_online"),
      db.rpc("app_ai_provider"),
      db.rpc("app_ocr_available"),
      db
        .from("jobs")
        .select("id,payload")
        .eq("kind", "chat")
        .in("status", ["queued", "running"])
        .limit(1)
        .maybeSingle(),
    ]);

    check(onlineResult.error);
    if (
      providerResult.error &&
      ["PGRST202", "42P01", "42703"].includes(providerResult.error.code)
    ) {
      throw new ApiError(
        503,
        "Cấu hình AI chưa được cập nhật. Vui lòng áp dụng migration embedding_profiles.",
      );
    }
    check(providerResult.error);
    if (ocrResult?.error && !["PGRST202", "42883"].includes(ocrResult.error.code || "")) {
      check(ocrResult.error);
    }
    check(activeResult.error);

    const active = activeResult.data;
    const provider = providerResult.data;
    const activePayload = active?.payload && typeof active.payload === "object"
      ? (active.payload as { conversation_id?: unknown; temporary?: unknown })
      : null;
    const activeConversationId =
      typeof activePayload?.conversation_id === "string" ? activePayload.conversation_id : null;
    const localOnline = Boolean(onlineResult.data);
    const [directDeployFlag, ocrFlag] = await Promise.all([
      ctx.isFlagEnabled("ops.direct_deploy_chat"),
      ctx.isFlagEnabled("ops.question_image_ocr"),
    ]);
    const directDeploy = isDirectDeployConfigured() && directDeployFlag;

    return json({
      online: localOnline || directDeploy,
      localWorkerOnline: localOnline,
      directDeployAvailable: directDeploy,
      ocrAvailable: (ocrResult?.data === true || directDeploy) && ocrFlag,
      provider: localOnline
        ? ([
            "openrouter",
            "ollama",
            "ollama_with_openrouter_fallback",
            "deploy",
            "deploy_with_ollama_fallback",
          ].includes(provider)
            ? provider
            : null)
        : directDeploy
          ? "deploy"
          : null,
      activeChat: active && activeConversationId
        ? {
            id: active.id,
            conversation_id: activeConversationId,
            ...(activePayload?.temporary ? { temporary: true } : {}),
          }
        : null,
    });
  }

  if (resource === "quota" && method === "GET" && parts.length === 1) {
    const { data, error } = await db.rpc("app_get_ai_quota");
    if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
      throw new ApiError(503, "Hạn mức AI chưa sẵn sàng. Vui lòng áp dụng migration mới nhất.");
    }
    check(error);
    if (!isAiQuota(data)) {
      throw new ApiError(503, "Hạn mức AI chưa sẵn sàng. Vui lòng áp dụng migration mới nhất.");
    }
    return json(data, 200, rateLimitHeaders(data));
  }

  return null;
}
