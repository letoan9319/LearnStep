import {
  course,
  findLesson,
  findMissingPrerequisites,
  nextLesson,
  type CourseQuizDifficulty,
  type LessonProgress,
} from "./course";
import {
  buildChapterMastery,
  mistakeTutorPrompt,
  type LearningInsights,
  type MistakeEntry,
} from "./learning-insights";
import { sanitizeCardMath, type ConfidenceLevel } from "./self-study-ai";
import { subjects, type Subject } from "./validation";

export type CalibrationQuadrant = "mastered" | "misconception" | "fragile" | "gap";

export const CALIBRATION_QUADRANT_LABELS: Record<CalibrationQuadrant, string> = {
  mastered: "Thành thạo",
  misconception: "Ngộ nhận (Tự tin cao nhưng sai)",
  fragile: "Đoán trúng (Cần củng cố)",
  gap: "Hổng kiến thức",
};

export function classifyCalibrationQuadrant(
  correct: boolean,
  confidence: ConfidenceLevel | null | undefined,
): CalibrationQuadrant | null {
  if (confidence === "high") return correct ? "mastered" : "misconception";
  if (confidence === "low") return correct ? "fragile" : "gap";
  return null;
}

export type ExamCalibrationSummary = {
  ratedCount: number;
  mastered: number;
  misconception: number;
  fragile: number;
  gap: number;
  calibrationAccuracyPct: number | null;
  advice: string;
};

export function summarizeExamCalibration(
  results: ReadonlyArray<{ correct: boolean; confidence?: ConfidenceLevel | null }>,
): ExamCalibrationSummary {
  let mastered = 0;
  let misconception = 0;
  let fragile = 0;
  let gap = 0;

  for (const item of results) {
    const q = classifyCalibrationQuadrant(item.correct, item.confidence);
    if (q === "mastered") mastered += 1;
    else if (q === "misconception") misconception += 1;
    else if (q === "fragile") fragile += 1;
    else if (q === "gap") gap += 1;
  }

  const ratedCount = mastered + misconception + fragile + gap;
  const highTotal = mastered + misconception;
  const calibrationAccuracyPct =
    highTotal > 0 ? Math.round((100 * mastered) / highTotal) : null;

  let advice = "Hãy bật chọn độ tự tin (Chưa chắc / Chắc chắn) để nhận chẩn đoán chi tiết hơn.";
  if (ratedCount > 0) {
    if (misconception > 0) {
      advice = `Ưu tiên xử lý ${misconception} câu Ngộ nhận (tự tin cao nhưng sai) trước — sửa lỗi ngay lúc này giúp nhớ sâu hơn.`;
    } else if (fragile > 0) {
      advice = `Bạn có ${fragile} câu đoán đúng nhưng chưa chắc chắn — nên lưu thành thẻ FSRS để biến thành kiến thức vững.`;
    } else if (gap > 0) {
      advice = `Bạn nhận diện khá đúng phần mình chưa rõ (${gap} câu hổng kiến thức). Hãy ôn lại lý thuyết rồi luyện lại.`;
    } else {
      advice = "Độ tự tin và độ chính xác của bạn khớp rất tốt. Bạn đã sẵn sàng cho bước tiếp theo.";
    }
  }

  return {
    ratedCount,
    mastered,
    misconception,
    fragile,
    gap,
    calibrationAccuracyPct,
    advice,
  };
}

export type RemediationCardDraft = {
  id: string;
  front: string;
  back: string;
  misconception: boolean;
};

export function buildCourseRemediationCards(
  lessonTitle: string,
  questions: ReadonlyArray<{ question: string; options: string[] }>,
  results: ReadonlyArray<{
    correct: boolean;
    answer: number;
    explanation: string;
    confidence?: ConfidenceLevel | null;
  }>,
  maxCards = 12,
): RemediationCardDraft[] {
  const candidates: Array<{
    priority: number;
    front: string;
    back: string;
    misconception: boolean;
  }> = [];

  for (let i = 0; i < questions.length && i < results.length; i += 1) {
    const q = questions[i];
    const r = results[i];
    const quad = classifyCalibrationQuadrant(r.correct, r.confidence);
    // Include misconceptions (priority 0), other wrong answers (priority 1), and fragile lucky guesses (priority 2).
    if (r.correct && quad !== "fragile") continue;
    const priority = quad === "misconception" ? 0 : !r.correct ? 1 : 2;
    const rightText = q.options[r.answer] ?? "";
    const tag =
      quad === "misconception"
        ? "[Ngộ nhận] "
        : quad === "fragile"
          ? "[Củng cố] "
          : "";
    const front = sanitizeCardMath(`${tag}${lessonTitle}: ${q.question}`).slice(0, 480);
    const backRaw = r.explanation
      ? `Đáp án đúng: ${rightText}\nGiải thích: ${r.explanation}`
      : `Đáp án đúng: ${rightText}`;
    const back = sanitizeCardMath(backRaw).slice(0, 960);
    if (!front || !back) continue;
    candidates.push({
      priority,
      front,
      back,
      misconception: quad === "misconception",
    });
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.slice(0, maxCards).map((item) => ({
    id: crypto.randomUUID(),
    front: item.front,
    back: item.back,
    misconception: item.misconception,
  }));
}

export type PersonalizationRetakeFocus = {
  last_score?: number | null;
  high_conf_wrong_count?: number;
  weakest_difficulty?: CourseQuizDifficulty | null;
  weak_stems?: string[];
};

export function buildPersonalizedLessonTutorPrompt(
  lessonId: string,
  focus: {
    misconceptionQuestions?: string[];
    fragileQuestions?: string[];
    gapQuestions?: string[];
    score?: number | null;
    timedOut?: boolean;
  },
): string {
  const found = findLesson(lessonId);
  if (!found) {
    return "Hãy giúp mình ôn lại các câu còn nhầm trong bài học này theo cách gợi mở từng bước.";
  }
  const lines = [
    `Mình vừa học và làm bài kiểm tra Bài ${found.number} "${found.lesson.title}" (${subjects[found.subject]}).`,
  ];
  if (typeof focus.score === "number") {
    lines.push(
      focus.timedOut
        ? `Điểm gần nhất: ${focus.score}% (bị hết thời gian 25 phút).`
        : `Điểm gần nhất: ${focus.score}%.`,
    );
  }
  if (focus.misconceptionQuestions && focus.misconceptionQuestions.length > 0) {
    lines.push(
      `Các câu mình từng rất tự tin nhưng làm sai (ngộ nhận): ${focus.misconceptionQuestions
        .slice(0, 3)
        .map((q) => q.replace(/\s+/g, " ").trim().slice(0, 120))
        .join(" | ")}.`,
    );
  }
  if (focus.fragileQuestions && focus.fragileQuestions.length > 0) {
    lines.push(
      `Các câu mình làm đúng nhưng còn chưa chắc: ${focus.fragileQuestions
        .slice(0, 2)
        .map((q) => q.replace(/\s+/g, " ").trim().slice(0, 120))
        .join(" | ")}.`,
    );
  }
  if (focus.gapQuestions && focus.gapQuestions.length > 0) {
    lines.push(
      `Phần kiến thức còn hổng: ${focus.gapQuestions
        .slice(0, 2)
        .map((q) => q.replace(/\s+/g, " ").trim().slice(0, 120))
        .join(" | ")}.`,
    );
  }
  lines.push(
    "Hãy giúp mình kiểm tra lại đúng các chỗ dễ nhầm này bằng câu hỏi gợi mở Socratic từng bước, chưa đưa ngay đáp án cuối.",
  );
  return lines.join("\n").slice(0, 1900);
}

export type PersonalizationAction = {
  id: string;
  kind: "fix_misconception" | "reinforce_fragile" | "review_cards" | "continue_course" | "pacing_tip";
  priority: number;
  title: string;
  reason: string;
  ctaLabel: string;
  subject?: Subject;
  lessonId?: string;
  prompt?: string;
};

export function buildNextBestActions(
  insights: LearningInsights | null | undefined,
  maxItems = 3,
): PersonalizationAction[] {
  if (!insights || !insights.consent?.personalization_enabled) {
    return [];
  }

  const actions: PersonalizationAction[] = [];
  const allMistakes: MistakeEntry[] = [
    ...(insights.course_mistakes ?? []),
    ...(insights.practice_mistakes ?? []),
  ];

  // 1. Highest priority: High-confidence errors (Hypercorrection effect).
  const highConfMistakes = allMistakes.filter((item) => item.confidence === "high");
  if (highConfMistakes.length > 0) {
    const top = highConfMistakes[0];
    actions.push({
      id: "nba-misconception",
      kind: "fix_misconception",
      priority: 100,
      title: `Sửa ngay ${highConfMistakes.length} câu ngộ nhận (${subjects[top.subject] ?? top.subject})`,
      reason:
        "Bạn từng chọn Chắc chắn nhưng kết quả sai. Phản biện lại lỗi tự tin cao ngay bây giờ tạo hiệu ứng ghi nhớ sâu nhất.",
      ctaLabel: "Hỏi trợ giảng sửa lỗi",
      subject: top.subject,
      lessonId: top.lesson_id,
      prompt: mistakeTutorPrompt(top),
    });
  }

  // 2. Fragile understanding (Low-confidence correct / lucky guesses).
  const fragileItems = insights.fragile_items ?? [];
  if (fragileItems.length > 0) {
    const sample = fragileItems[0];
    actions.push({
      id: "nba-fragile",
      kind: "reinforce_fragile",
      priority: 85,
      title: `Củng cố ${fragileItems.length} câu đoán trúng còn mơ hồ`,
      reason:
        "Các câu này bạn làm đúng nhưng đánh dấu Chưa chắc. Ôn lại nhanh sẽ giúp chuyển từ đoán đúng sang thành thạo thật.",
      ctaLabel: "Ôn lại với trợ giảng",
      subject: sample.subject,
      lessonId: sample.lesson_id,
      prompt: `Mình vừa làm đúng câu này ở môn ${subjects[sample.subject] ?? sample.subject} nhưng vẫn chưa chắc chắn lắm:\n${sample.question.slice(0, 500)}\nHãy hỏi mình 1 câu kiểm tra ngắn về bản chất để mình chắc chắn thực sự hiểu.`,
    });
  }

  // 3. Due FSRS cards (especially if weak / high-confidence lapse cards exist).
  const dueCount = insights.card_totals?.due ?? 0;
  if (dueCount > 0) {
    const highConfLapseCards = (insights.weak_cards ?? []).filter(
      (card) => (card.high_confidence_lapses ?? 0) > 0,
    ).length;
    actions.push({
      id: "nba-fsrs-cards",
      kind: "review_cards",
      priority: dueCount >= 5 || highConfLapseCards > 0 ? 80 : 65,
      title: `Ôn ${dueCount} thẻ ghi nhớ FSRS đến hạn hôm nay`,
      reason:
        highConfLapseCards > 0
          ? `Có ${highConfLapseCards} thẻ từng tự tin nhớ nhưng quên — ôn đúng lịch giúp kéo dài độ bền trí nhớ.`
          : "Ôn đúng điểm rơi quên theo thuật toán FSRS giúp tối đa tỷ lệ nhớ với ít thời gian nhất.",
      ctaLabel: "Mở lịch ôn thẻ",
    });
  }

  // 4. Exam pacing insight when timed out on fixed 25-minute course exams.
  const timing = insights.timing_stats;
  if (timing && timing.completed_exams >= 1 && timing.timed_out_exams >= 1) {
    actions.push({
      id: "nba-pacing",
      kind: "pacing_tip",
      priority: 72,
      title: "Luyện phản xạ thời gian cho bài kiểm tra 25 phút",
      reason: `Bạn đã hết giờ ở ${timing.timed_out_exams}/${timing.completed_exams} bài kiểm tra tiến trình. Thử luyện bộ 10–15 câu bấm giờ 15 phút trong chế độ Tự học để tăng tốc nhận diện dạng bài.`,
      ctaLabel: "Vào Tự học bấm giờ",
    });
  }

  // 5. Guided progression next step / weak prerequisite.
  const subjectIds = Object.keys(subjects) as Subject[];
  const progress: LessonProgress[] = insights.progress ?? [];
  let chosenSubject: Subject | null = null;
  let weakChapterSummary: string | null = null;

  for (const subj of subjectIds) {
    const mastery = buildChapterMastery(subj, progress, allMistakes, insights.weak_cards ?? []);
    const weak = mastery.find((ch) => ch.level === "weak");
    if (weak) {
      const missing = findMissingPrerequisites(subj, weak.chapterId, progress);
      chosenSubject = subj;
      weakChapterSummary =
        missing.length > 0
          ? `Chương ${weak.number} (${weak.title}) đang yếu; nên hoàn thành chương nền tảng ${missing.map((m) => `C${m.number}`).join(", ")} trước.`
          : `Chương ${weak.number} (${weak.title}) có điểm TB dưới 70% hoặc nhiều lỗi sai cần củng cố.`;
      break;
    }
  }

  if (chosenSubject && weakChapterSummary) {
    const next = nextLesson(chosenSubject, progress);
    actions.push({
      id: `nba-weak-${chosenSubject}`,
      kind: "continue_course",
      priority: 70,
      title: `Củng cố lộ trình ${subjects[chosenSubject]}`,
      reason: weakChapterSummary,
      ctaLabel: "Mở lộ trình môn học",
      subject: chosenSubject,
      lessonId: next?.id,
    });
  } else {
    const firstActiveSubject =
      subjectIds.find((subj) => nextLesson(subj, progress) !== null) ?? "calculus";
    const next = nextLesson(firstActiveSubject, progress);
    if (next) {
      const found = findLesson(next.id);
      const totalLessons = course[firstActiveSubject].reduce((acc, ch) => acc + ch.lessons.length, 0);
      const passedCount = progress.filter(
        (p) => p.lesson_id.startsWith(`${firstActiveSubject}.`) && Boolean(p.passed_at),
      ).length;
      actions.push({
        id: `nba-next-${next.id}`,
        kind: "continue_course",
        priority: 50,
        title: `Học tiếp ${subjects[firstActiveSubject]} · Bài ${found?.number ?? ""}`,
        reason: `Tiến độ hiện tại ${passedCount}/${totalLessons} bài. Hoàn thành bài "${next.title}" và vượt bài kiểm tra 20 câu (25 phút) để mở khóa bài kế tiếp.`,
        ctaLabel: "Tiếp tục lộ trình",
        subject: firstActiveSubject,
        lessonId: next.id,
      });
    }
  }

  return actions.sort((a, b) => b.priority - a.priority).slice(0, maxItems);
}
