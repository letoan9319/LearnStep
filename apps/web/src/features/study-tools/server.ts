import { z } from "zod";
import { examTargetSchema } from "@/core/exam-planner";
import { learningPlanSchema } from "@/core/learning-plan";
import { practiceSchema } from "@/core/self-study-ai";
import {
  addCardsSchema,
  CARD_COLUMNS,
  editCardSchema,
  MAX_CARDS_PER_PLAN,
  reviewSchema,
  studyToday,
} from "@/core/study-cards";
import { uuid } from "@/core/validation";
import {
  ApiError,
  check,
  checkCards,
  checkCourse,
  json,
  type ApiContext,
} from "@/features/shared/api-context";

const focusSessionSchema = z
  .object({
    planId: uuid.nullable().optional(),
    subject: z.string().trim().max(80).nullable().optional(),
    topic: z.string().trim().max(180).nullable().optional(),
    minutes: z.number().int().min(1).max(180),
  })
  .strict();

export async function handleStudyToolsApi(ctx: ApiContext): Promise<Response | null> {
  const { db, user, request, resource, rawId, action, parts, method, body } = ctx;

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

  if (resource === "learning-plans" && parts.length === 2 && method === "DELETE") {
    const { data, error } = await db.from("learning_plans").delete()
      .eq("id", uuid.parse(rawId)).eq("user_id", user.id).select("id").maybeSingle();
    check(error);
    if (!data) throw new ApiError(404, "Không tìm thấy kế hoạch.");
    return json({ deleted: true });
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

  if (resource === "insights" && method === "GET" && parts.length === 1) {
    await ctx.requireFlag("feature.learning_insights");
    const { data, error } = await db.rpc("app_learning_insights");
    checkCourse(error, "Phân tích học tập");
    return json(data);
  }

  if (resource === "focus" && parts.length === 1) {
    await ctx.requireFlag("feature.learning_insights");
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

  return null;
}
