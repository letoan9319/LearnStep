import { course, type CourseQuizDifficulty, type LessonProgress } from "./course";
import type { LearningConsentState } from "./learning-consent";
import { cleanGenerated, sanitizeCardMath, type ConfidenceLevel } from "./self-study-ai";
import type { ForecastDay } from "./study-cards";
import { subjects, type Subject } from "./validation";

export type CalibrationStats = {
  total_rated: number;
  high_conf_total: number;
  high_conf_right: number;
  high_conf_wrong: number;
  low_conf_total?: number;
  low_conf_right: number;
  low_conf_wrong?: number;
};

export type CourseDifficultyStats = Record<
  CourseQuizDifficulty,
  { total: number; correct: number }
>;

export type CourseTimingStats = {
  completed_exams: number;
  timed_out_exams: number;
  avg_duration_seconds: number;
  time_limit_seconds: number;
};

export type MistakeEntry = {
  id: string;
  source: "practice" | "course";
  subject: Subject;
  scope?: string;
  plan_id?: string;
  lesson_id?: string;
  question: string;
  options: string[];
  correct: number;
  answer: number | null;
  explanation: string;
  difficulty?: CourseQuizDifficulty | null;
  confidence?: ConfidenceLevel | null;
  created_at: string;
};

export type WeakCardEntry = {
  id: string;
  plan_id: string;
  topic: string;
  subject: Subject;
  front: string;
  back: string;
  lapses: number;
  high_confidence_lapses?: number;
  difficulty: number;
  stability: number;
  due_on: string;
};

export type LearningInsights = {
  today: string;
  consent?: LearningConsentState;
  calibration?: CalibrationStats;
  difficulty_stats?: CourseDifficultyStats;
  timing_stats?: CourseTimingStats;
  fragile_items?: MistakeEntry[];
  progress: LessonProgress[];
  practice_mistakes: MistakeEntry[];
  course_mistakes: MistakeEntry[];
  weak_cards: WeakCardEntry[];
  card_forecast_7d: ForecastDay[];
  card_totals: {
    total: number;
    due: number;
    learned: number;
    avg_stability: number;
  };
};

export type MasteryLevel = "unstarted" | "weak" | "learning" | "mastered";

export type ChapterMastery = {
  subject: Subject;
  chapterId: string;
  number: number;
  title: string;
  passedLessons: number;
  totalLessons: number;
  avgBestScore: number | null;
  mistakeCount: number;
  level: MasteryLevel;
};

export type MistakePattern = {
  pattern: string;
  fix: string;
};

export const masteryLabels: Record<MasteryLevel, string> = {
  unstarted: "Chưa bắt đầu",
  weak: "Cần củng cố",
  learning: "Đang nắm",
  mastered: "Thành thạo",
};

const normalize = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

export function buildChapterMastery(
  subject: Subject,
  progress: LessonProgress[],
  mistakes: MistakeEntry[],
  weakCards: WeakCardEntry[],
): ChapterMastery[] {
  const progressByLesson = new Map(progress.map(item => [item.lesson_id, item]));
  const subjectMistakes = mistakes.filter(item => item.subject === subject);
  const subjectWeakCards = weakCards.filter(item => item.subject === subject);

  return course[subject].map(chapter => {
    const lessonIds = chapter.lessons.map(lesson => lesson.id);
    const lessonIdSet = new Set(lessonIds);
    const entries = lessonIds.map(id => progressByLesson.get(id)).filter((item): item is LessonProgress => Boolean(item));
    const passedLessons = entries.filter(item => Boolean(item.passed_at)).length;
    const scored = entries.filter(item => typeof item.best_score === "number" && item.attempts > 0);
    const avgBestScore = scored.length
      ? Math.round(scored.reduce((sum, item) => sum + Number(item.best_score ?? 0), 0) / scored.length)
      : null;

    const chapterKey = `chuong ${chapter.number}`;
    const titleKey = normalize(chapter.title);
    const mistakeCount =
      subjectMistakes.filter(item => {
        if (item.lesson_id && lessonIdSet.has(item.lesson_id)) return true;
        const scopeNorm = normalize(item.scope ?? "");
        return scopeNorm !== "" && (scopeNorm.includes(chapterKey) || scopeNorm.includes(titleKey));
      }).length +
      subjectWeakCards.filter(card => {
        const topicNorm = normalize(card.topic);
        return topicNorm !== "" && (topicNorm.includes(chapterKey) || topicNorm.includes(titleKey));
      }).length;

    let level: MasteryLevel;
    if (entries.length === 0 && mistakeCount === 0) {
      level = "unstarted";
    } else if (passedLessons === lessonIds.length && (avgBestScore ?? 0) >= 80 && mistakeCount <= 2) {
      level = "mastered";
    } else if ((avgBestScore !== null && avgBestScore < 70) || (mistakeCount >= 3 && passedLessons < lessonIds.length)) {
      level = "weak";
    } else {
      level = "learning";
    }

    return {
      subject,
      chapterId: chapter.id,
      number: chapter.number,
      title: chapter.title,
      passedLessons,
      totalLessons: lessonIds.length,
      avgBestScore,
      mistakeCount,
      level,
    };
  });
}

export function mistakeAnalysisPrompt(mistakes: MistakeEntry[], subject?: Subject | ""): string {
  const subjectLabel = subject && subject in subjects ? `, môn ${subjects[subject]}` : "";
  const header = [
    `Phân tích lỗi sai học tập${subjectLabel} từ các câu làm sai dưới đây và gom thành tối đa 4 mẫu nhầm lẫn cốt lõi.`,
    "Quy tắc KaTeX: bọc công thức bằng $...$ cân bằng, không dùng \\$, không thêm lời dẫn.",
    "Chỉ trả về đúng mẫu sau:",
    "Mẫu lỗi 1:\nNhầm lẫn: <mô tả ngắn gọn bản chất lỗi sai>\nKhắc phục: <cách nhận diện và luyện lại>",
    "Danh sách câu sai:",
  ];
  const budget = Math.max(120, 1950 - header.join("\n").length - 1);
  const lines: string[] = [];
  let remaining = budget;
  for (let i = 0; i < mistakes.length && i < 12; i += 1) {
    const entry = mistakes[i];
    const qText = entry.question.replace(/\s+/g, " ").trim().slice(0, 120);
    const chosen = entry.answer !== null && entry.options[entry.answer] ? entry.options[entry.answer] : "Bỏ trống";
    const right = entry.options[entry.correct] ?? "";
    const row = `${i + 1}. ${qText} (Chọn: ${chosen.slice(0, 45)}; Đúng: ${right.slice(0, 45)})`;
    if (row.length + 1 > remaining) break;
    lines.push(row);
    remaining -= row.length + 1;
  }
  return [...header, ...lines].join("\n");
}

export function parseMistakePatterns(answer: string, limit = 6): MistakePattern[] {
  const cleaned = cleanGenerated(answer);
  if (!cleaned) return [];
  const blocks = cleaned.split(/^\s*(?:\*\*\s*)?Mẫu\s+lỗi\s+\d+\s*[:.)]\s*(?:\*\*)?\s*/im).slice(1);
  const results: MistakePattern[] = [];
  for (const block of blocks) {
    let pattern = "";
    let fix = "";
    let active: "pattern" | "fix" | null = null;
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      const patMatch = /^(?:[-*]\s*)?\**Nhầm\s+lẫn\**\s*:\s*(.*)$/i.exec(line);
      const fixMatch = /^(?:[-*]\s*)?\**Khắc\s+phục\**\s*:\s*(.*)$/i.exec(line);
      if (patMatch) {
        active = "pattern";
        pattern = patMatch[1].trim();
      } else if (fixMatch) {
        active = "fix";
        fix = fixMatch[1].trim();
      } else if (line && active === "pattern") {
        pattern += ` ${line}`;
      } else if (line && active === "fix") {
        fix += ` ${line}`;
      }
    }
    const cleanPattern = sanitizeCardMath(pattern).trim();
    const cleanFix = sanitizeCardMath(fix).trim();
    if (cleanPattern && cleanFix) {
      results.push({ pattern: cleanPattern, fix: cleanFix });
    }
    if (results.length >= limit) break;
  }
  return results;
}

export function mistakeTutorPrompt(entry: MistakeEntry): string {
  const chosen =
    entry.answer !== null && entry.options[entry.answer]
      ? entry.options[entry.answer]
      : "chưa trả lời";
  const prompt = [
    `Mình vừa làm sai câu này ở môn ${subjects[entry.subject] ?? entry.subject} (chưa muốn xem đáp án cuối ngay):`,
    entry.question.trim().slice(0, 600),
    `Lựa chọn của mình: ${chosen.slice(0, 200)}.`,
    "Hãy gợi mở giúp mình phát hiện chỗ hiểu nhầm và đặt 1 câu hỏi dẫn dắt để mình tự sửa lại.",
  ].join("\n");
  return prompt.slice(0, 1900);
}
