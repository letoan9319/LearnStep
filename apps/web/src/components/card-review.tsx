"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cardStage, gradeLabels, intervalLabel, nextFsrsReview, type Grade, type StudyCard,
} from "@/core/study-cards";
import { FlashcardBoard, type FlashcardItem } from "./flashcard-board";
import styles from "./card-review.module.css";

const grades: Grade[] = ["again", "hard", "good"];
// A card answered "Quên" returns to the end of the session, at most this many times.
const MAX_REPEATS = 3;

async function review(card: StudyCard, grade: Grade) {
  const response = await fetch(`/api/cards/${card.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grade }),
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
      await review(current.card, grade);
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
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }, [busy, current, flipped, queue.length, safeIndex]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose(reviewed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, reviewed]);

  const boardItems: FlashcardItem[] = queue.map(entry => ({
    id: `${entry.card.id}-${entry.repeats}`,
    front: entry.card.front,
    back: entry.card.back,
    badge: cardStage(entry.card.box),
    badgeTone: entry.card.box === 0 ? "new" : entry.card.box >= 3 ? "learned" : "learning",
    meta: entry.repeats > 0 ? `Ôn lại lần ${entry.repeats}` : undefined,
  }));

  const gradeOptions = current
    ? grades.map((grade, idx) => ({
      grade,
      label: gradeLabels[grade],
      hint: intervalLabel(nextFsrsReview(current.card, grade).days),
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
        <FlashcardBoard
          items={boardItems}
          index={safeIndex}
          onIndexChange={setIndex}
          flipped={flipped}
          onFlip={setFlipped}
          deckLabel={`Ôn thẻ ${title}`}
          gradingBusy={busy}
          gradeOptions={gradeOptions}
          onGrade={grade => void answer(grade)}
        />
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
