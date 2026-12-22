import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { groupReactionOptions } from "@/core/group-reactions";
import { learningPlanSchema, MAX_PLAN_JSON_BYTES } from "@/core/learning-plan";
import {
  assembleCourseExam,
  courseDiagnosticSubmitSchema,
  courseExamPrompt,
  courseQuizSessionSubmitSchema,
  lessonIdSchema,
  lessonSaveSchema,
  parseCourseExamBlocks,
  pickCourseExamDistribution,
  quizSubmitSchema,
  type CourseExamItem,
} from "@/core/course";
import {
  createAnnotationSchema,
  toggleAnnotationResolvedSchema,
} from "@/core/document-annotations";
import { practiceSchema } from "@/core/self-study-ai";
import { examTargetSchema } from "@/core/exam-planner";
import { addCardsSchema, CARD_COLUMNS, editCardSchema, MAX_CARDS_PER_PLAN, reviewSchema, studyToday } from "@/core/study-cards";
import { serviceClient, sessionClient, storageAdmin } from "@/core/supabase-server";
import {
  createR2SignedDownloadUrl,
  createR2SignedUploadUrl,
  deleteR2Object,
  headR2Object,
  isR2Configured,
} from "@/core/r2-storage";
import { profileSchema, USERNAME_HELP } from "@/core/profile";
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
import { avatarIds, stickerIds } from "@/core/pixel-packs";
import { checkMutationRequest, readJsonBody, RequestError } from "@/core/request-security";
import { appRoles, extractRoleNames, resolveUserPermissions } from "@/core/roles";
import type { AiQuota } from "@/core/types";
import {
  addSectionMembersSchema,
  attachSectionDocSchema,
  createSectionSchema,
  joinSectionSchema,
  sectionAnnouncementSchema,
  setSectionRoleSchema,
  updateSectionDocSchema,
  updateSectionSchema,
} from "@/core/course-sections";
import {
  createAssignmentSchema,
  gradeSubmissionSchema,
  shareResourceSchema,
  submitAssignmentSchema,
} from "@/core/class-features";
import {
  documentSubjectSchema,
  fileTypeMime,
  isImageFileType,
  isQuestionImageName,
  keySchema,
  MAX_QUESTION_IMAGE_SIZE,
  messageSchema,
  subjectSchema,
  uploadSchema,
  uuid,
} from "@/core/validation";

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

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 90;

const failures: Record<string, [number, string]> = {
  UNAUTHORIZED: [401, "Vui lòng đăng nhập."],
  FORBIDDEN: [403, "Bạn không có quyền thực hiện thao tác này."],
  OCR_UNAVAILABLE: [404, "Tài liệu chưa có kết quả OCR để xem."],
  NOT_FOUND: [404, "Không tìm thấy dữ liệu."],
  WORKER_OFFLINE: [503, "AI đang offline. Vui lòng chờ máy xử lý kết nối lại."],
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
  QUIZ_REQUIRED: [409,"Bài học này có bài kiểm tra. Hãy làm bài kiểm tra để hoàn thành."],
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

const adminRoleUpdateSchema = z.object({
  targetUserId: uuid,
  role: z.enum(appRoles),
  grant: z.boolean(),
}).strict();

const createGroupSchema = z.object({
  name: z.string().trim().min(3).max(80),
  subject: subjectSchema,
  description: z.string().trim().max(500).default(""),
  key: uuid,
}).strict();
const groupImageSchema = z.object({
  content: z.string().trim().max(2000),
  key: uuid,
  image: z.string().min(16).max(699052).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
  replyToId: uuid.nullable().optional(),
}).strict();
const groupMessageSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  key: uuid,
  replyToId: uuid.nullable().optional(),
}).strict();
const groupStickerSchema = z.object({
  sticker: z.enum(stickerIds),
  key: uuid,
  replyToId: uuid.nullable().optional(),
}).strict();
const editMessageSchema = z.object({
  content: z.string().trim().max(2000),
}).strict();
const pinMessageSchema = z.object({
  pinned: z.boolean(),
}).strict();
const courseVideoUploadSchema = z.object({
  sizeBytes: z.number().int().min(1).max(100 * 1024 * 1024),
  contentType: z.literal("video/mp4"),
}).strict();
const openDirectSchema = z.object({
  targetUserId: uuid,
}).strict();
const readNotificationsSchema = z.object({ id: uuid.optional() }).strict();
const emptyBodySchema = z.object({}).strict();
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

const STUDIO_PAYLOAD_MAX_BYTES = 150_000;
const studioPayloadSchema = z.record(z.string(), z.unknown()).refine(
  (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= STUDIO_PAYLOAD_MAX_BYTES,
  "Nội dung quá lớn.",
);
const studioVideoSchema = z.object({
  conversationId: uuid.nullable().optional(),
  topic: z.string().trim().min(1).max(500),
  title: z.string().trim().min(1).max(180).optional(),
  subject: subjectSchema.nullable().optional(),
  documentIds: z.array(uuid).max(5).refine((ids) => new Set(ids).size === ids.length).optional(),
  quality: z.enum(["l", "m", "h"]).optional(),
  theme: z.enum(["dark", "light"]).optional(),
  voice: z.string().trim().max(64).nullable().optional(),
  key: uuid,
}).strict();
const studioCreateItemSchema = z.object({
  conversationId: uuid.nullable().optional(),
  kind: z.enum(["flashcards", "quiz", "mindmap"]),
  title: z.string().trim().min(1).max(180),
  topic: z.string().trim().min(1).max(500),
  subject: subjectSchema.nullable().optional(),
  payload: studioPayloadSchema,
  sourceCount: z.number().int().min(0).max(50).optional(),
  key: uuid,
}).strict();
const focusSessionSchema = z.object({
  planId: uuid.nullable().optional(),
  subject: z.string().trim().max(80).nullable().optional(),
  topic: z.string().trim().max(180).nullable().optional(),
  minutes: z.number().int().min(1).max(180),
}).strict();
const studioUpdateItemSchema = z.object({
  payload: studioPayloadSchema,
  title: z.string().trim().min(1).max(180).optional(),
}).strict();

// A reviewed lecture (up to 40,000 characters of Vietnamese Markdown) plus quiz and sources.
const LESSON_JSON_BYTES = 200_000;

function checkCourse(error: { code?: string; message: string } | null, feature = "Lộ trình học") {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, `${feature} chưa sẵn sàng. Vui lòng liên hệ quản trị viên.`);
  }
  check(error);
}
const checkCards = (error: { code?: string; message: string } | null) => checkCourse(error, "Thẻ ghi nhớ");
const checkStudio = (error: { code?: string; message: string } | null) => checkCourse(error, "Studio");

function checkCommunity(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883", "42703"].includes(error.code || "")) {
    throw new ApiError(503, "Thông báo và nhóm học chưa sẵn sàng. Vui lòng liên hệ quản trị viên.");
  }
  check(error);
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
function check(error: { message: string } | null) {
  if (!error) return;
  const code = Object.keys(failures).find((key) => error.message.includes(key));
  if (code) throw new ApiError(failures[code][0], failures[code][1], code);
  // Do not leak database details, SQL, credentials, or storage paths.
  throw new ApiError(500, "Không thể hoàn thành yêu cầu. Vui lòng thử lại.");
}
const RATE_LIMIT_POLICY_HEADER = '"burst";q=1;w=5, "5h";q=50;w=18000, "daily";q=100;w=86400';

function isAiQuota(value: unknown): value is AiQuota {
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

function rateLimitHeaders(quota: AiQuota): Record<string, string> {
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

const json = (data: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", ...extraHeaders },
  });

function imageBinaryResponse(data: unknown) {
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

async function handle(request: NextRequest) {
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
    const imagePost = request.method === "POST" && /^\/api\/(?:groups|direct)\/[^/]+\/images\/?$/.test(request.nextUrl.pathname);
    const chatMessagePost = request.method === "POST" && /^\/api\/conversations\/[^/]+\/messages\/?$/.test(request.nextUrl.pathname);
    // Reviewed lectures, answered practice tests, card batches, and Studio items can exceed 16 KB JSON.
    const lessonPost = request.method === "POST"
      && /^\/api\/(?:course\/manage|practice|cards|studio\/items|studio\/[^/]+\/update)\/?$/.test(request.nextUrl.pathname);
    const planPost = request.method === "POST"
      && /^\/api\/learning-plans\/?$/.test(request.nextUrl.pathname);
    const shareResourcePost = request.method === "POST"
      && /^\/api\/groups\/[^/]+\/resources\/?$/.test(request.nextUrl.pathname);
    const bodyLimit = imagePost
      ? 710_000
      : chatMessagePost
        ? 4_600_000
        : lessonPost
          ? LESSON_JSON_BYTES
          : planPost
            ? MAX_PLAN_JSON_BYTES
            : shareResourcePost
              ? 100_000
              : undefined;
    if (request.method !== "GET") checkMutationRequest(request, bodyLimit);
    const db = await sessionClient();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) throw new ApiError(401, "Vui lòng đăng nhập.", "UNAUTHORIZED");
    const parts = request.nextUrl.pathname
      .replace(/^\/api\/?/, "")
      .split("/")
      .filter(Boolean);
    const [resource, rawId, action] = parts;
    const method = request.method;
    const body = () => readJsonBody(request, bodyLimit);
    if (resource === "admin" || (resource === "documents" && action === "ocr")) {
      const { data: roleRows, error: roleError } = await db
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id);
      check(roleError);
      const permissions = resolveUserPermissions(extractRoleNames(roleRows));
      if (!permissions.isAdmin) {
        throw new ApiError(403, "Bạn không có quyền truy cập khu vực quản trị.", "FORBIDDEN");
      }
    }
    if (resource === "admin") {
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
      throw new ApiError(404, "Không tìm thấy API.");
    }
    if (resource === "learning-plans" && parts.length === 1) {
      const columns = "id,mode,content,revision";
      if (method === "GET") {
        const { data, error } = await db.rpc("app_list_learning_plans");
        check(error);
        return json(data ?? []);
      }
      if (method === "POST") {
        const { id, mode, content, revision } = learningPlanSchema.parse(await body());
        const table = db.from("learning_plans");
        const result = revision === null
          ? await table.upsert({ id, mode, content, user_id: user.id }, { onConflict: "id", ignoreDuplicates: true })
            .select(columns).maybeSingle()
          : await table.update({ content, revision: revision + 1 })
            .eq("id", id).eq("user_id", user.id).eq("mode", mode).eq("revision", revision)
            .select(columns).maybeSingle();
        check(result.error);
        if (!result.data) throw new ApiError(409, "Kế hoạch đã thay đổi. Hãy tải lại trước khi lưu.");
        return json(result.data, revision === null ? 201 : 200);
      }
    }
    if (resource === "practice") {
      if (method === "GET" && parts.length === 1) {
        const plan = uuid.parse(request.nextUrl.searchParams.get("plan"));
        const { data, error } = await db.from("practice_attempts")
          .select("id,plan_id,scope,total,correct,items,created_at")
          .eq("user_id", user.id).eq("plan_id", plan)
          .order("created_at", { ascending: false }).limit(20);
        checkCourse(error, "Đề luyện tập");
        return json(data ?? []);
      }
      if (method === "POST" && parts.length === 1) {
        const value = practiceSchema.parse(await body());
        const { data, error } = await db.rpc("app_record_practice", {
          p_id: value.id, p_plan: value.plan, p_scope: value.scope, p_items: value.items,
        });
        checkCourse(error, "Đề luyện tập");
        return json(data, 201);
      }
      if (method === "DELETE" && rawId && parts.length === 2) {
        const { data, error } = await db.from("practice_attempts").delete()
          .eq("id", uuid.parse(rawId)).eq("user_id", user.id).select("id").maybeSingle();
        checkCourse(error, "Đề luyện tập");
        if (!data) throw new ApiError(404, "Không tìm thấy lần luyện tập.");
        return json({ deleted: true });
      }
    }
    if (resource === "cards") {
      const plan = request.nextUrl.searchParams.get("plan");
      if (method === "GET" && parts.length === 1) {
        const planId = uuid.parse(plan);
        const { data, error } = await db.from("study_cards").select(CARD_COLUMNS)
          .eq("user_id", user.id).eq("plan_id", planId).order("created_at").limit(MAX_CARDS_PER_PLAN);
        checkCards(error);
        return json(data ?? []);
      }
      if (method === "GET" && rawId === "due" && parts.length === 2) {
        let query = db.from("study_cards").select(CARD_COLUMNS)
          .eq("user_id", user.id).lte("due_on", studyToday());
        if (plan) query = query.eq("plan_id", uuid.parse(plan));
        const { data, error } = await query.order("due_on").order("box").limit(200);
        checkCards(error);
        return json(data ?? []);
      }
      if (method === "GET" && rawId === "summary" && parts.length === 2) {
        const { data, error } = await db.rpc("app_card_summary");
        checkCards(error);
        return json(data);
      }
      if (method === "POST" && parts.length === 1) {
        const value = addCardsSchema.parse(await body());
        const { data, error } = await db.rpc("app_add_cards", { p_plan: value.plan, p_cards: value.cards });
        checkCards(error);
        return json({ added: data }, 201);
      }
      if (rawId && parts.length === 3 && action === "review" && method === "POST") {
        const { grade, confident } = reviewSchema.parse(await body());
        const { data, error } = await db.rpc("app_review_card", {
          p_card: uuid.parse(rawId),
          p_grade: grade,
          ...(confident !== undefined ? { p_confident: confident } : {}),
        });
        checkCards(error);
        return json(data);
      }
      if (rawId && parts.length === 2 && method === "POST") {
        const value = editCardSchema.parse(await body());
        const { data, error } = await db.from("study_cards").update(value)
          .eq("id", uuid.parse(rawId)).eq("user_id", user.id).select(CARD_COLUMNS).maybeSingle();
        checkCards(error);
        if (!data) throw new ApiError(404, "Không tìm thấy thẻ.");
        return json(data);
      }
      if (rawId && parts.length === 2 && method === "DELETE") {
        const { data, error } = await db.from("study_cards").delete()
          .eq("id", uuid.parse(rawId)).eq("user_id", user.id).select("id").maybeSingle();
        checkCards(error);
        if (!data) throw new ApiError(404, "Không tìm thấy thẻ.");
        return json({ deleted: true });
      }
    }
    if (resource === "course") {
      const subject = () => subjectSchema.parse(request.nextUrl.searchParams.get("subject"));
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db.rpc("app_course_overview", { p_subject: subject() });
        checkCourse(error);
        return json(data);
      }
      if (rawId === "diagnostic" && action === "complete" && parts.length === 3 && method === "POST") {
        const value = courseDiagnosticSubmitSchema.parse(await body());
        const { data, error } = await db.rpc("app_complete_course_diagnostic", {
          p_subject: value.subject,
          p_passed_lessons: value.passedLessons,
          p_score: value.score,
        });
        checkCourse(error, "Kiểm tra chẩn đoán");
        return json(data);
      }
      if (rawId === "manage" && parts.length === 2 && method === "GET") {
        const { data, error } = await db.rpc("app_manage_course_lessons", { p_subject: subject() });
        checkCourse(error);
        return json(data ?? []);
      }
      if (rawId === "manage" && parts.length === 2 && method === "POST") {
        const value = lessonSaveSchema.parse(await body());
        const { data, error } = await db.rpc("app_save_course_lesson", {
          p_lesson: value.lessonId, p_body: value.body, p_quiz: value.quiz,
          p_sources: value.sources, p_publish: value.publish, p_video: value.video ?? null,
        });
        checkCourse(error);
        return json(data);
      }
      if (rawId === "lessons" && action) {
        const lesson = lessonIdSchema.parse(action);
        if (parts.length === 3 && method === "GET") {
          const { data, error } = await db.rpc("app_course_lesson", { p_lesson: lesson });
          checkCourse(error);
          if (!data) throw new ApiError(404, "Bài học chưa có bài giảng được công bố.");
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "video-upload" && method === "POST") {
          const { data: roleRows, error: roleError } = await db
            .from("user_roles")
            .select("role")
            .eq("user_id", user.id);
          check(roleError);
          if (!resolveUserPermissions(extractRoleNames(roleRows)).canManageCourse) {
            throw new ApiError(403, "Chỉ giảng viên, quản lý tài liệu hoặc quản trị viên mới có thể tải video bài giảng.");
          }
          const uploadInput = courseVideoUploadSchema.parse(await body());
          if (!isR2Configured()) {
            throw new ApiError(503, "Dịch vụ lưu trữ video R2 chưa được cấu hình.");
          }
          await checkR2StorageCapacity(uploadInput.sizeBytes);
          await consumeR2Op("class_a", 1);
          const storagePath = `course-videos/${lesson}/${crypto.randomUUID()}.mp4`;
          const uploadUrl = createR2SignedUploadUrl(
            storagePath,
            uploadInput.contentType,
            3600,
            uploadInput.sizeBytes,
          );
          return json({ uploadUrl, storagePath }, 201);
        }
        if (parts.length === 4 && parts[3] === "video" && method === "GET") {
          const { data, error } = await db.rpc("app_course_lesson_video", { p_lesson: lesson });
          checkCourse(error);
          const video = data as { storage_path?: string; title?: string } | null;
          if (!video?.storage_path) {
            throw new ApiError(404, "Bài học chưa có video MP4 tải lên.");
          }
          if (!isR2Configured()) {
            throw new ApiError(503, "Dịch vụ lưu trữ video R2 chưa được cấu hình.");
          }
          await consumeR2Op("class_b", 1);
          const signedUrl = createR2SignedDownloadUrl(video.storage_path, { expiresSeconds: 3600 });
          return NextResponse.redirect(signedUrl, {
            status: 307,
            headers: { "Cache-Control": "private, no-store" },
          });
        }
        if (parts.length === 4 && parts[3] === "quiz" && method === "GET") {
          const { data, error } = await db.rpc("app_get_active_course_quiz", { p_lesson: lesson });
          checkCourse(error);
          return json(data ?? null);
        }
        if (parts.length === 4 && parts[3] === "quiz" && method === "POST") {
          emptyBodySchema.parse(await body());
          if (!isDirectDeployConfigured()) {
            throw new ApiError(
              503,
              "Tính năng tạo đề kiểm tra AI hiện tạm chưa sẵn sàng. Vui lòng thử lại sau.",
              "WORKER_OFFLINE",
            );
          }
          requireStorageConfiguration();
          const { data: prepData, error: prepError } = await db.rpc("app_prepare_course_quiz", { p_lesson: lesson });
          if (prepError) {
            const limited = await rateLimitResponse(db, prepError);
            if (limited) return limited;
          }
          checkCourse(prepError);
          const prep = (prepData ?? {}) as { lesson_body?: string; chunks?: DirectChatChunk[] };
          const chunks = Array.isArray(prep.chunks) ? prep.chunks : [];
          const lessonBody = typeof prep.lesson_body === "string" ? prep.lesson_body : "";
          const dist = pickCourseExamDistribution();
          const subjectKey = lesson.split(".")[0] as z.infer<typeof subjectSchema>;

          const firstGen = await callDeployDirect({
            question: courseExamPrompt(lesson, dist, [], lessonBody),
            history: [],
            chunks,
            subject: subjectKey,
            structured: true,
          });
          const candidates: CourseExamItem[] = parseCourseExamBlocks(firstGen.content);
          let assembled = assembleCourseExam(candidates, dist);
          const missingTotal = assembled.missing.easy + assembled.missing.medium + assembled.missing.hard;
          if (missingTotal > 0) {
            const topUp = await callDeployDirect({
              question: courseExamPrompt(
                lesson,
                assembled.missing,
                candidates.map((item) => item.question),
                lessonBody,
              ),
              history: [],
              chunks,
              subject: subjectKey,
              structured: true,
            });
            candidates.push(...parseCourseExamBlocks(topUp.content));
            assembled = assembleCourseExam(candidates, dist);
          }
          const remaining = assembled.missing.easy + assembled.missing.medium + assembled.missing.hard;
          if (remaining > 0 || assembled.items.length !== 20) {
            throw new ApiError(
              502,
              "AI chưa tạo đủ 20 câu hỏi hợp lệ theo cơ cấu mức độ. Vui lòng thử lại.",
            );
          }
          const { data: sessionData, error: sessionError } = await serviceClient().rpc("app_create_course_quiz_session", {
            p_user_id: user.id,
            p_lesson: lesson,
            p_questions: assembled.items,
          });
          checkCourse(sessionError);
          return json(sessionData, 201);
        }
        if (parts.length === 5 && parts[3] === "quiz" && parts[4] === "submit" && method === "POST") {
          const { sessionId, answers, confidences } = courseQuizSessionSubmitSchema.parse(await body());
          const { data, error } = await db.rpc("app_submit_course_quiz_session", {
            p_session: sessionId,
            p_answers: answers,
            ...(confidences !== undefined ? { p_confidences: confidences } : {}),
          });
          checkCourse(error);
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "submit" && method === "POST") {
          const { answers } = quizSubmitSchema.parse(await body());
          const { data, error } = await db.rpc("app_submit_lesson_quiz", { p_lesson: lesson, p_answers: answers });
          checkCourse(error);
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "complete" && method === "POST") {
          emptyBodySchema.parse(await body());
          const { error } = await db.rpc("app_complete_lesson", { p_lesson: lesson });
          checkCourse(error);
          return json({ completed: true });
        }
      }
    }
    if (resource === "learning-plans" && parts.length === 2 && method === "DELETE") {
      const { data, error } = await db.from("learning_plans").delete()
        .eq("id", uuid.parse(rawId)).eq("user_id", user.id).select("id").maybeSingle();
      check(error);
      if (!data) throw new ApiError(404, "Không tìm thấy kế hoạch.");
      return json({ deleted: true });
    }
    if (resource === "notifications") {
      if (method === "GET" && parts.length === 1) {
        const messageKinds = ["group_message", "direct_message"];
        let { data, error } = await db.from("notifications")
          .select("id,kind,title,body,conversation_id,group_id,direct_thread_id,unread_count,sender_name,source_name,source_type,created_at,read_at")
          .eq("user_id", user.id)
          .in("kind", messageKinds)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(50);
        if (error?.code === "42703") {
          const fallback = await db.from("notifications")
            .select("id,kind,title,body,conversation_id,group_id,direct_thread_id,created_at,read_at")
            .eq("user_id", user.id)
            .in("kind", messageKinds)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(50);
          data = fallback.data as typeof data;
          error = fallback.error;
        }
        checkCommunity(error);
        const { count, error: countError } = await db.from("notifications")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id)
          .in("kind", messageKinds)
          .is("read_at", null);
        checkCommunity(countError);
        return json({ items: data ?? [], unread: count ?? 0 });
      }
      if (method === "POST" && rawId === "read" && parts.length === 2) {
        const value = readNotificationsSchema.parse(await body());
        const { error } = await db.rpc("app_read_notifications", { p_id: value.id ?? null });
        checkCommunity(error);
        return json({ ok: true });
      }
    }
    if (resource === "sections") {
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db.rpc("app_list_course_sections");
        checkCommunity(error);
        return json(data ?? []);
      }
      if (method === "POST" && parts.length === 1) {
        const value = createSectionSchema.parse(await body());
        const { data, error } = await db.rpc("app_create_course_section", {
          p_code: value.code,
          p_title: value.title,
          p_subject: value.subject,
          p_semester: value.semester,
          p_description: value.description,
          p_key: value.key,
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (method === "POST" && rawId === "join" && parts.length === 2) {
        const value = joinSectionSchema.parse(await body());
        const { data, error } = await db.rpc("app_join_course_section", {
          p_join_code: value.joinCode,
        });
        checkCommunity(error);
        if (
          data &&
          typeof data === "object" &&
          "error" in data &&
          typeof (data as { error?: unknown }).error === "string"
        ) {
          checkCommunity({ message: (data as { error: string }).error });
        }
        return json(data);
      }
      if (rawId === "documents") {
        if (method === "GET" && parts.length === 2) {
          const sectionParam = request.nextUrl.searchParams.get("sectionId");
          const { data, error } = await db.rpc("app_list_section_documents", {
            p_section: sectionParam ? uuid.parse(sectionParam) : null,
          });
          checkCommunity(error);
          return json(data ?? []);
        }
        if (method === "PATCH" && action && parts.length === 3) {
          const linkId = uuid.parse(action);
          const value = updateSectionDocSchema.parse(await body());
          const { data, error } = await db.rpc("app_update_section_document", {
            p_section_doc_id: linkId,
            p_name: value.name,
            p_week_number: value.weekNumber ?? null,
            p_tags: value.tags ?? [],
            p_note: value.note ?? "",
            p_pinned: value.pinned ?? false,
          });
          checkCommunity(error);
          return json(data);
        }
        if (method === "DELETE" && action && parts.length === 3) {
          const linkId = uuid.parse(action);
          const deleteFile = request.nextUrl.searchParams.get("deleteFile") === "1";
          const { data, error } = await db.rpc("app_remove_section_document", {
            p_section_doc_id: linkId,
            p_delete_file: deleteFile,
          });
          checkCommunity(error);
          const payload = data && typeof data === "object"
            ? (data as { removed?: boolean; file_deleted?: boolean; storage_objects?: { storage_path?: string; storage_provider?: string }[] })
            : null;
          if (payload?.file_deleted && Array.isArray(payload.storage_objects) && payload.storage_objects.length > 0) {
            await cleanupSectionStorageObjects(db, payload.storage_objects);
          }
          return json({
            removed: Boolean(payload?.removed),
            fileDeleted: Boolean(payload?.file_deleted),
          });
        }
      }
      if (rawId && parts.length === 2 && method === "PATCH") {
        const sectionId = uuid.parse(rawId);
        const value = updateSectionSchema.parse(await body());
        const { data, error } = await db.rpc("app_update_course_section", {
          p_section: sectionId,
          p_code: value.code,
          p_title: value.title,
          p_subject: value.subject,
          p_semester: value.semester,
          p_description: value.description,
          p_join_code_enabled: value.joinCodeEnabled,
          p_only_staff_can_post: value.onlyStaffCanPost,
          p_regenerate_code: value.regenerateCode ?? false,
        });
        checkCommunity(error);
        return json(data);
      }
      if (rawId && parts.length === 2 && method === "DELETE") {
        const sectionId = uuid.parse(rawId);
        const { data, error } = await db.rpc("app_delete_course_section", {
          p_section: sectionId,
        });
        checkCommunity(error);
        return json({ deleted: Boolean(data) });
      }
      if (rawId && action === "members") {
        const sectionId = uuid.parse(rawId);
        if (parts.length === 3 && method === "POST") {
          const value = addSectionMembersSchema.parse(await body());
          const { data, error } = await db.rpc("app_add_section_members", {
            p_section: sectionId,
            p_usernames: value.usernames,
            p_class_role: value.classRole ?? "student",
          });
          checkCommunity(error);
          return json(data, 201);
        }
        if (parts.length === 4 && method === "PATCH") {
          const memberId = uuid.parse(parts[3]);
          const value = setSectionRoleSchema.parse(await body());
          const { data, error } = await db.rpc("app_set_section_member_role", {
            p_section: sectionId,
            p_member_id: memberId,
            p_class_role: value.classRole,
          });
          checkCommunity(error);
          return json(data);
        }
        if (parts.length === 4 && method === "DELETE") {
          const memberId = uuid.parse(parts[3]);
          const { data, error } = await db.rpc("app_remove_section_member", {
            p_section: sectionId,
            p_member_id: memberId,
          });
          checkCommunity(error);
          return json(data);
        }
      }
      if (rawId && action === "announcements" && parts.length === 3 && method === "POST") {
        const sectionId = uuid.parse(rawId);
        const value = sectionAnnouncementSchema.parse(await body());
        const { data, error } = await db.rpc("app_post_section_announcement", {
          p_section: sectionId,
          p_title: value.title,
          p_content: value.content,
          p_key: value.key,
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (rawId && action === "documents" && parts.length === 3 && method === "POST") {
        const sectionId = uuid.parse(rawId);
        const value = attachSectionDocSchema.parse(await body());
        const { data, error } = await db.rpc("app_attach_section_document", {
          p_section: sectionId,
          p_document_id: value.documentId,
          p_week_number: value.weekNumber ?? null,
          p_tags: value.tags ?? [],
          p_note: value.note ?? "",
          p_pinned: value.pinned ?? false,
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (rawId === "assignments") {
        if (parts.length === 3 && method === "DELETE") {
          const { data, error } = await db.rpc("app_delete_section_assignment", {
            p_assignment: uuid.parse(action),
          });
          checkCommunity(error);
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "submit" && method === "POST") {
          const value = submitAssignmentSchema.parse(await body());
          const { data, error } = await db.rpc("app_submit_section_assignment", {
            p_assignment: uuid.parse(action),
            p_answer_text: value.answerText,
            p_quiz_answers: value.quizAnswers,
          });
          checkCommunity(error);
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "submissions" && method === "GET") {
          const { data, error } = await db.rpc("app_list_assignment_submissions", {
            p_assignment: uuid.parse(action),
          });
          checkCommunity(error);
          return json(data ?? []);
        }
      }
      if (rawId === "submissions" && parts.length === 4 && parts[3] === "grade" && method === "POST") {
        const value = gradeSubmissionSchema.parse(await body());
        const { data, error } = await db.rpc("app_grade_assignment_submission", {
          p_submission: uuid.parse(action),
          p_score: value.score,
          p_feedback: value.feedback,
        });
        checkCommunity(error);
        return json(data);
      }
      if (rawId && action === "assignments" && parts.length === 3) {
        const sectionId = uuid.parse(rawId);
        if (method === "GET") {
          const { data, error } = await db.rpc("app_list_section_assignments", {
            p_section: sectionId,
          });
          checkCommunity(error);
          return json(data ?? []);
        }
        if (method === "POST") {
          const value = createAssignmentSchema.parse(await body());
          const { data, error } = await db.rpc("app_create_section_assignment", {
            p_section: sectionId,
            p_title: value.title,
            p_description: value.description,
            p_week_number: value.weekNumber ?? null,
            p_due_at: value.dueAt ?? null,
            p_assignment_type: value.assignmentType,
            p_quiz_items: value.quizItems ?? [],
            p_max_score: value.maxScore,
          });
          checkCommunity(error);
          return json(data, 201);
        }
      }
      if (rawId && action === "insights" && parts.length === 3 && method === "GET") {
        const { data, error } = await db.rpc("app_section_class_insights", {
          p_section: uuid.parse(rawId),
        });
        checkCommunity(error);
        return json(data);
      }
      throw new ApiError(404, "Không tìm thấy API.");
    }
    if (resource === "groups") {
      if (method === "GET" && parts.length === 1) {
        const subject = request.nextUrl.searchParams.get("subject");
        const { data, error } = await db.rpc("app_list_groups", {
          p_subject: subject === null ? null : documentSubjectSchema.parse(subject),
        });
        checkCommunity(error);
        return json((data ?? []).map((group: { owner_id: string }) => ({ ...group, owned: group.owner_id === user.id })));
      }
      if (method === "POST" && parts.length === 1) {
        const value = createGroupSchema.parse(await body());
        const { data, error } = await db.rpc("app_create_group", {
          p_name: value.name, p_subject: value.subject,
          p_description: value.description, p_key: value.key,
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "members" && parts.length === 3 && method === "GET") {
        const { data, error } = await db.rpc("app_group_members", { p_group: uuid.parse(rawId) });
        checkCommunity(error);
        return json(data);
      }
      if (action === "members" && parts.length === 4 && method === "DELETE") {
        const { data, error } = await db.rpc("app_remove_group_member", {
          p_group: uuid.parse(rawId), p_member: uuid.parse(parts[3]),
        });
        checkCommunity(error);
        return json(data);
      }
      if (parts.length === 2 && method === "DELETE") {
        const { error } = await db.rpc("app_delete_group", { p_group: uuid.parse(rawId) });
        checkCommunity(error);
        return json({ ok: true });
      }
      if (action === "settings" && parts.length === 3 && method === "POST") {
        const value = createGroupSchema.pick({ name: true, description: true }).parse(await body());
        const { data, error } = await db.rpc("app_update_group", {
          p_group: uuid.parse(rawId), p_name: value.name, p_description: value.description,
        });
        checkCommunity(error);
        return json(data);
      }
      if (action === "pinned" && parts.length === 3 && method === "GET") {
        const { data, error } = await db.rpc("app_group_pinned_messages", { p_group: uuid.parse(rawId) });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (rawId === "resources") {
        if (parts.length === 3 && method === "DELETE") {
          const { data, error } = await db.rpc("app_delete_group_resource", {
            p_resource: uuid.parse(action),
          });
          checkCommunity(error);
          return json(data);
        }
        if (parts.length === 4 && parts[3] === "clone" && method === "POST") {
          emptyBodySchema.parse(await body());
          const { data, error } = await db.rpc("app_clone_group_resource", {
            p_resource: uuid.parse(action),
          });
          checkCommunity(error);
          return json(data, 201);
        }
      }
      if (rawId && action === "resources" && parts.length === 3) {
        const groupId = uuid.parse(rawId);
        if (method === "GET") {
          const { data, error } = await db.rpc("app_list_group_resources", { p_group: groupId });
          checkCommunity(error);
          return json(data ?? []);
        }
        if (method === "POST") {
          const value = shareResourceSchema.parse(await body());
          const { data, error } = await db.rpc("app_share_group_resource", {
            p_group: groupId,
            p_kind: value.kind,
            p_title: value.title,
            p_subject: value.subject,
            p_topic: value.topic,
            p_payload: value.payload,
          });
          checkCommunity(error);
          return json(data, 201);
        }
      }
      if (action === "images" && parts.length === 3 && method === "POST") {
        const value = groupImageSchema.parse(await readJsonBody(request, 710_000));
        const { data, error } = await db.rpc("app_post_group_image_message", {
          p_group: uuid.parse(rawId), p_content: value.content, p_key: value.key,
          p_image: value.image, p_mime: value.mime,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "images" && parts.length === 4 && method === "GET") {
        const { data, error } = await db.rpc("app_get_group_message_image", {
          p_group: uuid.parse(rawId), p_message: uuid.parse(parts[3]),
        });
        checkCommunity(error);
        return imageBinaryResponse(data);
      }
      if (action === "messages" && parts.length === 4 && method === "PATCH") {
        const value = editMessageSchema.parse(await body());
        const { data, error } = await db.rpc("app_edit_group_message", {
          p_group: uuid.parse(rawId),
          p_message: uuid.parse(parts[3]),
          p_content: value.content,
        });
        checkCommunity(error);
        return json(data);
      }
      if (action === "messages" && parts.length === 4 && method === "DELETE") {
        const { data, error } = await db.rpc("app_delete_group_message", {
          p_group: uuid.parse(rawId),
          p_message: uuid.parse(parts[3]),
        });
        checkCommunity(error);
        return json(data);
      }
      if (action === "messages" && parts.length === 5 && parts[4] === "pin" && method === "POST") {
        const value = pinMessageSchema.parse(await body());
        const { data, error } = await db.rpc("app_set_group_pin", {
          p_group: uuid.parse(rawId),
          p_message: uuid.parse(parts[3]),
          p_pinned: value.pinned,
        });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (action === "messages" && parts.length === 5 && parts[4] === "reaction" && method === "POST") {
        const value = z.object({ reaction: z.enum(Object.keys(groupReactionOptions)).nullable() }).strict().parse(await body());
        const { data, error } = await db.rpc("app_set_group_reaction", {
          p_group: uuid.parse(rawId), p_message: uuid.parse(parts[3]), p_reaction: value.reaction,
        });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (parts.length === 3 && ["join", "leave", "messages", "stickers"].includes(action)) {
        const id = uuid.parse(rawId);
        if (method === "POST" && ["join", "leave"].includes(action)) {
          emptyBodySchema.parse(await body());
          const { data, error } = await db.rpc(action === "join" ? "app_join_group" : "app_leave_group", { p_group: id });
          checkCommunity(error);
          return json(action === "leave" ? { ok: true } : data);
        }
        if (action === "messages" && method === "GET") {
          const before = request.nextUrl.searchParams.get("before");
          const { data, error } = await db.rpc("app_group_messages", {
            p_group: id, p_before: before === null ? null : z.iso.datetime({ offset: true }).parse(before),
          });
          checkCommunity(error);
          return json(data ?? []);
        }
        if (action === "messages" && method === "POST") {
          const value = groupMessageSchema.parse(await body());
          const { data, error } = await db.rpc("app_post_group_message", {
            p_group: id, p_content: value.content, p_key: value.key,
            ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
          });
          checkCommunity(error);
          return json(data, 201);
        }
        if (action === "stickers" && method === "POST") {
          const value = groupStickerSchema.parse(await body());
          const { data, error } = await db.rpc("app_post_group_sticker", {
            p_group: id, p_sticker: value.sticker, p_key: value.key,
            ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
          });
          checkCommunity(error);
          return json(data, 201);
        }
      }
    }
    if (resource === "direct") {
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db.rpc("app_list_direct_threads");
        checkCommunity(error);
        return json(data ?? []);
      }
      if (method === "GET" && parts.length === 2 && rawId === "users") {
        const search = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 60);
        const { data, error } = await db.rpc("app_search_learners", { p_query: search });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (method === "POST" && parts.length === 2 && rawId === "open") {
        const value = openDirectSchema.parse(await body());
        const { data, error } = await db.rpc("app_open_direct_thread", { p_target: value.targetUserId });
        checkCommunity(error);
        return json(data);
      }
      if (parts.length >= 3) {
        const id = uuid.parse(rawId);
        if (action === "messages" && parts.length === 3 && method === "GET") {
          const before = request.nextUrl.searchParams.get("before");
          const { data, error } = await db.rpc("app_direct_messages", {
            p_thread: id,
            p_before: before === null ? null : z.iso.datetime({ offset: true }).parse(before),
          });
          checkCommunity(error);
          return json(data ?? []);
        }
        if (action === "messages" && parts.length === 3 && method === "POST") {
          const value = groupMessageSchema.parse(await body());
          const { data, error } = await db.rpc("app_post_direct_message", {
            p_thread: id,
            p_content: value.content,
            p_key: value.key,
            ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
          });
          checkCommunity(error);
          return json(data, 201);
        }
        if (action === "messages" && parts.length === 4 && method === "PATCH") {
          const value = editMessageSchema.parse(await body());
          const { data, error } = await db.rpc("app_edit_direct_message", {
            p_thread: id,
            p_message: uuid.parse(parts[3]),
            p_content: value.content,
          });
          checkCommunity(error);
          return json(data);
        }
        if (action === "messages" && parts.length === 4 && method === "DELETE") {
          const { data, error } = await db.rpc("app_delete_direct_message", {
            p_thread: id,
            p_message: uuid.parse(parts[3]),
          });
          checkCommunity(error);
          return json(data);
        }
        if (action === "images" && parts.length === 3 && method === "POST") {
          const value = groupImageSchema.parse(await readJsonBody(request, 710_000));
          const { data, error } = await db.rpc("app_post_direct_image_message", {
            p_thread: id,
            p_content: value.content,
            p_key: value.key,
            p_image: value.image,
            p_mime: value.mime,
            ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
          });
          checkCommunity(error);
          return json(data, 201);
        }
        if (action === "images" && parts.length === 4 && method === "GET") {
          const { data, error } = await db.rpc("app_get_direct_message_image", {
            p_thread: id,
            p_message: uuid.parse(parts[3]),
          });
          checkCommunity(error);
          return imageBinaryResponse(data);
        }
        if (action === "stickers" && parts.length === 3 && method === "POST") {
          const value = groupStickerSchema.parse(await body());
          const { data, error } = await db.rpc("app_post_direct_sticker", {
            p_thread: id,
            p_sticker: value.sticker,
            p_key: value.key,
            ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
          });
          checkCommunity(error);
          return json(data, 201);
        }
        if (action === "read" && parts.length === 3 && method === "POST") {
          emptyBodySchema.parse(await body());
          const { error } = await db.rpc("app_mark_direct_read", { p_thread: id });
          checkCommunity(error);
          return json({ ok: true });
        }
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
    if (resource === "exams") {
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db.rpc("app_list_exam_targets");
        checkCourse(error, "Kế hoạch ôn thi");
        return json(data ?? []);
      }
      if (method === "POST" && parts.length === 1) {
        const value = examTargetSchema.parse(await body());
        const { data, error } = await db.rpc("app_upsert_exam_target", {
          p_id: value.id ?? null,
          p_subject: value.subject,
          p_title: value.title,
          p_exam_date: value.examDate,
          p_daily_minutes: value.dailyMinutes,
        });
        checkCourse(error, "Kế hoạch ôn thi");
        return json(data, value.id ? 200 : 201);
      }
      if (method === "DELETE" && rawId && parts.length === 2) {
        const { data, error } = await db.rpc("app_delete_exam_target", { p_id: uuid.parse(rawId) });
        checkCourse(error, "Kế hoạch ôn thi");
        return json(data ?? { deleted: true });
      }
    }
    if (resource === "status" && method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_worker_online");
      check(error);
      const { data: provider, error: providerError } = await db.rpc("app_ai_provider");
      if (providerError && ["PGRST202", "42P01", "42703"].includes(providerError.code)) {
        throw new ApiError(503, "Cấu hình AI chưa được cập nhật. Vui lòng áp dụng migration embedding_profiles.");
      }
      check(providerError);
      const { data: ocrAvailable, error: ocrError } = await db.rpc("app_ocr_available");
      if (ocrError && !["PGRST202", "42883"].includes(ocrError.code || "")) {
        check(ocrError);
      }
      const { data: active, error: activeError } = await db
        .from("jobs")
        .select("id,payload")
        .eq("kind", "chat")
        .in("status", ["queued", "running"])
        .limit(1)
        .maybeSingle();
      check(activeError);
      const activePayload = active?.payload && typeof active.payload === "object"
        ? (active.payload as { conversation_id?: unknown; temporary?: unknown })
        : null;
      const activeConversationId =
        typeof activePayload?.conversation_id === "string" ? activePayload.conversation_id : null;
      const localOnline = Boolean(data);
      const directDeploy = isDirectDeployConfigured();
      return json({
        online: localOnline || directDeploy,
        localWorkerOnline: localOnline,
        directDeployAvailable: directDeploy,
        ocrAvailable: ocrAvailable === true || directDeploy,
        provider: localOnline
          ? (["openrouter", "ollama", "ollama_with_openrouter_fallback", "deploy", "deploy_with_ollama_fallback"].includes(provider) ? provider : null)
          : directDeploy
            ? "deploy"
            : null,
        activeChat: active && activeConversationId
          ? { id: active.id, conversation_id: activeConversationId, ...(activePayload?.temporary ? { temporary: true } : {}) }
          : null,
      });
    }
    if (resource === "insights" && method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_learning_insights");
      checkCourse(error, "Phân tích học tập");
      return json(data);
    }
    if (resource === "focus" && parts.length === 1) {
      if (method === "GET") {
        const { data, error } = await db.rpc("app_focus_summary");
        checkCourse(error, "Phiên tập trung");
        return json(data);
      }
      if (method === "POST") {
        const value = focusSessionSchema.parse(await body());
        const { data, error } = await db.rpc("app_record_focus_session", {
          p_plan: value.planId ?? null,
          p_subject: value.subject ?? null,
          p_topic: value.topic ?? null,
          p_minutes: value.minutes,
        });
        checkCourse(error, "Phiên tập trung");
        return json(data, 201);
      }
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
    if (resource === "documents") {
      if (rawId === "annotations" && action && parts.length === 3) {
        const annotationId = uuid.parse(action);
        if (method === "PATCH") {
          const value = toggleAnnotationResolvedSchema.parse(await body());
          const { data, error } = await db.rpc("app_toggle_annotation_resolved", {
            p_annotation_id: annotationId,
            p_resolved: value.resolved,
          });
          checkRepository(error);
          return json(data);
        }
        if (method === "DELETE") {
          const { data, error } = await db.rpc("app_delete_document_annotation", {
            p_annotation_id: annotationId,
          });
          checkRepository(error);
          return json(data ?? { deleted: true });
        }
      }
      if (rawId && action === "annotations" && parts.length === 3) {
        const docId = uuid.parse(rawId);
        if (method === "GET") {
          const rawPage = request.nextUrl.searchParams.get("page");
          const pageNum = rawPage ? z.coerce.number().int().min(1).max(5000).parse(rawPage) : null;
          const { data, error } = await db.rpc("app_list_document_annotations", {
            p_document_id: docId,
            p_page: pageNum,
          });
          checkRepository(error);
          return json(data);
        }
        if (method === "POST") {
          const value = createAnnotationSchema.parse(await body());
          const { data, error } = await db.rpc("app_create_document_annotation", {
            p_document_id: docId,
            p_page_number: value.pageNumber,
            p_content: value.content,
            p_quote: value.quote ?? "",
            p_kind: value.kind,
            p_parent_id: value.parentId ?? null,
          });
          checkRepository(error);
          return json(data, 201);
        }
      }
      if (method === "GET" && rawId === "figures" && parts.length === 2) {
        const idsParam = request.nextUrl.searchParams.get("ids") ?? "";
        const parsedIds = idsParam
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 10)
          .map((item) => uuid.parse(item));
        if (parsedIds.length === 0) return json([]);
        const { data, error } = await db.rpc("app_list_document_figures", {
          p_document_ids: parsedIds,
        });
        checkRepository(error);
        return json(data ?? []);
      }
      if (method === "GET" && rawId && action === "figures" && parts.length === 4) {
        const id = uuid.parse(rawId);
        const figureId = uuid.parse(parts[3]);
        const { data: fig, error } = await db.rpc("app_document_figure", {
          p_document_id: id,
          p_figure_id: figureId,
        });
        checkRepository(error);
        if (!fig) throw new ApiError(404, "Không tìm thấy hình minh họa.");
        let signedUrl: string;
        if (fig.storage_provider === "r2") {
          if (!isR2Configured()) {
            throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
          }
          await consumeR2Op("class_b", 1);
          signedUrl = createR2SignedDownloadUrl(fig.storage_path, {
            expiresSeconds: 300,
          });
        } else {
          const { data: signed, error: signError } = await db.storage.from("documents").createSignedUrl(
            fig.storage_path,
            300,
          );
          check(signError);
          if (!signed?.signedUrl) throw new ApiError(404, "Hình minh họa không còn khả dụng.");
          signedUrl = signed.signedUrl;
        }
        const response = NextResponse.redirect(signedUrl, 307);
        response.headers.set("Cache-Control", "private, max-age=120");
        return response;
      }
      if (method === "GET" && rawId && parts.length <= 3 && (!action || action === "file" || action === "ocr")) {
        const id = uuid.parse(rawId);
        if (action === "ocr") {
          const { data, error } = await db.rpc("app_get_document_ocr", { p_id: id });
          checkRepository(error);
          if (!data) throw new ApiError(404, "Không tìm thấy kết quả OCR của tài liệu.");
          return json(data);
        }
        if (action === "file") {
          const { data: doc, error } = await db.rpc("app_document_file", { p_id: id });
          checkRepository(error);
          if (!doc) throw new ApiError(404, "Không tìm thấy tài liệu.");
          let signedUrl: string;
          if (doc.storage_provider === "r2") {
            if (!isR2Configured()) {
              throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
            }
            await consumeR2Op("class_b", 1);
            signedUrl = createR2SignedDownloadUrl(doc.storage_path, {
              expiresSeconds: 120,
              downloadName: doc.file_type === "docx" ? doc.name : undefined,
            });
          } else {
            const { data: signed, error: signError } = await db.storage.from("documents").createSignedUrl(
              doc.storage_path, 120, doc.file_type === "docx" ? { download: doc.name } : undefined,
            );
            check(signError);
            if (!signed?.signedUrl) throw new ApiError(404, "Tệp tài liệu không còn khả dụng.");
            signedUrl = signed.signedUrl;
          }
          const page = request.nextUrl.searchParams.get("page");
          const suffix = doc.file_type === "pdf" && page ? `#page=${z.coerce.number().int().min(1).max(doc.page_count ?? 100000).parse(page)}` : "";
          const response = NextResponse.redirect(`${signedUrl}${suffix}`, 307);
          response.headers.set("Cache-Control", "private, no-store");
          return response;
        }
        const chunk = request.nextUrl.searchParams.get("chunk");
        const { data, error } = await db.rpc("app_get_document", { p_id: id, p_chunk: chunk ? uuid.parse(chunk) : null });
        checkRepository(error);
        if (!data) throw new ApiError(404, "Không tìm thấy tài liệu.");
        return json(data);
      }
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db.rpc("app_list_my_documents");
        checkRepository(error);
        return json(data);
      }
      if (
        rawId === "upload-intent" &&
        method === "POST" &&
        parts.length === 2
      ) {
        const value = uploadSchema.parse(await body());
        if (isQuestionImageName(value.name)) {
          if (value.size > MAX_QUESTION_IMAGE_SIZE) throw new ApiError(400, "Ảnh câu hỏi vượt quá 3 MB.");
          const { data: online, error: ocrError } = await db.rpc("app_ocr_available");
          check(ocrError);
          if (!online) throw new ApiError(503, "Worker OCR đang tạm dừng. Hãy thử lại khi máy đọc ảnh hoạt động.");
        }
        const useR2 = isR2Configured();
        if (!useR2) requireStorageConfiguration();
        const intentArgs: Record<string, unknown> = {
          p_name: value.name,
          p_size: value.size,
          p_subject: value.subject,
          p_key: value.key,
        };
        if (useR2) intentArgs.p_provider = "r2";
        const { data: doc, error } = await db.rpc("app_upload_intent", intentArgs);
        check(error);
        if (doc.status !== "uploading")
          return json({ document: doc, upload: null });
        // Storage upload tokens last two hours. Bound re-signing so the worker
        // can perform a final cleanup after every issued token has expired.
        const createdAt = Date.parse(doc.created_at);
        if (!Number.isFinite(createdAt) || Date.now() - createdAt > 3600000)
          throw new ApiError(
            409,
            "Phiên tải lên đã hết hạn. Xác nhận file đã tải hoặc xóa bản tải dở và thử lại.",
          );
        if (doc.storage_provider === "r2") {
          if (!isR2Configured()) {
            throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
          }
          const contentType = fileTypeMime(doc.file_type);
          if (!contentType) throw new ApiError(400, "Định dạng tệp không được hỗ trợ.");
          const url = createR2SignedUploadUrl(
            doc.storage_path,
            contentType,
            3600,
            Number(doc.size_bytes),
          );
          return json({ document: doc, upload: { provider: "r2", url, contentType } }, 201);
        }
        requireStorageConfiguration();
        const { data: upload, error: uploadError } =
          await storageAdmin().createSignedUploadUrl(doc.storage_path, {
            upsert: false,
          });
        check(uploadError);
        return json({ document: doc, upload }, 201);
      }
      if (
        rawId &&
        ((method === "POST" && ["complete", "retry"].includes(action)) ||
          method === "DELETE")
      ) {
        if (parts.length !== (method === "DELETE" ? 2 : 3))
          throw new ApiError(404, "Không tìm thấy API.");
        const id = uuid.parse(rawId);
        const { key } = keySchema.parse(await body());
        const { data: doc, error: docError } = await db
          .from("documents")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        check(docError);
        if (!doc) throw new ApiError(404, "Không tìm thấy tài liệu.");
        if (action === "complete" && doc.status === "uploading") {
          const expectedType = fileTypeMime(doc.file_type);
          let uploadedSize: number;
          let uploadedType: string | null;
          if (doc.storage_provider === "r2") {
            if (!isR2Configured()) {
              throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
            }
            await consumeR2Op("class_b", 1);
            const info = await headR2Object(doc.storage_path);
            if (!info) throw new ApiError(400, "File chưa được tải lên thành công.");
            uploadedSize = info.size;
            uploadedType = info.contentType;
          } else {
            requireStorageConfiguration();
            const { data: info, error: infoError } = await storageAdmin().info(
              doc.storage_path,
            );
            if (infoError || !info)
              throw new ApiError(400, "File chưa được tải lên thành công.");
            uploadedSize = Number(info.size);
            uploadedType = info.contentType ?? null;
          }
          if (
            !expectedType ||
            uploadedSize !== Number(doc.size_bytes) ||
            uploadedType !== expectedType
          )
            throw new ApiError(
              400,
              "Dung lượng hoặc định dạng file không khớp.",
            );
        }
        const { data, error } = await db.rpc("app_enqueue_document", {
          p_id: id,
          p_action: method === "DELETE" ? "delete" : action,
          p_key: key,
        });
        check(error);
        return json(data, 202);
      }
    }
    if (resource === "knowledge" && method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_list_knowledge_documents");
      checkRepository(error);
      return json(data ?? []);
    }
    if (resource === "conversations") {
      if (method === "GET" && parts.length === 1) {
        const { data, error } = await db
          .from("conversations")
          .select("id,title,created_at,pinned_at,unread")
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
        const { data, error } = await db.rpc(temporary ? "app_create_temporary_conversation" : "app_create_conversation", {
          p_key: key,
        });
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
            .or(`temporary_until.is.null,temporary_until.gt.${new Date().toISOString()}`)
            .maybeSingle();
          check(convError);
          if (!conversation)
            throw new ApiError(404, "Không tìm thấy hội thoại.");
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
            validateImageAttachment(value.image);
          }
          const retrievalMode = value.mode === "search" ? "search" : value.documentIds.length ? "documents" : "library";
          const directConfigured = isDirectDeployConfigured();
          const promptIsStructured = !value.image && isStructuredStudyPrompt(value.question);
          const isStructured = promptIsStructured;
          let useDirectServerless =
            Boolean(value.image) || (directConfigured && isStructured);
          if (!useDirectServerless && directConfigured) {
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
              if (begun.already_exists) {
                return json(begun, 202);
              }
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
              ...(promptIsStructured ? { p_skip_quota: true } : {}),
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
            if (begun.already_exists) {
              return json(begun, 202);
            }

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
              const ctx = (ctxData ?? {}) as {
                history?: DirectChatHistoryItem[];
                chunks?: DirectChatChunk[];
                recent_image?: DirectChatRecentImage | null;
              };
              const generated = await callDeployDirect({
                question: value.question,
                history: Array.isArray(ctx.history) ? ctx.history : [],
                chunks: Array.isArray(ctx.chunks) ? ctx.chunks : [],
                subject: value.subject ?? null,
                image: value.image,
                recentImage: ctx.recent_image ?? undefined,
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
            ...(value.subject || promptIsStructured ? { p_subject: value.subject ?? null } : {}),
            ...(value.subject || retrievalMode !== "documents" || promptIsStructured ? { p_mode: retrievalMode } : {}),
            ...(promptIsStructured ? { p_skip_quota: true } : {}),
          });
          if (error) {
            const limited = await rateLimitResponse(db, error);
            if (limited) return limited;
          }
          check(error);
          return json(data, 202);
        }
      }
    }
    if (resource === "studio") {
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
    }
    if (resource === "jobs" && action === "stop" && method === "POST" && parts.length === 3) {
      const { data, error } = await db.rpc("app_stop_chat", { p_job: uuid.parse(rawId) });
      check(error);
      return json({ status: data });
    }
    if (resource === "jobs" && method === "GET" && parts.length === 2) {
      const { data, error } = await db
        .from("jobs")
        .select(
          "id,kind,status,attempts,error,created_at,started_at,finished_at",
        )
        .eq("id", uuid.parse(rawId))
        .maybeSingle();
      check(error);
      if (!data) throw new ApiError(404, "Không tìm thấy tác vụ.");
      return json(data);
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
        p_id: source.document_id, p_chunk: source.chunk_id,
      });
      if (docError?.message.includes("NOT_FOUND")) return json({ ...source, available: false });
      checkRepository(docError);
      if (!source.chunk_id || doc?.status !== "ready" || !doc.requested_chunk_available)
        return json({ ...source, available: false });
      const page = doc.excerpt?.page ?? source.page;
      const file = `/api/documents/${doc.id}/file`;
      const url = doc.file_type === "pdf" && page ? `${file}?page=${page}` : file;
      return json({ ...source, document_id: doc.id, document_name: doc.name, page, available: true, url,
        ...(doc.can_view_ocr ? { content: doc.excerpt?.content } : {}) });
    }
    throw new ApiError(404, "Không tìm thấy API.");
  } catch (error) {
    if (error instanceof z.ZodError)
      return json(
        {
          error:
            "Dữ liệu không hợp lệ. Kiểm tra định dạng, dung lượng và số tài liệu đã chọn.",
        },
        400,
      );
    if (error instanceof ApiError || error instanceof RequestError || error instanceof DeployDirectError)
      return json(
        {
          error: error.message,
          ...(("code" in error && error.code) ? { code: error.code } : {}),
        },
        error.status,
      );
    return json(
      { error: "Dịch vụ tạm thời không khả dụng. Vui lòng thử lại." },
      500,
    );
  }
}

function checkAdminRpc(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, "Chức năng quản trị chưa được cấu hình. Vui lòng áp dụng migration phân quyền.");
  }
  check(error);
}

function checkRepository(error: { code?: string; message: string } | null) {
  if (error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || "")) {
    throw new ApiError(503, "Kho tài liệu chưa được cấu hình. Vui lòng áp dụng migration document_repository.");
  }
  check(error);
}

function requireStorageConfiguration() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new ApiError(503, "Dịch vụ tải tài liệu chưa được cấu hình. Vui lòng liên hệ quản trị viên.");
  }
}

async function rateLimitResponse(
  db: Awaited<ReturnType<typeof sessionClient>>,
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

async function cleanupSectionStorageObjects(
  db: Awaited<ReturnType<typeof sessionClient>>,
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

async function checkR2StorageCapacity(additionalBytes: number) {
  requireStorageConfiguration();
  const { error } = await serviceClient().rpc("app_check_r2_storage_capacity", {
    p_additional_bytes: additionalBytes,
  });
  check(error);
}

async function consumeR2Op(kind: "class_a" | "class_b", count = 1) {
  requireStorageConfiguration();
  const { error } = await serviceClient().rpc("app_consume_storage_op", {
    p_kind: kind,
    p_count: count,
  });
  check(error);
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
