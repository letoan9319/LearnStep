"use client";

import { useCallback, useEffect, useState } from "react";
import {
  formatDateTimeVi,
  formatDeadlineStatus,
  type AssignmentQuizItem,
  type AssignmentSubmissionRow,
  type SectionAssignment,
} from "@/core/class-features";
import { WEEK_OPTIONS, type CourseSection } from "@/core/course-sections";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import styles from "./section-assignments-modal.module.css";

type DraftQuestion = {
  question: string;
  options: [string, string, string, string];
  correct: number;
  explanation: string;
};

function emptyQuestion(): DraftQuestion {
  return { question: "", options: ["", "", "", ""], correct: 0, explanation: "" };
}

export function SectionAssignmentsModal({
  open,
  onClose,
  section,
  canCreate,
  initialAssignments,
}: {
  open: boolean;
  onClose: () => void;
  section: Pick<CourseSection, "id" | "code" | "title" | "can_manage">;
  canCreate: boolean;
  initialAssignments?: SectionAssignment[];
}) {
  const [items, setItems] = useState<SectionAssignment[]>(() => initialAssignments ?? []);
  const [loading, setLoading] = useState(() => initialAssignments === undefined);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"list" | "create" | "solve" | "submissions">("list");
  const [activeAssignment, setActiveAssignment] = useState<SectionAssignment | null>(null);

  // Create form state
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [weekNumber, setWeekNumber] = useState("");
  const [dueLocal, setDueLocal] = useState("");
  const [assignmentType, setAssignmentType] = useState<"text" | "quiz">("text");
  const [maxScore, setMaxScore] = useState("10");
  const [questions, setQuestions] = useState<DraftQuestion[]>([emptyQuestion()]);
  const [creating, setCreating] = useState(false);

  // Solve state
  const [answerText, setAnswerText] = useState("");
  const [quizAnswers, setQuizAnswers] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Grading state
  const [submissions, setSubmissions] = useState<AssignmentSubmissionRow[]>([]);
  const [gradeDrafts, setGradeDrafts] = useState<Record<string, { score: string; feedback: string }>>({});
  const [gradingId, setGradingId] = useState<string | null>(null);

  const loadAssignments = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/sections/${encodeURIComponent(section.id)}/assignments`, {
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Không tải được danh sách bài tập.");
      setItems(Array.isArray(data) ? data : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tải được danh sách bài tập.");
    } finally {
      setLoading(false);
    }
  }, [section.id]);

  useEffect(() => {
    if (open && initialAssignments === undefined) {
      void loadAssignments();
    }
    if (open) {
      setMode("list");
      setNotice("");
      setError("");
    }
  }, [initialAssignments, loadAssignments, open]);

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    if (creating) return;
    setError("");
    setNotice("");

    let quizItemsPayload: AssignmentQuizItem[] | undefined;
    if (assignmentType === "quiz") {
      const normalized = questions.map((q) => {
        const cleanOptions = q.options.map((o) => o.trim()).filter(Boolean);
        return {
          question: q.question.trim(),
          options: cleanOptions,
          correct: Math.min(q.correct, Math.max(0, cleanOptions.length - 1)),
          ...(q.explanation.trim() ? { explanation: q.explanation.trim() } : {}),
        };
      });
      if (normalized.some((q) => !q.question || q.options.length < 2)) {
        setError("Mỗi câu trắc nghiệm cần nội dung và ít nhất 2 lựa chọn.");
        return;
      }
      quizItemsPayload = normalized;
    }

    const dueAtIso = dueLocal ? new Date(dueLocal).toISOString() : null;
    setCreating(true);
    try {
      const response = await fetch(`/api/sections/${encodeURIComponent(section.id)}/assignments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          weekNumber: weekNumber ? Number(weekNumber) : null,
          dueAt: dueAtIso,
          assignmentType,
          quizItems: quizItemsPayload,
          maxScore: Math.min(100, Math.max(1, Number(maxScore) || 10)),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không tạo được bài tập.");
      setTitle("");
      setDescription("");
      setWeekNumber("");
      setDueLocal("");
      setAssignmentType("text");
      setQuestions([emptyQuestion()]);
      setNotice("Đã giao bài và gửi thông báo tới lớp học phần.");
      setMode("list");
      await loadAssignments();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tạo được bài tập.");
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(assignmentId: string) {
    setError("");
    try {
      const response = await fetch(`/api/sections/assignments/${encodeURIComponent(assignmentId)}`, {
        method: "DELETE",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không xóa được bài tập.");
      setItems((current) => current.filter((item) => item.id !== assignmentId));
      setNotice("Đã xóa bài tập.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không xóa được bài tập.");
    }
  }

  function openSolve(item: SectionAssignment) {
    setActiveAssignment(item);
    setAnswerText(item.my_submission?.answer_text ?? "");
    setQuizAnswers(
      item.my_submission?.quiz_answers?.length === item.quiz_items.length
        ? item.my_submission.quiz_answers
        : item.quiz_items.map(() => -1),
    );
    setError("");
    setNotice("");
    setMode("solve");
  }

  async function handleSubmit() {
    if (!activeAssignment || submitting) return;
    setError("");
    setNotice("");
    if (activeAssignment.assignment_type === "text" && !answerText.trim()) {
      setError("Hãy nhập nội dung bài làm trước khi nộp.");
      return;
    }
    if (activeAssignment.assignment_type === "quiz" && quizAnswers.some((v) => v < 0)) {
      setError("Hãy chọn đáp án cho tất cả câu hỏi trước khi nộp.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch(`/api/sections/assignments/${encodeURIComponent(activeAssignment.id)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answerText: activeAssignment.assignment_type === "text" ? answerText.trim() : "",
          quizAnswers: activeAssignment.assignment_type === "quiz" ? quizAnswers : [],
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không nộp được bài.");
      setNotice(
        activeAssignment.assignment_type === "quiz"
          ? `Đã nộp bài và chấm tự động: ${data.submission?.score ?? 0}/${activeAssignment.max_score} điểm.`
          : "Đã nộp bài thành công.",
      );
      await loadAssignments();
      setActiveAssignment((current) => current && {
        ...current,
        my_submission: data.submission ?? current.my_submission,
        quiz_items: Array.isArray(data.quiz_items) ? data.quiz_items : current.quiz_items,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không nộp được bài.");
    } finally {
      setSubmitting(false);
    }
  }

  async function openSubmissions(item: SectionAssignment) {
    setActiveAssignment(item);
    setError("");
    setNotice("");
    setSubmissions([]);
    setMode("submissions");
    try {
      const response = await fetch(`/api/sections/assignments/${encodeURIComponent(item.id)}/submissions`, {
        cache: "no-store",
      });
      const data = await response.json().catch(() => []);
      if (!response.ok) throw new Error(data?.error || "Không tải được danh sách bài nộp.");
      const rows = Array.isArray(data) ? data as AssignmentSubmissionRow[] : [];
      setSubmissions(rows);
      setGradeDrafts(Object.fromEntries(rows.map((row) => [row.id, {
        score: row.score !== null ? String(row.score) : "",
        feedback: row.feedback || "",
      }])));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tải được danh sách bài nộp.");
    }
  }

  async function handleGrade(sub: AssignmentSubmissionRow) {
    if (!activeAssignment || gradingId) return;
    const draft = gradeDrafts[sub.id];
    const parsedScore = Number(draft?.score);
    if (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > activeAssignment.max_score) {
      setError(`Điểm phải nằm trong khoảng 0 đến ${activeAssignment.max_score}.`);
      return;
    }
    setGradingId(sub.id);
    setError("");
    try {
      const response = await fetch(`/api/sections/submissions/${encodeURIComponent(sub.id)}/grade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: parsedScore, feedback: draft?.feedback?.trim() ?? "" }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không lưu được điểm.");
      setSubmissions((current) => current.map((row) => row.id === sub.id ? { ...row, score: data.score, feedback: data.feedback, graded_at: data.graded_at } : row));
      setNotice(`Đã chấm điểm cho ${sub.username}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không lưu được điểm.");
    } finally {
      setGradingId(null);
    }
  }

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title={`Bài tập · ${section.code}`}
      subtitle={section.title}
      size="lg"
    >
      <div className={styles.container}>
        <div className={styles.topBar}>
          <div className={styles.actions}>
            {mode !== "list" && (
              <button type="button" className={styles.btn} onClick={() => { setMode("list"); setError(""); }}>
                Quay lại danh sách
              </button>
            )}
          </div>
          {mode === "list" && canCreate && (
            <button type="button" className={styles.primary} onClick={() => { setMode("create"); setError(""); setNotice(""); }}>
              Giao bài mới
            </button>
          )}
        </div>

        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}

        {mode === "list" && (
          loading ? (
            <p className={styles.meta}>Đang tải danh sách bài tập…</p>
          ) : items.length === 0 ? (
            <p className={styles.meta}>Chưa có bài tập nào trong lớp học phần này.</p>
          ) : (
            <ul className={styles.list}>
              {items.map((item) => {
                const status = formatDeadlineStatus(item.due_at, item.my_submission?.submitted_at ?? null);
                return (
                  <li key={item.id} className={styles.card}>
                    <div className={styles.cardHeader}>
                      <div className={styles.cardTitle}>
                        <strong>{item.title}</strong>
                        <p className={styles.meta}>
                          {item.assignment_type === "quiz" ? "Trắc nghiệm tự chấm" : "Tự luận / Nộp văn bản"}
                          {item.week_number ? ` · Tuần ${item.week_number}` : ""}
                          {item.due_at ? ` · Hạn: ${formatDateTimeVi(item.due_at)}` : ""}
                          {` · Thang điểm ${item.max_score}`}
                        </p>
                      </div>
                      <div className={styles.badges}>
                        <span className={styles.badge} data-tone={status.tone}>{status.label}</span>
                        {item.my_submission?.score !== null && item.my_submission?.score !== undefined && (
                          <span className={styles.badge} data-tone="done">
                            {item.my_submission.score}/{item.max_score} điểm
                          </span>
                        )}
                      </div>
                    </div>
                    {item.description && <p className={styles.desc}>{item.description}</p>}
                    <div className={styles.actions}>
                      <button type="button" className={styles.primary} onClick={() => openSolve(item)}>
                        {item.my_submission ? "Xem / Nộp lại" : "Làm & nộp bài"}
                      </button>
                      {item.can_manage && (
                        <button type="button" className={styles.btn} onClick={() => void openSubmissions(item)}>
                          Xem bài nộp ({item.submission_count}/{item.enrolled_count})
                        </button>
                      )}
                      {item.can_delete && (
                        <button type="button" className={styles.danger} onClick={() => void handleDelete(item.id)}>
                          Xóa
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        )}

        {mode === "create" && (
          <form className={styles.form} onSubmit={(event) => void handleCreate(event)}>
            <label className={styles.field}>
              Tiêu đề bài tập
              <input
                type="text"
                required
                minLength={2}
                maxLength={160}
                value={title}
                placeholder="Ví dụ: Bài tập tuần 4 - Ứng dụng đạo hàm"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              Yêu cầu chi tiết
              <textarea
                maxLength={3000}
                value={description}
                placeholder="Hướng dẫn làm bài, tiêu chí chấm hoặc lưu ý..."
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <div className={styles.fieldRow}>
              <label className={styles.field}>
                Loại bài
                <select value={assignmentType} onChange={(event) => setAssignmentType(event.target.value as "text" | "quiz")}>
                  <option value="text">Tự luận / Nộp văn bản</option>
                  <option value="quiz">Trắc nghiệm tự chấm</option>
                </select>
              </label>
              <label className={styles.field}>
                Tuần học
                <select value={weekNumber} onChange={(event) => setWeekNumber(event.target.value)}>
                  <option value="">Chung</option>
                  {WEEK_OPTIONS.map((w) => <option key={w} value={w}>Tuần {w}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                Hạn nộp
                <input type="datetime-local" value={dueLocal} onChange={(event) => setDueLocal(event.target.value)} />
              </label>
              <label className={styles.field}>
                Điểm tối đa
                <input type="number" min={1} max={100} value={maxScore} onChange={(event) => setMaxScore(event.target.value)} />
              </label>
            </div>

            {assignmentType === "quiz" && (
              <div className={styles.form}>
                {questions.map((q, qIdx) => (
                  <div key={qIdx} className={styles.quizBox}>
                    <div className={styles.topBar}>
                      <strong>Câu {qIdx + 1}</strong>
                      {questions.length > 1 && (
                        <button
                          type="button"
                          className={styles.danger}
                          onClick={() => setQuestions((current) => current.filter((_, i) => i !== qIdx))}
                        >
                          Bỏ câu
                        </button>
                      )}
                    </div>
                    <label className={styles.field}>
                      Nội dung câu hỏi
                      <input
                        type="text"
                        required
                        value={q.question}
                        onChange={(event) => setQuestions((current) => current.map((item, i) => i === qIdx ? { ...item, question: event.target.value } : item))}
                      />
                    </label>
                    {q.options.map((opt, oIdx) => (
                      <div key={oIdx} className={styles.optionRow}>
                        <input
                          type="radio"
                          name={`assign-correct-${qIdx}`}
                          checked={q.correct === oIdx}
                          aria-label={`Đáp án đúng câu ${qIdx + 1} phương án ${String.fromCharCode(65 + oIdx)}`}
                          onChange={() => setQuestions((current) => current.map((item, i) => i === qIdx ? { ...item, correct: oIdx } : item))}
                        />
                        <input
                          type="text"
                          placeholder={`Phương án ${String.fromCharCode(65 + oIdx)}`}
                          value={opt}
                          onChange={(event) => setQuestions((current) => current.map((item, i) => {
                            if (i !== qIdx) return item;
                            const nextOpts = [...item.options] as [string, string, string, string];
                            nextOpts[oIdx] = event.target.value;
                            return { ...item, options: nextOpts };
                          }))}
                        />
                      </div>
                    ))}
                    <label className={styles.field}>
                      Giải thích (hiện sau khi nộp)
                      <input
                        type="text"
                        value={q.explanation}
                        onChange={(event) => setQuestions((current) => current.map((item, i) => i === qIdx ? { ...item, explanation: event.target.value } : item))}
                      />
                    </label>
                  </div>
                ))}
                {questions.length < 20 && (
                  <button type="button" className={styles.btn} onClick={() => setQuestions((current) => [...current, emptyQuestion()])}>
                    Thêm câu hỏi
                  </button>
                )}
              </div>
            )}

            <div className={styles.actions}>
              <button type="submit" className={styles.primary} disabled={creating || title.trim().length < 2}>
                {creating ? "Đang giao bài…" : "Giao bài tập"}
              </button>
            </div>
          </form>
        )}

        {mode === "solve" && activeAssignment && (
          <div className={styles.form}>
            <div className={styles.card}>
              <strong>{activeAssignment.title}</strong>
              {activeAssignment.description && <p className={styles.desc}>{activeAssignment.description}</p>}
              {activeAssignment.my_submission && (
                <p className={styles.meta}>
                  Đã nộp lúc {formatDateTimeVi(activeAssignment.my_submission.submitted_at)}
                  {activeAssignment.my_submission.score !== null ? ` · Điểm: ${activeAssignment.my_submission.score}/${activeAssignment.max_score}` : " · Chờ giảng viên chấm"}
                  {activeAssignment.my_submission.feedback ? ` · Nhận xét: ${activeAssignment.my_submission.feedback}` : ""}
                </p>
              )}
            </div>

            {activeAssignment.assignment_type === "text" ? (
              <label className={styles.field}>
                Nội dung bài làm
                <textarea
                  maxLength={5000}
                  value={answerText}
                  placeholder="Trình bày lời giải, lập luận hoặc dán liên kết bài làm..."
                  onChange={(event) => setAnswerText(event.target.value)}
                />
              </label>
            ) : (
              <div className={styles.quizSolve}>
                {activeAssignment.quiz_items.map((q, qIdx) => {
                  const chosen = quizAnswers[qIdx] ?? -1;
                  const revealed = Boolean(activeAssignment.my_submission && typeof q.correct === "number");
                  return (
                    <div key={qIdx} className={styles.quizQ}>
                      <strong>Câu {qIdx + 1}: <Markdown content={q.question} chatMath /></strong>
                      {q.options.map((opt, oIdx) => {
                        const state = revealed
                          ? oIdx === q.correct
                            ? "correct"
                            : oIdx === chosen
                              ? "wrong"
                              : undefined
                          : undefined;
                        return (
                          <label key={oIdx} className={styles.quizOpt} data-state={state}>
                            <input
                              type="radio"
                              name={`solve-q-${qIdx}`}
                              checked={chosen === oIdx}
                              onChange={() => setQuizAnswers((current) => {
                                const next = [...current];
                                next[qIdx] = oIdx;
                                return next;
                              })}
                            />
                            <span>{String.fromCharCode(65 + oIdx)}. {opt}</span>
                          </label>
                        );
                      })}
                      {revealed && q.explanation && (
                        <p className={styles.meta}>Giải thích: {q.explanation}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className={styles.actions}>
              <button type="button" className={styles.primary} disabled={submitting} onClick={() => void handleSubmit()}>
                {submitting ? "Đang nộp…" : activeAssignment.my_submission ? "Cập nhật bài nộp" : "Nộp bài"}
              </button>
            </div>
          </div>
        )}

        {mode === "submissions" && activeAssignment && (
          <div className={styles.subList}>
            <strong>Bài nộp · {activeAssignment.title}</strong>
            {submissions.length === 0 ? (
              <p className={styles.meta}>Chưa có sinh viên nào nộp bài.</p>
            ) : (
              submissions.map((sub) => (
                <div key={sub.id} className={styles.subCard}>
                  <div className={styles.cardHeader}>
                    <strong>{sub.username}</strong>
                    <div className={styles.badges}>
                      <span className={styles.badge} data-tone={sub.is_late ? "late" : "ok"}>
                        {sub.is_late ? "Nộp trễ" : "Đúng hạn"}
                      </span>
                      <span className={styles.meta}>{formatDateTimeVi(sub.submitted_at)}</span>
                    </div>
                  </div>
                  {activeAssignment.assignment_type === "quiz" ? (
                    <p className={styles.meta}>
                      Đúng {sub.correct_count ?? 0}/{sub.total_questions ?? 0} câu · Điểm: {sub.score ?? 0}/{activeAssignment.max_score}
                    </p>
                  ) : (
                    <p className={styles.subAnswer}>{sub.answer_text}</p>
                  )}
                  <div className={styles.fieldRow}>
                    <label className={styles.field}>
                      Điểm (0–{activeAssignment.max_score})
                      <input
                        type="number"
                        step="0.25"
                        min={0}
                        max={activeAssignment.max_score}
                        value={gradeDrafts[sub.id]?.score ?? ""}
                        onChange={(event) => setGradeDrafts((current) => ({
                          ...current,
                          [sub.id]: { score: event.target.value, feedback: current[sub.id]?.feedback ?? "" },
                        }))}
                      />
                    </label>
                    <label className={styles.field}>
                      Nhận xét
                      <input
                        type="text"
                        maxLength={1000}
                        value={gradeDrafts[sub.id]?.feedback ?? ""}
                        onChange={(event) => setGradeDrafts((current) => ({
                          ...current,
                          [sub.id]: { score: current[sub.id]?.score ?? "", feedback: event.target.value },
                        }))}
                      />
                    </label>
                  </div>
                  <div className={styles.actions}>
                    <button
                      type="button"
                      className={styles.primary}
                      disabled={gradingId === sub.id}
                      onClick={() => void handleGrade(sub)}
                    >
                      {gradingId === sub.id ? "Đang lưu…" : "Lưu điểm"}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </StudyModal>
  );
}
