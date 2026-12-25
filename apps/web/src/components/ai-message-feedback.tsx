"use client";

import { useState, type FormEvent } from "react";
import { getLatestTraceId } from "@/core/recent-traces";
import {
  AI_FEEDBACK_REASON_LABELS,
  AI_FEEDBACK_REASONS,
  type AiFeedbackReason,
  type ConversationAiFeedbackItem,
} from "@/core/support-types";
import { workspaceApi, WorkspaceApiError } from "@/core/workspace-api";
import styles from "./ai-message-feedback.module.css";

export function AiMessageFeedbackBar({
  messageId,
  value,
  onSaved,
  onRemoved,
}: {
  messageId: string;
  value: ConversationAiFeedbackItem | null;
  onSaved: (item: ConversationAiFeedbackItem) => void;
  onRemoved: (messageId: string) => void;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reason, setReason] = useState<AiFeedbackReason | null>(value?.reason ?? null);
  const [comment, setComment] = useState(value?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function toggleHelpful() {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (value?.rating === "helpful") {
        await workspaceApi(`support/ai-feedback/${messageId}`, "DELETE");
        onRemoved(messageId);
        setDrawerOpen(false);
      } else {
        const saved = await workspaceApi<ConversationAiFeedbackItem>(
          "support/ai-feedback",
          "POST",
          {
            messageId,
            rating: "helpful",
            traceId: getLatestTraceId(),
          },
        );
        onSaved({
          message_id: messageId,
          rating: "helpful",
          reason: null,
          comment: null,
          updated_at: saved.updated_at || new Date().toISOString(),
        });
        setDrawerOpen(false);
        setNotice("Đã ghi nhận đánh giá.");
      }
    } catch (err) {
      setError(
        err instanceof WorkspaceApiError ? err.message : "Chưa lưu được đánh giá.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleUnhelpfulClick() {
    if (busy) return;
    if (value?.rating === "unhelpful" && !drawerOpen) {
      setReason(value.reason ?? null);
      setComment(value.comment ?? "");
      setDrawerOpen(true);
      return;
    }
    setDrawerOpen((open) => !open);
  }

  async function submitUnhelpful(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await workspaceApi<ConversationAiFeedbackItem>(
        "support/ai-feedback",
        "POST",
        {
          messageId,
          rating: "unhelpful",
          reason: reason ?? "other",
          comment: comment.trim() || null,
          traceId: getLatestTraceId(),
        },
      );
      onSaved({
        message_id: messageId,
        rating: "unhelpful",
        reason: saved.reason ?? reason ?? "other",
        comment: saved.comment ?? (comment.trim() || null),
        updated_at: saved.updated_at || new Date().toISOString(),
      });
      setDrawerOpen(false);
      setNotice("Cảm ơn bạn đã góp ý để cải thiện câu trả lời.");
    } catch (err) {
      setError(
        err instanceof WorkspaceApiError ? err.message : "Chưa gửi được đánh giá.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function clearRating() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await workspaceApi(`support/ai-feedback/${messageId}`, "DELETE");
      onRemoved(messageId);
      setDrawerOpen(false);
      setReason(null);
      setComment("");
      setNotice("");
    } catch (err) {
      setError(
        err instanceof WorkspaceApiError ? err.message : "Chưa xóa được đánh giá.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.wrapper}>
      <div className={styles.row} role="group" aria-label="Đánh giá chất lượng câu trả lời">
        <button
          type="button"
          className={styles.rateBtn}
          aria-pressed={value?.rating === "helpful"}
          data-selected={value?.rating === "helpful" ? "helpful" : undefined}
          disabled={busy}
          onClick={() => void toggleHelpful()}
        >
          Hữu ích
        </button>
        <button
          type="button"
          className={styles.rateBtn}
          aria-pressed={value?.rating === "unhelpful"}
          aria-expanded={drawerOpen}
          data-selected={value?.rating === "unhelpful" ? "unhelpful" : undefined}
          disabled={busy}
          onClick={() => void handleUnhelpfulClick()}
        >
          Chưa ổn
        </button>
        {notice && !error && <span className={styles.statusText}>{notice}</span>}
        {error && (
          <span className={styles.errorText} role="alert">
            {error}
          </span>
        )}
      </div>

      {drawerOpen && (
        <form className={styles.drawer} onSubmit={submitUnhelpful}>
          <p className={styles.drawerTitle}>
            Câu trả lời này chưa ổn ở điểm nào? (Lưu cho đội ngũ kiểm duyệt chất lượng)
          </p>
          <div className={styles.reasons} role="radiogroup" aria-label="Lý do đánh giá chưa ổn">
            {AI_FEEDBACK_REASONS.map((code) => (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={reason === code}
                className={styles.reasonChip}
                data-active={reason === code}
                onClick={() => setReason(code)}
              >
                {AI_FEEDBACK_REASON_LABELS[code]}
              </button>
            ))}
          </div>
          <input
            type="text"
            className={styles.noteInput}
            maxLength={500}
            placeholder="Ghi chú ngắn thêm (tùy chọn, ví dụ: sai dấu ở bước 2)..."
            aria-label="Ghi chú đánh giá câu trả lời"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className={styles.drawerActions}>
            {value?.rating === "unhelpful" && (
              <button
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={() => void clearRating()}
              >
                Bỏ đánh giá
              </button>
            )}
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => setDrawerOpen(false)}
            >
              Đóng
            </button>
            <button type="submit" className="button small" disabled={busy}>
              {busy ? "Đang gửi..." : "Gửi đánh giá"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
