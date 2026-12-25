"use client";

import { useEffect, useRef, useState } from "react";
import type { QuizItem } from "@/core/course";
import {
  BINARY_CONFIDENCE_LEVELS,
  cardsFromMistakes,
  confidenceLabels,
  parseQuiz,
  practiceScore,
  quizPrompt,
  STUDY_DIFFICULTIES,
  studyDifficultyLabels,
  type ConfidenceLevel,
  type PracticeAttempt,
  type PracticeItem,
  type StudyDifficulty,
} from "@/core/self-study-ai";
import { subjects, type Subject } from "@/core/validation";
import { ExamNavigator } from "./exam-navigator";
import { InterleavedPracticeModal } from "./interleaved-practice-modal";
import { useLearningConsent } from "./learning-consent-provider";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./self-study-ai.module.css";

const letter = (index: number) => String.fromCharCode(65 + index);
const time = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh" });

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Không thể hoàn thành yêu cầu. Hãy thử lại.");
  return data as T;
}

/** Rendered inside the plan shell with focused modals for quiz config, taking, and review. */
export function PlanPractice({ planId, saved, subject, documentIds, defaultScope, onCardsAdded, onQuotaChanged }: {
  planId: string;
  saved: boolean;
  subject: Subject;
  documentIds: string[];
  defaultScope: string;
  onCardsAdded: () => void;
  onQuotaChanged?: () => void;
}) {
  const {
    personalizationFeatureEnabled,
    personalizationActive,
    openConsentModal,
  } = useLearningConsent();
  const [scope, setScope] = useState(defaultScope);
  const [count, setCount] = useState(5);
  const [difficulty, setDifficulty] = useState<StudyDifficulty>("medium");
  const [configOpen, setConfigOpen] = useState(false);
  const [interleavedOpen, setInterleavedOpen] = useState(false);
  const [quizOpen, setQuizOpen] = useState(false);
  const [reviewAttempt, setReviewAttempt] = useState<PracticeAttempt | null>(null);
  const [running, setRunning] = useState<{
    startedAt: number; jobId: string | null; drafted: number; retrying: boolean;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [quiz, setQuiz] = useState<{ scope: string; items: QuizItem[] } | null>(null);
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [confidences, setConfidences] = useState<(ConfidenceLevel | null)[]>([]);
  const [flagged, setFlagged] = useState<number[]>([]);
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [result, setResult] = useState<PracticeAttempt | null>(null);
  const [history, setHistory] = useState<PracticeAttempt[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cardsAddedIds, setCardsAddedIds] = useState<Record<string, boolean>>({});
  const cancelled = useRef(false);

  useEffect(() => () => { cancelled.current = true; }, []);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (!saved) return;
    let active = true;
    call<PracticeAttempt[]>(`practice?plan=${planId}`)
      .then(data => { if (active) setHistory(data); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [planId, saved]);

  useEffect(() => {
    if (!quizOpen || !quiz || timerMinutes <= 0 || remainingSeconds === null || remainingSeconds <= 0) return;
    const tick = window.setInterval(() => {
      setRemainingSeconds(current => (current === null ? null : Math.max(0, current - 1)));
    }, 1000);
    return () => window.clearInterval(tick);
  }, [quizOpen, quiz, timerMinutes, remainingSeconds]);

  const changeTimerMinutes = (minutes: number) => {
    setTimerMinutes(minutes);
    setRemainingSeconds(minutes > 0 ? minutes * 60 : null);
  };

  const toggleFlag = (index: number) => {
    setFlagged(current => current.includes(index) ? current.filter(i => i !== index) : [...current, index]);
  };

  const jumpToQuestion = (prefix: string, index: number) => {
    document.getElementById(`${prefix}-${index}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  async function generate() {
    if (running || !scope.trim()) return;
    const startedAt = Date.now();
    cancelled.current = false;
    setMessage(null);
    setNow(startedAt);
    setRunning({ startedAt, jobId: null, drafted: 0, retrying: false });
    try {
      const answer = await generateWithTutor({
        question: quizPrompt(scope, subject, count, documentIds.length > 0, difficulty),
        // The chat rejects documents from another subject, so the subject only scopes the shared library.
        documentIds,
        subject: documentIds.length ? undefined : subject,
        structured: true,
        onJob: jobId => setRunning(current => current && { ...current, jobId }),
        onPartial: content => setRunning(current => current && { ...current, drafted: parseQuiz(content, count).length }),
        onStatus: status => setRunning(current => current && { ...current, retrying: status === "interrupted" }),
        isCancelled: () => cancelled.current,
      });
      const items = parseQuiz(answer.content, count);
      if (!items.length) throw new Error("Chưa tạo được câu hỏi đúng định dạng. Hãy thử lại hoặc thu hẹp phạm vi.");
      setQuiz({ scope: scope.trim(), items });
      setAnswers(items.map(() => null));
      setConfidences(items.map(() => null));
      setFlagged([]);
      setRemainingSeconds(timerMinutes > 0 ? timerMinutes * 60 : null);
      setResult(null);
      setConfigOpen(false);
      setReviewAttempt(null);
      setQuizOpen(true);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !cancelled.current) {
        setMessage({ error: true, text: (reason as Error).message });
      }
    } finally {
      onQuotaChanged?.();
      setRunning(null);
    }
  }

  async function stop() {
    const jobId = running?.jobId ?? null;
    cancelled.current = true;
    setRunning(null);
    setMessage({ error: false, text: "Đã dừng tạo đề." });
    await stopGeneration(jobId);
  }

  function dropQuestion(index: number) {
    if (!quiz) return;
    const items = quiz.items.filter((_, i) => i !== index);
    if (!items.length) {
      setQuiz(null);
      setAnswers([]);
      setConfidences([]);
      setQuizOpen(false);
      return;
    }
    setQuiz({ ...quiz, items });
    setAnswers(current => current.filter((_, i) => i !== index));
    setConfidences(current => current.filter((_, i) => i !== index));
    setFlagged(current => current.filter(i => i !== index).map(i => (i > index ? i - 1 : i)));
  }

  async function submit() {
    if (!quiz || busy) return;
    const unanswered = answers.filter(answer => answer === null).length;
    if (unanswered && !window.confirm(`Còn ${unanswered} câu chưa trả lời. Vẫn nộp bài?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const items: PracticeItem[] = quiz.items.map((item, index) => ({
        ...item,
        answer: answers[index],
        ...(personalizationActive && confidences[index] ? { confidence: confidences[index] } : {}),
      }));
      const attempt = await call<PracticeAttempt>("practice", "POST", {
        id: crypto.randomUUID(),
        plan: planId,
        scope: quiz.scope,
        items,
      });
      setResult(attempt);
      setHistory(current => [attempt, ...current.filter(item => item.id !== attempt.id)].slice(0, 20));
      setQuiz(null);
      setAnswers([]);
      setConfidences([]);
      setQuizOpen(false);
      setReviewAttempt(attempt);
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function addMistakes(attempt: PracticeAttempt) {
    const cards = cardsFromMistakes(attempt.items).map(card => ({ id: crypto.randomUUID(), ...card }));
    if (!cards.length || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await call("cards", "POST", { plan: planId, cards });
      setCardsAddedIds(current => ({ ...current, [attempt.id]: true }));
      setMessage({ error: false, text: `Đã thêm ${cards.length} thẻ từ các câu sai. Thẻ đến hạn ôn ngay hôm nay.` });
      onCardsAdded();
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!saved) {
    return <section className={styles.section} aria-labelledby="practice-heading">
      <h3 id="practice-heading">Luyện tập</h3>
      <p className={styles.meta}>Lưu kế hoạch trước để tạo bộ câu hỏi luyện tập từ tài liệu của bạn.</p>
    </section>;
  }

  const elapsed = running ? Math.max(0, Math.round((now - running.startedAt) / 1000)) : 0;
  const answeredCount = answers.filter(answer => answer !== null).length;
  const reviewScore = reviewAttempt ? practiceScore(reviewAttempt.items) : null;
  const reviewMistakes = reviewAttempt ? cardsFromMistakes(reviewAttempt.items).length : 0;
  const reviewCardsAdded = reviewAttempt ? Boolean(cardsAddedIds[reviewAttempt.id]) : false;

  return <section className={styles.section} aria-labelledby="practice-heading">
    <div className={styles.heading}>
      <div>
        <h3 id="practice-heading">Luyện tập</h3>
        <p className={styles.meta}>
          {documentIds.length ? `Nguồn: ${documentIds.length} tài liệu của kế hoạch` : `Nguồn: kho chung môn ${subjects[subject]}`}
          {history.length > 0 ? ` · Đã lưu ${history.length} lượt làm bài` : ""}
        </p>
      </div>
      <div className={styles.actions}>
        {quiz && (
          <button type="button" onClick={() => { setMessage(null); setQuizOpen(true); }}>
            Tiếp tục làm bài ({answeredCount}/{quiz.items.length})
          </button>
        )}
        {result && !quiz && (
          <button type="button" onClick={() => { setMessage(null); setReviewAttempt(result); }}>
            Xem kết quả vừa nộp
          </button>
        )}
        <button
          type="button"
          disabled={Boolean(running) || busy}
          onClick={() => { setMessage(null); setInterleavedOpen(true); }}
        >
          Ôn trộn liên chương
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={Boolean(running) || busy}
          onClick={() => { setMessage(null); setConfigOpen(true); }}
        >
          Tạo đề mới
        </button>
      </div>
    </div>

    {message && !configOpen && !quizOpen && !reviewAttempt && (
      <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>
        {message.text}
      </p>
    )}

    {history.length > 0 ? (
      <ul className={styles.historyList} aria-label="Lịch sử luyện tập">
        {history.map(attempt => {
          const pct = attempt.total > 0 ? Math.round((100 * attempt.correct) / attempt.total) : 0;
          return <li key={attempt.id}>
            <button
              type="button"
              className={styles.historyRow}
              onClick={() => { setMessage(null); setReviewAttempt(attempt); }}
            >
              <span>
                <strong>{attempt.scope}</strong>
                <span className={styles.meta}> · {time.format(new Date(attempt.created_at))}</span>
              </span>
              <span className={styles.score} data-good={attempt.total > 0 && attempt.correct / attempt.total >= 0.7}>
                {attempt.correct}/{attempt.total} ({pct}%)
              </span>
            </button>
          </li>;
        })}
      </ul>
    ) : (
      <p className={styles.meta}>
        Chưa có lượt luyện tập nào. Bấm "Tạo đề mới" để mở cửa sổ cấu hình và làm bài kiểm tra tập trung.
      </p>
    )}

    <StudyModal
      open={configOpen}
      onClose={() => setConfigOpen(false)}
      title="Tạo đề luyện tập mới"
      subtitle={documentIds.length ? `Tạo từ ${documentIds.length} tài liệu đã lưu trong kế hoạch.` : `Tạo từ giáo trình môn ${subjects[subject]}.`}
      size="md"
      busy={Boolean(running)}
      footer={running ? (
        <button type="button" onClick={() => void stop()}>Dừng</button>
      ) : (
        <>
          <button type="button" onClick={() => setConfigOpen(false)}>Hủy</button>
          <button type="button" className={styles.primary} disabled={!scope.trim()} onClick={() => void generate()}>
            Tạo câu hỏi
          </button>
        </>
      )}
    >
      <div className={styles.modalContent}>
        <label className={styles.fieldLabel}>Phạm vi đề
          <input value={scope} maxLength={200} disabled={Boolean(running)} placeholder="Ví dụ: Định thức và ma trận nghịch đảo"
            onChange={event => setScope(event.target.value)} />
        </label>
        <div className={styles.controls}>
          <label className={styles.fieldLabel}>Số câu
            <select value={count} disabled={Boolean(running)} onChange={event => setCount(Number(event.target.value))}>
              {[5, 10, 15].map(value => <option key={value} value={value}>{value} câu</option>)}
            </select>
          </label>
          <div className={styles.fieldLabel}>
            <span>Mức độ</span>
            <div className={styles.difficultyRow} role="group" aria-label="Mức độ đề luyện tập">
              {STUDY_DIFFICULTIES.map(level => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={difficulty === level}
                  disabled={Boolean(running)}
                  onClick={() => setDifficulty(level)}
                >
                  {studyDifficultyLabels[level]}
                </button>
              ))}
            </div>
          </div>
        </div>
        {running && (
          <p className={styles.notice} role="status">
            {running.retrying
              ? `Gặp gián đoạn, đang thử lại… ${elapsed} giây`
              : running.drafted > 0
                ? `Đang tạo câu hỏi… (${running.drafted}/${count} câu · ${elapsed} giây)`
                : `Đang tạo câu hỏi… ${elapsed} giây`}
          </p>
        )}
        {message && <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>{message.text}</p>}
      </div>
    </StudyModal>

    <StudyModal
      open={Boolean(quiz && quizOpen)}
      onClose={() => setQuizOpen(false)}
      title={quiz ? `Luyện tập: ${quiz.scope}` : "Luyện tập"}
      subtitle={quiz ? `Đã chọn ${answeredCount}/${quiz.items.length} câu · Bấm "Tạm đóng" nếu muốn quay lại làm tiếp sau.` : undefined}
      size="xl"
      busy={busy}
      closeLabel="Tạm đóng"
      footer={quiz && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Hủy đề đang làm? Các đáp án vừa chọn sẽ mất.")) {
                setQuiz(null);
                setAnswers([]);
                setQuizOpen(false);
              }
            }}
          >
            Hủy đề
          </button>
          <button type="button" disabled={busy} onClick={() => setQuizOpen(false)}>Tạm đóng</button>
          <button type="button" className={styles.primary} disabled={busy} onClick={() => void submit()}>
            {busy ? "Đang chấm…" : "Nộp bài"}
          </button>
        </>
      )}
    >
      {quiz && (
        <div className={styles.modalContent}>
          <ExamNavigator
            total={quiz.items.length}
            answers={answers}
            flagged={flagged}
            timerMinutes={timerMinutes}
            remainingSeconds={remainingSeconds}
            onChangeTimerMinutes={changeTimerMinutes}
            onJump={idx => jumpToQuestion("practice-q", idx)}
          />
          <p className={styles.meta}>
            Chế độ tự học cho phép tự chọn thời gian linh hoạt. Câu nào sai đề hoặc chưa rõ, bạn có thể bấm &quot;Bỏ câu này&quot; trước khi nộp.
            {personalizationFeatureEnabled && !personalizationActive && (
              <>
                {" "}
                <button type="button" className="text-link" onClick={openConsentModal}>
                  Bật chọn độ tự tin (2 mốc) theo điều khoản dữ liệu
                </button>
              </>
            )}
          </p>
          {quiz.items.map((item, index) => (
            <div id={`practice-q-${index}`} key={index} className={styles.question} role="radiogroup" aria-label={`Câu ${index + 1}`}>
              <div className={styles.questionText}><strong>Câu {index + 1}.</strong> <Markdown content={item.question} chatMath /></div>
              {item.options.map((option, optionIndex) => (
                <label key={optionIndex} className={styles.option}>
                  <input
                    type="radio"
                    name={`practice-${index}`}
                    checked={answers[index] === optionIndex}
                    onChange={() => setAnswers(current => current.map((value, i) => i === index ? optionIndex : value))}
                  />
                  <span>{letter(optionIndex)}.</span> <Markdown content={option} chatMath />
                </label>
              ))}
              {answers[index] !== null && personalizationActive && (
                <div className={styles.actions} role="group" aria-label={`Mức tự tin câu ${index + 1}`}>
                  <span className={styles.meta}>Độ tự tin:</span>
                  {BINARY_CONFIDENCE_LEVELS.map(level => (
                    <button
                      key={level}
                      type="button"
                      className={styles.quiet}
                      aria-pressed={confidences[index] === level}
                      onClick={() => setConfidences(current =>
                        current.map((value, i) => (i === index ? (value === level ? null : level) : value)),
                      )}
                    >
                      {confidenceLabels[level]}
                    </button>
                  ))}
                </div>
              )}
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.quiet}
                  aria-pressed={flagged.includes(index)}
                  onClick={() => toggleFlag(index)}
                >
                  {flagged.includes(index) ? "Bỏ đánh dấu xem lại" : "Đánh dấu xem lại"}
                </button>
                <button type="button" className={styles.quiet} onClick={() => dropQuestion(index)}>Bỏ câu này</button>
              </div>
            </div>
          ))}
          {message && <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>{message.text}</p>}
        </div>
      )}
    </StudyModal>

    <StudyModal
      open={Boolean(reviewAttempt)}
      onClose={() => setReviewAttempt(null)}
      title={reviewAttempt ? `Kết quả: ${reviewAttempt.scope}` : "Kết quả luyện tập"}
      subtitle={reviewAttempt ? time.format(new Date(reviewAttempt.created_at)) : undefined}
      size="xl"
      busy={busy}
      footer={reviewAttempt && (
        <>
          {reviewMistakes > 0 && (
            <button
              type="button"
              className={styles.primary}
              disabled={busy || reviewCardsAdded}
              onClick={() => void addMistakes(reviewAttempt)}
            >
              {reviewCardsAdded ? "Đã thêm thẻ" : `Thêm ${reviewMistakes} câu sai thành thẻ ôn`}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setReviewAttempt(null)}>Đóng</button>
        </>
      )}
    >
      {reviewAttempt && reviewScore && (
        <div className={styles.modalContent}>
          <p className={styles.score} data-good={reviewScore.total > 0 && reviewScore.correct / reviewScore.total >= 0.7} role="status">
            Đúng {reviewAttempt.correct}/{reviewAttempt.total} câu ({reviewAttempt.total ? Math.round(100 * reviewAttempt.correct / reviewAttempt.total) : 0}%).
          </p>
          {message && <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>{message.text}</p>}
          <AttemptReview attempt={reviewAttempt} />
        </div>
      )}
    </StudyModal>

    <InterleavedPracticeModal
      open={interleavedOpen}
      onClose={() => setInterleavedOpen(false)}
      planId={planId}
      subject={subject}
      onSubmitted={attempt => {
        setHistory(current => [attempt, ...current.filter(item => item.id !== attempt.id)].slice(0, 20));
        setResult(attempt);
      }}
      onCardsAdded={onCardsAdded}
      onQuotaChanged={onQuotaChanged}
    />
  </section>;
}

function AttemptReview({ attempt }: { attempt: PracticeAttempt }) {
  return <ol className={styles.review}>
    {attempt.items.map((item, index) => {
      const right = item.answer === item.correct;
      return <li key={index} data-right={right}>
        <Markdown content={item.question} chatMath />
        <p className={styles.meta}>
          {item.answer === null ? "Chưa trả lời" : `Bạn chọn ${letter(item.answer)}`} · Đáp án đúng: {letter(item.correct)}
          {item.confidence ? ` · Tự tin: ${confidenceLabels[item.confidence]}` : ""}
          {right ? " · Đúng" : item.confidence === "high" ? " · Lỗi tự tin cao" : " · Chưa đúng"}
        </p>
        <div>
          <strong>Đáp án đúng: {letter(item.correct)}.</strong>{" "}
          <Markdown content={item.options[item.correct] ?? ""} chatMath />
        </div>
        {item.explanation && <Markdown content={item.explanation} chatMath />}
      </li>;
    })}
  </ol>;
}
