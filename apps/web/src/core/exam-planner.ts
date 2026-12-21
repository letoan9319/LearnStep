import { z } from "zod";
import type { ChapterMastery } from "./learning-insights";
import type { StudyCard } from "./study-cards";
import { studyToday } from "./study-cards";
import { subjects, type Subject, uuid } from "./validation";

export type ExamTarget = {
  id: string;
  subject: Subject | "general";
  title: string;
  exam_date: string;
  daily_minutes: number;
  created_at?: string;
  updated_at?: string;
};

export const examTargetSchema = z.object({
  id: uuid.nullable().optional(),
  subject: z.enum(["calculus", "linear-algebra", "physics", "general"]),
  title: z.string().trim().min(2).max(120),
  examDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày thi phải theo định dạng YYYY-MM-DD."),
  dailyMinutes: z.number().int().min(10).max(180).default(25),
}).strict();

export type ExamDailyTask = {
  dayOffset: number;
  date: string;
  label: string;
  focus: "cards" | "mistakes" | "weak-chapter" | "mock-exam" | "light-review";
  title: string;
  detail: string;
  minutes: number;
  chapterTitle?: string;
};

export type ExamCountdownPlan = {
  target: ExamTarget;
  daysLeft: number;
  overdue: boolean;
  urgency: "calm" | "focus" | "critical";
  subjectLabel: string;
  dueCardsPerDay: number;
  tasks: ExamDailyTask[];
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDayUtc(isoDate: string): number {
  const m = DATE_RE.exec(isoDate);
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function addDaysIso(isoDate: string, offset: number): string {
  const base = parseDayUtc(isoDate);
  if (!Number.isFinite(base)) return isoDate;
  return new Date(base + offset * 86_400_000).toISOString().slice(0, 10);
}

function dayLabel(isoDate: string, offset: number): string {
  if (offset === 0) return "Hôm nay";
  if (offset === 1) return "Ngày mai";
  const parts = isoDate.split("-");
  return parts.length === 3 ? `${parts[2]}/${parts[1]}` : isoDate;
}

export function examSubjectLabel(subject: Subject | "general"): string {
  return subject === "general" ? "Tất cả môn học" : subjects[subject];
}

export function buildExamCountdownPlan(
  target: ExamTarget,
  {
    today = studyToday(),
    dueCards = 0,
    highConfMistakes = 0,
    totalMistakes = 0,
    weakChapters = [],
  }: {
    today?: string;
    dueCards?: number;
    highConfMistakes?: number;
    totalMistakes?: number;
    weakChapters?: Pick<ChapterMastery, "number" | "title" | "mistakeCount" | "level">[];
    cards?: Pick<StudyCard, "due_on">[];
  } = {},
): ExamCountdownPlan {
  const diffMs = parseDayUtc(target.exam_date) - parseDayUtc(today);
  const rawDays = Number.isFinite(diffMs) ? Math.round(diffMs / 86_400_000) : 0;
  const overdue = rawDays < 0;
  const daysLeft = Math.max(0, rawDays);
  const urgency: ExamCountdownPlan["urgency"] =
    daysLeft <= 3 ? "critical" : daysLeft <= 10 ? "focus" : "calm";

  const horizon = Math.max(1, Math.min(7, daysLeft || 1));
  const dueCardsPerDay = Math.max(0, Math.ceil(dueCards / Math.max(1, Math.min(daysLeft || 1, 7))));
  const sortedWeak = [...weakChapters]
    .filter((ch) => ch.level === "weak" || ch.mistakeCount > 0)
    .sort((a, b) => b.mistakeCount - a.mistakeCount);

  const tasks: ExamDailyTask[] = [];
  for (let offset = 0; offset < horizon; offset += 1) {
    const date = addDaysIso(today, offset);
    const label = dayLabel(date, offset);
    const isFinalEve = daysLeft > 0 && offset === daysLeft - 1;

    if (isFinalEve) {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: "light-review",
        title: "Rà soát nhẹ trước ngày thi",
        detail: "Xem lại công thức hay nhầm và ngủ sớm, tránh nhồi đề khó mới.",
        minutes: Math.min(target.daily_minutes, 30),
      });
      continue;
    }

    if (offset === 0 && (highConfMistakes > 0 || dueCards > 0)) {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: highConfMistakes > 0 ? "mistakes" : "cards",
        title:
          highConfMistakes > 0
            ? `Sửa ${highConfMistakes} lỗi tự tin cao`
            : `Ôn ${Math.max(dueCardsPerDay, Math.min(dueCards, 15))} thẻ đến hạn`,
        detail:
          highConfMistakes > 0
            ? "Ưu tiên các câu bạn chọn Chắc chắn nhưng sai để phá ngộ nhận (Hypercorrection)."
            : "Giữ nhịp FSRS trước khi luyện đề tổng hợp.",
        minutes: target.daily_minutes,
      });
      continue;
    }

    if (offset % 3 === 2 && daysLeft >= 3) {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: "mock-exam",
        title: "Ôn trộn liên chương",
        detail: "Làm đề 10-15 câu trộn từ các chương yếu, đánh dấu mức tự tin trước khi nộp.",
        minutes: target.daily_minutes,
      });
      continue;
    }

    const chapter = sortedWeak.length > 0 ? sortedWeak[offset % sortedWeak.length] : null;
    if (chapter) {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: "weak-chapter",
        title: `Củng cố Chương ${chapter.number}: ${chapter.title}`,
        detail: chapter.mistakeCount > 0
          ? `Đang có ${chapter.mistakeCount} lỗi cần xem lại trong chương này.`
          : "Ôn lại lý thuyết cốt lõi và làm 5 câu kiểm tra nhanh.",
        minutes: target.daily_minutes,
        chapterTitle: chapter.title,
      });
    } else if (totalMistakes > 0 && offset % 2 === 1) {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: "mistakes",
        title: "Ôn sổ tay lỗi sai",
        detail: `Giải thích lại nguyên nhân sai của ${Math.min(totalMistakes, 5)} câu gần nhất.`,
        minutes: target.daily_minutes,
      });
    } else {
      tasks.push({
        dayOffset: offset,
        date,
        label,
        focus: "cards",
        title: dueCards > 0 ? `Ôn ${Math.max(5, dueCardsPerDay)} thẻ ghi nhớ` : "Tạo & ôn thẻ trọng tâm",
        detail: "Kết hợp thẻ điền khuyết (Cloze) cho công thức và điều kiện áp dụng.",
        minutes: target.daily_minutes,
      });
    }
  }

  return {
    target,
    daysLeft,
    overdue,
    urgency,
    subjectLabel: examSubjectLabel(target.subject),
    dueCardsPerDay,
    tasks,
  };
}
