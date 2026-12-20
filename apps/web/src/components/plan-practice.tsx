"use client";

import { useEffect, useRef, useState } from "react";
import type { QuizItem } from "@/core/course";
import {
  cardsFromMistakes, parseQuiz, practiceScore, quizPrompt, type PracticeAttempt, type PracticeItem,
} from "@/core/self-study-ai";
import { subjects, type Subject } from "@/core/validation";
import { Markdown } from "./markdown";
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

/** Rendered inside the plan form: every control is a plain button so nothing submits the plan. */
export function PlanPractice({ planId, saved, subject, documentIds, defaultScope, onCardsAdded }: {
  planId: string;
  saved: boolean;
  subject: Subject;
  documentIds: string[];
  defaultScope: string;
  onCardsAdded: () => void;
}) {
  const [scope, setScope] = useState(defaultScope);
  const [count, setCount] = useState(5);
  const [running, setRunning] = useState<{
    startedAt: number; jobId: string | null; drafted: number; retrying: boolean;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [quiz, setQuiz] = useState<{ scope: string; items: QuizItem[] } | null>(null);
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [result, setResult] = useState<PracticeAttempt | null>(null);
  const [history, setHistory] = useState<PracticeAttempt[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cardsAdded, setCardsAdded] = useState(false);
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

  async function generate() {
    if (running || !scope.trim()) return;
    const startedAt = Date.now();
    cancelled.current = false;
    setMessage(null);
    setResult(null);
    setQuiz(null);
    setNow(startedAt);
    setRunning({ startedAt, jobId: null, drafted: 0, retrying: false });
    try {
      const answer = await generateWithTutor({
        question: quizPrompt(scope, subject, count, documentIds.length > 0),
        // The chat rejects documents from another subject, so the subject only scopes the shared library.
        documentIds, subject: documentIds.length ? undefined : subject,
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
      setCardsAdded(false);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !cancelled.current) setMessage({ error: true, text: (reason as Error).message });
    } finally {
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
    setQuiz(items.length ? { ...quiz, items } : null);
    setAnswers(current => current.filter((_, i) => i !== index));
  }

  async function submit() {
    if (!quiz || busy) return;
    const unanswered = answers.filter(answer => answer === null).length;
    if (unanswered && !window.confirm(`Còn ${unanswered} câu chưa trả lời. Vẫn nộp bài?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const items: PracticeItem[] = quiz.items.map((item, index) => ({ ...item, answer: answers[index] }));
      const attempt = await call<PracticeAttempt>("practice", "POST", { id: crypto.randomUUID(), plan: planId, scope: quiz.scope, items });
      setResult(attempt);
      setHistory(current => [attempt, ...current.filter(item => item.id !== attempt.id)].slice(0, 20));
      setQuiz(null);
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally { setBusy(false); }
  }

  async function addMistakes(attempt: PracticeAttempt) {
    const cards = cardsFromMistakes(attempt.items).map(card => ({ id: crypto.randomUUID(), ...card }));
    if (!cards.length || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await call("cards", "POST", { plan: planId, cards });
      setCardsAdded(true);
      setMessage({ error: false, text: `Đã thêm ${cards.length} thẻ từ các câu sai. Thẻ đến hạn ôn ngay hôm nay.` });
      onCardsAdded();
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally { setBusy(false); }
  }

  if (!saved) {
    return <section className={styles.section} aria-labelledby="practice-heading">
      <h3 id="practice-heading">Luyện tập</h3>
      <p className={styles.meta}>Lưu kế hoạch trước để tạo bộ câu hỏi luyện tập từ tài liệu của bạn.</p>
    </section>;
  }

  const score = result ? practiceScore(result.items) : null;
  const mistakes = result ? cardsFromMistakes(result.items).length : 0;
  const elapsed = running ? Math.max(0, Math.round((now - running.startedAt) / 1000)) : 0;

  return <section className={styles.section} aria-labelledby="practice-heading">
    <div className={styles.heading}>
      <h3 id="practice-heading">Luyện tập</h3>
      <span className={styles.meta}>{documentIds.length ? `Từ ${documentIds.length} tài liệu của kế hoạch` : `Từ kho chung môn ${subjects[subject]}`}</span>
    </div>

    {!quiz && <>
      <div className={styles.controls}>
        <label>Phạm vi đề
          <input value={scope} maxLength={200} disabled={Boolean(running)} placeholder="Ví dụ: Định thức và ma trận nghịch đảo"
            onChange={event => setScope(event.target.value)} />
        </label>
        <label>Số câu
          <select value={count} disabled={Boolean(running)} onChange={event => setCount(Number(event.target.value))}>
            {[5, 10, 15].map(value => <option key={value} value={value}>{value} câu</option>)}
          </select>
        </label>
      </div>
      <div className={styles.actions}>
        {!running && <button type="button" className={styles.primary} disabled={!scope.trim()} onClick={generate}>Tạo câu hỏi</button>}
        {running && <>
          <span role="status">
            {running.retrying
              ? `Gặp gián đoạn, đang thử lại… ${elapsed} giây`
              : running.drafted > 0
                ? `Đang tạo câu hỏi… (${running.drafted}/${count} câu · ${elapsed} giây)`
                : `Đang tạo câu hỏi… ${elapsed} giây`}
          </span>
          <button type="button" onClick={stop}>Dừng</button>
        </>}
      </div>
    </>}

    {message && <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>{message.text}</p>}

    {quiz && <div className={styles.quiz}>
      <p className={styles.meta}>Đề về "{quiz.scope}" · {quiz.items.length} câu. Câu nào sai đề hoặc không rõ, bấm "Bỏ câu này".</p>
      {quiz.items.map((item, index) => <div key={index} className={styles.question} role="radiogroup" aria-label={`Câu ${index + 1}`}>
        <div className={styles.questionText}><strong>Câu {index + 1}.</strong> <Markdown content={item.question} chatMath /></div>
        {item.options.map((option, optionIndex) => <label key={optionIndex} className={styles.option}>
          <input type="radio" name={`practice-${index}`} checked={answers[index] === optionIndex}
            onChange={() => setAnswers(current => current.map((value, i) => i === index ? optionIndex : value))} />
          <span>{letter(optionIndex)}.</span> <Markdown content={option} chatMath />
        </label>)}
        <button type="button" className={styles.quiet} onClick={() => dropQuestion(index)}>Bỏ câu này</button>
      </div>)}
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={busy} onClick={submit}>{busy ? "Đang chấm…" : "Nộp bài"}</button>
        <button type="button" disabled={busy} onClick={() => { setQuiz(null); setAnswers([]); }}>Hủy đề</button>
      </div>
    </div>}

    {result && score && <div className={styles.result}>
      <p className={styles.score} data-good={score.correct / score.total >= 0.7} role="status">
        Đúng {result.correct}/{result.total} câu ({Math.round(100 * result.correct / result.total)}%).
      </p>
      <AttemptReview attempt={result} />
      <div className={styles.actions}>
        {mistakes > 0 && <button type="button" className={styles.primary} disabled={busy || cardsAdded}
          onClick={() => addMistakes(result)}>{cardsAdded ? "Đã thêm thẻ" : `Thêm ${mistakes} câu sai thành thẻ ôn`}</button>}
        <button type="button" onClick={() => setResult(null)}>Đóng kết quả</button>
      </div>
    </div>}

    {history.length > 0 && <details className={styles.history}>
      <summary>Lịch sử luyện tập ({history.length})</summary>
      <ul>{history.map(attempt => <li key={attempt.id}>
        <details>
          <summary>
            {time.format(new Date(attempt.created_at))} · {attempt.scope} · <strong>{attempt.correct}/{attempt.total}</strong>
          </summary>
          <AttemptReview attempt={attempt} />
        </details>
      </li>)}</ul>
    </details>}
  </section>;
}

function AttemptReview({ attempt }: { attempt: PracticeAttempt }) {
  return <ol className={styles.review}>
    {attempt.items.map((item, index) => {
      const right = item.answer === item.correct;
      return <li key={index} data-right={right}>
        <Markdown content={item.question} chatMath />
        <p className={styles.meta}>
          {item.answer === null ? "Chưa trả lời" : `Bạn chọn ${letter(item.answer)}`} · Đáp án đúng: {letter(item.correct)}{right ? " · Đúng" : " · Chưa đúng"}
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
