import { describe, expect, it } from "vitest";
import { buildExamCountdownPlan, examTargetSchema } from "./exam-planner";

describe("exam-planner helpers", () => {
  it("validates exam target inputs", () => {
    expect(
      examTargetSchema.safeParse({
        subject: "calculus",
        title: "Thi giữa kỳ Giải tích",
        examDate: "2026-12-30",
        dailyMinutes: 30,
      }).success,
    ).toBe(true);

    expect(
      examTargetSchema.safeParse({
        subject: "calculus",
        title: "A",
        examDate: "30-12-2026",
        dailyMinutes: 5,
      }).success,
    ).toBe(false);
  });

  it("builds a prioritized countdown plan with high-confidence errors and final-eve review", () => {
    const plan = buildExamCountdownPlan(
      {
        id: "exam-1",
        subject: "calculus",
        title: "Thi cuối kỳ Giải tích",
        exam_date: "2026-12-26",
        daily_minutes: 40,
      },
      {
        today: "2026-12-21",
        dueCards: 20,
        highConfMistakes: 3,
        totalMistakes: 6,
        weakChapters: [{ number: 3, title: "Đạo hàm", mistakeCount: 4, level: "weak" }],
      },
    );

    expect(plan.daysLeft).toBe(5);
    expect(plan.urgency).toBe("focus");
    expect(plan.tasks).toHaveLength(5);
    expect(plan.tasks[0].focus).toBe("mistakes");
    expect(plan.tasks[0].title).toContain("3 lỗi tự tin cao");
    expect(plan.tasks.some((task) => task.focus === "mock-exam")).toBe(true);
    expect(plan.tasks[plan.tasks.length - 1].focus).toBe("light-review");
  });
});
