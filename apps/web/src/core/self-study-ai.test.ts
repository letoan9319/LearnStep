import { describe, expect, it } from "vitest";
import { messageSchema } from "./validation";
import {
  cardPrompt, cardsFromMistakes, cleanGenerated, extractNotesPrompt, hasValidCardMath, noteToCardPrompt,
  parseCards, parseGeneratedNotes, parseNoteSummary, parsePolishedNote, parseQuiz, polishNotePrompt,
  practiceSchema, practiceScore, quizPrompt, sanitizeCardMath, summarizeNotesPrompt,
} from "./self-study-ai";

// Mirrors the worker's EXERCISE_REQUEST and CONCEPT_QUESTION patterns (rag.py) with Unicode word boundaries.
const word = "[\\p{L}\\p{N}_]";
const exerciseRequest = new RegExp(
  `(?<!${word})(?:tính (?:giá trị|đạo hàm|tích phân|giới hạn|nghiệm)|(?:giải|làm) (?:bài|đề|phương trình|hệ phương trình)`
  + `|chứng minh rằng|tìm nghiệm|chọn đáp án|bằng bao nhiêu|solve|calculate)(?!${word})|^\\s*(?:hãy )?tính [^\\p{L}\\p{N}_\\s]*\\d`,
  "iu",
);
const conceptQuestion = new RegExp(`(?<!${word})(?:khái niệm|định nghĩa|nguyên lý|công thức nào)(?!${word})`, "iu");

describe("self-study generation prompts", () => {
  it("stay within the chat limits and read as concept requests to the worker", () => {
    const scope = "Chuỗi Taylor và ".repeat(30);
    for (const prompt of [cardPrompt(scope, "calculus", 10, true), quizPrompt(scope, "physics", 10, false)]) {
      expect(messageSchema.safeParse({ question: prompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);
      expect(prompt).not.toMatch(exerciseRequest);
      expect(prompt).toMatch(conceptQuestion);
    }
    expect(cardPrompt("Ma trận", "linear-algebra", 5, true)).toContain("tài liệu đã chọn");
    expect(cardPrompt("Ma trận", "linear-algebra", 5, true)).toMatch(/^Soạn 5 thẻ ghi nhớ(?=\s)/);
    expect(quizPrompt("Ma trận", "linear-algebra", 5, false)).toContain("giáo trình của môn");

    const excludes = Array.from({ length: 30 }, (_, i) => `Câu hỏi ôn tập số ${i + 1} rất dài về chuỗi số và bán kính hội tụ`);
    const maxPrompt = cardPrompt("Ôn tập cuối kỳ Giải tích 1", "calculus", 50, false, excludes);
    expect(maxPrompt.length).toBeLessThanOrEqual(1950);
    expect(messageSchema.safeParse({ question: maxPrompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);
    expect(maxPrompt).toMatch(conceptQuestion);
    expect(maxPrompt).not.toMatch(exerciseRequest);
    expect(maxPrompt).toContain("Không lặp lại các câu hỏi đã có:");

    for (const prompt of [
      cardPrompt("Tổng hợp", "", 10, false, [], "easy"),
      cardPrompt("Tổng hợp", "", 30, false, [], "hard"),
      quizPrompt("Tổng hợp", "", 15, false, "medium"),
      quizPrompt("Tổng hợp", "", 20, true, "hard"),
    ]) {
      expect(prompt).not.toContain("undefined");
      expect(prompt).not.toContain(", môn ");
      expect(messageSchema.safeParse({ question: prompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);
      expect(prompt).toMatch(conceptQuestion);
      expect(prompt).not.toMatch(exerciseRequest);
    }
    expect(cardPrompt("Mạng nơ-ron", "", 25, false, [], "easy")).toContain("Mức độ: Dễ.");
    expect(quizPrompt("Mạng nơ-ron", "", 20, false, "hard")).toContain("Mức độ: Khó.");
  });
});

describe("sanitizeCardMath", () => {
  it("unwraps backticked formulas, converts tex brackets, unescapes dollars, and closes unbalanced math", () => {
    expect(sanitizeCardMath("Với mọi `$\\varepsilon > 0$` và `\\lim_{x \\to a} f(x)`"))
      .toBe("Với mọi $\\varepsilon > 0$ và $\\lim_{x \\to a} f(x)$");
    expect(sanitizeCardMath("Bán kính \\(R = 1 / \\limsup |a_n|^{1/n}\\) và \\[\\sum_{n=0}^{\\infty} a_n x^n\\]"))
      .toBe("Bán kính $R = 1 / \\limsup |a_n|^{1/n}$ và\n$$\n\\sum_{n=0}^{\\infty} a_n x^n\n$$");
    expect(sanitizeCardMath("Đạo hàm \\$f'(x) = 2x\\$")).toBe("Đạo hàm $f'(x) = 2x$");
    expect(sanitizeCardMath("Điều kiện $ \\delta > 0 $ và giá trị \\$50")).toBe("Điều kiện $\\delta > 0$ và giá trị \\$50");
    expect(sanitizeCardMath("Với $\\varepsilon > 0$, ta có $\\delta > 0."))
      .toBe("Với $\\varepsilon > 0$, ta có $\\delta > 0$.");
  });
});

describe("hasValidCardMath", () => {
  it("accepts clean KaTeX and rejects truncated formulas or bare TeX commands", () => {
    expect(hasValidCardMath("Giới hạn $\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1$")).toBe(true);
    expect(hasValidCardMath("$R = \\frac{1}{\\limsup_{n \\to \\infty} \\sqrt$")).toBe(false);
    expect(hasValidCardMath("R = \\frac{1}{2}")).toBe(false);
  });
});

describe("parsing generated content", () => {
  it("cleans citations and multi-paragraph trailing worker notices", () => {
    expect(
      cleanGenerated(
        "Đạo hàm [S1] là giới hạn [S12].\n\n*Kiến thức tổng quát · Không có trích dẫn tài liệu.*\n\n*Đã chạm giới hạn độ dài. Bạn có thể hỏi tiếp về phần còn lại.*",
      ),
    ).toBe("Đạo hàm là giới hạn.");
    expect(cleanGenerated("Dòng *nghiêng* giữa câu\nkết thúc")).toBe("Dòng *nghiêng* giữa câu\nkết thúc");
  });

  it("reads flashcards with multi-line answers and skips incomplete ones", () => {
    const answer = [
      "Đây là các thẻ:",
      "**Thẻ 1:** ",
      "Hỏi: Đạo hàm của $\\sin x$?",
      "Đáp: $\\cos x$ [S1]",
      "Thẻ 2:",
      "**Hỏi:** Định lý Rolle phát biểu gì?",
      "**Đáp:** Nếu $f$ liên tục trên $[a,b]$,",
      "khả vi trên $(a,b)$ và $f(a) = f(b)$",
      "thì tồn tại $c$ với $f'(c) = 0$.",
      "Thẻ 3:",
      "Hỏi: Thiếu đáp án",
      "Thẻ 4:",
      "Hỏi: Bán kính hội tụ?",
      "Đáp: $R = \\frac{1}{\\limsup_{n \\to \\infty} \\sqrt",
      "",
      "*Kiến thức tổng quát · Không có trích dẫn tài liệu.*",
      "",
      "*Đã chạm giới hạn độ dài. Bạn có thể hỏi tiếp về phần còn lại.*",
    ].join("\n");
    expect(parseCards(answer)).toEqual([
      { front: "Đạo hàm của $\\sin x$?", back: "$\\cos x$" },
      { front: "Định lý Rolle phát biểu gì?", back: "Nếu $f$ liên tục trên $[a,b]$,\nkhả vi trên $(a,b)$ và $f(a) = f(b)$\nthì tồn tại $c$ với $f'(c) = 0$." },
    ]);
    expect(parseCards("Thẻ 1:\n- **Hỏi:** Cho `\\varepsilon > 0`?\n- **Đáp:** Tồn tại \\$\\delta > 0\\$")).toEqual([
      { front: "Cho $\\varepsilon > 0$?", back: "Tồn tại $\\delta > 0$" },
    ]);
    // Regression check for linear-time escaped-dollar parsing (CodeQL js/redos).
    const startMs = Date.now();
    cleanGenerated(`\\$${"\\#".repeat(200)} chưa đóng`);
    expect(Date.now() - startMs).toBeLessThan(200);
    expect(parseCards("Không có thẻ nào")).toEqual([]);
  });

  it("reads quiz questions without needing a heading and supports up to 20 items", () => {
    const quiz = parseQuiz("Câu 1: $2 + 2$?\nA. 3\nB. 4\nĐáp án: B\nGiải thích: Cộng [S2].\nCâu 2: Hỏng\nA. x");
    expect(quiz).toEqual([{ question: "$2 + 2$?", options: ["3", "4"], correct: 1, explanation: "Cộng." }]);

    const twenty = Array.from({ length: 20 }, (_, i) =>
      `Câu ${i + 1}: Khái niệm ${i + 1}?\nA. Đúng\nB. Sai A\nC. Sai B\nD. Sai C\nĐáp án: A\nGiải thích: Giải thích ${i + 1}.`,
    ).join("\n");
    expect(parseQuiz(twenty)).toHaveLength(20);
  });
});

describe("practice results", () => {
  const items = [
    { question: "Q1", options: ["a", "b"], correct: 1, explanation: "Vì b.", answer: 1 },
    { question: "Q2", options: ["c", "d"], correct: 0, answer: 1 },
    { question: "Q3", options: ["e", "f"], correct: 0, answer: null },
  ];

  it("scores answers and turns mistakes into cards", () => {
    expect(practiceScore(items)).toEqual({ correct: 1, total: 3 });
    expect(cardsFromMistakes(items)).toEqual([{ front: "Q2", back: "c" }, { front: "Q3", back: "e" }]);
    expect(cardsFromMistakes([{ ...items[0], answer: 0 }])).toEqual([{ front: "Q1", back: "b\n\nVì b." }]);
  });

  it("validates attempts before they reach the database", () => {
    const value = { id: crypto.randomUUID(), plan: crypto.randomUUID(), scope: "Đạo hàm", items };
    expect(practiceSchema.safeParse(value).success).toBe(true);
    expect(practiceSchema.safeParse({ ...value, items: [{ ...items[0], answer: 7 }] }).success).toBe(false);
    expect(practiceSchema.safeParse({ ...value, items: [{ ...items[0], correct: 3 }] }).success).toBe(false);
    expect(practiceSchema.safeParse({ ...value, score: 100 }).success).toBe(false);
  });
});

describe("AI notes prompts and parsers", () => {
  it("builds bounded note, polish, summary, and note-to-card prompts", () => {
    const notesPrompt = extractNotesPrompt("Đạo hàm hợp", "calculus", 4, true, ["Quy tắc tổng"]);
    expect(notesPrompt).toMatch(/^Soạn 4 ghi chú trọng tâm/);
    expect(notesPrompt).toContain("Ghi chú 1:\nNội dung:");
    expect(notesPrompt.length).toBeLessThanOrEqual(1950);
    expect(messageSchema.safeParse({ question: notesPrompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);

    const polishPrompt = polishNotePrompt("f'(x) = 2x " + "giải thích ".repeat(300), "calculus", "Đạo hàm");
    expect(polishPrompt).toMatch(/^Chuốt ghi chú học tập/);
    expect(polishPrompt).toContain("Kết quả:");
    expect(polishPrompt.length).toBeLessThanOrEqual(1950);
    expect(messageSchema.safeParse({ question: polishPrompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);

    const summaryPrompt = summarizeNotesPrompt("Giới hạn", "calculus", Array.from({ length: 12 }, (_, i) => `Ghi chú ${i + 1}: ` + "nội dung ".repeat(40)));
    expect(summaryPrompt).toMatch(/^Tổng hợp tóm tắt trọng tâm/);
    expect(summaryPrompt).toContain("Tóm tắt:");
    expect(summaryPrompt.length).toBeLessThanOrEqual(1950);
    expect(messageSchema.safeParse({ question: summaryPrompt, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);

    const cardFromNote = noteToCardPrompt("Đạo hàm của $\\sin x$ là $\\cos x$.", "calculus", "Đạo hàm");
    expect(cardFromNote).toMatch(/^Soạn 1 thẻ ghi nhớ/);
    expect(cardFromNote).toContain("Thẻ 1:\nHỏi:");
    expect(messageSchema.safeParse({ question: cardFromNote, documentIds: [], key: crypto.randomUUID() }).success).toBe(true);
  });

  it("parses generated notes, polished note, and synthesized summary with KaTeX sanitization", () => {
    const rawNotes = [
      "Ghi chú 1:",
      "Nội dung: Đạo hàm của `\\sin x` là `$\\cos x$` [S1].",
      "Ghi chú 2:",
      "Nội dung: Đạo hàm của `\\sin x` là `$\\cos x$`.",
      "Ghi chú 3:",
      "Nội dung: Giới hạn cơ bản: \\(\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1\\).",
      "Ghi chú 4:",
      "Nội dung: Lỗi KaTeX $R = \\frac{1}{\\sqrt",
    ].join("\n");
    expect(parseGeneratedNotes(rawNotes, 5)).toEqual([
      "Đạo hàm của $\\sin x$ là $\\cos x$.",
      "Giới hạn cơ bản: $\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1$.",
    ]);

    expect(parsePolishedNote("Kết quả:\n```markdown\nCông thức: `\\int x\\,dx = \\frac{x^2}{2} + C` [S2]\n```"))
      .toBe("Công thức: $\\int x\\,dx = \\frac{x^2}{2} + C$");

    expect(parseNoteSummary("Tóm tắt:\n- Trọng tâm: \\(F=ma\\) [S1]\n- Lưu ý: kiểm tra đơn vị."))
      .toBe("- Trọng tâm: $F=ma$\n- Lưu ý: kiểm tra đơn vị.");
  });
});
