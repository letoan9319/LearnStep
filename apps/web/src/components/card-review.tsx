"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cardStage, gradeLabels, intervalLabel, nextFsrsReview, type Grade, type StudyCard,
} from "@/core/study-cards";
import { FlashcardBoard, type FlashcardItem } from "./flashcard-board";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./card-review.module.css";

const grades: Grade[] = ["again", "hard", "good"];
// A card answered "Quên" returns to the end of the session, at most this many times.
const MAX_REPEATS = 3;

async function review(card: StudyCard, grade: Grade, confident = false) {
  const response = await fetch(`/api/cards/${card.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grade, ...(confident ? { confident: true } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Không lưu được kết quả ôn. Hãy thử lại.");
  return data as { box: number; due_on: string };
}

export function CardReview({ cards, title, onClose }: {
  cards: StudyCard[];
  title: string;
  onClose: (reviewed: number) => void;
}) {
  const [queue, setQueue] = useState(() => cards.map(card => ({ card, repeats: 0 })));
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [confident, setConfident] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tally, setTally] = useState<Record<Grade, number>>({ again: 0, hard: 0, good: 0 });
  const [done, setDone] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);

  const total = cards.length;
  const safeIndex = queue.length ? Math.min(Math.max(index, 0), queue.length - 1) : 0;
  const current = queue[safeIndex] ?? null;
  const finished = !current;
  const reviewed = tally.again + tally.hard + tally.good;

  useEffect(() => { dialog.current?.focus(); }, []);

  const answer = useCallback(async (grade: Grade) => {
    if (!current || busy || !flipped) return;
    setBusy(true);
    setError("");
    try {
      await review(current.card, grade, confident);
      setTally(value => ({ ...value, [grade]: value[grade] + 1 }));
      const requeue = grade === "again" && current.repeats < MAX_REPEATS;
      const nextLength = requeue ? queue.length : queue.length - 1;
      setQueue(entries => {
        const target = entries[safeIndex];
        if (!target) return entries;
        const rest = entries.filter((_, idx) => idx !== safeIndex);
        return requeue
          ? [...rest, { card: { ...target.card, box: 1 }, repeats: target.repeats + 1 }]
          : rest;
      });
      if (!requeue) setDone(value => value + 1);
      setIndex(nextLength > 0 ? Math.min(safeIndex, nextLength - 1) : 0);
      setFlipped(false);
      setConfident(false);
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }, [busy, confident, current, flipped, queue.length, safeIndex]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose(reviewed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, reviewed]);

  useBackLayer(true, BACK_LEVEL.dialog, () => onClose(reviewed));

  const boardItems: FlashcardItem[] = queue.map(entry => ({
    id: `${entry.card.id}-${entry.repeats}`,
    front: entry.card.front,
    back: entry.card.back,
    occlusion: entry.card.occlusion ?? null,
    badge: cardStage(entry.card.box),
    badgeTone: entry.card.box === 0 ? "new" : entry.card.box >= 3 ? "learned" : "learning",
    meta: entry.repeats > 0 ? `Ôn lại lần ${entry.repeats}` : undefined,
  }));

  const gradeOptions = current
    ? grades.map((grade, idx) => ({
      grade,
      label: gradeLabels[grade],
      hint: intervalLabel(nextFsrsReview(current.card, grade, new Date(), confident).days),
      keyHint: String(idx + 1),
    }))
    : undefined;

  return <div className={styles.backdrop}>
    <div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="review-title" tabIndex={-1}>
      <header className={styles.header}>
        <div>
          <h2 id="review-title">Ôn thẻ · {title}</h2>
          <p className={styles.meta}>
            {finished ? "Đã ôn xong" : `Đã hoàn tất ${done}/${total} thẻ · Còn ${queue.length} thẻ`}
          </p>
        </div>
        <button type="button" onClick={() => onClose(reviewed)}>Đóng</button>
      </header>
      <progress className={styles.progress} value={done} max={total} aria-label={`Đã ôn ${done}/${total} thẻ`} />

      {!finished && (
        <>
          {!flipped && (
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 8 }}>
              <button
                type="button"
                aria-pressed={confident}
                onClick={() => setConfident(value => !value)}
                style={{
                  padding: "6px 12px",
                  borderRadius: 999,
                  border: "1px solid var(--line-strong)",
                  background: confident ? "var(--primary-soft)" : "var(--surface)",
                  color: confident ? "var(--primary-ink)" : "var(--muted)",
                  fontWeight: confident ? 700 : 500,
                  fontSize: 12.5,
                  cursor: "pointer",
                }}
              >
                {confident ? "Đang đánh dấu: Tự tin nhớ" : "Tự tin nhớ thẻ này?"}
              </button>
            </div>
          )}
          <FlashcardBoard
            items={boardItems}
            index={safeIndex}
            onIndexChange={next => { setIndex(next); setConfident(false); }}
            flipped={flipped}
            onFlip={setFlipped}
            deckLabel={`Ôn thẻ ${title}`}
            gradingBusy={busy}
            gradeOptions={gradeOptions}
            onGrade={grade => void answer(grade)}
          />
        </>
      )}

      {finished && <section className={styles.summary} role="status">
        <strong>Bạn đã ôn {total} thẻ.</strong>
        <p>Nhớ: {tally.good} · Khó: {tally.hard} · Quên: {tally.again} lần</p>
        <p className={styles.meta}>Thẻ sẽ quay lại đúng ngày cần ôn. Ôn đều mỗi ngày giúp nhớ lâu hơn.</p>
        <button type="button" className={styles.primary} onClick={() => onClose(reviewed)}>Hoàn tất</button>
      </section>}

      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  </div>;
}
