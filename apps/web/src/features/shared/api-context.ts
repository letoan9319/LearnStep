import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { FEATURE_FLAG_META, type FeatureFlagKey } from "@/core/feature-flags";
import { featureFlags } from "@/core/feature-flags/server";
import { formatTraceHeaders, type TraceContext } from "@/core/observability";
import { USERNAME_HELP } from "@/core/profile";
import { deleteR2Object, isR2Configured } from "@/core/r2-storage";
import { readJsonBody } from "@/core/request-security";
import { extractRoleNames, resolveUserPermissions, type UserPermissions } from "@/core/roles";
import { serviceClient, sessionClient, storageAdmin } from "@/core/supabase-server";
import type { AiQuota } from "@/core/types";

export type DbClient = Awaited<ReturnType<typeof sessionClient>>;

export const LESSON_JSON_BYTES = 200_000;
export const emptyBodySchema = z.object({}).strict();

export const failures: Record<string, [number, string]> = {
  UNAUTHORIZED: [401, "Vui lòng đăng nhập."],
  FORBIDDEN: [403, "Bạn không có quyền thực hiện thao tác này."],
  OCR_UNAVAILABLE: [404, "Tài liệu chưa có kết quả OCR để xem."],
  NOT_FOUND: [404, "Không tìm thấy dữ liệu."],
  WORKER_OFFLINE: [503, "AI đang offline. Vui lòng chờ máy xử lý kết nối lại."],
  FEATURE_DISABLED: [503, "Tính năng này hiện đang tạm ngưng bảo trì."],
  DOCUMENT_LIMIT: [409, "Bạn đã đạt giới hạn 20 tài liệu."],
  INVALID_FILE: [400, "Tệp không hợp lệ hoặc vượt quá 20 MB."],
  INVALID_SUBJECT: [400, "Môn học không hợp lệ."],
  INVALID_STATE: [
    409,
    "Trạng thái tài liệu đã thay đổi. Hãy tải lại danh sách.",
  ],
  DOCUMENT_SUBJECT_MISMATCH: [400, "Hãy chọn tài liệu cùng môn học với câu hỏi."],
  INVALID_DOCUMENTS: [400, "Hãy chọn 1–5 tài liệu của bạn đã sẵn sàng."],
  INVALID_QUESTION: [400, "Câu hỏi phải có từ 1 đến 2.000 ký tự."],
  CHAT_BUSY: [409, "Bạn đang có một câu hỏi chờ xử lý."],
  VIDEO_BUSY: [409, "Bạn đang có một video đang được tạo. Vui lòng đợi hoàn tất."],
  STUDIO_LIMIT: [409, "Bạn đã đạt giới hạn 200 sản phẩm trong Studio. Hãy xóa bớt mục cũ."],
  RATE_LIMIT_BURST: [
    429,
    "Bạn đang gửi quá nhanh (tối đa 1 yêu cầu mỗi 5 giây). Vui lòng đợi vài giây rồi thử lại.",
  ],
  RATE_LIMIT_5H: [
    429,
    "Bạn đã dùng hết 50 lượt AI trong 5 giờ gần nhất. Vui lòng đợi lượt hồi phục.",
  ],
  RATE_LIMIT_DAILY: [
    429,
    "Bạn đã dùng hết 100 lượt AI trong hôm nay (làm mới lúc 00:00 giờ Việt Nam).",
  ],
  RATE_LIMIT: [429, "Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau."],
  IDEMPOTENCY_CONFLICT: [409, "Mã yêu cầu đã được dùng cho nội dung khác."],
  INVALID_USERNAME: [400, USERNAME_HELP],
  USERNAME_TAKEN: [409, "Username này đã được sử dụng. Hãy chọn tên khác."],
  INVALID_GROUP_IMAGE: [400, "Ảnh phải là PNG, JPEG hoặc WebP và không vượt quá 512 KB."],
  CARD_LIMIT: [409, "Đã đạt giới hạn thẻ (500 thẻ mỗi kế hoạch, 5.000 thẻ mỗi tài khoản)."],
  QUIZ_REQUIRED: [409, "Bài học này có bài kiểm tra. Hãy làm bài kiểm tra để hoàn thành."],
  NO_QUIZ: [409, "Bài học này chưa có câu hỏi kiểm tra."],
  ALREADY_SUBMITTED: [409, "Bài kiểm tra này đã được nộp trước đó. Hãy tạo bộ đề mới."],
  INVALID_SOURCES: [400, "Nguồn trích dẫn phải là tài liệu đã công bố trong kho chung."],
  EMPTY_LESSON: [400, "Bài giảng trống không thể công bố."],
  INVALID_GROUP: [400, "Tên hoặc nội dung nhóm học không hợp lệ."],
  GROUP_LIMIT: [409, "Bạn đã đạt giới hạn nhóm học."],
  GROUP_FULL: [409, "Nhóm học đã đủ thành viên."],
  GROUP_OWNER: [409, "Chủ nhóm không thể rời nhóm học."],
  PIN_LIMIT: [409, "Mỗi nhóm chỉ ghim tối đa 5 tin nhắn. Hãy bỏ ghim một tin cũ trước."],
  STAFF_ONLY_CHAT: [403, "Lớp học phần hiện chỉ cho phép giảng viên và ban cán sự gửi tin nhắn."],
  JOIN_CODE_DISABLED: [403, "Mã tham gia lớp học phần hiện đang tạm khóa."],
  INVALID_JOIN_CODE: [404, "Không tìm thấy lớp học phần với mã tham gia này."],
  SECTION_FULL: [409, "Lớp học phần đã đạt giới hạn 200 thành viên."],
  LAST_ADMIN: [409, "Không thể thu hồi quyền của quản trị viên cuối cùng."],
  INVALID_INPUT: [400, "Dữ liệu quản trị không hợp lệ."],
  FREEZE_UNAVAILABLE: [409, "Bạn không có khiên bảo vệ khả dụng hoặc hôm qua không cần bảo vệ."],
  RECOVERY_UNAVAILABLE: [409, "Chưa đủ điều kiện khôi phục chuỗi ngày học (cần hoàn thành hôm nay và cách lần gần nhất ít nhất 14 ngày)."],
  EXAM_LIMIT: [409, "Bạn đã đạt tối đa 10 mục tiêu kỳ thi."],
  STORAGE_QUOTA_REACHED: [
    507,
    "Dung lượng lưu trữ đã đạt chốt chặn an toàn 90% hạn mức miễn phí (9 GB / 10 GB). Vui lòng xóa bớt tài liệu hoặc liên hệ quản trị viên.",
  ],
  STORAGE_OPS_LIMIT_REACHED: [
    429,
    "Lưu lượng thao tác lưu trữ tháng này đã đạt chốt chặn an toàn 90% hạn mức miễn phí. Vui lòng thử lại vào tháng sau hoặc liên hệ quản trị viên.",
  ],
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function check(error: { message: string } | null) {
  if (!error) return;
  const code = Object.keys(failures).find((key) => error.message.includes(key));
  if (code) throw new ApiError(failures[code][0], failures[code][1], code);
  // Do not leak database details, SQL, credentials, or storage paths.
  throw new ApiError(500, "Không thể hoàn thành yêu cầu. Vui lòng thử lại.");
}

export function checkCourse(error: { code?: string; message: string } | null, feature = "Lộ trình học") {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, `${feature} chưa sẵn sàng. Vui lòng liên hệ quản trị viên.`);
  }
  check(error);
}

export const checkCards = (error: { code?: string; message: string } | null) =>
  checkCourse(error, "Thẻ ghi nhớ");

export const checkStudio = (error: { code?: string; message: string } | null) =>
  checkCourse(error, "Studio");

export function checkCommunity(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883", "42703"].includes(error.code || "")) {
    throw new ApiError(503, "Thông báo và nhóm học chưa sẵn sàng. Vui lòng liên hệ quản trị viên.");
  }
  check(error);
}

export function checkAdminRpc(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, "Chức năng quản trị chưa được cấu hình. Vui lòng áp dụng migration phân quyền.");
  }
  check(error);
}

export function checkRepository(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, "Kho tài liệu chưa được cấu hình. Vui lòng áp dụng migration document_repository.");
  }
  check(error);
}

export const RATE_LIMIT_POLICY_HEADER = '"burst";q=1;w=5, "5h";q=50;w=18000, "daily";q=100;w=86400';

export function isAiQuota(value: unknown): value is AiQuota {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AiQuota>;
  return (
    typeof candidate.exempt === "boolean" &&
    typeof candidate.limited === "boolean" &&
    typeof candidate.retry_after_seconds === "number" &&
    Boolean(candidate.burst && typeof candidate.burst.remaining === "number") &&
    Boolean(candidate.window_5h && typeof candidate.window_5h.remaining === "number") &&
    Boolean(candidate.daily && typeof candidate.daily.remaining === "number")
  );
}

export function rateLimitHeaders(quota: AiQuota): Record<string, string> {
  const nowMs = Date.now();
  const delta = (iso: string | null) =>
    iso ? Math.max(0, Math.ceil((Date.parse(iso) - nowMs) / 1000)) : 0;
  const headers: Record<string, string> = {
    "RateLimit-Policy": RATE_LIMIT_POLICY_HEADER,
    RateLimit: [
      `"burst";r=${quota.burst.remaining};t=${delta(quota.burst.reset_at)}`,
      `"5h";r=${quota.window_5h.remaining};t=${delta(quota.window_5h.reset_at)}`,
      `"daily";r=${quota.daily.remaining};t=${delta(quota.daily.reset_at)}`,
    ].join(", "),
  };
  if (!quota.exempt && quota.retry_after_seconds > 0) {
    headers["Retry-After"] = String(quota.retry_after_seconds);
  }
  return headers;
}

export const json = (data: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", ...extraHeaders },
  });

export function imageBinaryResponse(data: unknown) {
  const payload = data && typeof data === "object" ? (data as { image?: unknown; mime?: unknown }) : null;
  if (!payload || typeof payload.image !== "string" || typeof payload.mime !== "string") {
    throw new ApiError(404, "Không tìm thấy ảnh.");
  }
  return new Response(new Uint8Array(Buffer.from(payload.image, "base64")), {
    headers: {
      "Content-Type": payload.mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

export function requireStorageConfiguration() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new ApiError(503, "Dịch vụ tải tài liệu chưa được cấu hình. Vui lòng liên hệ quản trị viên.");
  }
}

export async function rateLimitResponse(
  db: DbClient,
  error: { message: string },
) {
  const rateCode = (["RATE_LIMIT_BURST", "RATE_LIMIT_5H", "RATE_LIMIT_DAILY"] as const).find(
    (code) => error.message.includes(code),
  );
  if (!rateCode) return null;
  let quota: AiQuota | null = null;
  try {
    const { data: quotaData, error: quotaError } = await db.rpc("app_get_ai_quota");
    if (!quotaError && isAiQuota(quotaData)) quota = quotaData;
  } catch {
    quota = null;
  }
  const retryAfter = quota && quota.retry_after_seconds > 0
    ? quota.retry_after_seconds
    : rateCode === "RATE_LIMIT_BURST"
      ? 5
      : undefined;
  const headers: Record<string, string> = quota
    ? rateLimitHeaders(quota)
    : { "RateLimit-Policy": RATE_LIMIT_POLICY_HEADER };
  if (retryAfter !== undefined && !headers["Retry-After"]) {
    headers["Retry-After"] = String(retryAfter);
  }
  return json(
    {
      error: failures[rateCode][1],
      code: rateCode,
      ...(retryAfter !== undefined ? { retryAfter } : {}),
      ...(quota ? { quota } : {}),
    },
    429,
    headers,
  );
}

export async function cleanupSectionStorageObjects(
  db: DbClient,
  objects: { storage_path?: string; storage_provider?: string }[],
) {
  const succeeded: { storage_path: string; storage_provider: "r2" | "supabase" }[] = [];
  const supabasePaths: string[] = [];
  const tasks: Promise<void>[] = [];

  for (const item of objects) {
    const key = typeof item.storage_path === "string" ? item.storage_path.trim() : "";
    if (!key) continue;
    if (item.storage_provider === "r2") {
      if (!isR2Configured()) continue;
      tasks.push(
        deleteR2Object(key).then(() => {
          succeeded.push({ storage_path: key, storage_provider: "r2" });
        }),
      );
    } else {
      supabasePaths.push(key);
    }
  }

  if (
    supabasePaths.length > 0 &&
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
    process.env.NEXT_PUBLIC_SUPABASE_URL
  ) {
    for (let index = 0; index < supabasePaths.length; index += 50) {
      const batch = supabasePaths.slice(index, index + 50);
      tasks.push(
        Promise.resolve()
          .then(() => storageAdmin().remove(batch))
          .then((res) => {
            if (!res?.error) {
              for (const key of batch) {
                succeeded.push({ storage_path: key, storage_provider: "supabase" });
              }
            }
          }),
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
  if (succeeded.length > 0) {
    try {
      await db.rpc("app_ack_storage_deletions", { p_objects: succeeded });
    } catch {
      // Best-effort ack; worker sweep cleans any unacknowledged rows.
    }
  }
}

export async function checkR2StorageCapacity(additionalBytes: number) {
  requireStorageConfiguration();
  const { error } = await serviceClient().rpc("app_check_r2_storage_capacity", {
    p_additional_bytes: additionalBytes,
  });
  check(error);
}

export async function consumeR2Op(kind: "class_a" | "class_b", count = 1) {
  requireStorageConfiguration();
  const { error } = await serviceClient().rpc("app_consume_storage_op", {
    p_kind: kind,
    p_count: count,
  });
  check(error);
}

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LESSON_SEG_RE = /^(calculus|linear-algebra|physics)\.c\d+\.l\d+$/;
const TRACE_SEG_RE = /^[0-9a-f]{32}$/i;

export function normalizeMetricRoute(method: string, parts: string[]): string {
  if (parts.length === 0) return `${method} /api`;
  const normalized = parts.map((segment, index) => {
    if (UUID_SEG_RE.test(segment)) return ":id";
    if (LESSON_SEG_RE.test(segment)) return ":lesson";
    if (parts[0] === "admin" && parts[1] === "flags" && index === 2) return ":key";
    if (parts[0] === "admin" && parts[1] === "traces" && index === 2 && TRACE_SEG_RE.test(segment)) {
      return ":traceId";
    }
    return segment;
  });
  return `${method} /api/${normalized.join("/")}`.slice(0, 120);
}

export function withTraceHeaders(response: Response, trace: TraceContext): Response {
  const headers = formatTraceHeaders(trace);
  response.headers.set("X-Trace-Id", headers["X-Trace-Id"]);
  response.headers.set("traceparent", headers.traceparent);
  return response;
}

export type ApiContext = {
  request: NextRequest;
  db: DbClient;
  user: { id: string };
  parts: string[];
  resource: string | undefined;
  rawId: string | undefined;
  action: string | undefined;
  method: string;
  bodyLimit: number | undefined;
  body: () => Promise<unknown>;
  trace: TraceContext;
  getRoles: () => Promise<string[]>;
  getPermissions: () => Promise<UserPermissions>;
  isFlagEnabled: (key: FeatureFlagKey) => Promise<boolean>;
  requireFlag: (key: FeatureFlagKey) => Promise<void>;
  setTelemetryFlag: (key: FeatureFlagKey) => void;
  getTelemetryFlag: () => string;
};

export function createApiContext(params: {
  request: NextRequest;
  db: DbClient;
  user: { id: string };
  parts: string[];
  bodyLimit: number | undefined;
  trace: TraceContext;
}): ApiContext {
  const { request, db, user, parts, bodyLimit, trace } = params;
  const [resource, rawId, action] = parts;
  let cachedRoles: Promise<string[]> | null = null;
  let telemetryFlag = "";

  const getRoles = (): Promise<string[]> => {
    if (!cachedRoles) {
      cachedRoles = (async () => {
        const { data: roleRows, error: roleError } = await db
          .from("user_roles")
          .select("role")
          .eq("user_id", user.id);
        check(roleError);
        return extractRoleNames(roleRows);
      })();
    }
    return cachedRoles;
  };

  const getPermissions = async (): Promise<UserPermissions> =>
    resolveUserPermissions(await getRoles());

  const isFlagEnabled = async (key: FeatureFlagKey): Promise<boolean> => {
    await featureFlags.getRules();
    const roles = featureFlags.requiresRoles(key) ? await getRoles() : [];
    return featureFlags.isEnabled(key, { userId: user.id, roles });
  };

  const setTelemetryFlag = (key: FeatureFlagKey) => {
    telemetryFlag = key;
  };

  const requireFlag = async (key: FeatureFlagKey): Promise<void> => {
    setTelemetryFlag(key);
    const enabled = await isFlagEnabled(key);
    if (!enabled) {
      throw new ApiError(503, FEATURE_FLAG_META[key].disabledMessage, "FEATURE_DISABLED");
    }
  };

  return {
    request,
    db,
    user,
    parts,
    resource,
    rawId,
    action,
    method: request.method,
    bodyLimit,
    body: () => readJsonBody(request, bodyLimit),
    trace,
    getRoles,
    getPermissions,
    isFlagEnabled,
    requireFlag,
    setTelemetryFlag,
    getTelemetryFlag: () => telemetryFlag,
  };
}
