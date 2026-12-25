import { NextResponse } from "next/server";
import { z } from "zod";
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
  type CourseRetakePersonalizationFocus,
} from "@/core/course";
import { uuid } from "@/core/validation";
import {
  callDeployDirect,
  DeployDirectError,
  isDirectDeployConfigured,
  type DirectChatChunk,
} from "@/core/deploy-direct";
import { telemetry } from "@/core/observability/telemetry";
import { createR2SignedDownloadUrl, createR2SignedUploadUrl, isR2Configured } from "@/core/r2-storage";
import { serviceClient } from "@/core/supabase-server";
import { subjectSchema } from "@/core/validation";
import {
  ApiError,
  checkCourse,
  checkR2StorageCapacity,
  consumeR2Op,
  emptyBodySchema,
  json,
  rateLimitResponse,
  requireStorageConfiguration,
  type ApiContext,
} from "@/features/shared/api-context";

const courseVideoUploadSchema = z
  .object({
    sizeBytes: z.number().int().min(1).max(100 * 1024 * 1024),
    contentType: z.literal("video/mp4"),
  })
  .strict();

const courseRemediationCardsSchema = z
  .object({
    subject: subjectSchema,
    topic: z.string().trim().min(1).max(120),
    cards: z
      .array(
        z
          .object({
            id: uuid,
            front: z.string().trim().min(1).max(500),
            back: z.string().trim().min(1).max(1000),
            misconception: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();

async function callDeployExamTracked(
  params: Parameters<typeof callDeployDirect>[0],
) {
  const startedAt = Date.now();
  try {
    const result = await callDeployDirect(params);
    telemetry.recordMetric({
      source: "ai_provider",
      metricKey: "deploy_course_exam",
      flagKey: "ops.course_ai_exam",
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    const isClientError = error instanceof DeployDirectError && error.status >= 400 && error.status < 500;
    telemetry.recordMetric({
      source: "ai_provider",
      metricKey: "deploy_course_exam",
      flagKey: "ops.course_ai_exam",
      durationMs: Date.now() - startedAt,
      isServerError: !isClientError,
      isClientError,
    });
    throw error;
  }
}

export async function handleCourseApi(ctx: ApiContext): Promise<Response | null> {
  const { db, user, request, rawId, action, parts, method, body } = ctx;
  const subject = () => subjectSchema.parse(request.nextUrl.searchParams.get("subject"));

  if (method === "GET" && parts.length === 1) {
    const { data, error } = await db.rpc("app_course_overview", { p_subject: subject() });
    checkCourse(error);
    return json(data);
  }
  if (rawId === "diagnostic" && action === "complete" && parts.length === 3 && method === "POST") {
    await ctx.requireFlag("feature.course_diagnostic");
    const value = courseDiagnosticSubmitSchema.parse(await body());
    const { data, error } = await db.rpc("app_complete_course_diagnostic", {
      p_subject: value.subject,
      p_passed_lessons: value.passedLessons,
      p_score: value.score,
    });
    checkCourse(error, "Kiểm tra chẩn đoán");
    return json(data);
  }
  if (rawId === "remediation-cards" && parts.length === 2 && method === "POST") {
    const value = courseRemediationCardsSchema.parse(await body());
    const { data, error } = await db.rpc("app_save_course_remediation_cards", {
      p_subject: value.subject,
      p_topic: value.topic,
      p_cards: value.cards,
    });
    checkCourse(error, "Lưu thẻ củng cố FSRS");
    return json(data, 201);
  }
  if (rawId === "manage" && parts.length === 2 && method === "GET") {
    const { data, error } = await db.rpc("app_manage_course_lessons", { p_subject: subject() });
    checkCourse(error);
    return json(data ?? []);
  }
  if (rawId === "manage" && parts.length === 2 && method === "POST") {
    const value = lessonSaveSchema.parse(await body());
    const { data, error } = await db.rpc("app_save_course_lesson", {
      p_lesson: value.lessonId,
      p_body: value.body,
      p_quiz: value.quiz,
      p_sources: value.sources,
      p_publish: value.publish,
      p_video: value.video ?? null,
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
      const permissions = await ctx.getPermissions();
      if (!permissions.canManageCourse) {
        throw new ApiError(403, "Chỉ giảng viên, quản lý tài liệu hoặc quản trị viên mới có thể tải video bài giảng.");
      }
      await ctx.requireFlag("ops.r2_uploads");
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
      await ctx.requireFlag("ops.course_ai_exam");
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
      const prep = (prepData ?? {}) as {
        lesson_body?: string;
        chunks?: DirectChatChunk[];
        personalization_focus?: CourseRetakePersonalizationFocus | null;
      };
      const chunks = Array.isArray(prep.chunks) ? prep.chunks : [];
      const lessonBody = typeof prep.lesson_body === "string" ? prep.lesson_body : "";
      const personalizationFlagOn = await ctx.isFlagEnabled("feature.learning_personalization");
      const retakeFocus = personalizationFlagOn ? (prep.personalization_focus ?? null) : null;
      const dist = pickCourseExamDistribution();
      const subjectKey = lesson.split(".")[0] as z.infer<typeof subjectSchema>;

      const firstGen = await callDeployExamTracked({
        question: courseExamPrompt(lesson, dist, [], lessonBody, retakeFocus),
        history: [],
        chunks,
        subject: subjectKey,
        structured: true,
      });
      const candidates: CourseExamItem[] = parseCourseExamBlocks(firstGen.content);
      let assembled = assembleCourseExam(candidates, dist);
      const missingTotal = assembled.missing.easy + assembled.missing.medium + assembled.missing.hard;
      if (missingTotal > 0) {
        const topUp = await callDeployExamTracked({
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
      const { sessionId, answers, confidences, timedOut } = courseQuizSessionSubmitSchema.parse(await body());
      const { data, error } = await db.rpc("app_submit_course_quiz_session", {
        p_session: sessionId,
        p_answers: answers,
        ...(confidences !== undefined ? { p_confidences: confidences } : {}),
        ...(timedOut ? { p_timed_out: true } : {}),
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

  return null;
}
