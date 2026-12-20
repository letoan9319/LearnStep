import { describe, expect, it } from "vitest";
import { feynmanEvaluatePrompt, parseFeynmanReview } from "./feynman";

describe("feynman", () => {
  it("builds a structured evaluation prompt", () => {
    const prompt = feynmanEvaluatePrompt("Định lý Rolle", "calculus", "Nếu f(a)=f(b) thì tồn tại điểm có đạo hàm 0.", false);
    expect(prompt).toContain('Đánh giá giảng lại về "Định lý Rolle", môn Giải tích');
    expect(prompt).toContain("Điểm rõ ràng:");
  });

  it("parses clarity score, verdict, strengths, gaps, and follow-up questions", () => {
    const review = parseFeynmanReview([
      "Điểm rõ ràng: 78",
      "Nhận xét chung: Bạn nắm được ý tưởng chính nhưng thiếu điều kiện liên tục.",
      "Điểm đúng:",
      "- Nêu đúng điều kiện $f(a)=f(b)$.",
      "Lỗ hổng:",
      "- Chưa nêu hàm liên tục trên $[a,b]$ và khả vi trên $(a,b)$.",
      "Câu hỏi kiểm tra:",
      "- Nếu hàm gián đoạn tại điểm giữa khoảng thì định lý còn đúng không?",
    ].join("\n"));

    expect(review).not.toBeNull();
    expect(review?.score).toBe(78);
    expect(review?.strengths).toHaveLength(1);
    expect(review?.gaps[0]).toContain("$[a,b]$");
    expect(review?.followUpQuestions).toHaveLength(1);
  });

  it("returns null for unparseable text and clamps scores", () => {
    expect(parseFeynmanReview("")).toBeNull();
    expect(parseFeynmanReview("Không đúng mẫu")).toBeNull();
    expect(parseFeynmanReview("Điểm rõ ràng: 150\nNhận xét chung: Rất tốt.")?.score).toBe(100);
  });
});
