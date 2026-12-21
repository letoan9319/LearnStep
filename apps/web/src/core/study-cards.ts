import { z } from "zod";
import { cardOcclusionSchema, type CardOcclusion } from "./cloze-cards";
import { uuid } from "./validation";

export type StudyCard = {
  id: string;
  plan_id: string;
  front: string;
  back: string;
  box: number;
  due_on: string;
  reviews: number;
  lapses: number;
  high_confidence_lapses?: number;
  occlusion?: CardOcclusion | null;
  difficulty?: number;
  stability?: number;
  last_interval_days?: number;
  last_reviewed_at: string | null;
  created_at: string;
};
export type CardSummary = { today: string; plans: { plan_id: string; total: number; due: number; learned: number }[] };
export type Grade = "again" | "hard" | "good";
export type ForecastDay = { date: string; due: number };

export const CARD_COLUMNS =
  "id,plan_id,front,back,box,due_on,reviews,lapses,high_confidence_lapses,occlusion,difficulty,stability,last_interval_days,last_reviewed_at,created_at";
export const MAX_CARDS_PER_PLAN = 500;

const cardText = {
  front: z.string().trim().min(1).max(500),
  back: z.string().trim().min(1).max(1000),
  occlusion: cardOcclusionSchema.nullable().optional(),
};
export const addCardsSchema = z.object({
  plan: uuid,
  cards: z.array(z.object({ id: uuid, ...cardText }).strict()).min(1).max(50),
}).strict();
export const editCardSchema = z.object(cardText).strict();
export const reviewSchema = z.object({
  grade: z.enum(["again", "hard", "good"]),
  confident: z.boolean().optional(),
}).strict();

const intervals = [1, 3, 7, 16, 35];

/** Legacy Leitner schedule kept for compatibility with existing callers/tests. */
export function nextReview(box: number, grade: Grade): { box: number; days: number } {
  if (grade === "again") return { box: 1, days: 0 };
  if (grade === "hard") {
    const next = Math.max(box, 1);
    return { box: next, days: Math.max(1, Math.floor(intervals[next - 1] / 2)) };
  }
  const next = Math.min(box + 1, 5);
  return { box: next, days: intervals[next - 1] };
}

/** FSRS forgetting curve: R(t, S) = (1 + t / (9 * S))^(-1). */
export function fsrsRetrievability(stability: number, elapsedDays: number): number {
  const s = Math.max(0.5, stability);
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + t / (9 * s), -1);
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Mirrors app_review_card FSRS-DSR scheduling in Postgres so grade buttons
 * show the exact next interval before the learner answers.
 */
export function nextFsrsReview(
  card: Pick<StudyCard, "box" | "reviews" | "difficulty" | "stability" | "last_reviewed_at">,
  grade: Grade,
  now = new Date(),
  confident = false,
): { box: number; days: number; difficulty: number; stability: number } {
  const dPrev = Number.isFinite(card.difficulty) ? Number(card.difficulty) : 5.0;
  const sCurrent = Number.isFinite(card.stability) ? Number(card.stability) : 0;
  const elapsed = card.last_reviewed_at
    ? Math.max(0, (now.getTime() - Date.parse(card.last_reviewed_at)) / 86_400_000)
    : 0;

  let nextD: number;
  let nextS: number;
  let days: number;

  if (card.reviews === 0 || sCurrent <= 0) {
    if (grade === "again") {
      nextD = clamp(dPrev + 1.2, 1, 10);
      nextS = 0.5;
      days = 0;
    } else if (grade === "hard") {
      nextD = clamp(dPrev + 0.5, 1, 10);
      nextS = 1.2;
      days = 1;
    } else {
      nextD = clamp(dPrev - 0.15, 1, 10);
      nextS = 3.0;
      days = 3;
    }
  } else {
    const sPrev = Math.max(sCurrent, 0.5);
    const retrievability = fsrsRetrievability(sPrev, elapsed);
    if (grade === "again") {
      nextD = clamp(dPrev + 1.1, 1, 10);
      nextS = Math.max(0.5, round2(sPrev * 0.35));
      days = 0;
    } else if (grade === "hard") {
      nextD = clamp(dPrev + 0.45, 1, 10);
      nextS = Math.max(1.0, Math.min(365.0, round2(sPrev * (1.15 + 0.15 * (1 - retrievability)))));
      days = Math.max(1, Math.min(365, Math.round(nextS)));
    } else {
      nextD = clamp(dPrev - 0.25, 1, 10);
      const gain =
        1 +
        (11 - nextD) * 0.18 * Math.pow(sPrev, -0.18) * (Math.exp(0.8 * (1 - retrievability)) - 0.55);
      nextS = Math.max(Math.max(1.0, sPrev + 1.0), Math.min(365.0, round2(sPrev * Math.max(1.35, gain))));
      days = Math.max(1, Math.min(365, Math.round(nextS)));
    }
  }

  if (confident && grade === "again") {
    nextD = clamp(nextD + 0.3, 1, 10);
  }

  nextD = round2(nextD);
  nextS = round2(nextS);
  const box =
    days === 0
      ? 1
      : nextS < 3.0
        ? 1
        : nextS < 7.0
          ? 2
          : nextS < 16.0
            ? 3
            : nextS < 35.0
              ? 4
              : 5;

  return { box, days, difficulty: nextD, stability: nextS };
}

export function forecastCards7Days(cards: Pick<StudyCard, "due_on">[], today: string): ForecastDay[] {
  const [year, month, day] = today.split("-").map(Number);
  const formatDay = (offset: number) => {
    const dt = new Date(Date.UTC(year, month - 1, day + offset));
    return dt.toISOString().slice(0, 10);
  };
  return Array.from({ length: 7 }, (_, offset) => {
    const target = formatDay(offset);
    const due = cards.filter(card => (offset === 0 ? card.due_on <= today : card.due_on === target)).length;
    return { date: target, due };
  });
}

export function memoryStrengthLabel(stability?: number, box = 0): string {
  if (typeof stability === "number" && stability > 0) {
    if (stability < 1) return "Cần ôn sớm (< 1 ngày)";
    if (stability < 30) return `Độ bền ~${Math.round(stability)} ngày`;
    return `Độ bền ~${Math.round(stability / 30)} tháng`;
  }
  return cardStage(box);
}

export function intervalLabel(days: number) {
  if (days === 0) return "ôn lại ngay";
  if (days === 1) return "1 ngày";
  if (days < 30) return `${days} ngày`;
  if (days < 365) return `${Math.round(days / 30)} tháng`;
  return "1 năm";
}

export const gradeLabels: Record<Grade, string> = { again: "Quên", hard: "Khó", good: "Nhớ" };

/** Calendar day in Vietnam, matching app_private.study_today() in the database. */
export function studyToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(now);
}

export const cardStage = (box: number) => (box === 0 ? "Mới" : box >= 3 ? "Đã thuộc" : "Đang học");
