"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ANNOUNCEMENT_SEVERITY_LABELS,
  SERVICE_LABELS,
  type PublicSystemStatus,
  type ServiceHealthState,
} from "@/core/support-types";
import styles from "./status.module.css";

const dateTimeFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "Chưa rõ";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "Chưa rõ";
  return dateTimeFormat.format(parsed);
}

function overallHeading(state: ServiceHealthState): string {
  if (state === "maintenance") return "Hệ thống đang có lịch bảo trì một phần";
  if (state === "degraded") return "Một số dịch vụ đang tạm giảm hiệu năng";
  return "Tất cả dịch vụ hoạt động ổn định";
}

function stateLabel(state: ServiceHealthState): string {
  if (state === "maintenance") return "Đang bảo trì";
  if (state === "degraded") return "Tạm gián đoạn";
  return "Ổn định";
}

export function StatusClient({ initialStatus }: { initialStatus: PublicSystemStatus }) {
  const [status, setStatus] = useState<PublicSystemStatus>(initialStatus);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const response = await fetch("/api/public/status", { cache: "no-store" });
      if (!response.ok) {
        throw new Error("Chưa thể cập nhật trạng thái lúc này.");
      }
      const next = (await response.json()) as PublicSystemStatus;
      setStatus(next);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Chưa thể cập nhật trạng thái.",
      );
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <section
        className={styles.summaryBanner}
        data-state={status.overall}
        aria-labelledby="status-overall-heading"
      >
        <div>
          <h1 id="status-overall-heading">{overallHeading(status.overall)}</h1>
          <p className={styles.summaryMeta}>
            Cập nhật gần nhất: {formatTime(status.checked_at)} (giờ Việt Nam)
          </p>
        </div>
        <button
          type="button"
          className="button secondary small"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          {refreshing ? "Đang kiểm tra..." : "Làm mới trạng thái"}
        </button>
      </section>

      {error && (
        <p className={styles.errorNote} role="alert">
          {error}
        </p>
      )}

      <section className={styles.card} aria-labelledby="status-announcements-heading">
        <div className={styles.cardHeader}>
          <h2 id="status-announcements-heading">Thông báo sự cố &amp; Bảo trì</h2>
        </div>
        {status.announcements.length === 0 ? (
          <p className={styles.empty}>
            Hiện không có thông báo sự cố hay lịch bảo trì nào đang diễn ra.
          </p>
        ) : (
          <ul className={styles.announcementList}>
            {status.announcements.map((item) => (
              <li
                key={item.id}
                className={styles.announcementItem}
                data-severity={item.severity}
              >
                <div className={styles.announcementTop}>
                  <strong>{item.title}</strong>
                  <span className={styles.stateBadge}>
                    {ANNOUNCEMENT_SEVERITY_LABELS[item.severity]}
                  </span>
                </div>
                <p>{item.body}</p>
                <span className={styles.announcementMeta}>
                  Bắt đầu: {formatTime(item.starts_at)}
                  {item.ends_at ? ` · Dự kiến kết thúc: ${formatTime(item.ends_at)}` : ""}
                  {item.affected_services.length > 0
                    ? ` · Ảnh hưởng: ${item.affected_services.map((key) => SERVICE_LABELS[key] ?? key).join(", ")}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.card} aria-labelledby="status-services-heading">
        <div className={styles.cardHeader}>
          <h2 id="status-services-heading">Tình trạng từng nhóm dịch vụ</h2>
        </div>
        <ul className={styles.serviceList}>
          {status.services.map((service) => (
            <li key={service.key} className={styles.serviceRow}>
              <div>
                <strong>{service.label}</strong>
                <p>{service.summary}</p>
              </div>
              <span className={styles.stateBadge} data-state={service.state}>
                {stateLabel(service.state)}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.card} aria-labelledby="status-help-heading">
        <h2 id="status-help-heading">Bạn vẫn gặp lỗi không có trong danh sách?</h2>
        <p className={styles.empty}>
          Xem câu hỏi thường gặp hoặc gửi báo lỗi từ góc học tập để tự động đính kèm mã truy vết kỹ thuật (trace_id).
        </p>
        <div className={styles.actionsRow}>
          <Link className="button small" href="/study?support=bug" prefetch={false}>
            Gửi báo lỗi kỹ thuật
          </Link>
          <Link className="button secondary small" href="/help" prefetch={false}>
            Mở Trung tâm trợ giúp
          </Link>
        </div>
      </section>
    </>
  );
}
