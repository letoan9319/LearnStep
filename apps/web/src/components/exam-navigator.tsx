"use client";

import styles from "./exam-navigator.module.css";

export const TIMER_PRESETS = [
  { value: 0, label: "Không giới hạn" },
  { value: 15, label: "15 phút" },
  { value: 20, label: "20 phút" },
  { value: 30, label: "30 phút" },
  { value: 45, label: "45 phút" },
] as const;

export function formatTimerSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export type ExamNavigatorProps = {
  total: number;
  answers: (number | null)[];
  flagged: number[];
  results?: boolean[] | null;
  timerMinutes?: number;
  fixedTimerMinutes?: number;
  autoSubmitOnExpire?: boolean;
  remainingSeconds?: number | null;
  onChangeTimerMinutes?: (minutes: number) => void;
  onJump: (index: number) => void;
  readOnly?: boolean;
};

export function ExamNavigator({
  total,
  answers,
  flagged,
  results = null,
  timerMinutes = 0,
  fixedTimerMinutes,
  autoSubmitOnExpire = false,
  remainingSeconds = null,
  onChangeTimerMinutes,
  onJump,
  readOnly = false,
}: ExamNavigatorProps) {
  const flaggedSet = new Set(flagged);
  const answeredCount = answers.filter(item => item !== null).length;
  const effectiveMinutes =
    typeof fixedTimerMinutes === "number" && fixedTimerMinutes > 0
      ? fixedTimerMinutes
      : timerMinutes;
  const isFixed = typeof fixedTimerMinutes === "number" && fixedTimerMinutes > 0;
  const expired = remainingSeconds !== null && effectiveMinutes > 0 && remainingSeconds <= 0;
  const urgent = remainingSeconds !== null && effectiveMinutes > 0 && remainingSeconds > 0 && remainingSeconds <= 180;

  return (
    <div className={styles.wrap} aria-label="Điều hướng câu hỏi và thời gian">
      <div className={styles.topBar}>
        <div className={styles.summary}>
          {results ? (
            <span>
              Đúng {results.filter(Boolean).length}/{total} câu
            </span>
          ) : (
            <span>
              Đã chọn {answeredCount}/{total} câu
              {flagged.length > 0 ? ` · ${flagged.length} đánh dấu` : ""}
            </span>
          )}
        </div>

        {!readOnly && isFixed && (
          <div className={styles.timerBox}>
            <span className={styles.timerLabel}>
              Thời gian cố định: <strong>{fixedTimerMinutes} phút</strong>
            </span>
            {remainingSeconds !== null && (
              <span
                className={styles.timerValue}
                data-urgent={urgent || undefined}
                data-expired={expired || undefined}
                role="timer"
                aria-live="off"
              >
                {expired ? "Hết giờ (00:00)" : formatTimerSeconds(remainingSeconds)}
              </span>
            )}
          </div>
        )}

        {!readOnly && !isFixed && onChangeTimerMinutes && (
          <div className={styles.timerBox}>
            <label className={styles.timerLabel}>
              Thời gian
              <select
                value={timerMinutes}
                onChange={event => onChangeTimerMinutes(Number(event.target.value))}
              >
                {TIMER_PRESETS.map(preset => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            {timerMinutes > 0 && remainingSeconds !== null && (
              <span
                className={styles.timerValue}
                data-urgent={urgent || undefined}
                data-expired={expired || undefined}
                role="timer"
                aria-live="off"
              >
                {expired ? "Hết giờ (00:00)" : formatTimerSeconds(remainingSeconds)}
              </span>
            )}
          </div>
        )}
      </div>

      <div className={styles.grid} role="navigation" aria-label="Chuyển nhanh tới câu hỏi">
        {Array.from({ length: total }, (_, index) => {
          const isAnswered = answers[index] !== null && answers[index] !== undefined;
          const isFlagged = flaggedSet.has(index);
          let state: "unanswered" | "answered" | "flagged" | "correct" | "wrong" = "unanswered";
          if (results && typeof results[index] === "boolean") {
            state = results[index] ? "correct" : "wrong";
          } else if (isFlagged) {
            state = "flagged";
          } else if (isAnswered) {
            state = "answered";
          }

          const stateText =
            state === "correct"
              ? "Đúng"
              : state === "wrong"
                ? "Sai"
                : state === "flagged"
                  ? "Đã đánh dấu xem lại"
                  : state === "answered"
                    ? "Đã trả lời"
                    : "Chưa trả lời";

          return (
            <button
              key={index}
              type="button"
              className={styles.pill}
              data-state={state}
              aria-label={`Câu ${index + 1}: ${stateText}`}
              onClick={() => onJump(index)}
            >
              {index + 1}
            </button>
          );
        })}
      </div>

      {expired && !readOnly && (
        <p className={styles.expiredNote} role="status">
          {autoSubmitOnExpire
            ? "Đã hết thời gian làm bài. Hệ thống đang tự động nộp các câu bạn đã chọn."
            : "Đã hết thời gian làm bài. Bạn vẫn có thể kiểm tra lại các câu rồi bấm Nộp bài."}
        </p>
      )}
    </div>
  );
}
