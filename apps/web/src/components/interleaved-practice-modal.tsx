"use client";

import { useEffect, useRef, useState } from "react";
import { course, type QuizItem } from "@/core/course";
import {
  BINARY_CONFIDENCE_LEVELS,
  cardsFromMistakes,
  confidenceLabels,
  interleavedQuizPrompt,
  parseQuiz,
  practiceScore,
  STUDY_DIFFICULTIES,
  studyDifficultyLabels,
  type ConfidenceLevel,
  type PracticeAttempt,
  type PracticeItem,
  type StudyDifficulty,
} from "@/core/self-study-ai";
import type { Subject } from "@/core/validation";
import { ExamNavigator } from "./exam-navigator";
import { useLearningConsent } from "./learning-consent-provider";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./interleaved-practice-modal.module.css";

const letter = (index: number) => String.fromCharCode(65 + index);

export function InterleavedPracticeModal({
  open,
  onClose,
  planId,
  subject,
  onSubmitted,
  onCardsAdded,
  onQuotaChanged,
}: {
  open: boolean;
  onClose: () => void;
  planId: string;
  subject: Subject;
  onSubmitted: (attempt: PracticeAttempt) => void;
  onCardsAdded: () => void;
  onQuotaChanged?: () => void;
}) {
  const {
    personalizationFeatureEnabled,
    personalizationActive,
    openConsentModal,
  } = useLearningConsent();
  const chapters = course[subject];
  const [selectedIds, setSelectedIds] = useState<string[]>(() => chapters.slice(0, 3).map((ch) => ch.id));
  const [count, setCount] = useState(12);
  const [difficulty, setDifficulty] = useState<StudyDifficulty>("medium");
  const [running, setRunning] = useState<{ startedAt: number; jobId: string | null; drafted: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [items, setItems] = useState<QuizItem[] | null>(null);
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [confidences, setConfidences] = useState<(ConfidenceLevel | null)[]>([]);
  const [flagged, setFlagged] = useState<number[]>([]);
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [result, setResult] = useState<PracticeAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [addedCards, setAddedCards] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    setSelectedIds(course[subject].slice(0, 3).map((ch) => ch.id));
  }, [subject]);

  useEffect(() => () => {
    cancelled.current = true;
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (!open || !items || result || timerMinutes <= 0 || remainingSeconds === null || remainingSeconds <= 0) return;
    const tick = window.setInterval(() => {
      setRemainingSeconds((curr) => (curr === null ? null : Math.max(0, curr - 1)));
    }, 1000);
    return () => window.clearInterval(tick);
  }, [open, items, result, timerMinutes, remainingSeconds]);

  function toggleChapter(id: string) {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : current.length < 6 ? [...current, id] : current,
    );
  }

  async function generate() {
    if (running || selectedIds.length < 2) return;
    const chosenTitles = chapters
      .filter((ch) => selectedIds.includes(ch.id))
      .map((ch) => `Chương ${ch.number}: ${ch.title}`);
    cancelled.current = false;
    setMessage(null);
    const startedAt = Date.now();
    setNow(startedAt);
    setRunning({ startedAt, jobId: null, drafted: 0 });
    try {
      const answer = await generateWithTutor({
        question: interleavedQuizPrompt(subject, chosenTitles, count, difficulty),
        subject,
        structured: true,
        onJob: (jobId) => setRunning((curr) => (curr ? { ...curr, jobId } : null)),
        onPartial: (content) => setRunning((curr) => (curr ? { ...curr, drafted: parseQuiz(content, count).length } : null)),
        isCancelled: () => cancelled.current,
      });
      const parsed = parseQuiz(answer.content, count);
      if (!parsed.length) throw new Error("Chưa tạo được đề trộn đúng định dạng. Hãy thử lại.");
      setItems(parsed);
      setAnswers(parsed.map(() => null));
      setConfidences(parsed.map(() => null));
      setFlagged([]);
      setResult(null);
      setAddedCards(false);
      setRemainingSeconds(timerMinutes > 0 ? timerMinutes * 60 : null);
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
    const job = running?.jobId ?? null;
    cancelled.current = true;
    setRunning(null);
    await stopGeneration(job);
  }

  async function submit() {
    if (!items || busy) return;
    const chosenChapters = chapters.filter((ch) => selectedIds.includes(ch.id));
    const scopeLabel = `Ôn trộn: ${chosenChapters.map((ch) => `C${ch.number}`).join(", ")}`;
    setBusy(true);
    setMessage(null);
    try {
      const payloadItems: PracticeItem[] = items.map((entry, idx) => ({
        ...entry,
        answer: answers[idx],
        confidence: personalizationActive ? (confidences[idx] ?? null) : null,
      }));
      const response = await fetch("/api/practice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          plan: planId,
          scope: scopeLabel,
          items: payloadItems,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không lưu được bài làm.");
      const attempt = data as PracticeAttempt;
      setResult(attempt);
      onSubmitted(attempt);
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function saveMistakesAsCards() {
    if (!result || busy || addedCards) return;
    const cards = cardsFromMistakes(result.items).map((card) => ({ id: crypto.randomUUID(), ...card }));
    if (!cards.length) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: planId, cards }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không thêm được thẻ từ câu sai.");
      setAddedCards(true);
      setMessage({ error: false, text: `Đã lưu ${cards.length} câu sai thành thẻ ôn tập.` });
      onCardsAdded();
    } catch (reason) {
      setMessage({ error: true, text: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const elapsed = running ? Math.max(0, Math.round((now - running.startedAt) / 1000)) : 0;
  const mistakeCount = result ? cardsFromMistakes(result.items).length : 0;
  const score = result ? practiceScore(result.items) : null;

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title="Ôn trộn liên chương (Interleaving)"
      subtitle="Chọn từ 2 đến 6 chương để rèn phản xạ nhận diện dạng bài và chọn đúng công thức."
      size="xl"
      busy={Boolean(running) || busy}
      footer={
        running ? (
          <button type="button" onClick={() => void stop()}>Dừng</button>
        ) : result ? (
          <>
            {mistakeCount > 0 && (
              <button type="button" className={styles.primary} disabled={busy || addedCards} onClick={() => void saveMistakesAsCards()}>
                {addedCards ? "Đã thêm thẻ" : `Lưu ${mistakeCount} câu sai thành thẻ`}
              </button>
            )}
            <button type="button" onClick={() => { setItems(null); setResult(null); }}>Tạo đề khác</button>
            <button type="button" onClick={onClose}>Đóng</button>
          </>
        ) : items ? (
          <>
            <button type="button" disabled={busy} onClick={() => setItems(null)}>Chọn lại chương</button>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => void submit()}>
              {busy ? "Đang chấm…" : "Nộp bài"}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onClose}>Hủy</button>
            <button type="button" className={styles.primary} disabled={selectedIds.length < 2} onClick={() => void generate()}>
              Tạo đề trộn ({count} câu)
            </button>
          </>
        )
      }
    >
      <div className={styles.body}>
        {!items && !result && (
          <>
            <div className={styles.chapterGrid} role="group" aria-label="Chọn các chương muốn trộn">
              {chapters.map((ch) => {
                const picked = selectedIds.includes(ch.id);
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={styles.chapterChip}
                    aria-pressed={picked}
                    disabled={Boolean(running)}
                    onClick={() => toggleChapter(ch.id)}
                  >
                    <strong>Chương {ch.number}</strong>
                    <span>{ch.title}</span>
                  </button>
                );
              })}
            </div>
            <div className={styles.controls}>
              <label className={styles.field}>
                Số câu
                <select value={count} disabled={Boolean(running)} onChange={(event) => setCount(Number(event.target.value))}>
                  {[8, 12, 16].map((val) => (
                    <option key={val} value={val}>{val} câu</option>
                  ))}
                </select>
              </label>
              <div className={styles.field}>
                <span>Mức độ</span>
                <div className={styles.segmentRow}>
                  {STUDY_DIFFICULTIES.map((level) => (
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
                Đang tạo đề trộn… {running.drafted > 0 ? `(${running.drafted}/${count} câu · ` : "("}{elapsed}s)
              </p>
            )}
          </>
        )}

        {items && !result && (
          <>
            <ExamNavigator
              total={items.length}
              answers={answers}
              flagged={flagged}
              timerMinutes={timerMinutes}
              remainingSeconds={remainingSeconds}
              onChangeTimerMinutes={(mins) => {
                setTimerMinutes(mins);
                setRemainingSeconds(mins > 0 ? mins * 60 : null);
              }}
              onJump={(idx) => document.getElementById(`interleave-q-${idx}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            />
            {personalizationFeatureEnabled && !personalizationActive && (
              <p className={styles.meta}>
                Chế độ tự học cho phép tự chọn thời gian.{" "}
                <button type="button" className="text-link" onClick={openConsentModal}>
                  Bật chọn độ tự tin (2 mốc) theo điều khoản dữ liệu
                </button>
              </p>
            )}
            {items.map((item, idx) => (
              <div id={`interleave-q-${idx}`} key={idx} className={styles.question}>
                <div className={styles.qHead}>
                  <strong>Câu {idx + 1}.</strong>
                  <Markdown content={item.question} chatMath />
                </div>
                {item.options.map((opt, optIdx) => (
                  <label key={optIdx} className={styles.option}>
                    <input
                      type="radio"
                      name={`interleave-${idx}`}
                      checked={answers[idx] === optIdx}
                      onChange={() => setAnswers((curr) => curr.map((val, i) => (i === idx ? optIdx : val)))}
                    />
                    <span>{letter(optIdx)}.</span>
                    <Markdown content={opt} chatMath />
                  </label>
                ))}
                {answers[idx] !== null && personalizationActive && (
                  <div className={styles.confRow} role="group" aria-label={`Mức tự tin câu ${idx + 1}`}>
                    <span className={styles.meta}>Độ tự tin:</span>
                    {BINARY_CONFIDENCE_LEVELS.map((level) => (
                      <button
                        key={level}
                        type="button"
                        className={styles.confPill}
                        aria-pressed={confidences[idx] === level}
                        onClick={() =>
                          setConfidences((curr) => curr.map((val, i) => (i === idx ? (val === level ? null : level) : val)))
                        }
                      >
                        {confidenceLabels[level]}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className={styles.flagBtn}
                  aria-pressed={flagged.includes(idx)}
                  onClick={() => setFlagged((curr) => (curr.includes(idx) ? curr.filter((x) => x !== idx) : [...curr, idx]))}
                >
                  {flagged.includes(idx) ? "Bỏ đánh dấu xem lại" : "Đánh dấu xem lại"}
                </button>
              </div>
            ))}
          </>
        )}

        {result && score && (
          <>
            <p className={styles.score} role="status">
              Kết quả: {result.correct}/{result.total} ({result.total ? Math.round((100 * result.correct) / result.total) : 0}%)
            </p>
            <ol className={styles.reviewList}>
              {result.items.map((item, idx) => {
                const right = item.answer === item.correct;
                return (
                  <li key={idx} data-right={right}>
                    <Markdown content={item.question} chatMath />
                    <p className={styles.meta}>
                      {item.answer === null ? "Chưa trả lời" : `Chọn ${letter(item.answer)}`} · Đáp án đúng: {letter(item.correct)}
                      {item.confidence ? ` · Tự tin: ${confidenceLabels[item.confidence]}` : ""}
                      {right ? " · Đúng" : item.confidence === "high" ? " · Lỗi tự tin cao" : " · Chưa đúng"}
                    </p>
                    {item.explanation && <Markdown content={item.explanation} chatMath />}
                  </li>
                );
              })}
            </ol>
          </>
        )}

        {message && (
          <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : "status"}>
            {message.text}
          </p>
        )}
      </div>
    </StudyModal>
  );
}
