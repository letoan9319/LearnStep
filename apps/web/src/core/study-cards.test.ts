import { describe, expect, it } from "vitest";
import {
  addCardsSchema, cardStage, forecastCards7Days, fsrsRetrievability, intervalLabel,
  memoryStrengthLabel, nextFsrsReview, nextReview, studyToday,
} from "./study-cards";

describe("study card scheduling", () => {
  it("matches the Leitner rules in app_review_card", () => {
    expect(nextReview(0, "good")).toEqual({ box: 1, days: 1 });
    expect(nextReview(1, "good")).toEqual({ box: 2, days: 3 });
    expect(nextReview(4, "good")).toEqual({ box: 5, days: 35 });
    expect(nextReview(5, "good")).toEqual({ box: 5, days: 35 });
    expect(nextReview(2, "hard")).toEqual({ box: 2, days: 1 });
    expect(nextReview(4, "hard")).toEqual({ box: 4, days: 8 });
    expect(nextReview(0, "hard")).toEqual({ box: 1, days: 1 });
    expect(nextReview(5, "again")).toEqual({ box: 1, days: 0 });
  });

  it("labels intervals and stages for learners", () => {
    expect(intervalLabel(0)).toBe("ôn lại ngay");
    expect(intervalLabel(7)).toBe("7 ngày");
    expect(intervalLabel(35)).toBe("1 tháng");
    expect([cardStage(0), cardStage(2), cardStage(3)]).toEqual(["Mới", "Đang học", "Đã thuộc"]);
  });

  it("uses the Vietnam calendar day", () => {
    expect(studyToday(new Date("2026-11-30T18:30:00Z"))).toBe("2026-12-01");
    expect(studyToday(new Date("2026-11-30T16:00:00Z"))).toBe("2026-11-30");
  });

  it("rejects malformed or oversized batches", () => {
    const card = { id: "318b12a1-0c59-45a3-bd28-5304d98b92e9", front: "Câu hỏi", back: "Đáp án" };
    const plan = "418b12a1-0c59-45a3-bd28-5304d98b92e9";
    expect(addCardsSchema.safeParse({ plan, cards: [card] }).success).toBe(true);
    expect(addCardsSchema.safeParse({ plan, cards: [{ ...card, front: " " }] }).success).toBe(false);
    expect(addCardsSchema.safeParse({ plan, cards: Array.from({ length: 51 }, () => card) }).success).toBe(false);
    expect(addCardsSchema.safeParse({ plan, cards: [card], userId: plan }).success).toBe(false);
  });

  it("schedules FSRS DSR reviews with stability growth, lapse decay, and 7-day forecast", () => {
    const now = new Date("2026-12-21T03:00:00Z");
    const fresh = { box: 0, reviews: 0, difficulty: 5, stability: 0, last_reviewed_at: null };
    expect(nextFsrsReview(fresh, "again", now)).toMatchObject({ box: 1, days: 0, stability: 0.5 });
    expect(nextFsrsReview(fresh, "hard", now)).toMatchObject({ box: 1, days: 1, stability: 1.2 });
    expect(nextFsrsReview(fresh, "good", now)).toMatchObject({ box: 2, days: 3, stability: 3 });

    const mature = {
      box: 3,
      reviews: 4,
      difficulty: 4.5,
      stability: 10,
      last_reviewed_at: new Date("2026-12-11T03:00:00Z").toISOString(),
    };
    const r = fsrsRetrievability(10, 10);
    expect(r).toBeCloseTo(0.9, 2);
    const goodNext = nextFsrsReview(mature, "good", now);
    expect(goodNext.stability).toBeGreaterThan(mature.stability);
    expect(goodNext.difficulty).toBeLessThan(mature.difficulty);
    const againNext = nextFsrsReview(mature, "again", now);
    expect(againNext.stability).toBeLessThan(mature.stability);
    expect(againNext.days).toBe(0);
    expect(againNext.difficulty).toBeGreaterThan(mature.difficulty);

    const forecast = forecastCards7Days(
      [
        { due_on: "2026-12-19" },
        { due_on: "2026-12-21" },
        { due_on: "2026-12-23" },
        { due_on: "2026-12-29" },
      ],
      "2026-12-21",
    );
    expect(forecast).toHaveLength(7);
    expect(forecast[0]).toEqual({ date: "2026-12-21", due: 2 });
    expect(forecast[2]).toEqual({ date: "2026-12-23", due: 1 });
    expect(memoryStrengthLabel(12, 3)).toContain("12 ngày");
  });
});
