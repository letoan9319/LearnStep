"use client";

import { useEffect, useRef, useState } from "react";
import { cardPrompt, parseCards, type GeneratedCard } from "@/core/self-study-ai";
import { subjects, type Subject } from "@/core/validation";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./self-study-ai.module.css";

export function AiCardGenerator({
  open,
  onOpenChange,
  subject,
  documentIds,
  defaultScope,
  hasDraft = false,
  embedded = false,
  onGenerated,
  onBusyChange,
  onQuotaChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subject: Subject;
  documentIds: string[];
  defaultScope: string;
  hasDraft?: boolean;
  embedded?: boolean;
  onGenerated: (cards: GeneratedCard[]) => void;
  onBusyChange?: (running: boolean) => void;
  onQuotaChanged?: () => void;
}) {
  const [scope, setScope] = useState(defaultScope);
  const [count, setCount] = useState(10);
  const [running, setRunning] = useState<{
    startedAt: number; jobId: string | null; drafted: number; retrying: boolean;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const cancelled = useRef(false);

  useEffect(() => () => { cancelled.current = true; }, []);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    onBusyChange?.(Boolean(running));
  }, [onBusyChange, running]);

  async function generate() {
    if (running || !scope.trim()) return;
    const startedAt = Date.now();
    cancelled.current = false;
    setError("");
    setNow(startedAt);
    setRunning({ startedAt, jobId: null, drafted: 0, retrying: false });
    try {
      const answer = await generateWithTutor({
        question: cardPrompt(scope, subject, count, documentIds.length > 0),
        // The chat rejects documents from another subject, so the subject only scopes the shared library.
        documentIds, subject: documentIds.length ? undefined : subject,
        structured: true,
        onJob: jobId => setRunning(current => current && { ...current, jobId }),
        onPartial: content => setRunning(current => current && { ...current, drafted: parseCards(content, count).length }),
        onStatus: status => setRunning(current => current && { ...current, retrying: status === "interrupted" }),
        isCancelled: () => cancelled.current,
      });
      const cards = parseCards(answer.content, count);
      if (!cards.length) throw new Error("AI chưa trả về thẻ đúng định dạng. Hãy thử lại hoặc thu hẹp phạm vi.");
      onGenerated(cards);
      onOpenChange(false);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !cancelled.current) setError((reason as Error).message);
    } finally {
      onQuotaChanged?.();
      setRunning(null);
    }
  }

  async function stop() {
    const jobId = running?.jobId ?? null;
    cancelled.current = true;
    setRunning(null);
    setError("Đã dừng tạo thẻ.");
    await stopGeneration(jobId);
  }

  const elapsed = running ? Math.max(0, Math.round((now - running.startedAt) / 1000)) : 0;

  if (!open) return null;

  return <div className={embedded ? styles.embedded : styles.panel} role="group" aria-label="Tạo thẻ bằng AI">
    {!embedded && <div className={styles.heading}>
      <strong>Tạo thẻ bằng AI</strong>
      <button type="button" disabled={Boolean(running)} onClick={() => { setError(""); onOpenChange(false); }}>Đóng</button>
    </div>}
    <p className={styles.meta}>
      {documentIds.length
        ? `AI đọc ${documentIds.length} tài liệu đã chọn trong kế hoạch.`
        : `Kế hoạch chưa chọn tài liệu, AI dùng giáo trình trong kho chung môn ${subjects[subject]}.`}
    </p>
    <div className={styles.controls}>
      <label>Phạm vi (chương, mục hoặc chủ đề)
        <input value={scope} maxLength={200} disabled={Boolean(running)} placeholder="Ví dụ: Chương 3 - Đạo hàm và vi phân"
          onChange={event => setScope(event.target.value)} />
      </label>
      <label>Số thẻ
        <select value={count} disabled={Boolean(running)} onChange={event => setCount(Number(event.target.value))}>
          {[5, 10, 15].map(value => <option key={value} value={value}>{value} thẻ</option>)}
        </select>
      </label>
    </div>
    <div className={styles.actions}>
      {!running && <button type="button" className={styles.primary} disabled={!scope.trim()} onClick={generate}>
        {hasDraft ? "Tạo lại" : "Tạo thẻ"}
      </button>}
      {running && <>
        <span role="status">
          {running.retrying
            ? `AI gặp gián đoạn, đang thử lại… ${elapsed} giây`
            : running.drafted > 0
              ? `AI đang soạn thẻ… (${running.drafted}/${count} thẻ · ${elapsed} giây)`
              : `AI đang soạn thẻ… ${elapsed} giây`}
        </span>
        <button type="button" onClick={stop}>Dừng</button>
      </>}
    </div>
    {error && <p className={styles.error} role="alert">{error}</p>}
  </div>;
}
