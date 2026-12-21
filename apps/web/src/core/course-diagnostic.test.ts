import { describe, expect, it } from "vitest";
import {
  CHAPTER_PREREQUISITES,
  diagnosticExamPrompt,
  evaluateDiagnosticResult,
  findMissingPrerequisites,
  parseDiagnosticBlocks,
} from "./course";

describe("course diagnostic and prerequisites", () => {
  it("defines prerequisites for every chapter and reports missing ones", () => {
    expect(CHAPTER_PREREQUISITES["calculus.c1"]).toEqual([]);
    expect(CHAPTER_PREREQUISITES["calculus.c3"]).toEqual(["calculus.c1", "calculus.c2"]);
    const missing = findMissingPrerequisites("calculus", "calculus.c3", [
      { lesson_id: "calculus.c1.l1", best_score: 90, attempts: 1, passed_at: "2026-12-20T00:00:00Z" },
      { lesson_id: "calculus.c1.l2", best_score: 90, attempts: 1, passed_at: "2026-12-20T00:00:00Z" },
      { lesson_id: "calculus.c1.l3", best_score: 90, attempts: 1, passed_at: "2026-12-20T00:00:00Z" },
    ]);
    expect(missing.map(ch => ch.id)).toEqual(["calculus.c2"]);
  });

  it("parses diagnostic blocks and unlocks only chapters with satisfied prerequisites", () => {
    const prompt = diagnosticExamPrompt("calculus");
    expect(prompt).toContain("Soạn 8 câu trắc nghiệm chẩn đoán đầu vào");
    expect(prompt).toContain("Câu 1:");
    expect(prompt).toContain("Đáp án:");

    const raw = Array.from({ length: 8 }, (_, idx) => (
      `Câu ${idx + 1}:\nChương: ${idx + 1}\nNội dung: Câu hỏi chương ${idx + 1}?\nA. Đúng\nB. Sai 1\nC. Sai 2\nD. Sai 3\nĐáp án: A\nGiải thích: Giải thích ${idx + 1}.`
    )).join("\n\n");

    const parsed = parseDiagnosticBlocks("calculus", raw);
    expect(parsed).toHaveLength(8);

    // Miss chapter 2 while answering all others right: only chapter 1 unlocks (c3-c8 depend on c2 transitively).
    const answers = [0, 1, 0, 0, 0, 0, 0, 0];
    const result = evaluateDiagnosticResult("calculus", parsed, answers);
    expect(result.score).toBe(88);
    expect(result.passedChapterIds).toEqual(["calculus.c1"]);
    expect(result.passedLessonIds).toEqual(["calculus.c1.l1", "calculus.c1.l2", "calculus.c1.l3"]);
    expect(result.weakChapterIds).toContain("calculus.c2");
  });
});
