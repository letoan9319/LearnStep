import katex from "katex";
import { z } from "zod";
import { parseQuizBlocks, type QuizItem } from "./course";
import { MAX_NOTE_LENGTH, MAX_SUMMARY_LENGTH } from "./learning-plan";
import { subjects, type Subject, uuid } from "./validation";

const WORKER_NOTICE_RE =
  /^(?:\s*\*[^*].*\*\s*|Kiến thức tổng quát · Không có trích dẫn tài liệu\.|Đã chạm giới hạn độ dài(?:\. Bạn có thể hỏi tiếp về phần còn lại\.)?)\s*$/i;

/** Remove [S1]-style citation marks and trailing worker notes/blank lines from generated text. */
export function cleanGenerated(text: string) {
  const lines = text.replace(/\s*\[S\d{1,2}\]/g, "").trimEnd().split("\n");
  while (lines.length && (!lines[lines.length - 1].trim() || WORKER_NOTICE_RE.test(lines[lines.length - 1]))) {
    lines.pop();
  }
  return lines.join("\n").trim();
}

export const STUDY_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type StudyDifficulty = (typeof STUDY_DIFFICULTIES)[number];
export const studyDifficultyLabels: Record<StudyDifficulty, string> = {
  easy: "Dễ",
  medium: "Trung bình",
  hard: "Khó",
};

const DIFFICULTY_GUIDANCE: Record<StudyDifficulty, string> = {
  easy: "Ưu tiên nhận biết định nghĩa, ký hiệu, công thức nền tảng và ý chính cơ bản.",
  medium: "Tập trung hiểu bản chất, điều kiện áp dụng, phân biệt khái niệm và ví dụ minh họa ngắn.",
  hard: "Tập trung phân tích sâu bản chất, điều kiện biên, lỗi sai thường gặp, so sánh nâng cao và liên hệ tổng hợp.",
};

const scopeText = (scope: string) => scope.trim().replace(/\s+/g, " ").slice(0, 200);
const sourceHint = (withDocuments: boolean, hasSubject: boolean) =>
  withDocuments
    ? "dựa trên tài liệu đã chọn"
    : hasSubject
      ? "dựa trên giáo trình của môn"
      : "dựa trên tài liệu học tập và kiến thức chuẩn liên quan";

/**
 * Card request. Phrased as a concept request so the worker explains rather than withholds answers
 * (its exercise guidance hides final answers for phrases like "tính đạo hàm" or "giải bài").
 */
export function cardPrompt(
  scope: string,
  subject: Subject | "",
  count: number,
  withDocuments: boolean,
  excludeFronts: string[] = [],
  difficulty: StudyDifficulty = "medium",
) {
  const safeCount = Math.max(1, Math.min(50, Math.round(count)));
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const diffLabel = studyDifficultyLabels[difficulty];
  const lines = [
    `Soạn ${safeCount} thẻ ghi nhớ để ôn khái niệm, định nghĩa, công thức và nguyên lý về "${scopeText(scope)}"${subjectClause}, ${sourceHint(withDocuments, Boolean(subject))}.`,
    `Mức độ: ${diffLabel}. ${DIFFICULTY_GUIDANCE[difficulty]}`,
    `Sinh trọn bộ đúng đủ ${safeCount} thẻ liên tiếp trong một lượt trả lời, đánh số từ Thẻ 1 đến Thẻ ${safeCount}.`,
    "Mỗi thẻ kiểm tra đúng một ý độc lập: mặt trước ngắn gọn rõ ngữ cảnh, mặt sau chính xác trong 1–2 câu hoặc công thức hoàn chỉnh.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ hoặc $$...$$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ viết các thẻ theo đúng mẫu, không thêm lời dẫn:",
    "Thẻ 1:\nHỏi: <câu hỏi>\nĐáp: <đáp án>",
  ];
  if (excludeFronts.length > 0) {
    const dedupPrefix = "Không lặp lại các câu hỏi đã có: ";
    let budget = 1950 - lines.join("\n").length - 1 - dedupPrefix.length;
    if (budget > 24) {
      const kept: string[] = [];
      for (const rawFront of excludeFronts) {
        const item = rawFront.replace(/\s+/g, " ").trim().slice(0, 72);
        if (!item) continue;
        const sep = kept.length ? "; " : "";
        if (item.length + sep.length > budget) break;
        kept.push(item);
        budget -= item.length + sep.length;
      }
      if (kept.length) {
        lines.push(`${dedupPrefix}${kept.join("; ")}.`);
      }
    }
  }
  return lines.join("\n");
}

const CARD_TEX_COMMAND = /\\(?:frac|dfrac|tfrac|sqrt|lim|sum|prod|int|sin|cos|tan|cot|log|ln|exp|infty|pi|theta|alpha|beta|gamma|delta|varepsilon|epsilon|lambda|mu|sigma|omega|phi|varphi|psi|rho|tau|Delta|Sigma|Omega|Gamma|partial|nabla|forall|exists|leq|geq|neq|le|ge|ne|approx|equiv|in|notin|subset|cup|cap|to|rightarrow|leftrightarrow|Rightarrow|Leftrightarrow|implies|iff|cdot|times|vec|mathbb|mathrm|mathbf|det|rank|dim)\b/;
const INLINE_MATH_TRIM_HINT = /\\[a-zA-Z]+|[=<>^_+*/|{}()[\]]|^[a-zA-Z0-9'.,-]+$/;
const DISPLAY_BLOCK_RE = /\$\$[\s\S]*?\$\$/g;

function unwrapBacktickMath(text: string): string {
  return text.replace(/(?<!`)`([^`\r\n]+)`(?!`)/g, (match, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return match;
    if (/^\$\$[\s\S]+\$\$$/.test(trimmed) || /^(?<!\\)\$[^$\r\n]+\$$/.test(trimmed)) return trimmed;
    if (/^\\\([\s\S]+\\\)$/.test(trimmed)) return "$" + trimmed.slice(2, -2).trim() + "$";
    if (/^\\\[[\s\S]+\\\]$/.test(trimmed)) return "$$\n" + trimmed.slice(2, -2).trim() + "\n$$";
    if (CARD_TEX_COMMAND.test(trimmed)) return "$" + trimmed + "$";
    return match;
  });
}

function unescapeDollarPairs(text: string): string {
  return text
    .replace(/\\\$((?:[^\r\n$\\]|\\[^\r\n$])+?)\\\$/g, (match, inner: string) => {
      const trimmed = inner.trim();
      if (!trimmed || /^\d+(?:[.,]\d+)?$/.test(trimmed)) return match;
      return "$" + trimmed + "$";
    })
    .replace(/\\\$(?=[^\s$\r\n])/g, (match, offset: number, source: string) => {
      const rest = source.slice(offset + 2);
      return /^[^$\r\n]{1,120}(?<!\\)\$/.test(rest) && !/^\d+(?:[.,]\d+)?\b/.test(rest) ? "$" : match;
    });
}

function findSingleDollarPositions(line: string): number[] {
  const positions: number[] = [];
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\") {
      i += 1;
      continue;
    }
    if (line[i] === "$") {
      if (line[i + 1] === "$") {
        i += 1;
        continue;
      }
      positions.push(i);
    }
  }
  return positions;
}

function balanceLineSingleDollars(line: string): string {
  const normalized = line.replace(/(?<![\\$])\$(?!\$)([^$\r\n]+?)(?<!\$)\$(?!\$)/g, (match, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed || trimmed === inner) return match;
    return INLINE_MATH_TRIM_HINT.test(trimmed) ? "$" + trimmed + "$" : match;
  });
  const positions = findSingleDollarPositions(normalized);
  if (positions.length % 2 === 0) return normalized;

  const lastPos = positions[positions.length - 1];
  const before = normalized.slice(0, lastPos);
  const after = normalized.slice(lastPos + 1);
  if (/^\s*$/.test(after)) return before.trimEnd();

  const tailMatch = after.match(/^([\s\S]*?)([.,;:!?]*\s*)$/);
  const body = (tailMatch?.[1] ?? after).trim();
  const suffix = tailMatch?.[2] ?? "";
  const nonTexProse = body
    .replace(/\\(?:text|mathrm|operatorname|mathbf)\{[^{}]*\}/g, "")
    .replace(/\\[a-zA-Z]+/g, "");
  const looksLikeFormula = (CARD_TEX_COMMAND.test(body) || /[=<>^_/+*(){}[\]|]/.test(body))
    && !/[\u00C0-\u1EF9]/.test(nonTexProse);
  if (body && looksLikeFormula) {
    return `${before}$${body}$${suffix}`;
  }
  return normalized;
}

function convertTexBracketDelimiters(text: string): string {
  return text
    .replace(/[ \t]*(?<!\\)\\\[([\s\S]+?)\\\]/g, (_, inner: string, offset: number, src: string) => {
      const prefix = offset > 0 && src[offset - 1] !== "\n" ? "\n" : "";
      return `${prefix}$$\n${inner.trim()}\n$$`;
    })
    .replace(/(?<!\\)\\\(([^\r\n]+?)\\\)/g, (_, inner: string) => `$${inner.trim()}$`);
}

/** Clean common 4B model LaTeX delimiter mistakes in generated flashcards before saving or rendering. */
export function sanitizeCardMath(text: string): string {
  const normalized = convertTexBracketDelimiters(unescapeDollarPairs(unwrapBacktickMath(text.replace(/\r\n?/g, "\n"))));
  const blocks: string[] = [];
  const withPlaceholders = normalized.replace(DISPLAY_BLOCK_RE, (block) => {
    const token = `\u0000BLOCK_${blocks.length}\u0000`;
    blocks.push(block);
    return token;
  });
  const balanced = withPlaceholders
    .split("\n")
    .map(balanceLineSingleDollars)
    .join("\n");
  return balanced.replace(/\u0000BLOCK_(\d+)\u0000/g, (_, idx) => blocks[Number(idx)] ?? "").trim();
}

/** Validate that every KaTeX expression in a card parses cleanly without truncated formulas or stray delimiters. */
export function hasValidCardMath(text: string): boolean {
  const source = text.replace(/\r\n?/g, "\n");
  const withoutEscapedDollars = source.replace(/\\\$/g, "");
  const displayExprs: string[] = [];
  const withoutDisplay = withoutEscapedDollars.replace(/\$\$([\s\S]*?)\$\$/g, (_, inner: string) => {
    displayExprs.push(inner);
    return "\n";
  });

  if (withoutDisplay.includes("$$")) return false;

  for (const expr of displayExprs) {
    const trimmed = expr.trim();
    if (!trimmed) return false;
    try {
      katex.renderToString(trimmed, { throwOnError: true, strict: "ignore", displayMode: true });
    } catch {
      return false;
    }
  }

  const proseSegments: string[] = [];
  for (const line of withoutDisplay.split("\n")) {
    const positions = findSingleDollarPositions(line);
    if (positions.length % 2 !== 0) return false;
    let cursor = 0;
    for (let i = 0; i < positions.length; i += 2) {
      const start = positions[i];
      const end = positions[i + 1];
      proseSegments.push(line.slice(cursor, start));
      const expr = line.slice(start + 1, end).trim();
      if (!expr) return false;
      try {
        katex.renderToString(expr, { throwOnError: true, strict: "ignore", displayMode: false });
      } catch {
        return false;
      }
      cursor = end + 1;
    }
    proseSegments.push(line.slice(cursor));
  }

  const leftoverProse = proseSegments.join("\n").replace(/`[^`\r\n]*`/g, "");
  if (CARD_TEX_COMMAND.test(leftoverProse)) return false;
  return true;
}

export function quizPrompt(
  scope: string,
  subject: Subject | "",
  count: number,
  withDocuments: boolean,
  difficulty: StudyDifficulty = "medium",
) {
  const safeCount = Math.max(1, Math.min(20, Math.round(count)));
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const diffLabel = studyDifficultyLabels[difficulty];
  return [
    `Soạn ${safeCount} câu trắc nghiệm tự kiểm tra mức hiểu khái niệm, định nghĩa và công thức về "${scopeText(scope)}"${subjectClause}, ${sourceHint(withDocuments, Boolean(subject))}.`,
    `Mức độ: ${diffLabel}. ${DIFFICULTY_GUIDANCE[difficulty]}`,
    `Sinh trọn bộ đúng đủ ${safeCount} câu trong một lượt trả lời, mỗi câu có 4 phương án A-D, đúng một phương án đúng, các phương án nhiễu hợp lý. Công thức viết bằng $...$ cân bằng.`,
    "Chỉ viết các câu theo đúng mẫu, không thêm lời dẫn:",
    "Câu 1: <nội dung>\nA. <phương án>\nB. <phương án>\nC. <phương án>\nD. <phương án>\nĐáp án: <chữ cái>\nGiải thích: <một câu>",
  ].join("\n");
}

export function interleavedQuizPrompt(
  subject: Subject,
  chapters: readonly string[],
  count = 12,
  difficulty: StudyDifficulty = "medium",
) {
  const safeCount = Math.max(4, Math.min(20, Math.round(count)));
  const cleanChapters = chapters
    .map((ch) => ch.replace(/\s+/g, " ").trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 8);
  const chapterList = cleanChapters.length > 0 ? cleanChapters.join("; ") : subjects[subject];
  const diffLabel = studyDifficultyLabels[difficulty];
  return [
    `Soạn ${safeCount} câu trắc nghiệm trộn liên chương (interleaving) về "${chapterList.slice(0, 180)}", môn ${subjects[subject]}, dựa trên giáo trình của môn.`,
    `Mức độ: ${diffLabel}. ${DIFFICULTY_GUIDANCE[difficulty]}`,
    "Trộn xen kẽ thứ tự các chương giữa từng câu liền kề (không gom theo cụm chương) để rèn năng lực phân biệt dạng bài và chọn đúng công thức.",
    `Sinh trọn bộ đúng đủ ${safeCount} câu trong một lượt trả lời, mỗi câu có 4 phương án A-D, đúng một phương án đúng. Công thức viết bằng $...$ cân bằng.`,
    "Chỉ viết các câu theo đúng mẫu, không thêm lời dẫn:",
    "Câu 1: <nội dung>\nA. <phương án>\nB. <phương án>\nC. <phương án>\nD. <phương án>\nĐáp án: <chữ cái>\nGiải thích: <một câu>",
  ].join("\n");
}

export const CONFIDENCE_LEVELS = ["low", "medium", "high"] as const;
export const BINARY_CONFIDENCE_LEVELS = ["low", "high"] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];
export type BinaryConfidenceLevel = (typeof BINARY_CONFIDENCE_LEVELS)[number];
export const confidenceLabels: Record<ConfidenceLevel, string> = {
  low: "Chưa chắc",
  medium: "Khá chắc (cũ)",
  high: "Chắc chắn",
};

export type GeneratedCard = { front: string; back: string };

/** Read "Thẻ N:" blocks with "Hỏi:" and "Đáp:" parts; reject incomplete cards or broken KaTeX formulas. */
export function parseCards(answer: string, limit = 50): GeneratedCard[] {
  const cards: GeneratedCard[] = [];
  const blocks = cleanGenerated(answer).split(/^\s*\**\s*Thẻ\s+\d+\s*[:.)]\s*\**\s*/im).slice(1);
  for (const block of blocks) {
    const front: string[] = [];
    const back: string[] = [];
    let part: "front" | "back" | null = null;
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      const ask = line.match(/^(?:[-*•]\s*)?\**(?:Hỏi|Mặt trước)\**\s*:\s*\**\s*(.*)$/i);
      const reply = line.match(/^(?:[-*•]\s*)?\**(?:Đáp|Mặt sau)\**\s*:\s*\**\s*(.*)$/i);
      if (ask) { part = "front"; if (ask[1]) front.push(ask[1]); }
      else if (reply) { part = "back"; if (reply[1]) back.push(reply[1]); }
      else if (part === "front" && line) front.push(line);
      else if (part === "back") back.push(raw.trimEnd());
    }
    const card = {
      front: sanitizeCardMath(front.join(" ").trim()),
      back: sanitizeCardMath(back.join("\n").trim()),
    };
    if (
      card.front
      && card.back
      && card.front.length <= 500
      && card.back.length <= 1000
      && hasValidCardMath(card.front)
      && hasValidCardMath(card.back)
    ) {
      cards.push(card);
    }
    if (cards.length === limit) break;
  }
  return cards;
}

export function parseQuiz(answer: string, limit = 20): QuizItem[] {
  return parseQuizBlocks(cleanGenerated(answer), limit);
}

/** A practice question as stored after the learner answered it. */
export type PracticeItem = QuizItem & { answer: number | null; confidence?: ConfidenceLevel | null };
export type PracticeAttempt = {
  id: string; plan_id: string; scope: string; total: number; correct: number; items: PracticeItem[]; created_at: string;
};

export const practiceSchema = z.object({
  id: uuid,
  plan: uuid,
  scope: z.string().trim().min(1).max(200),
  items: z.array(z.object({
    question: z.string().trim().min(1).max(600),
    options: z.array(z.string().trim().min(1).max(300)).min(2).max(5),
    correct: z.number().int().min(0).max(4),
    explanation: z.string().max(1000).optional(),
    answer: z.number().int().min(0).max(4).nullable(),
    confidence: z.enum(CONFIDENCE_LEVELS).nullable().optional(),
  }).strict().refine(item => item.correct < item.options.length && (item.answer === null || item.answer < item.options.length),
    "Đáp án không hợp lệ.")).min(1).max(20),
}).strict();

export const practiceScore = (items: PracticeItem[]) => ({
  correct: items.filter(item => item.answer === item.correct).length,
  total: items.length,
});

/** Turn missed questions into review cards: the question on the front, the right answer and reason on the back. */
export function cardsFromMistakes(items: PracticeItem[]): GeneratedCard[] {
  return items.filter(item => item.answer !== item.correct).map(item => {
    const answer = item.options[item.correct];
    const back = item.explanation ? `${answer}\n\n${item.explanation}` : answer;
    return { front: item.question.slice(0, 500), back: back.slice(0, 1000) };
  });
}

function stripOuterCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function normalizeNoteKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function appendBudgetedList(
  baseLines: string[],
  prefix: string,
  items: string[],
  itemMax: number,
  promptLimit = 1950,
  separator = "; ",
): string[] {
  const result = [...baseLines];
  let budget = promptLimit - result.join("\n").length - 1 - prefix.length;
  if (budget <= 24 || items.length === 0) return result;
  const kept: string[] = [];
  for (const rawItem of items) {
    const item = rawItem.replace(/\s+/g, " ").trim().slice(0, itemMax);
    if (!item) continue;
    const sep = kept.length ? separator : "";
    if (item.length + sep.length > budget) break;
    kept.push(item);
    budget -= item.length + sep.length;
  }
  if (kept.length) {
    result.push(`${prefix}${kept.join(separator)}`);
  }
  return result;
}

/** Build a structured prompt to extract concise study notes with balanced KaTeX. */
export function extractNotesPrompt(
  scope: string,
  subject: Subject | "",
  count: number,
  withDocuments: boolean,
  existingNotes: string[] = [],
): string {
  const safeCount = Math.max(1, Math.min(8, Math.round(count)));
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const lines = [
    `Soạn ${safeCount} ghi chú trọng tâm để ôn tập về "${scopeText(scope)}"${subjectClause}, ${sourceHint(withDocuments, Boolean(subject))}.`,
    `Sinh đúng ${safeCount} ghi chú độc lập, ngắn gọn, nêu rõ ý chính, công thức hoặc điều kiện áp dụng (mỗi ghi chú dưới 900 ký tự).`,
    "Quy tắc KaTeX: bọc công thức bằng $...$ hoặc $$...$$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ viết các ghi chú theo đúng mẫu, không thêm lời dẫn:",
    "Ghi chú 1:\nNội dung: <nội dung ghi chú súc tích>",
  ];
  return appendBudgetedList(lines, "Tránh lặp lại các ý đã có: ", existingNotes, 80).join("\n");
}

/** Parse "Ghi chú N: / Nội dung:" blocks (or numbered fallback) into sanitized unique notes. */
export function parseGeneratedNotes(answer: string, limit = 8): string[] {
  const cleaned = stripOuterCodeFence(cleanGenerated(answer));
  if (!cleaned) return [];
  const headerRe = /^\s*(?:\*\*\s*)?Ghi\s+chú\s+\d+\s*[:.)]\s*(?:\*\*)?\s*/im;
  let blocks = cleaned.split(headerRe).slice(1);
  if (blocks.length === 0) {
    const numbered = cleaned.split(/^\s*\d+\s*[.)]\s+/m).map(s => s.trim()).filter(Boolean);
    if (numbered.length >= 2) {
      blocks = numbered;
    } else {
      const bullets = cleaned.split(/^\s*[-*]\s+/m).map(s => s.trim()).filter(Boolean);
      blocks = bullets.length >= 2 ? bullets : [cleaned];
    }
  }
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const rawBlock of blocks) {
    const lines = rawBlock.replace(/\r\n?/g, "\n").split("\n");
    const contentLines: string[] = [];
    let foundContentLabel = false;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      const match = /^(?:[-*]\s*)?\**Nội\s+dung\**\s*:\s*(.*)$/i.exec(trimmed);
      if (match) {
        foundContentLabel = true;
        if (match[1].trim()) contentLines.push(match[1].trim());
        continue;
      }
      if (foundContentLabel || !/^(?:Ghi\s+chú\s+\d+|Tiêu\s+đề)\s*:/i.test(trimmed)) {
        contentLines.push(rawLine.trimEnd());
      }
    }
    const candidate = sanitizeCardMath(contentLines.join("\n").trim()).slice(0, MAX_NOTE_LENGTH).trim();
    if (!candidate || !hasValidCardMath(candidate)) continue;
    const key = normalizeNoteKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    notes.push(candidate);
    if (notes.length >= limit) break;
  }
  return notes;
}

/** Build a structured prompt to polish a learner's draft note without changing its core meaning. */
export function polishNotePrompt(rawNote: string, subject: Subject | "", topic: string): string {
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const topicClause = scopeText(topic);
  const header = [
    `Chuốt ghi chú học tập sau cho rõ ràng, chuẩn KaTeX và dễ ôn lại${topicClause ? ` về "${topicClause}"` : ""}${subjectClause}.`,
    "Giữ đúng ý chính của người học, làm rõ công thức hoặc điều kiện áp dụng nếu có, và có thể thêm 1 dòng lưu ý lỗi sai thường gặp ngắn gọn. Tổng độ dài dưới 1000 ký tự.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ hoặc $$...$$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ trả về đúng mẫu sau, không thêm lời dẫn:",
    "Kết quả:",
    "<nội dung ghi chú đã chuốt>",
    "Ghi chú gốc:",
  ];
  const budget = Math.max(80, 1950 - header.join("\n").length - 1);
  const safeNote = rawNote.trim().replace(/\r\n?/g, "\n").slice(0, budget);
  return [...header, safeNote].join("\n");
}

/** Extract the polished note text returned after "Kết quả:" and sanitize KaTeX delimiters. */
export function parsePolishedNote(answer: string): string {
  const cleaned = stripOuterCodeFence(cleanGenerated(answer));
  if (!cleaned) return "";
  const match = /(?:^|\n)\s*\**Kết\s+quả\**\s*:\s*([\s\S]*)$/i.exec(cleaned);
  const extracted = match ? match[1] : cleaned;
  const sanitized = sanitizeCardMath(stripOuterCodeFence(extracted));
  return sanitized.slice(0, MAX_NOTE_LENGTH).trim();
}

/** Build a structured prompt that synthesizes the plan's notes into a focused summary. */
export function summarizeNotesPrompt(topic: string, subject: Subject | "", notes: string[]): string {
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const topicLabel = scopeText(topic) || (subject ? subjects[subject] : "chủ đề đang học");
  const header = [
    `Tổng hợp tóm tắt trọng tâm cho chủ đề "${topicLabel}"${subjectClause} từ các ghi chú dưới đây.`,
    "Trình bày mạch lạc gồm ý cốt lõi, công thức quan trọng và lưu ý dễ nhầm. Tổng độ dài dưới 1800 ký tự.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ hoặc $$...$$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ trả về đúng mẫu sau, không thêm lời dẫn:",
    "Tóm tắt:",
    "<nội dung tóm tắt>",
    "Các ghi chú:",
  ];
  const budget = Math.max(120, 1950 - header.join("\n").length - 1);
  const cleanedNotes = notes.map(note => note.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (cleanedNotes.length === 0) return header.join("\n");

  const perNoteBudget = Math.max(48, Math.floor((budget - cleanedNotes.length * 4) / cleanedNotes.length));
  const packed: string[] = [];
  let remaining = budget;
  for (let i = 0; i < cleanedNotes.length; i += 1) {
    const prefix = `${i + 1}. `;
    const lineLimit = Math.max(24, Math.min(perNoteBudget, remaining - prefix.length - 1));
    if (remaining < prefix.length + 12) break;
    const line = `${prefix}${cleanedNotes[i].slice(0, lineLimit)}`;
    packed.push(line);
    remaining -= line.length + 1;
  }
  return [...header, ...packed].join("\n");
}

/** Extract the synthesized summary text after "Tóm tắt:" and clamp to MAX_SUMMARY_LENGTH. */
export function parseNoteSummary(answer: string): string {
  const cleaned = stripOuterCodeFence(cleanGenerated(answer));
  if (!cleaned) return "";
  const match = /(?:^|\n)\s*\**Tóm\s+tắt\**\s*:\s*([\s\S]*)$/i.exec(cleaned);
  const extracted = match ? match[1] : cleaned;
  const sanitized = sanitizeCardMath(stripOuterCodeFence(extracted));
  return sanitized.slice(0, MAX_SUMMARY_LENGTH).trim();
}

/** Build a single-card structured prompt grounded on a specific saved study note. */
export function noteToCardPrompt(noteText: string, subject: Subject | "", topic: string): string {
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const topicLabel = scopeText(topic) || (subject ? subjects[subject] : "ghi chú học tập");
  const lines = [
    `Soạn 1 thẻ ghi nhớ để ôn khái niệm từ ghi chú về "${topicLabel}"${subjectClause}.`,
    "Mặt trước hỏi đúng một ý trọng tâm ngắn gọn, mặt sau trả lời chính xác trong 1–2 câu hoặc công thức hoàn chỉnh.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ hoặc $$...$$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ viết thẻ theo đúng mẫu, không thêm lời dẫn:",
    "Thẻ 1:\nHỏi: <câu hỏi>\nĐáp: <đáp án>",
    "Ghi chú:",
  ];
  const budget = Math.max(80, 1950 - lines.join("\n").length - 1);
  const safeNote = noteText.trim().replace(/\s+/g, " ").slice(0, budget);
  return [...lines, safeNote].join("\n");
}
