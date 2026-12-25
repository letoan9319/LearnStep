import { describe, expect, it } from "vitest";
import {
  COURSE_DIAGNOSTIC_TIME_LIMIT_SECONDS,
  COURSE_EXAM_TIME_LIMIT_SECONDS,
  courseExamPrompt,
  courseQuizSessionSubmitSchema,
} from "./course";
import {
  LEARNING_CONSENT_SECTIONS,
  LEARNING_CONSENT_VERSION,
  learningConsentUpdateSchema,
} from "./learning-consent";
import type { LearningInsights } from "./learning-insights";
import {
  buildCourseRemediationCards,
  buildNextBestActions,
  buildPersonalizedLessonTutorPrompt,
  classifyCalibrationQuadrant,
  summarizeExamCalibration,
} from "./learning-personalization";
import { BINARY_CONFIDENCE_LEVELS, confidenceLabels } from "./self-study-ai";

describe("2-level confidence, fixed timers, and learning consent", () => {
  it("exposes exactly 2 UI confidence levels and fixed progression time limits", () => {
    expect(BINARY_CONFIDENCE_LEVELS).toEqual(["low", "high"]);
    expect(confidenceLabels.low).toBe("Chưa chắc");
    expect(confidenceLabels.high).toBe("Chắc chắn");
    expect(COURSE_EXAM_TIME_LIMIT_SECONDS).toBe(1500);
    expect(COURSE_DIAGNOSTIC_TIME_LIMIT_SECONDS).toBe(600);
    expect(LEARNING_CONSENT_SECTIONS.length).toBeGreaterThanOrEqual(3);
    expect(
      learningConsentUpdateSchema.safeParse({
        enabled: true,
        version: LEARNING_CONSENT_VERSION,
      }).success,
    ).toBe(true);
  });

  it("allows null answers on course exam timeout submission and injects opt-in retake focus", () => {
    const valid = courseQuizSessionSubmitSchema.safeParse({
      sessionId: "318b12a1-0c59-45a3-bd28-5304d98b92e9",
      answers: Array.from({ length: 20 }, (_, i) => (i < 15 ? 0 : null)),
      confidences: Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? "high" : "low")),
      timedOut: true,
    });
    expect(valid.success).toBe(true);

    const prompt = courseExamPrompt(
      "calculus.c1.l1",
      { easy: 12, medium: 6, hard: 2 },
      [],
      "",
      {
        last_score: 55,
        high_conf_wrong_count: 3,
        weakest_difficulty: "medium",
        weak_stems: ["Tính giới hạn dạng vô định 0/0"],
      },
    );
    expect(prompt).toContain("Cá nhân hóa cho người học");
    expect(prompt).toContain("Trung bình");
    expect(prompt).toContain("Tính giới hạn dạng vô định 0/0");
  });
});

describe("2x2 metacognitive calibration and Next-Best-Action personalization", () => {
  it("classifies all 4 quadrants and prioritizes misconceptions + fragile items in remediation cards", () => {
    expect(classifyCalibrationQuadrant(true, "high")).toBe("mastered");
    expect(classifyCalibrationQuadrant(false, "high")).toBe("misconception");
    expect(classifyCalibrationQuadrant(true, "low")).toBe("fragile");
    expect(classifyCalibrationQuadrant(false, "low")).toBe("gap");
    expect(classifyCalibrationQuadrant(true, null)).toBeNull();

    const summary = summarizeExamCalibration([
      { correct: true, confidence: "high" },
      { correct: false, confidence: "high" },
      { correct: true, confidence: "low" },
      { correct: false, confidence: "low" },
    ]);
    expect(summary).toMatchObject({
      ratedCount: 4,
      mastered: 1,
      misconception: 1,
      fragile: 1,
      gap: 1,
      calibrationAccuracyPct: 50,
    });

    const cards = buildCourseRemediationCards(
      "Giới hạn hàm số",
      [
        { question: "Câu 1 thành thạo", options: ["A", "B", "C", "D"] },
        { question: "Câu 2 ngộ nhận", options: ["A", "B", "C", "D"] },
        { question: "Câu 3 đoán trúng", options: ["A", "B", "C", "D"] },
      ],
      [
        { correct: true, answer: 0, explanation: "Đúng", confidence: "high" },
        { correct: false, answer: 1, explanation: "Giải thích 2", confidence: "high" },
        { correct: true, answer: 2, explanation: "Giải thích 3", confidence: "low" },
      ],
    );
    expect(cards).toHaveLength(2);
    expect(cards[0].misconception).toBe(true);
    expect(cards[0].front).toContain("[Ngộ nhận]");
    expect(cards[1].misconception).toBe(false);
    expect(cards[1].front).toContain("[Củng cố]");
  });

  it("never emits Next-Best-Action when consent is disabled, and prioritizes misconceptions when enabled", () => {
    const baseInsights: LearningInsights = {
      today: "2026-12-25",
      consent: {
        decided: true,
        consent_version: LEARNING_CONSENT_VERSION,
        personalization_enabled: false,
        accepted_at: null,
        revoked_at: "2026-12-25T00:00:00Z",
        updated_at: "2026-12-25T00:00:00Z",
      },
      calibration: {
        total_rated: 10,
        high_conf_total: 6,
        high_conf_right: 4,
        high_conf_wrong: 2,
        low_conf_total: 4,
        low_conf_right: 2,
        low_conf_wrong: 2,
      },
      timing_stats: {
        completed_exams: 2,
        timed_out_exams: 1,
        avg_duration_seconds: 1400,
        time_limit_seconds: 1500,
      },
      fragile_items: [
        {
          id: "f1",
          source: "course",
          subject: "calculus",
          lesson_id: "calculus.c1.l1",
          question: "Giới hạn của sin(x)/x khi x->0?",
          options: ["0", "1", "2", "Vô cực"],
          correct: 1,
          answer: 1,
          explanation: "Giới hạn cơ bản bằng 1.",
          confidence: "low",
          created_at: "2026-12-25T02:00:00Z",
        },
      ],
      progress: [],
      practice_mistakes: [],
      course_mistakes: [
        {
          id: "m1",
          source: "course",
          subject: "calculus",
          lesson_id: "calculus.c1.l1",
          question: "Đạo hàm của cos(x) là gì?",
          options: ["sin(x)", "-sin(x)", "cos(x)", "-cos(x)"],
          correct: 1,
          answer: 0,
          explanation: "Đạo hàm của cos(x) là -sin(x).",
          confidence: "high",
          created_at: "2026-12-25T02:00:00Z",
        },
      ],
      weak_cards: [],
      card_forecast_7d: [],
      card_totals: { total: 10, due: 6, learned: 4, avg_stability: 3.5 },
    };

    expect(buildNextBestActions(baseInsights)).toEqual([]);

    const enabledInsights: LearningInsights = {
      ...baseInsights,
      consent: {
        ...baseInsights.consent!,
        personalization_enabled: true,
        accepted_at: "2026-12-25T01:00:00Z",
        revoked_at: null,
      },
    };
    const actions = buildNextBestActions(enabledInsights, 4);
    expect(actions[0].kind).toBe("fix_misconception");
    expect(actions[1].kind).toBe("reinforce_fragile");
    expect(actions.some((a) => a.kind === "review_cards")).toBe(true);
    expect(actions.some((a) => a.kind === "pacing_tip")).toBe(true);

    const tutorPrompt = buildPersonalizedLessonTutorPrompt("calculus.c1.l1", {
      score: 65,
      timedOut: true,
      misconceptionQuestions: ["Đạo hàm của cos(x) là gì?"],
      fragileQuestions: ["Giới hạn của sin(x)/x?"],
    });
    expect(tutorPrompt).toContain("ngộ nhận");
    expect(tutorPrompt).toContain("25 phút");
    expect(tutorPrompt).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
