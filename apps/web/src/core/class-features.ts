import { z } from "zod";
import { sectionSubjectSchema, type SectionSubject } from "./course-sections";

export type AssignmentQuizItem = {
  question: string;
  options: string[];
  correct?: number;
  explanation?: string;
};

export type AssignmentSubmission = {
  id: string;
  answer_text: string;
  quiz_answers: number[];
  score: number | null;
  correct_count: number | null;
  total_questions: number | null;
  feedback: string;
  submitted_at: string;
  graded_at: string | null;
};

export type SectionAssignment = {
  id: string;
  section_id: string;
  created_by: string;
  title: string;
  description: string;
  week_number: number | null;
  due_at: string | null;
  assignment_type: "text" | "quiz";
  quiz_items: AssignmentQuizItem[];
  max_score: number;
  created_at: string;
  updated_at: string;
  can_manage: boolean;
  can_delete: boolean;
  submission_count: number;
  enrolled_count: number;
  my_submission: AssignmentSubmission | null;
};

export type AssignmentSubmissionRow = {
  id: string;
  assignment_id: string;
  user_id: string;
  username: string;
  answer_text: string;
  quiz_answers: number[];
  score: number | null;
  correct_count: number | null;
  total_questions: number | null;
  feedback: string;
  submitted_at: string;
  graded_at: string | null;
  is_late: boolean;
};

export type SectionClassInsights = {
  section_id: string;
  enrolled_students: number;
  active_students_7d: number;
  total_assignments: number;
  avg_completion_rate: number;
  avg_score: number | null;
  assignments: Array<{
    id: string;
    title: string;
    week_number: number | null;
    due_at: string | null;
    assignment_type: "text" | "quiz";
    max_score: number;
    submitted_count: number;
    late_count: number;
    completion_rate: number;
    avg_score: number | null;
  }>;
  top_missed_questions: Array<{
    assignment_id: string;
    assignment_title: string;
    question: string;
    wrong_count: number;
    total_attempts: number;
    miss_rate: number;
  }>;
  hot_document_pages?: Array<{
    document_id: string;
    document_name: string;
    page_number: number;
    total_count: number;
    confused_count: number;
    unresolved_count: number;
  }>;
};

export type GroupSharedResource = {
  id: string;
  group_id: string;
  sender_id: string;
  sender_username: string;
  kind: "flashcards" | "summary";
  title: string;
  subject: SectionSubject;
  topic: string;
  payload: {
    cards?: Array<{ front: string; back: string }>;
    summary?: string;
    notes?: Array<{ text: string }>;
  };
  clone_count: number;
  card_count: number;
  note_count: number;
  can_delete: boolean;
  created_at: string;
};

const quizItemInputSchema = z
  .object({
    question: z.string().trim().min(1).max(600),
    options: z.array(z.string().trim().min(1).max(300)).min(2).max(5),
    correct: z.number().int().min(0).max(4),
    explanation: z.string().trim().max(1000).optional(),
  })
  .refine((item) => item.correct < item.options.length, {
    message: "Chỉ số đáp án đúng vượt quá số lựa chọn.",
  });

export const createAssignmentSchema = z
  .object({
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(3000).default(""),
    weekNumber: z.number().int().min(1).max(20).nullable().optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    assignmentType: z.enum(["text", "quiz"]).default("text"),
    quizItems: z.array(quizItemInputSchema).max(20).optional(),
    maxScore: z.number().int().min(1).max(100).default(100),
  })
  .strict()
  .refine(
    (value) => value.assignmentType !== "quiz" || (value.quizItems && value.quizItems.length >= 1),
    { message: "Bài trắc nghiệm cần ít nhất 1 câu hỏi.", path: ["quizItems"] },
  );

export const submitAssignmentSchema = z
  .object({
    answerText: z.string().trim().max(5000).default(""),
    quizAnswers: z.array(z.number().int().min(0).max(4)).max(20).default([]),
  })
  .strict();

export const gradeSubmissionSchema = z
  .object({
    score: z.number().finite().min(0).max(100),
    feedback: z.string().trim().max(1000).default(""),
  })
  .strict();

export const shareResourceSchema = z
  .object({
    kind: z.enum(["flashcards", "summary"]),
    title: z.string().trim().min(2).max(160),
    subject: sectionSubjectSchema,
    topic: z.string().trim().max(160).default(""),
    payload: z.record(z.string(), z.unknown()).refine(
      (value) => Buffer.byteLength(JSON.stringify(value), "utf8") <= 96_000,
      "Nội dung chia sẻ vượt giới hạn 96 KB.",
    ),
  })
  .strict();

export function formatDateTimeVi(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Ho_Chi_Minh",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

export function formatDeadlineStatus(
  dueAt: string | null | undefined,
  submittedAt: string | null | undefined,
  nowMs = Date.now(),
): { label: string; tone: "ok" | "soon" | "late" | "done" | "none" } {
  if (submittedAt) {
    if (dueAt && Date.parse(submittedAt) > Date.parse(dueAt)) {
      return { label: "Đã nộp trễ", tone: "late" };
    }
    return { label: "Đã nộp bài", tone: "done" };
  }
  if (!dueAt) {
    return { label: "Không giới hạn hạn", tone: "none" };
  }
  const dueMs = Date.parse(dueAt);
  if (Number.isNaN(dueMs)) return { label: "Không rõ hạn", tone: "none" };
  const diffHours = (dueMs - nowMs) / 3_600_000;
  if (diffHours < 0) return { label: "Đã quá hạn", tone: "late" };
  if (diffHours <= 24) return { label: `Sắp hết hạn (${Math.max(1, Math.ceil(diffHours))} giờ)`, tone: "soon" };
  return { label: `Còn ${Math.ceil(diffHours / 24)} ngày`, tone: "ok" };
}
