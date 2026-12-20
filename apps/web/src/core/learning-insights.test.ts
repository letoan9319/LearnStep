import { describe, expect, it } from "vitest";
import { messageSchema } from "./validation";
import {
  buildChapterMastery,
  mistakeAnalysisPrompt,
  mistakeTutorPrompt,
  parseMistakePatterns,
  type MistakeEntry,
} from "./learning-insights";

const sampleMistake: MistakeEntry = {
  id: "m1",
  source: "course",
  subject: "calculus",
  lesson_id: "calculus.c1.l1",
  question: "Giới hạn của $\\frac{\\sin x}{x}$ khi $x \\to 0$ là gì?",
  options: ["0", "1", "Không tồn tại", "$\\infty$"],
  correct: 1,
  answer: 0,
  explanation: "Áp dụng giới hạn cơ bản $\\lim_{x\\to 0}\\frac{\\sin x}{x} = 1$.",
  created_at: "2026-12-21T01:00:00Z",
};

describe("learning insights helpers", () => {
  it("computes chapter mastery levels from progress, mistakes, and weak cards", () => {
    const mastery = buildChapterMastery(
      "calculus",
      [
        { lesson_id: "calculus.c1.l1", best_score: 90, attempts: 1, passed_at: "2026-12-20T00:00:00Z" },
        { lesson_id: "calculus.c1.l2", best_score: 50, attempts: 2, passed_at: null },
      ],
      [sampleMistake],
      [],
    );
    expect(mastery[0].level).toBe("learning");
    expect(mastery[0].mistakeCount).toBe(1);
    expect(mastery[1].level).toBe("unstarted");
  });

  it("builds bounded mistake prompts and parses structured misconception patterns", () => {
    const prompt = mistakeAnalysisPrompt([sampleMistake], "calculus");
    expect(prompt).toMatch(/^Phân tích lỗi sai học tập/);
    expect(prompt).toContain("Mẫu lỗi 1:");
    expect(prompt.length).toBeLessThanOrEqual(1950);
    expect(messageSchema.safeParse({ question: prompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);

    const parsed = parseMistakePatterns([
      "Mẫu lỗi 1:",
      "Nhầm lẫn: Thay trực tiếp $x = 0$ vào dạng $\\frac{0}{0}$.",
      "Khắc phục: Kiểm tra dạng bất định trước rồi áp dụng giới hạn $\\lim_{x\\to 0} \\frac{\\sin x}{x} = 1$.",
    ].join("\n"));
    expect(parsed).toEqual([
      {
        pattern: "Thay trực tiếp $x = 0$ vào dạng $\\frac{0}{0}$.",
        fix: "Kiểm tra dạng bất định trước rồi áp dụng giới hạn $\\lim_{x\\to 0} \\frac{\\sin x}{x} = 1$.",
      },
    ]);

    const tutorPrompt = mistakeTutorPrompt(sampleMistake);
    expect(tutorPrompt).toContain("Giải tích");
    expect(tutorPrompt).toContain("chưa muốn xem đáp án cuối ngay");
  });
});
