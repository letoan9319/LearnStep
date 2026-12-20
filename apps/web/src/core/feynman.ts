import { sanitizeCardMath } from "./self-study-ai";
import { subjects, type Subject } from "./validation";

export type FeynmanReview = {
  score: number;
  verdict: string;
  strengths: string[];
  gaps: string[];
  followUpQuestions: string[];
};

const MAX_ITEMS = 5;

export function feynmanEvaluatePrompt(
  topic: string,
  subject: Subject,
  explanation: string,
  withDocs: boolean,
): string {
  const cleanTopic = topic.trim().replace(/\s+/g, " ").slice(0, 180);
  const cleanExplanation = explanation.trim().replace(/\s+/g, " ").slice(0, 1800);
  const sourceClause = withDocs ? " đối chiếu với tài liệu đã chọn" : "";
  return [
    `Đánh giá giảng lại về "${cleanTopic}", môn ${subjects[subject]}${sourceClause}.`,
    `Người học tự giải thích theo phương pháp Feynman như sau: "${cleanExplanation}"`,
    "Đóng vai người nghe ham học hỏi: kiểm tra độ rõ ràng, phát hiện lỗ hổng logic, giả thiết thiếu hoặc diễn đạt mơ hồ.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ viết đúng mẫu sau, không thêm lời dẫn:",
    "Điểm rõ ràng: <số nguyên 0-100>",
    "Nhận xét chung: <1-2 câu ngắn gọn>",
    "Điểm đúng:",
    "- <ý đã giải thích chính xác>",
    "Lỗ hổng:",
    "- <ý thiếu điều kiện, nhầm lẫn hoặc nhảy bước>",
    "Câu hỏi kiểm tra:",
    "- <câu hỏi gợi mở giúp người học tự lấp lỗ hổng>",
  ].join("\n");
}

function cleanBullet(raw: string): string {
  return sanitizeCardMath(raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim());
}

export function parseFeynmanReview(answer: string): FeynmanReview | null {
  const text = answer.replace(/\r\n?/g, "\n").trim();
  if (!text) return null;

  let score: number | null = null;
  let verdict = "";
  const strengths: string[] = [];
  const gaps: string[] = [];
  const followUpQuestions: string[] = [];
  let section: "verdict" | "strengths" | "gaps" | "questions" | null = null;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    const scoreMatch = line.match(/^\**\s*Điểm\s+rõ\s+ràng\s*\**\s*:\s*(\d{1,3})/i);
    if (scoreMatch) {
      const parsed = Number.parseInt(scoreMatch[1], 10);
      if (Number.isFinite(parsed)) score = Math.max(0, Math.min(100, parsed));
      section = null;
      continue;
    }

    const verdictMatch = line.match(/^\**\s*Nhận\s+xét\s+chung\s*\**\s*:\s*(.*)$/i);
    if (verdictMatch) {
      verdict = sanitizeCardMath(verdictMatch[1].trim());
      section = "verdict";
      continue;
    }

    const strengthMatch = line.match(/^\**\s*Điểm\s+đúng\s*\**\s*:\s*(.*)$/i);
    if (strengthMatch) {
      section = "strengths";
      if (strengthMatch[1].trim()) {
        const cleaned = cleanBullet(strengthMatch[1]);
        if (cleaned) strengths.push(cleaned);
      }
      continue;
    }

    const gapMatch = line.match(/^\**\s*Lỗ\s+hổng\s*\**\s*:\s*(.*)$/i);
    if (gapMatch) {
      section = "gaps";
      if (gapMatch[1].trim()) {
        const cleaned = cleanBullet(gapMatch[1]);
        if (cleaned) gaps.push(cleaned);
      }
      continue;
    }

    const questionMatch = line.match(/^\**\s*Câu\s+hỏi\s+kiểm\s+tra\s*\**\s*:\s*(.*)$/i);
    if (questionMatch) {
      section = "questions";
      if (questionMatch[1].trim()) {
        const cleaned = cleanBullet(questionMatch[1]);
        if (cleaned) followUpQuestions.push(cleaned);
      }
      continue;
    }

    if (section === "verdict") {
      verdict = verdict ? `${verdict} ${sanitizeCardMath(line)}` : sanitizeCardMath(line);
    } else if (section === "strengths" && strengths.length < MAX_ITEMS) {
      const cleaned = cleanBullet(line);
      if (cleaned) strengths.push(cleaned);
    } else if (section === "gaps" && gaps.length < MAX_ITEMS) {
      const cleaned = cleanBullet(line);
      if (cleaned) gaps.push(cleaned);
    } else if (section === "questions" && followUpQuestions.length < MAX_ITEMS) {
      const cleaned = cleanBullet(line);
      if (cleaned) followUpQuestions.push(cleaned);
    }
  }

  if (score === null && !verdict && !strengths.length && !gaps.length && !followUpQuestions.length) {
    return null;
  }

  return {
    score: score ?? (gaps.length === 0 ? 85 : strengths.length > gaps.length ? 72 : 55),
    verdict: verdict || "Đã phân tích cách giảng của bạn. Hãy xem các điểm đúng và câu hỏi kiểm tra bên dưới.",
    strengths,
    gaps,
    followUpQuestions,
  };
}
