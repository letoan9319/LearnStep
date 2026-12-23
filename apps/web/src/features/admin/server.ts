import { z } from "zod";
import { isFeatureFlagKey } from "@/core/feature-flags";
import { featureFlags } from "@/core/feature-flags/server";
import { appRoles } from "@/core/roles";
import { uuid } from "@/core/validation";
import {
  ApiError,
  checkAdminRpc,
  json,
  type ApiContext,
} from "@/features/shared/api-context";

const adminRoleUpdateSchema = z
  .object({
    targetUserId: uuid,
    role: z.enum(appRoles),
    grant: z.boolean(),
  })
  .strict();

const adminFlagUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    rolloutPercentage: z.number().int().min(0).max(100).optional(),
    allowedRoles: z.array(z.enum(appRoles)).max(10).optional(),
    allowUserIds: z.array(uuid).max(200).optional(),
    denyUserIds: z.array(uuid).max(200).optional(),
    autoKillEnabled: z.boolean().optional(),
    autoKillThreshold: z.number().gt(0).lte(1).optional(),
    autoKillMinSamples: z.number().int().min(3).max(10000).optional(),
    autoKillWindowMinutes: z.number().int().min(1).max(60).optional(),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
    clearExpiresAt: z.boolean().optional(),
    resetTrip: z.boolean().optional(),
  })
  .strict();

export async function handleAdminApi(ctx: ApiContext): Promise<Response> {
  const { db, request, parts, rawId, action, method, body } = ctx;
  const permissions = await ctx.getPermissions();
  if (!permissions.isAdmin) {
    throw new ApiError(403, "Bạn không có quyền truy cập khu vực quản trị.", "FORBIDDEN");
  }

  if (rawId === "overview" && method === "GET" && parts.length === 2) {
    const { data, error } = await db.rpc("app_admin_overview");
    checkAdminRpc(error);
    return json(data);
  }
  if (rawId === "users" && method === "GET" && parts.length === 2) {
    const search = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 80);
    const rawLimit = request.nextUrl.searchParams.get("limit");
    const limit = rawLimit === null ? 50 : z.coerce.number().int().min(1).max(100).parse(rawLimit);
    const { data, error } = await db.rpc("app_admin_list_users", {
      p_search: search,
      p_limit: limit,
    });
    checkAdminRpc(error);
    return json(data ?? []);
  }
  if (rawId === "roles" && method === "POST" && parts.length === 2) {
    const value = adminRoleUpdateSchema.parse(await body());
    const { data, error } = await db.rpc("app_admin_set_user_role", {
      p_target_user_id: value.targetUserId,
      p_role: value.role,
      p_grant: value.grant,
    });
    checkAdminRpc(error);
    return json(data);
  }
  if (rawId === "groups" && method === "GET" && parts.length === 2) {
    const rawLimit = request.nextUrl.searchParams.get("limit");
    const limit = rawLimit === null ? 50 : z.coerce.number().int().min(1).max(100).parse(rawLimit);
    const { data, error } = await db.rpc("app_admin_list_groups", { p_limit: limit });
    checkAdminRpc(error);
    return json(data ?? []);
  }
  if (rawId === "groups" && action && method === "DELETE" && parts.length === 3) {
    const { data, error } = await db.rpc("app_admin_delete_group", {
      p_group_id: uuid.parse(action),
    });
    checkAdminRpc(error);
    return json({ deleted: Boolean(data) });
  }
  if (rawId === "flags" && method === "GET" && parts.length === 2) {
    const { data, error } = await db.rpc("app_admin_list_feature_flags");
    checkAdminRpc(error);
    return json(data ?? []);
  }
  if (rawId === "flags" && action && method === "PATCH" && parts.length === 3) {
    if (!isFeatureFlagKey(action)) {
      throw new ApiError(400, "Khóa feature flag không hợp lệ.", "INVALID_INPUT");
    }
    const value = adminFlagUpdateSchema.parse(await body());
    const { data, error } = await db.rpc("app_admin_update_feature_flag", {
      p_key: action,
      p_enabled: value.enabled ?? null,
      p_rollout_percentage: value.rolloutPercentage ?? null,
      p_allowed_roles: value.allowedRoles ?? null,
      p_allow_user_ids: value.allowUserIds ?? null,
      p_deny_user_ids: value.denyUserIds ?? null,
      p_auto_kill_enabled: value.autoKillEnabled ?? null,
      p_auto_kill_threshold: value.autoKillThreshold ?? null,
      p_auto_kill_min_samples: value.autoKillMinSamples ?? null,
      p_auto_kill_window_minutes: value.autoKillWindowMinutes ?? null,
      p_expires_at: value.expiresAt ?? null,
      p_clear_expires_at: value.clearExpiresAt ?? value.expiresAt === null,
      p_reset_trip: value.resetTrip ?? false,
    });
    checkAdminRpc(error);
    featureFlags.invalidateCache();
    return json(data);
  }
  if (rawId === "observability" && method === "GET" && parts.length === 2) {
    const rawHours = request.nextUrl.searchParams.get("hours");
    const hours = rawHours === null ? 24 : z.coerce.number().int().min(1).max(168).parse(rawHours);
    const { data, error } = await db.rpc("app_admin_observability_overview", {
      p_hours: hours,
    });
    checkAdminRpc(error);
    return json(data);
  }
  if (rawId === "traces" && action && method === "GET" && parts.length === 3) {
    const traceId = action.trim();
    if (traceId.length < 8 || traceId.length > 64) {
      throw new ApiError(400, "Mã trace không hợp lệ.", "INVALID_INPUT");
    }
    const { data, error } = await db.rpc("app_admin_trace_lookup", {
      p_trace_id: traceId,
    });
    checkAdminRpc(error);
    return json(data ?? []);
  }

  throw new ApiError(404, "Không tìm thấy API.");
}
