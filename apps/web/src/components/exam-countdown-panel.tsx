"use client";

import { useEffect, useMemo, useState } from "react";
import { buildExamCountdownPlan, examSubjectLabel, type ExamTarget } from "@/core/exam-planner";
import { buildChapterMastery, type LearningInsights } from "@/core/learning-insights";
import { studyToday } from "@/core/study-cards";
import { subjects, type Subject } from "@/core/validation";
import { StudyModal } from "./study-modal";
import styles from "./exam-countdown-panel.module.css";

const subjectOptions: Array<{ value: Subject | "general"; label: string }> = [
  { value: "general", label: "Tất cả môn học" },
  ...(Object.entries(subjects) as Array<[Subject, string]>).map(([value, label]) => ({ value, label })),
];

export function ExamCountdownPanel({
  dueCards = 0,
  insights = null,
  onOpenPlans,
  onReview,
}: {
  dueCards?: number;
  insights?: LearningInsights | null;
  onOpenPlans: () => void;
  onReview?: () => void;
}) {
  const [targets, setTargets] = useState<ExamTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState<Subject | "general">("calculus");
  const [examDate, setExamDate] = useState(() => {
    const base = new Date(`${studyToday()}T00:00:00Z`);
    base.setUTCDate(base.getUTCDate() + 14);
    return base.toISOString().slice(0, 10);
  });
  const [dailyMinutes, setDailyMinutes] = useState(30);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/exams", { signal: AbortSignal.timeout(15000) })
      .then(async (response) => {
        const payload = await response.json().catch(() => []);
        if (!response.ok) throw new Error((payload as { error?: string }).error || "Chưa tải được mục tiêu kỳ thi.");
        if (active) {
          setTargets(Array.isArray(payload) ? (payload as ExamTarget[]) : []);
          setError("");
        }
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Chưa tải được mục tiêu kỳ thi.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const plans = useMemo(() => {
    const allMistakes = insights
      ? [...(insights.practice_mistakes ?? []), ...(insights.course_mistakes ?? [])]
      : [];
    return targets.map((target) => {
      const relevantMistakes =
        target.subject === "general"
          ? allMistakes
          : allMistakes.filter((item) => item.subject === target.subject);
      const highConfMistakes = relevantMistakes.filter((item) => item.confidence === "high").length;
      const weakChapters =
        insights && target.subject !== "general"
          ? buildChapterMastery(
              target.subject,
              insights.progress ?? [],
              allMistakes,
              insights.weak_cards ?? [],
            )
          : [];
      return buildExamCountdownPlan(target, {
        dueCards: insights?.card_totals?.due ?? dueCards,
        highConfMistakes,
        totalMistakes: relevantMistakes.length,
        weakChapters,
      });
    });
  }, [dueCards, insights, targets]);

  function openCreate() {
    setEditingId(null);
    setTitle("");
    setSubject("calculus");
    const base = new Date(`${studyToday()}T00:00:00Z`);
    base.setUTCDate(base.getUTCDate() + 14);
    setExamDate(base.toISOString().slice(0, 10));
    setDailyMinutes(30);
    setFormError("");
    setModalOpen(true);
  }

  function openEdit(target: ExamTarget) {
    setEditingId(target.id);
    setTitle(target.title);
    setSubject(target.subject);
    setExamDate(target.exam_date);
    setDailyMinutes(target.daily_minutes);
    setFormError("");
    setModalOpen(true);
  }

  async function save() {
    if (saving || title.trim().length < 2) {
      setFormError("Tên kỳ thi cần tối thiểu 2 ký tự.");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const response = await fetch("/api/exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingId,
          subject,
          title: title.trim(),
          examDate,
          dailyMinutes,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((data as { error?: string }).error || "Không lưu được mục tiêu kỳ thi.");
      const saved = data as ExamTarget;
      setTargets((curr) => {
        const rest = curr.filter((item) => item.id !== saved.id);
        return [...rest, saved].sort((a, b) => a.exam_date.localeCompare(b.exam_date));
      });
      setModalOpen(false);
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : "Không lưu được mục tiêu kỳ thi.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    if (saving || !window.confirm("Xóa mục tiêu kỳ thi này?")) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/exams/${id}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error || "Không xóa được mục tiêu.");
      }
      setTargets((curr) => curr.filter((item) => item.id !== id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không xóa được mục tiêu.");
    } finally {
      setSaving(false);
    }
  }

  const nextPlan = plans[0] ?? null;

  return (
    <section className={styles.panel} aria-labelledby="exam-countdown-heading">
      <div className={styles.header}>
        <div>
          <h2 id="exam-countdown-heading">Đếm ngược kỳ thi</h2>
          <p className={styles.meta}>Tự chia nhiệm vụ ôn tập hằng ngày theo ngày thi.</p>
        </div>
        <button type="button" className={styles.secondary} onClick={openCreate}>
          Thêm kỳ thi
        </button>
      </div>

      {loading && <p className={styles.meta} role="status">Đang tải lịch thi…</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}

      {!loading && !nextPlan && !error && (
        <p className={styles.meta}>Chưa có mốc thi nào. Thêm ngày thi để hệ thống tạo lộ trình ôn nước rút.</p>
      )}

      {nextPlan && (
        <div className={styles.card} data-urgency={nextPlan.urgency}>
          <div className={styles.cardTop}>
            <div>
              <strong>{nextPlan.target.title}</strong>
              <span className={styles.meta}>
                {examSubjectLabel(nextPlan.target.subject)} · {nextPlan.target.daily_minutes} phút/ngày
              </span>
            </div>
            <span className={styles.countdown} data-urgency={nextPlan.urgency}>
              {nextPlan.overdue ? "Đã qua" : nextPlan.daysLeft === 0 ? "Hôm nay" : `Còn ${nextPlan.daysLeft} ngày`}
            </span>
          </div>

          <ul className={styles.taskList}>
            {nextPlan.tasks.slice(0, 4).map((task) => (
              <li key={task.date} className={styles.taskItem}>
                <span className={styles.taskDay}>{task.label}</span>
                <div className={styles.taskCopy}>
                  <strong>{task.title}</strong>
                  <span>{task.detail}</span>
                </div>
                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={() => (task.focus === "cards" && onReview ? onReview() : onOpenPlans())}
                >
                  Học
                </button>
              </li>
            ))}
          </ul>

          <div className={styles.actions}>
            <button type="button" className={styles.linkBtn} onClick={() => openEdit(nextPlan.target)}>Chỉnh sửa</button>
            <button type="button" className={styles.linkBtnDanger} disabled={saving} onClick={() => void remove(nextPlan.target.id)}>Xóa</button>
          </div>
        </div>
      )}

      {plans.length > 1 && (
        <ul className={styles.otherList} aria-label="Các kỳ thi khác">
          {plans.slice(1).map((plan) => (
            <li key={plan.target.id} className={styles.otherRow}>
              <span>
                <strong>{plan.target.title}</strong>
                <span className={styles.meta}> · {plan.daysLeft} ngày nữa</span>
              </span>
              <div className={styles.otherActions}>
                <button type="button" className={styles.linkBtn} onClick={() => openEdit(plan.target)}>Sửa</button>
                <button type="button" className={styles.linkBtnDanger} disabled={saving} onClick={() => void remove(plan.target.id)}>Xóa</button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <StudyModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? "Cập nhật mục tiêu kỳ thi" : "Thêm mục tiêu kỳ thi"}
        subtitle="Hệ thống ưu tiên sửa lỗi tự tin cao và thẻ đến hạn trước khi luyện đề trộn."
        size="sm"
        busy={saving}
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)}>Hủy</button>
            <button type="button" className={styles.primary} disabled={saving} onClick={() => void save()}>
              {saving ? "Đang lưu…" : "Lưu mục tiêu"}
            </button>
          </>
        }
      >
        <div className={styles.form}>
          <label>
            Tên kỳ thi
            <input
              value={title}
              maxLength={120}
              placeholder="Ví dụ: Thi cuối kỳ Giải tích 1"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label>
            Môn học
            <select value={subject} onChange={(event) => setSubject(event.target.value as Subject | "general")}>
              {subjectOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label>
            Ngày thi
            <input type="date" value={examDate} onChange={(event) => setExamDate(event.target.value)} />
          </label>
          <label>
            Thời lượng ôn mỗi ngày (phút)
            <input
              type="number"
              min={10}
              max={180}
              value={dailyMinutes}
              onChange={(event) => setDailyMinutes(Math.max(10, Math.min(180, Number(event.target.value) || 25)))}
            />
          </label>
          {formError && <p className={styles.error} role="alert">{formError}</p>}
        </div>
      </StudyModal>
    </section>
  );
}
