"use client";

import { useCallback, useEffect, useState } from "react";
import {
  chapterProgress, course, COURSE_EXAM_COUNT, courseProgress, courseQuizDifficultyLabels,
  diagnosticExamPrompt, evaluateDiagnosticResult, extractYouTubeVideoId, findLesson,
  findMissingPrerequisites, lessonStates, nextLesson, parseDiagnosticBlocks, PASS_SCORE,
  resolveLessonVideo, sampleLessonVideos, subjectLessons,
  type CourseExamSession, type CourseQuizDifficulty, type CourseVideo,
  type DiagnosticQuestion, type LessonProgress, type LessonSource, type LessonState,
} from "@/core/course";
import { CONFIDENCE_LEVELS, confidenceLabels, type ConfidenceLevel } from "@/core/self-study-ai";
import type { Source } from "@/core/types";
import { subjects, type Subject } from "@/core/validation";
import { ExamNavigator } from "./exam-navigator";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import { StudioVideoPlayer } from "./studio-video-player";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./course-path.module.css";

type Overview = { published: { lesson_id: string; questions: number; has_video?: boolean }[]; progress: LessonProgress[] };
type PublishedLesson = {
  lesson_id: string;
  body: string;
  sources: LessonSource[];
  video?: CourseVideo | null;
};
type ExamQuizResult = {
  session_id: string;
  score: number;
  correct_count: number;
  total: number;
  passed: boolean;
  results: { correct: boolean; answer: number; explanation: string; difficulty: CourseQuizDifficulty; confidence?: ConfidenceLevel | null }[];
};

const stateLabels: Record<LessonState, string> = { passed: "Đã xong", current: "Đang học", open: "Đã mở", locked: "Chưa mở" };
const subjectIds = Object.keys(subjects) as Subject[];

async function call<T>(path: string, method = "GET", body?: unknown, timeoutMs = 15000): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Không tải được lộ trình học. Hãy thử lại.");
  return data as T;
}

export function CoursePath({
  onAsk,
  onQuotaChanged,
}: {
  onAsk: (subject: Subject, lessonId: string) => void;
  onQuotaChanged?: () => void;
}) {
  const [overviews, setOverviews] = useState<Partial<Record<Subject, Overview>>>({});
  const [subject, setSubject] = useState<Subject | null>(null);
  const [lessonId, setLessonId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all(subjectIds.map(id => call<Overview>(`course?subject=${id}`).then(data => [id, data] as const)))
      .then(entries => { if (active) { setOverviews(Object.fromEntries(entries)); setError(""); } })
      .catch(reason => { if (active) setError((reason as Error).message); });
    return () => { active = false; };
  }, [reload]);

  const refreshSubject = useCallback(async (id: Subject) => {
    const data = await call<Overview>(`course?subject=${id}`);
    setOverviews(current => ({ ...current, [id]: data }));
  }, []);

  const loaded = subjectIds.every(id => overviews[id]);
  if (error && !loaded) {
    return <div className={styles.state} role="alert">
      <p>{error}</p>
      <button type="button" onClick={() => { setError(""); setReload(value => value + 1); }}>Thử lại</button>
    </div>;
  }
  if (!loaded) return <div className={styles.state} role="status"><p>Đang tải lộ trình học…</p></div>;

  if (subject && lessonId) {
    return <LessonView key={lessonId} subject={subject} lessonId={lessonId} overview={overviews[subject]!}
      onBack={() => setLessonId(null)} onOpen={setLessonId} onAsk={() => onAsk(subject, lessonId)}
      onProgress={() => refreshSubject(subject)} onQuotaChanged={onQuotaChanged} />;
  }
  if (subject) {
    return <SubjectPath subject={subject} overview={overviews[subject]!} onBack={() => setSubject(null)} onOpen={setLessonId}
      onProgress={() => refreshSubject(subject)} onQuotaChanged={onQuotaChanged} />;
  }
  return <section className={styles.subjects} aria-labelledby="course-subjects-heading">
    <header className={styles.intro}>
      <h2 id="course-subjects-heading">Lộ trình môn học</h2>
      <p>Chọn một môn và học từng bài. Hoàn thành bài kiểm tra 20 câu và đạt ít nhất {PASS_SCORE}% để mở bài tiếp theo.</p>
    </header>
    <div className={styles.subjectGrid}>
      {subjectIds.map(id => {
        const overview = overviews[id]!;
        const { done, total } = courseProgress(id, overview.progress);
        const next = nextLesson(id, overview.progress);
        const position = next ? findLesson(next.id) : null;
        return <article key={id} className={styles.subjectCard}>
          <div className={styles.subjectTitle}>
            <h3>{subjects[id]}</h3>
            <span className={styles.meta}>{next ? `Bài ${position?.number} · ${next.title}` : "Đã hoàn thành môn học"}</span>
          </div>
          <div className={styles.subjectProgress}>
            <span className={styles.meta}>{done}/{total} bài</span>
            <progress value={done} max={total} aria-label={`${subjects[id]} · Đã xong ${done}/${total} bài`} />
          </div>
          <div className={styles.subjectActions}>
            <button type="button" onClick={() => setSubject(id)}
              aria-label={`Xem ${course[id].length} chương môn ${subjects[id]}`}>Xem {course[id].length} chương</button>
            {next && <button type="button" className={styles.primary} onClick={() => { setSubject(id); setLessonId(next.id); }}>
              {done ? "Học tiếp" : "Bắt đầu"}<span className="sr-only"> {subjects[id]}</span>
            </button>}
          </div>
        </article>;
      })}
    </div>
  </section>;
}

function SubjectPath({ subject, overview, onBack, onOpen, onProgress, onQuotaChanged }: {
  subject: Subject; overview: Overview; onBack: () => void; onOpen: (id: string) => void;
  onProgress: () => Promise<void>; onQuotaChanged?: () => void;
}) {
  const states = lessonStates(subject, overview.progress);
  const publishedMap = new Map(overview.published.map(item => [item.lesson_id, item]));
  const next = nextLesson(subject, overview.progress);
  const { done, total } = courseProgress(subject, overview.progress);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagJobId, setDiagJobId] = useState<string | null>(null);
  const [diagItems, setDiagItems] = useState<DiagnosticQuestion[]>([]);
  const [diagAnswers, setDiagAnswers] = useState<(number | null)[]>([]);
  const [diagSubmitting, setDiagSubmitting] = useState(false);
  const [diagError, setDiagError] = useState("");
  const [diagResult, setDiagResult] = useState<{
    score: number; correctCount: number; total: number; passedChapterIds: string[]; weakChapterIds: string[];
  } | null>(null);

  async function startDiagnostic() {
    if (diagLoading) return;
    setDiagOpen(true);
    setDiagLoading(true);
    setDiagError("");
    setDiagItems([]);
    setDiagAnswers([]);
    setDiagResult(null);
    setDiagJobId(null);
    try {
      const answer = await generateWithTutor({
        question: diagnosticExamPrompt(subject),
        subject,
        structured: true,
        onJob: id => setDiagJobId(id),
      });
      const parsed = parseDiagnosticBlocks(subject, answer.content);
      if (parsed.length < 4) {
        throw new Error("Chưa tạo đủ câu chẩn đoán đúng định dạng. Vui lòng thử lại.");
      }
      setDiagItems(parsed);
      setDiagAnswers(parsed.map(() => null));
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled)) {
        setDiagError(reason instanceof Error ? reason.message : "Không thể tạo đề chẩn đoán.");
      }
    } finally {
      onQuotaChanged?.();
      setDiagLoading(false);
      setDiagJobId(null);
    }
  }

  async function submitDiagnostic() {
    if (diagSubmitting || diagItems.length === 0) return;
    setDiagSubmitting(true);
    setDiagError("");
    try {
      const evaluated = evaluateDiagnosticResult(subject, diagItems, diagAnswers);
      await call("course/diagnostic/complete", "POST", {
        subject,
        passedLessons: evaluated.passedLessonIds,
        score: evaluated.score,
      });
      setDiagResult(evaluated);
      await onProgress();
    } catch (reason) {
      setDiagError(reason instanceof Error ? reason.message : "Không lưu được kết quả chẩn đoán.");
    } finally {
      setDiagSubmitting(false);
    }
  }

  return <section className={styles.path} aria-labelledby="course-path-heading">
    <button type="button" className={styles.back} onClick={onBack}>Đổi môn học</button>
    <header className={styles.pathHeader}>
      <div>
        <h2 id="course-path-heading">{subjects[subject]}</h2>
        <p className={styles.meta}>Đã xong {done}/{total} bài</p>
        <progress value={done} max={total} aria-label={`Tiến độ môn ${subjects[subject]}`} />
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={diagLoading} onClick={() => void startDiagnostic()}>
          Kiểm tra chẩn đoán đầu vào (8 câu)
        </button>
        {next && <button type="button" className={styles.primary} onClick={() => onOpen(next.id)}>
          {done ? "Học tiếp" : "Bắt đầu học"}
        </button>}
      </div>
    </header>
    <ol className={styles.chapters}>
      {course[subject].map(chapter => {
        const counted = chapterProgress(chapter, overview.progress);
        const hasCurrent = chapter.lessons.some(lesson => states.get(lesson.id) === "current");
        const locked = chapter.lessons.every(lesson => states.get(lesson.id) === "locked");
        const missingPrereqs = locked ? findMissingPrerequisites(subject, chapter.id, overview.progress) : [];
        return <li key={chapter.id} className={styles.chapter} data-locked={locked || undefined}>
          <details name="course-chapter" open={hasCurrent}>
            <summary>
              <span className={styles.chapterNumber}>Chương {chapter.number}</span>
              <strong>{chapter.title}</strong>
              <span className={styles.meta}>
                {counted.done === counted.total ? "Hoàn thành" : `${counted.done}/${counted.total} bài`}
                {missingPrereqs.length > 0 ? ` · Cần: ${missingPrereqs.map(ch => `C${ch.number}`).join(", ")}` : ""}
              </span>
            </summary>
            <p className={styles.meta}>{chapter.summary}</p>
            <ul className={styles.lessons}>
              {chapter.lessons.map((lesson, index) => {
                const state = states.get(lesson.id)!;
                const pubInfo = publishedMap.get(lesson.id);
                const hasVideo = Boolean(pubInfo?.has_video || sampleLessonVideos[lesson.id]);
                return <li key={lesson.id}>
                  <button type="button" disabled={state === "locked"} onClick={() => onOpen(lesson.id)} data-state={state}>
                    <span className={styles.lessonNumber}>{chapter.number}.{index + 1}</span>
                    <span className={styles.lessonTitle}>{lesson.title}</span>
                    {hasVideo && <span className={styles.videoChip}>Có video</span>}
                    {state !== "locked" && !pubInfo && <span className={styles.meta}>Học cùng trợ giảng</span>}
                    <span className={styles.badge} data-state={state}>{stateLabels[state]}</span>
                  </button>
                </li>;
              })}
            </ul>
          </details>
        </li>;
      })}
    </ol>

    <StudyModal
      open={diagOpen}
      onClose={() => {
        if (diagJobId) void stopGeneration(diagJobId);
        setDiagOpen(false);
      }}
      title={`Chẩn đoán đầu vào · ${subjects[subject]}`}
      subtitle="8 câu đại diện 8 chương (không trừ hạn mức chat). Chương đạt yêu cầu cùng kiến thức tiên quyết sẽ được mở khóa sẵn."
      size="xl"
      busy={diagLoading || diagSubmitting}
      footer={
        diagResult ? (
          <button type="button" className={styles.primary} onClick={() => setDiagOpen(false)}>Đóng</button>
        ) : diagItems.length > 0 ? (
          <>
            <button type="button" disabled={diagSubmitting} onClick={() => setDiagOpen(false)}>Hủy</button>
            <button
              type="button"
              className={styles.primary}
              disabled={diagSubmitting || diagAnswers.some(answer => answer === null)}
              onClick={() => void submitDiagnostic()}
            >
              {diagSubmitting ? "Đang lưu…" : "Nộp bài chẩn đoán"}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => {
            if (diagJobId) void stopGeneration(diagJobId);
            setDiagOpen(false);
          }}>Đóng</button>
        )
      }
    >
      <div className={styles.modalQuizForm}>
        {diagLoading && <p className={styles.meta} role="status">Đang tạo bộ 8 câu chẩn đoán đầu vào…</p>}
        {diagError && <p className={styles.error} role="alert">{diagError}</p>}
        {diagResult && (
          <div className={styles.score} data-passed={diagResult.passedChapterIds.length > 0} role="status">
            <strong>Kết quả chẩn đoán: {diagResult.correctCount}/{diagResult.total} ({diagResult.score}%)</strong>
            <p className={styles.meta}>
              {diagResult.passedChapterIds.length > 0
                ? `Đã mở khóa sẵn ${diagResult.passedChapterIds.length} chương: ${diagResult.passedChapterIds.map(id => `C${id.split(".c")[1]}`).join(", ")}.`
                : "Chưa mở khóa sẵn chương nào. Hãy bắt đầu từ Chương 1 để nắm chắc nền tảng."}
            </p>
          </div>
        )}
        {diagItems.map((item, idx) => (
          <fieldset key={item.chapterId} disabled={Boolean(diagResult) || diagSubmitting}>
            <legend>
              <span>Chương {item.chapterNumber}.</span> <Markdown content={item.question} chatMath />
            </legend>
            {item.options.map((opt, optIdx) => {
              const chosen = diagAnswers[idx] === optIdx;
              const isAnswer = Boolean(diagResult && optIdx === item.correct);
              const isWrong = Boolean(diagResult && chosen && optIdx !== item.correct);
              return (
                <label
                  key={optIdx}
                  className={styles.option}
                  data-answer={isAnswer ? "true" : undefined}
                  data-wrong-choice={isWrong ? "true" : undefined}
                >
                  <input
                    type="radio"
                    name={`diag-${idx}`}
                    checked={chosen}
                    onChange={() => setDiagAnswers(curr => curr.map((val, i) => (i === idx ? optIdx : val)))}
                  />
                  <span>{String.fromCharCode(65 + optIdx)}.</span> <Markdown content={opt} chatMath />
                </label>
              );
            })}
            {diagResult && item.explanation && (
              <div className={styles.feedback}>
                <Markdown content={item.explanation} chatMath />
              </div>
            )}
          </fieldset>
        ))}
      </div>
    </StudyModal>
  </section>;
}

function LessonView({ subject, lessonId, overview, onBack, onOpen, onAsk, onProgress, onQuotaChanged }: {
  subject: Subject; lessonId: string; overview: Overview;
  onBack: () => void; onOpen: (id: string) => void; onAsk: () => void; onProgress: () => Promise<void>;
  onQuotaChanged?: () => void;
}) {
  const found = findLesson(lessonId)!;
  const isPublished = overview.published.some(item => item.lesson_id === lessonId);
  const [lesson, setLesson] = useState<PublishedLesson | null>(null);
  const [loading, setLoading] = useState(isPublished);
  const [lessonAttempt, setLessonAttempt] = useState(0);
  const [error, setError] = useState("");
  const [session, setSession] = useState<CourseExamSession | null>(null);
  const [loadingQuiz, setLoadingQuiz] = useState(true);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [quizError, setQuizError] = useState("");
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [confidences, setConfidences] = useState<(ConfidenceLevel | null)[]>([]);
  const [flagged, setFlagged] = useState<number[]>([]);
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [result, setResult] = useState<ExamQuizResult | null>(null);
  const [examModalOpen, setExamModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    if (!isPublished) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    call<PublishedLesson>(`course/lessons/${lessonId}`)
      .then(data => { if (active) setLesson(data); })
      .catch(reason => { if (active) setError((reason as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isPublished, lessonId, lessonAttempt]);

  useEffect(() => {
    let active = true;
    setLoadingQuiz(true);
    setQuizError("");
    call<CourseExamSession | null>(`course/lessons/${lessonId}/quiz`)
      .then(data => {
        if (!active) return;
        if (data && Array.isArray(data.questions) && data.questions.length === COURSE_EXAM_COUNT) {
          setSession(data);
          setAnswers(data.questions.map(() => null));
          setConfidences(data.questions.map(() => null));
        } else {
          setSession(null);
          setAnswers([]);
          setConfidences([]);
        }
      })
      .catch(() => {
        if (active) setSession(null);
      })
      .finally(() => { if (active) setLoadingQuiz(false); });
    return () => { active = false; };
  }, [lessonId]);

  const ordered = subjectLessons(subject);
  const position = ordered.findIndex(item => item.id === lessonId);
  const previous = ordered[position - 1];
  const following = ordered[position + 1];
  const states = lessonStates(subject, overview.progress);
  const progress = overview.progress.find(item => item.lesson_id === lessonId);
  const passed = Boolean(progress?.passed_at) || finished;
  const canContinue = following && (passed || (states.get(following.id) ?? "locked") !== "locked");
  const resolvedVideo = resolveLessonVideo(lessonId, lesson?.video);
  const sources: Source[] = (lesson?.sources ?? []).map(source => ({
    id: source.label, label: source.label, document_id: source.document_id, document_name: source.document_name,
    page: source.page, section: null, paragraph: null, chunk_id: source.chunk_id,
  }));

  useEffect(() => {
    if (!examModalOpen || result || timerMinutes <= 0 || remainingSeconds === null || remainingSeconds <= 0) return;
    const tick = window.setInterval(() => {
      setRemainingSeconds(current => (current === null ? null : Math.max(0, current - 1)));
    }, 1000);
    return () => window.clearInterval(tick);
  }, [examModalOpen, result, timerMinutes, remainingSeconds]);

  const changeTimerMinutes = (minutes: number) => {
    setTimerMinutes(minutes);
    setRemainingSeconds(minutes > 0 ? minutes * 60 : null);
  };

  const toggleFlag = (index: number) => {
    setFlagged(current => current.includes(index) ? current.filter(i => i !== index) : [...current, index]);
  };

  const jumpToQuestion = (index: number) => {
    document.getElementById(`course-q-${index}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  async function generateExam() {
    if (generatingQuiz || busy) return;
    setGeneratingQuiz(true);
    setQuizError("");
    setResult(null);
    setFlagged([]);
    setRemainingSeconds(timerMinutes > 0 ? timerMinutes * 60 : null);
    try {
      const created = await call<CourseExamSession>(`course/lessons/${lessonId}/quiz`, "POST", {}, 90000);
      setSession(created);
      setAnswers(created.questions.map(() => null));
      setConfidences(created.questions.map(() => null));
      setExamModalOpen(true);
    } catch (reason) {
      setQuizError((reason as Error).message);
    } finally {
      onQuotaChanged?.();
      setGeneratingQuiz(false);
    }
  }

  async function submitExam() {
    if (!session || busy || answers.some(answer => answer === null)) return;
    setBusy(true);
    setQuizError("");
    try {
      const hasConfidence = confidences.some(level => level !== null);
      const graded = await call<ExamQuizResult>(`course/lessons/${lessonId}/quiz/submit`, "POST", {
        sessionId: session.session_id,
        answers,
        ...(hasConfidence ? { confidences } : {}),
      });
      setResult(graded);
      if (graded.passed) setFinished(true);
      await onProgress();
    } catch (reason) {
      setQuizError((reason as Error).message);
    } finally { setBusy(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    await submitExam();
  }

  const diffCounts = (session?.questions ?? []).reduce(
    (acc, item) => {
      acc[item.difficulty] += 1;
      return acc;
    },
    { easy: 0, medium: 0, hard: 0 },
  );
  const diffCorrect = (session?.questions ?? []).reduce(
    (acc, item, index) => {
      if (result?.results[index]?.correct) acc[item.difficulty] += 1;
      return acc;
    },
    { easy: 0, medium: 0, hard: 0 },
  );
  const passCount = Math.ceil((COURSE_EXAM_COUNT * PASS_SCORE) / 100);
  const answeredCount = answers.filter(answer => answer !== null).length;
  const ytId = resolvedVideo?.video.provider === "youtube" ? extractYouTubeVideoId(resolvedVideo.video.url) : null;

  return <article className={styles.lesson} aria-labelledby="lesson-heading">
    <button type="button" className={styles.back} onClick={onBack}>Lộ trình {subjects[subject]}</button>
    <header className={styles.lessonHeader}>
      <span className={styles.chapterNumber}>Chương {found.chapter.number} · {found.chapter.title}</span>
      <h2 id="lesson-heading">Bài {found.number}. {found.lesson.title}</h2>
      {passed && <span className={styles.badge} data-state="passed">Đã xong{progress?.best_score ? ` · ${progress.best_score}%` : ""}</span>}
    </header>
    <section className={styles.objectives} aria-label="Mục tiêu bài học">
      <strong>Sau bài này bạn có thể</strong>
      <ul>{found.lesson.objectives.map(objective => <li key={objective}>{objective}</li>)}</ul>
    </section>

    {resolvedVideo && (
      <section className={styles.videoCard} aria-label="Video bài học">
        <div className={styles.videoHeader}>
          <strong>{resolvedVideo.video.title || "Video bài giảng"}</strong>
          <span className={styles.badge} data-state={resolvedVideo.isSample ? "current" : "passed"}>
            {resolvedVideo.isSample ? "Video mẫu minh họa" : "Video bài giảng"}
          </span>
        </div>
        {resolvedVideo.video.provider === "youtube" && ytId && (
          <div className={styles.videoFrameWrap}>
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${ytId}`}
              title={resolvedVideo.video.title || "Video bài học"}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
        )}
        {resolvedVideo.video.provider === "r2" && (
          <StudioVideoPlayer
            src={`/api/course/lessons/${lessonId}/video`}
            title={resolvedVideo.video.title || "Video bài giảng"}
          />
        )}
      </section>
    )}

    {loading && <p className={styles.meta} role="status">Đang tải bài giảng…</p>}
    {lesson && <section className={styles.body} aria-label="Bài giảng">
      <Markdown content={lesson.body} chatMath sources={sources}
        onOpenSource={source => {
          const target = source.chunk_id ? `?chunk=${source.chunk_id}` : source.page ? `?page=${source.page}` : "";
          window.open(`/study/documents/${source.document_id}${target}`, "_blank", "noopener");
        }} />
    </section>}
    {!loading && !lesson && !isPublished && <section className={styles.notice}>
      <strong>Bài giảng chính thức đang được biên soạn</strong>
      <p>Bạn có thể nhờ trợ giảng giảng bài này dựa trên giáo trình trong kho chung, rồi làm bài kiểm tra 20 câu bên dưới để qua bài.</p>
    </section>}

    <div className={styles.actions}>
      <button type="button" onClick={onAsk}>{lesson ? "Hỏi trợ giảng về bài này" : "Nhờ trợ giảng giảng bài này"}</button>
    </div>

    {error && <div className={styles.actions} role="alert">
      <p className={styles.error}>{error}</p>
      {isPublished && !lesson && <button type="button" onClick={() => setLessonAttempt(value => value + 1)}>Thử lại</button>}
    </div>}

    <section className={styles.quiz} aria-labelledby="quiz-heading">
      <div className={styles.quizHeadingRow}>
        <div>
          <h3 id="quiz-heading">Kiểm tra qua bài ({COURSE_EXAM_COUNT} câu)</h3>
          <p className={styles.meta}>
            {session
              ? `${diffCounts.easy} Dễ · ${diffCounts.medium} Trung bình · ${diffCounts.hard} Khó · Đạt từ ${PASS_SCORE}% (${passCount}/${COURSE_EXAM_COUNT} câu) để qua bài.`
              : `Đề gồm ${COURSE_EXAM_COUNT} câu ngẫu nhiên (11–12 Dễ, 6–7 Trung bình, 1–2 Khó). Đạt từ ${PASS_SCORE}% (${passCount}/${COURSE_EXAM_COUNT} câu) để mở bài tiếp theo.`}
          </p>
        </div>
        {progress?.best_score ? (
          <span className={styles.badge} data-state={passed ? "passed" : "current"}>
            Điểm cao nhất: {progress.best_score}%
          </span>
        ) : null}
      </div>

      {loadingQuiz && <p className={styles.meta} role="status">Đang kiểm tra bộ câu hỏi đang làm…</p>}

      {!loadingQuiz && !session && (
        <p className={styles.meta}>
          Trạng thái: Chưa tạo đề. Khi tạo, bài kiểm tra sẽ mở trong cửa sổ làm bài tập trung.
        </p>
      )}

      {!loadingQuiz && session && !result && (
        <p className={styles.meta}>
          Trạng thái: Đang làm ({answeredCount}/{COURSE_EXAM_COUNT} câu đã chọn).
        </p>
      )}

      {result && (
        <p className={styles.score} data-passed={result.passed} role="status">
          {result.passed
            ? `Đã nộp: ${result.score}% (${result.correct_count}/${result.total} câu) · Đạt yêu cầu qua bài.`
            : `Đã nộp: ${result.score}% (${result.correct_count}/${result.total} câu) · Cần ${PASS_SCORE}% để qua bài.`}
        </p>
      )}

      {generatingQuiz && (
        <p className={styles.meta} role="status">Đang tạo bộ {COURSE_EXAM_COUNT} câu hỏi mới…</p>
      )}

      {quizError && !examModalOpen && <p className={styles.error} role="alert">{quizError}</p>}

      {!loadingQuiz && (
        <div className={styles.actions}>
          {!session && (
            <button type="button" className={styles.primary} disabled={generatingQuiz} onClick={() => void generateExam()}>
              {generatingQuiz ? "Đang tạo 20 câu hỏi…" : `Tạo đề kiểm tra (${COURSE_EXAM_COUNT} câu)`}
            </button>
          )}
          {session && !result && (
            <button type="button" className={styles.primary} disabled={generatingQuiz} onClick={() => setExamModalOpen(true)}>
              Mở cửa sổ làm bài ({answeredCount}/{COURSE_EXAM_COUNT})
            </button>
          )}
          {session && result && (
            <button type="button" className={styles.primary} disabled={generatingQuiz} onClick={() => setExamModalOpen(true)}>
              Xem lại kết quả &amp; đáp án
            </button>
          )}
          {session && (
            <button type="button" disabled={busy || generatingQuiz} onClick={() => void generateExam()}>
              {generatingQuiz ? "Đang tạo đề mới…" : `Tạo bộ câu hỏi mới (${COURSE_EXAM_COUNT} câu)`}
            </button>
          )}
        </div>
      )}

      <StudyModal
        open={Boolean(examModalOpen && session)}
        onClose={() => setExamModalOpen(false)}
        title={`Kiểm tra bài ${found.number}: ${found.lesson.title}`}
        subtitle={
          session
            ? result
              ? `Kết quả: ${result.score}% (${result.correct_count}/${result.total} câu) · ${diffCounts.easy} Dễ · ${diffCounts.medium} Trung bình · ${diffCounts.hard} Khó`
              : `Đã chọn ${answeredCount}/${COURSE_EXAM_COUNT} câu · ${diffCounts.easy} Dễ · ${diffCounts.medium} Trung bình · ${diffCounts.hard} Khó · Cần ${PASS_SCORE}% để qua bài`
            : undefined
        }
        size="xl"
        busy={busy || generatingQuiz}
        closeLabel={result ? "Đóng" : "Tạm đóng"}
        footer={session && (
          <>
            {!result ? (
              <>
                <button type="button" disabled={busy} onClick={() => setExamModalOpen(false)}>Tạm đóng</button>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={busy || answers.some(answer => answer === null)}
                  onClick={() => void submitExam()}
                >
                  {busy ? "Đang chấm…" : "Nộp bài"}
                </button>
              </>
            ) : (
              <>
                <button type="button" disabled={generatingQuiz} onClick={() => void generateExam()}>
                  Tạo bộ câu hỏi mới ({COURSE_EXAM_COUNT} câu)
                </button>
                <button type="button" className={styles.primary} onClick={() => setExamModalOpen(false)}>
                  Đóng
                </button>
              </>
            )}
          </>
        )}
      >
        {session && (
          <form className={styles.modalQuizForm} onSubmit={submit}>
            {quizError && <p className={styles.error} role="alert">{quizError}</p>}
            <ExamNavigator
              total={session.questions.length}
              answers={answers}
              flagged={flagged}
              results={result ? result.results.map(item => item.correct) : null}
              timerMinutes={timerMinutes}
              remainingSeconds={remainingSeconds}
              onChangeTimerMinutes={changeTimerMinutes}
              onJump={jumpToQuestion}
              readOnly={Boolean(result)}
            />
            {result && (
              <p className={styles.score} data-passed={result.passed} role="status">
                {result.passed
                  ? `Bạn đạt ${result.score}% (${result.correct_count}/${result.total} câu). Dễ: ${diffCorrect.easy}/${diffCounts.easy} · Trung bình: ${diffCorrect.medium}/${diffCounts.medium} · Khó: ${diffCorrect.hard}/${diffCounts.hard}. Đã mở bài tiếp theo.`
                  : `Bạn đạt ${result.score}% (${result.correct_count}/${result.total} câu). Dễ: ${diffCorrect.easy}/${diffCounts.easy} · Trung bình: ${diffCorrect.medium}/${diffCounts.medium} · Khó: ${diffCorrect.hard}/${diffCounts.hard}. Cần ${PASS_SCORE}% để qua bài, hãy tạo bộ câu hỏi mới và thử lại.`}
              </p>
            )}
            {session.questions.map((item, index) => {
              const graded = result?.results[index];
              const chosenIndex = answers[index];
              return <fieldset id={`course-q-${index}`} key={index} disabled={busy || Boolean(result)} data-result={graded ? (graded.correct ? "correct" : "wrong") : undefined}>
                <legend>
                  <span>Câu {index + 1}.</span>
                  <span className={styles.difficultyBadge} data-difficulty={item.difficulty}>
                    {courseQuizDifficultyLabels[item.difficulty]}
                  </span>
                  <Markdown content={item.question} chatMath />
                </legend>
                {!result && (
                  <button
                    type="button"
                    aria-pressed={flagged.includes(index)}
                    onClick={() => toggleFlag(index)}
                    style={{ justifySelf: "start", padding: "3px 10px", fontSize: "12px" }}
                  >
                    {flagged.includes(index) ? "Bỏ đánh dấu xem lại" : "Đánh dấu xem lại"}
                  </button>
                )}
                {item.options.map((option, optionIndex) => {
                  const isAnswer = Boolean(graded && optionIndex === graded.answer);
                  const isWrongChoice = Boolean(graded && !graded.correct && chosenIndex === optionIndex);
                  const isChosen = Boolean(graded && chosenIndex === optionIndex);
                  return <label key={optionIndex} className={styles.option}
                    data-answer={isAnswer ? "true" : undefined}
                    data-wrong-choice={isWrongChoice ? "true" : undefined}>
                    <input type="radio" name={`q${index}`} checked={chosenIndex === optionIndex}
                      onChange={() => setAnswers(current => current.map((value, i) => i === index ? optionIndex : value))} />
                    <span>{String.fromCharCode(65 + optionIndex)}.</span> <Markdown content={option} chatMath />
                    {isAnswer && <span className={styles.optionTag} data-tone="correct">Đáp án đúng</span>}
                    {isChosen && !isAnswer && <span className={styles.optionTag} data-tone="wrong">Bạn chọn</span>}
                  </label>;
                })}
                {!result && chosenIndex !== null && (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }} role="group" aria-label={`Mức tự tin câu ${index + 1}`}>
                    <span className={styles.meta}>Tự tin:</span>
                    {CONFIDENCE_LEVELS.map(level => (
                      <button
                        key={level}
                        type="button"
                        aria-pressed={confidences[index] === level}
                        onClick={() => setConfidences(current =>
                          current.map((value, i) => (i === index ? (value === level ? null : level) : value)),
                        )}
                        style={{
                          padding: "3px 9px",
                          fontSize: 12,
                          borderRadius: 999,
                          border: "1px solid var(--line-strong)",
                          background: confidences[index] === level ? "var(--primary-soft)" : "var(--surface)",
                          color: confidences[index] === level ? "var(--primary-ink)" : "var(--muted)",
                          fontWeight: confidences[index] === level ? 700 : 500,
                        }}
                      >
                        {confidenceLabels[level]}
                      </button>
                    ))}
                  </div>
                )}
                {graded && (
                  <div className={styles.answerBox} data-correct={graded.correct}>
                    <p className={styles.answerStatus}>
                      {graded.correct
                        ? `Đúng · Đáp án đúng: ${String.fromCharCode(65 + graded.answer)}.`
                        : `Chưa đúng · Bạn chọn ${chosenIndex !== null ? String.fromCharCode(65 + chosenIndex) : "—"} · Đáp án đúng: ${String.fromCharCode(65 + graded.answer)}.`}
                      {graded.confidence ? ` · Tự tin: ${confidenceLabels[graded.confidence]}` : ""}
                      {!graded.correct && graded.confidence === "high" ? " · Lỗi tự tin cao" : ""}
                    </p>
                    {typeof item.options[graded.answer] === "string" && (
                      <div className={styles.answerOptionText}>
                        <strong>{String.fromCharCode(65 + graded.answer)}.</strong>{" "}
                        <Markdown content={item.options[graded.answer]} chatMath />
                      </div>
                    )}
                    {graded.explanation && (
                      <div className={styles.feedback}>
                        <Markdown content={graded.explanation} chatMath />
                      </div>
                    )}
                  </div>
                )}
              </fieldset>;
            })}
          </form>
        )}
      </StudyModal>
    </section>

    <nav className={styles.pager} aria-label="Chuyển bài">
      {previous ? <button type="button" onClick={() => onOpen(previous.id)}>Bài trước</button> : <span />}
      {following && <button type="button" className={passed ? styles.primary : undefined} disabled={!canContinue}
        onClick={() => onOpen(following.id)}>Bài tiếp theo</button>}
      {!following && passed && <button type="button" className={styles.primary} onClick={onBack}>Hoàn thành môn học</button>}
    </nav>
  </article>;
}
