"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SectionClassInsights } from "@/core/class-features";
import type { CourseSection } from "@/core/course-sections";
import { StudyModal } from "./study-modal";
import styles from "./section-insights-modal.module.css";

export function SectionInsightsModal({
  open,
  onClose,
  section,
  initialData,
}: {
  open: boolean;
  onClose: () => void;
  section: Pick<CourseSection, "id" | "code" | "title">;
  initialData?: SectionClassInsights | null;
}) {
  const [data, setData] = useState<SectionClassInsights | null>(initialData ?? null);
  const [loading, setLoading] = useState(initialData === undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || initialData !== undefined) return;
    let active = true;
    setLoading(true);
    setError("");
    fetch(`/api/sections/${encodeURIComponent(section.id)}/insights`, {
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.error || "Không tải được thống kê lớp.");
        if (active) setData(result as SectionClassInsights);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Không tải được thống kê lớp.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [initialData, open, section.id]);

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title={`Thống kê lớp ẩn danh · ${section.code}`}
      subtitle={section.title}
      size="lg"
    >
      <div className={styles.container}>
        <p className={styles.privacyNote}>
          Dữ liệu được tổng hợp ẩn danh hoàn toàn theo cả lớp — không hiển thị tên hay bài làm cá nhân.
        </p>

        {error && <p className={styles.error} role="alert">{error}</p>}
        {loading && <p className={styles.meta}>Đang tổng hợp dữ liệu lớp…</p>}

        {data && (
          <>
            <div className={styles.kpis}>
              <div className={styles.kpi}>
                <strong>{data.enrolled_students}</strong>
                <span>Sĩ số sinh viên</span>
              </div>
              <div className={styles.kpi}>
                <strong>{data.active_students_7d}</strong>
                <span>Hoạt động 7 ngày</span>
              </div>
              <div className={styles.kpi}>
                <strong>{data.avg_completion_rate}%</strong>
                <span>Hoàn thành TB</span>
              </div>
              <div className={styles.kpi}>
                <strong>{data.avg_score !== null ? data.avg_score : "-"}</strong>
                <span>Điểm trung bình</span>
              </div>
            </div>

            <section className={styles.section} aria-label="Tiến độ theo từng bài tập">
              <h4>Tiến độ bài tập ({data.assignments.length})</h4>
              {data.assignments.length === 0 ? (
                <p className={styles.meta}>Chưa có bài tập nào được giao trong lớp này.</p>
              ) : (
                data.assignments.map((item) => (
                  <div key={item.id} className={styles.row}>
                    <div className={styles.rowTop}>
                      <strong>{item.title}</strong>
                      <span className={styles.meta}>
                        {item.submitted_count}/{data.enrolled_students} nộp ({item.completion_rate}%)
                        {item.late_count > 0 ? ` · ${item.late_count} trễ` : ""}
                        {item.avg_score !== null ? ` · TB ${item.avg_score}/${item.max_score}` : ""}
                      </span>
                    </div>
                    <progress value={item.completion_rate} max={100} aria-label={`Hoàn thành ${item.completion_rate}%`} />
                  </div>
                ))
              )}
            </section>

            <section className={styles.section} aria-label="Câu hỏi sinh viên sai nhiều nhất">
              <h4>Top 5 câu trắc nghiệm sai nhiều nhất</h4>
              {data.top_missed_questions.length === 0 ? (
                <p className={styles.meta}>Chưa có đủ dữ liệu trả lời sai để thống kê.</p>
              ) : (
                data.top_missed_questions.map((item, idx) => (
                  <div key={`${item.assignment_id}-${idx}`} className={styles.row}>
                    <div className={styles.rowTop}>
                      <strong>{item.question}</strong>
                      <span className={styles.meta}>{item.miss_rate}% sai ({item.wrong_count}/{item.total_attempts})</span>
                    </div>
                    <span className={styles.meta}>Từ bài: {item.assignment_title}</span>
                  </div>
                ))
              )}
            </section>

            <section className={styles.section} aria-label="Bản đồ trang khó hiểu">
              <h4>Bản đồ trang khó hiểu</h4>
              {!data.hot_document_pages || data.hot_document_pages.length === 0 ? (
                <p className={styles.meta}>Chưa có thảo luận hay đánh dấu khó hiểu trên tài liệu học phần.</p>
              ) : (
                data.hot_document_pages.map((entry) => (
                  <div key={`${entry.document_id}-${entry.page_number}`} className={styles.row}>
                    <div className={styles.rowTop}>
                      <strong>{entry.document_name} · Trang {entry.page_number}</strong>
                      <span className={styles.meta}>
                        {entry.confused_count} khó hiểu · {entry.unresolved_count} chưa giải đáp · {entry.total_count} thảo luận
                      </span>
                    </div>
                    <Link href={`/study/documents/${encodeURIComponent(entry.document_id)}?page=${entry.page_number}`}>
                      Mở trang {entry.page_number}
                    </Link>
                  </div>
                ))
              )}
            </section>
          </>
        )}
      </div>
    </StudyModal>
  );
}
