"use client";

import { useEffect, useRef, useState } from "react";
import { feynmanEvaluatePrompt, parseFeynmanReview, type FeynmanReview } from "@/core/feynman";
import { subjects, type Subject } from "@/core/validation";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./feynman-modal.module.css";

export function FeynmanModal({
  open,
  onClose,
  topic,
  subject,
  documentIds,
  onAskTutor,
}: {
  open: boolean;
  onClose: () => void;
  topic: string;
  subject: Subject;
  documentIds: string[];
  onAskTutor: (prompt: string) => void;
}) {
  const [explanation, setExplanation] = useState("");
  const [useDocs, setUseDocs] = useState(documentIds.length > 0);
  const [review, setReview] = useState<FeynmanReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    setUseDocs(documentIds.length > 0);
  }, [documentIds.length]);

  useEffect(() => () => {
    cancelled.current = true;
  }, []);

  async function evaluate() {
    const clean = explanation.trim();
    if (clean.length < 20 || busy) {
      setError("Hãy viết ít nhất 20 ký tự giải thích bằng lời của bạn.");
      return;
    }
    cancelled.current = false;
    setBusy(true);
    setError("");
    setJobId(null);
    try {
      const prompt = feynmanEvaluatePrompt(topic || subjects[subject], subject, clean, useDocs && documentIds.length > 0);
      const answer = await generateWithTutor({
        question: prompt,
        documentIds: useDocs ? documentIds : [],
        subject: useDocs && documentIds.length > 0 ? undefined : subject,
        structured: true,
        onJob: (id) => setJobId(id),
        isCancelled: () => cancelled.current,
      });
      const parsed = parseFeynmanReview(answer.content);
      if (!parsed) {
        throw new Error("AI chưa trả về đánh giá đúng định dạng. Hãy thử gửi lại.");
      }
      setReview(parsed);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !cancelled.current) {
        setError(reason instanceof Error ? reason.message : "Không thể đánh giá cách giảng.");
      }
    } finally {
      setBusy(false);
      setJobId(null);
    }
  }

  async function cancelEvaluation() {
    const currentJob = jobId;
    cancelled.current = true;
    setBusy(false);
    setJobId(null);
    setError("Đã dừng đánh giá.");
    await stopGeneration(currentJob);
  }

  function handleClose() {
    if (busy) return;
    setError("");
    onClose();
  }

  return (
    <StudyModal
      open={open}
      onClose={handleClose}
      title="Giảng lại để nhớ (Feynman)"
      subtitle="Viết lại khái niệm theo cách hiểu của bạn; AI sẽ đóng vai người nghe và chỉ ra chỗ hổng."
      size="lg"
      busy={busy}
      footer={
        <div className={styles.footerRow}>
          {busy ? (
            <button type="button" className={styles.btn} onClick={() => void cancelEvaluation()}>
              Dừng AI
            </button>
          ) : review ? (
            <>
              <button type="button" className={styles.btn} onClick={() => setReview(null)}>
                Chỉnh sửa &amp; giảng lại
              </button>
              <button type="button" className={styles.primary} onClick={handleClose}>
                Hoàn tất
              </button>
            </>
          ) : (
            <>
              <button type="button" className={styles.btn} onClick={handleClose}>
                Đóng
              </button>
              <button
                type="button"
                className={styles.primary}
                disabled={explanation.trim().length < 20}
                onClick={() => void evaluate()}
              >
                Đánh giá cách giảng
              </button>
            </>
          )}
        </div>
      }
    >
      {review ? (
        <div className={styles.result}>
          <div className={styles.scoreBox}>
            <div className={styles.scoreHeader}>
              <strong>Độ rõ ràng của bài giảng</strong>
              <span className={styles.scoreValue}>{review.score}/100</span>
            </div>
            <progress value={review.score} max={100} aria-label={`Độ rõ ràng ${review.score}/100`} />
            <div className={styles.verdict}>
              <Markdown content={review.verdict} chatMath />
            </div>
          </div>

          {review.strengths.length > 0 && (
            <section className={styles.section} aria-label="Điểm giải thích đúng">
              <h4>Điểm đã giải thích đúng</h4>
              <ul className={styles.list}>
                {review.strengths.map((item, idx) => (
                  <li key={idx}><Markdown content={item} chatMath /></li>
                ))}
              </ul>
            </section>
          )}

          {review.gaps.length > 0 && (
            <section className={styles.section} aria-label="Lỗ hổng cần bổ sung">
              <h4>Lỗ hổng &amp; giả thiết còn thiếu</h4>
              <ul className={styles.list}>
                {review.gaps.map((item, idx) => (
                  <li key={idx}><Markdown content={item} chatMath /></li>
                ))}
              </ul>
            </section>
          )}

          {review.followUpQuestions.length > 0 && (
            <section className={styles.section} aria-label="Câu hỏi kiểm tra từ AI">
              <h4>Câu hỏi đào sâu từ người nghe</h4>
              <ul className={styles.questionList}>
                {review.followUpQuestions.map((item, idx) => (
                  <li key={idx} className={styles.questionItem}>
                    <div className={styles.questionText}>
                      <Markdown content={item} chatMath />
                    </div>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => {
                        onAskTutor(`Mình đang tự ôn "${topic || subjects[subject]}" bằng phương pháp Feynman. Hãy gợi mở giúp mình câu hỏi này (đừng đưa đáp án ngay): ${item}`);
                        onClose();
                      }}
                    >
                      Hỏi trợ giảng
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <div className={styles.form}>
          <div className={styles.banner}>
            Chủ đề: <strong>{topic || subjects[subject]}</strong> · Môn: {subjects[subject]}
          </div>
          <label className={styles.field}>
            Hãy giải thích khái niệm này như thể đang giảng cho một bạn học chưa biết gì:
            <textarea
              value={explanation}
              maxLength={1800}
              disabled={busy}
              placeholder="Ví dụ: Đạo hàm cho biết tốc độ thay đổi tức thời của hàm số tại một điểm, giống như tốc độ tức thời trên đồng hồ xe..."
              onChange={(event) => {
                setExplanation(event.target.value);
                if (error) setError("");
              }}
            />
          </label>
          <div className={styles.metaRow}>
            <span>{explanation.length}/1800 ký tự (tối thiểu 20)</span>
            {documentIds.length > 0 && (
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={useDocs}
                  disabled={busy}
                  onChange={(event) => setUseDocs(event.target.checked)}
                />
                Đối chiếu {documentIds.length} tài liệu đã chọn
              </label>
            )}
          </div>
          {busy && <p className={styles.status} role="status">AI đang đọc bài giảng của bạn và tìm lỗ hổng…</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}
        </div>
      )}
    </StudyModal>
  );
}
