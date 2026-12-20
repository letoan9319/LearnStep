import { describe, expect, it } from "vitest";
import {
  createAssignmentSchema,
  formatDeadlineStatus,
  gradeSubmissionSchema,
  shareResourceSchema,
} from "./class-features";

describe("class-features", () => {
  it("validates text and quiz assignment payloads cleanly", () => {
    expect(
      createAssignmentSchema.safeParse({
        title: "Bài tập tuần 3",
        description: "Giải các câu hỏi đạo hàm",
        weekNumber: 3,
        assignmentType: "text",
        maxScore: 10,
      }).success,
    ).toBe(true);

    expect(
      createAssignmentSchema.safeParse({
        title: "Kiểm tra nhanh",
        assignmentType: "quiz",
        quizItems: [],
      }).success,
    ).toBe(false);

    expect(
      createAssignmentSchema.safeParse({
        title: "Kiểm tra nhanh",
        assignmentType: "quiz",
        quizItems: [{ question: "Đạo hàm của x^2?", options: ["2x", "x"], correct: 0 }],
      }).success,
    ).toBe(true);

    expect(
      gradeSubmissionSchema.safeParse({ score: 8.5, feedback: "Làm tốt" }).success,
    ).toBe(true);
    expect(
      shareResourceSchema.safeParse({
        kind: "flashcards",
        title: "Bộ thẻ Chương 1",
        subject: "calculus",
        payload: { cards: [{ front: "A", back: "B" }] },
      }).success,
    ).toBe(true);
  });

  it("computes deadline status tones accurately", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    expect(formatDeadlineStatus(null, null, now).tone).toBe("none");
    expect(formatDeadlineStatus("2026-12-25T00:00:00Z", null, now).tone).toBe("ok");
    expect(formatDeadlineStatus("2026-12-21T10:00:00Z", null, now).tone).toBe("soon");
    expect(formatDeadlineStatus("2026-12-20T00:00:00Z", null, now).tone).toBe("late");
    expect(formatDeadlineStatus("2026-12-25T00:00:00Z", "2026-12-22T00:00:00Z", now).tone).toBe("done");
    expect(formatDeadlineStatus("2026-12-22T00:00:00Z", "2026-12-23T00:00:00Z", now).label).toBe("Đã nộp trễ");
  });
});
