"use client";

import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { hasClozeSyntax, renderClozeBack, renderClozeFront, type CardOcclusion } from "@/core/cloze-cards";
import type { Grade } from "@/core/study-cards";
import { Markdown } from "./markdown";
import styles from "./flashcard-board.module.css";

export type FlashcardBadgeTone = "new" | "learning" | "learned" | "draft" | "skipped";

export type FlashcardItem = {
  id: string;
  front: string;
  back: string;
  occlusion?: CardOcclusion | null;
  badge?: string;
  badgeTone?: FlashcardBadgeTone;
  meta?: string;
  selected?: boolean;
};

export type FlashcardGradeOption = {
  grade: Grade;
  label: string;
  hint: string;
  keyHint: string;
};

export type FlashcardDraftEdit = {
  front: string;
  back: string;
};

export function FlashcardBoard({
  items,
  index,
  onIndexChange,
  flipped,
  onFlip,
  deckLabel = "Bảng thẻ ghi nhớ",
  busy = false,
  editing = null,
  onStartEdit,
  onChangeEdit,
  onSaveEdit,
  onCancelEdit,
  onDelete,
  onToggleSelect,
  gradeOptions,
  onGrade,
  gradingBusy = false,
  emptyTitle = "Chưa có thẻ ghi nhớ",
  emptyDescription = "Hãy tạo thẻ bằng AI hoặc thêm thẻ thủ công để bắt đầu lật học.",
  emptyAction,
  keyboardScope = true,
}: {
  items: FlashcardItem[];
  index: number;
  onIndexChange: (nextIndex: number) => void;
  flipped: boolean;
  onFlip: (nextFlipped: boolean) => void;
  deckLabel?: string;
  busy?: boolean;
  editing?: FlashcardDraftEdit | null;
  onStartEdit?: () => void;
  onChangeEdit?: (next: FlashcardDraftEdit) => void;
  onSaveEdit?: () => void;
  onCancelEdit?: () => void;
  onDelete?: () => void;
  onToggleSelect?: () => void;
  gradeOptions?: FlashcardGradeOption[];
  onGrade?: (grade: Grade) => void;
  gradingBusy?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  keyboardScope?: boolean;
}) {
  const count = items.length;
  const safeIndex = count ? Math.min(Math.max(index, 0), count - 1) : 0;
  const current = items[safeIndex] ?? null;

  useEffect(() => {
    if (!keyboardScope || !current || editing) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || target.isContentEditable
      )) {
        return;
      }
      if (event.key === "ArrowLeft" && safeIndex > 0) {
        event.preventDefault();
        onFlip(false);
        onIndexChange(safeIndex - 1);
        return;
      }
      if (event.key === "ArrowRight" && safeIndex < count - 1) {
        event.preventDefault();
        onFlip(false);
        onIndexChange(safeIndex + 1);
        return;
      }
      if (event.key === " ") {
        if (target?.closest("button, a, summary, [role='button'], [data-flashcard-stage='true']")) return;
        event.preventDefault();
        onFlip(!flipped);
        return;
      }
      if (flipped && gradeOptions?.length && onGrade && !gradingBusy && !busy) {
        const idx = ["1", "2", "3"].indexOf(event.key);
        const choice = idx !== -1 ? gradeOptions[idx] : undefined;
        if (choice) {
          event.preventDefault();
          onGrade(choice.grade);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, count, current, editing, flipped, gradeOptions, gradingBusy, keyboardScope, onFlip, onGrade, onIndexChange, safeIndex]);

  if (!current) {
    return (
      <section className={styles.empty} aria-label={deckLabel}>
        <strong>{emptyTitle}</strong>
        <p className={styles.meta}>{emptyDescription}</p>
        {emptyAction}
      </section>
    );
  }

  const skipped = current.selected === false;

  function goTo(nextIndex: number) {
    if (nextIndex < 0 || nextIndex >= count || nextIndex === safeIndex) return;
    onFlip(false);
    onIndexChange(nextIndex);
  }

  function handleCardClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (target?.closest("a, button, input, textarea, select")) return;
    const selectedText = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
    if (selectedText) return;
    onFlip(!flipped);
  }

  function handleCardKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      onFlip(!flipped);
    }
  }

  return (
    <section className={styles.board} aria-label={deckLabel}>
      <div className={styles.topBar}>
        <div className={styles.counterGroup}>
          <span className={styles.counter}>Thẻ {safeIndex + 1}/{count}</span>
          {current.badge && (
            <span className={styles.badge} data-tone={current.badgeTone ?? "new"}>
              {current.badge}
            </span>
          )}
          {current.meta && <span className={styles.meta}>{current.meta}</span>}
        </div>
        {!editing && (
          <div className={styles.itemActions}>
            {onToggleSelect && (
              <button
                type="button"
                className={skipped ? styles.keepButton : undefined}
                aria-pressed={!skipped}
                disabled={busy}
                onClick={onToggleSelect}
              >
                {skipped ? "Giữ lại thẻ" : "Bỏ qua thẻ"}
              </button>
            )}
            {onStartEdit && (
              <button type="button" disabled={busy} onClick={onStartEdit}>
                Sửa thẻ
              </button>
            )}
            {onDelete && (
              <button type="button" className={styles.dangerButton} disabled={busy} onClick={onDelete}>
                Xóa
              </button>
            )}
          </div>
        )}
      </div>

      <progress
        className={styles.progress}
        value={safeIndex + 1}
        max={count}
        aria-label={`Đang xem thẻ ${safeIndex + 1} trên ${count}`}
      />

      {editing && onChangeEdit && onSaveEdit && onCancelEdit ? (
        <div className={styles.editor} role="group" aria-label={`Chỉnh sửa thẻ ${safeIndex + 1}`}>
          <div className={styles.editorGrid}>
            <div className={styles.editorColumn}>
              <label>
                Mặt trước (câu hỏi)
                <textarea
                  value={editing.front}
                  maxLength={500}
                  rows={3}
                  disabled={busy}
                  onChange={event => onChangeEdit({ ...editing, front: event.target.value })}
                />
              </label>
              <div className={styles.livePreview}>
                <span className={styles.faceLabel}>Xem trước mặt trước</span>
                {editing.front.trim()
                  ? <Markdown content={editing.front} chatMath />
                  : <p className={styles.meta}>Nhập câu hỏi để xem công thức…</p>}
              </div>
            </div>
            <div className={styles.editorColumn}>
              <label>
                Mặt sau (đáp án)
                <textarea
                  value={editing.back}
                  maxLength={1000}
                  rows={3}
                  disabled={busy}
                  onChange={event => onChangeEdit({ ...editing, back: event.target.value })}
                />
              </label>
              <div className={styles.livePreview} data-back="true">
                <span className={styles.faceLabel}>Xem trước mặt sau</span>
                {editing.back.trim()
                  ? <Markdown content={editing.back} chatMath />
                  : <p className={styles.meta}>Nhập đáp án để xem công thức…</p>}
              </div>
            </div>
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || !editing.front.trim() || !editing.back.trim()}
              onClick={onSaveEdit}
            >
              Lưu thay đổi
            </button>
            <button type="button" disabled={busy} onClick={onCancelEdit}>
              Hủy
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.stage}>
            <div
              role="button"
              tabIndex={0}
              data-flashcard-stage="true"
              aria-pressed={flipped}
              aria-label={`Thẻ ${safeIndex + 1} trên ${count}. ${flipped ? "Đang hiện mặt sau (đáp án). Nhấn để lật về mặt trước." : "Đang hiện mặt trước (câu hỏi). Nhấn để lật xem đáp án."}`}
              className={styles.cardTrigger}
              onClick={handleCardClick}
              onKeyDown={handleCardKeyDown}
            >
              <div
                className={styles.cardInner}
                data-flipped={flipped ? "true" : undefined}
                data-skipped={skipped ? "true" : undefined}
              >
                <div className={`${styles.face} ${styles.faceFront}`} aria-hidden={flipped}>
                  <div className={styles.faceHeader}>
                    <span className={styles.faceLabel}>
                      Mặt trước · {current.occlusion ? "Hình che nhãn" : hasClozeSyntax(current.front) ? "Điền khuyết" : "Câu hỏi"}
                    </span>
                    {skipped && <span className={styles.skipTag}>Đã đánh dấu bỏ qua</span>}
                  </div>
                  <div className={styles.faceBody}>
                    {current.occlusion && (
                      <div
                        style={{
                          position: "relative",
                          width: "100%",
                          maxWidth: 420,
                          margin: "0 auto 10px",
                          borderRadius: 10,
                          overflow: "hidden",
                          border: "1px solid var(--line)",
                        }}
                      >
                        <img
                          src={current.occlusion.imageUrl}
                          alt={current.occlusion.documentName || "Hình minh họa câu hỏi"}
                          style={{ display: "block", width: "100%", height: "auto" }}
                        />
                        {current.occlusion.masks.map((mask, maskIdx) => (
                          <span
                            key={mask.id}
                            aria-hidden="true"
                            style={{
                              position: "absolute",
                              left: `${mask.x}%`,
                              top: `${mask.y}%`,
                              width: `${mask.w}%`,
                              height: `${mask.h}%`,
                              display: "grid",
                              placeItems: "center",
                              borderRadius: 4,
                              border: "1.5px solid var(--primary-edge)",
                              background: "color-mix(in srgb, var(--primary) 88%, #0f172a 12%)",
                              color: "var(--on-primary)",
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            {mask.label || `?${maskIdx + 1}`}
                          </span>
                        ))}
                      </div>
                    )}
                    <Markdown content={hasClozeSyntax(current.front) ? renderClozeFront(current.front) : current.front} chatMath />
                  </div>
                  <span className={styles.flipHint}>Nhấn vào thẻ hoặc phím Space để lật xem đáp án</span>
                </div>

                <div className={`${styles.face} ${styles.faceBack}`} aria-hidden={!flipped}>
                  <div className={styles.faceHeader}>
                    <span className={styles.faceLabel}>Mặt sau · Đáp án</span>
                    {skipped && <span className={styles.skipTag}>Đã đánh dấu bỏ qua</span>}
                  </div>
                  <div className={styles.faceBody}>
                    {current.occlusion && (
                      <div
                        style={{
                          position: "relative",
                          width: "100%",
                          maxWidth: 420,
                          margin: "0 auto 10px",
                          borderRadius: 10,
                          overflow: "hidden",
                          border: "1px solid var(--green-strong-line)",
                        }}
                      >
                        <img
                          src={current.occlusion.imageUrl}
                          alt={current.occlusion.documentName || "Hình minh họa đáp án"}
                          style={{ display: "block", width: "100%", height: "auto" }}
                        />
                        {current.occlusion.masks.map((mask) => (
                          <span
                            key={mask.id}
                            aria-hidden="true"
                            style={{
                              position: "absolute",
                              left: `${mask.x}%`,
                              top: `${mask.y}%`,
                              width: `${mask.w}%`,
                              height: `${mask.h}%`,
                              borderRadius: 4,
                              border: "1.5px dashed var(--primary-edge)",
                              background: "transparent",
                            }}
                          />
                        ))}
                      </div>
                    )}
                    {hasClozeSyntax(current.front) && (
                      <Markdown content={renderClozeBack(current.front)} chatMath />
                    )}
                    <Markdown content={current.back} chatMath />
                  </div>
                  <span className={styles.flipHint}>Nhấn vào thẻ hoặc phím Space để quay lại câu hỏi</span>
                </div>
              </div>
            </div>
          </div>

          {flipped && gradeOptions && gradeOptions.length > 0 && onGrade && (
            <div className={styles.gradeSection}>
              <span className={styles.meta}>Bạn nhớ thẻ này ở mức nào?</span>
              <div className={styles.grades} role="group" aria-label="Đánh giá mức độ ghi nhớ">
                {gradeOptions.map(option => (
                  <button
                    key={option.grade}
                    type="button"
                    data-grade={option.grade}
                    disabled={gradingBusy || busy}
                    onClick={() => onGrade(option.grade)}
                  >
                    <strong>{option.label}</strong>
                    <span>{option.hint} · phím {option.keyHint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <nav className={styles.navBar} aria-label="Điều hướng thẻ ghi nhớ">
            <button
              type="button"
              disabled={busy || safeIndex <= 0}
              onClick={() => goTo(safeIndex - 1)}
            >
              Câu trước
            </button>
            <button
              type="button"
              className={styles.flipButton}
              disabled={busy}
              onClick={() => onFlip(!flipped)}
            >
              {flipped ? "Lật lại câu hỏi" : "Lật xem đáp án"}
            </button>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || safeIndex >= count - 1}
              onClick={() => goTo(safeIndex + 1)}
            >
              Câu tiếp theo
            </button>
          </nav>

          {count > 1 && (
            <div className={styles.indexStrip} role="group" aria-label="Chọn nhanh theo số thứ tự thẻ">
              {items.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.indexDot}
                  aria-current={idx === safeIndex ? "true" : undefined}
                  aria-label={`Chuyển đến thẻ ${idx + 1}${item.selected === false ? " (đã bỏ qua)" : ""}`}
                  data-off={item.selected === false ? "true" : undefined}
                  disabled={busy}
                  onClick={() => goTo(idx)}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
