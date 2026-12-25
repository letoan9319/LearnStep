"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  AI_FEEDBACK_REASON_LABELS,
  AI_FEEDBACK_REVIEW_LABELS,
  AI_FEEDBACK_REVIEW_STATUSES,
  ANNOUNCEMENT_SEVERITIES,
  ANNOUNCEMENT_SEVERITY_LABELS,
  SERVICE_LABELS,
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_SEVERITIES,
  SUPPORT_TICKET_STATUSES,
  SYSTEM_SERVICE_KEYS,
  TICKET_CATEGORY_LABELS,
  TICKET_SEVERITY_LABELS,
  TICKET_STATUS_LABELS,
  type AdminAiFeedbackSummary,
  type AdminSupportTicket,
  type AdminSupportTicketsResponse,
  type AiFeedbackReason,
  type AiFeedbackReviewStatus,
  type AnnouncementSeverity,
  type SupportTicketCategory,
  type SupportTicketSeverity,
  type SupportTicketStatus,
  type SystemAnnouncement,
  type SystemServiceKey,
} from "@/core/support-types";
import styles from "./admin.module.css";

const timeFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

function formatTime(value: string | null | undefined): string {
  if (!value) return "Chưa rõ";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Chưa rõ";
  return timeFormat.format(parsed);
}

function severityTone(severity: string): string | undefined {
  if (severity === "critical" || severity === "incident") return "danger";
  if (severity === "high" || severity === "warning" || severity === "maintenance") return "warn";
  return undefined;
}

function TicketTriageDisclosure({
  ticket,
  onUpdated,
}: {
  ticket: AdminSupportTicket;
  onUpdated: (next: {
    id: string;
    status: SupportTicketStatus;
    severity: SupportTicketSeverity;
    admin_note: string | null;
    resolved_at: string | null;
  }) => void;
}) {
  const [status, setStatus] = useState<SupportTicketStatus>(ticket.status);
  const [severity, setSeverity] = useState<SupportTicketSeverity>(ticket.severity);
  const [note, setNote] = useState(ticket.admin_note ?? "");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(`/api/admin/support/tickets/${ticket.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status,
          severity,
          adminNote: note.trim() || null,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể cập nhật phiếu.");
      }
      onUpdated({
        id: ticket.id,
        status: payload.status as SupportTicketStatus,
        severity: payload.severity as SupportTicketSeverity,
        admin_note: (payload.admin_note as string | null) ?? null,
        resolved_at: (payload.resolved_at as string | null) ?? null,
      });
      setFeedback({ error: false, message: "Đã lưu cập nhật phiếu hỗ trợ." });
    } catch (reason) {
      setFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Cập nhật thất bại.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className={styles.disclosure}>
      <summary>Xử lý phiếu</summary>
      <form className={styles.disclosureForm} onSubmit={save}>
        <label>
          Trạng thái
          <select
            className={styles.select}
            value={status}
            disabled={busy}
            onChange={(e) => setStatus(e.target.value as SupportTicketStatus)}
          >
            {SUPPORT_TICKET_STATUSES.map((item) => (
              <option key={item} value={item}>
                {TICKET_STATUS_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mức độ ảnh hưởng
          <select
            className={styles.select}
            value={severity}
            disabled={busy}
            onChange={(e) => setSeverity(e.target.value as SupportTicketSeverity)}
          >
            {SUPPORT_TICKET_SEVERITIES.map((item) => (
              <option key={item} value={item}>
                {TICKET_SEVERITY_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Phản hồi gửi người báo lỗi (hiển thị trong lịch sử phiếu)
          <input
            type="text"
            value={note}
            maxLength={2000}
            disabled={busy}
            placeholder="Ví dụ: Đã khắc phục lỗi hiển thị, cảm ơn bạn đã báo cáo."
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {feedback && (
          <p role={feedback.error ? "alert" : "status"}>
            {feedback.message}
          </p>
        )}
        <button type="submit" className="button small" disabled={busy}>
          {busy ? "Đang lưu..." : "Lưu thay đổi"}
        </button>
      </form>
    </details>
  );
}

export function AdminSupportPanel({
  initialTickets,
  initialAiFeedback,
  initialAnnouncements,
  onInspectTrace,
}: {
  initialTickets: AdminSupportTicketsResponse | null;
  initialAiFeedback: AdminAiFeedbackSummary | null;
  initialAnnouncements: SystemAnnouncement[];
  onInspectTrace?: (traceId: string) => void;
}) {
  const [ticketsData, setTicketsData] = useState<AdminSupportTicketsResponse | null>(
    initialTickets,
  );
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [ticketsLoading, setTicketsLoading] = useState(false);

  const [aiData, setAiData] = useState<AdminAiFeedbackSummary | null>(initialAiFeedback);
  const [aiReviewFilter, setAiReviewFilter] = useState<string>("");
  const [aiLoading, setAiLoading] = useState(false);

  const [announcements, setAnnouncements] = useState<SystemAnnouncement[]>(
    initialAnnouncements,
  );
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annSeverity, setAnnSeverity] = useState<AnnouncementSeverity>("info");
  const [annServices, setAnnServices] = useState<SystemServiceKey[]>([]);
  const [annBusy, setAnnBusy] = useState(false);

  const [panelFeedback, setPanelFeedback] = useState<{
    error: boolean;
    message: string;
  } | null>(null);

  async function refreshTickets(nextStatus = statusFilter, nextCategory = categoryFilter) {
    setTicketsLoading(true);
    setPanelFeedback(null);
    try {
      const params = new URLSearchParams();
      if (nextStatus) params.set("status", nextStatus);
      if (nextCategory) params.set("category", nextCategory);
      const res = await fetch(`/api/admin/support/tickets?${params.toString()}`, {
        cache: "no-store",
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể tải danh sách phiếu.");
      }
      setTicketsData(payload as AdminSupportTicketsResponse);
      setStatusFilter(nextStatus);
      setCategoryFilter(nextCategory);
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Tải phiếu thất bại.",
      });
    } finally {
      setTicketsLoading(false);
    }
  }

  async function refreshAiFeedback(nextReview = aiReviewFilter) {
    setAiLoading(true);
    setPanelFeedback(null);
    try {
      const params = new URLSearchParams({ days: "14" });
      if (nextReview) params.set("reviewStatus", nextReview);
      const res = await fetch(`/api/admin/support/ai-feedback?${params.toString()}`, {
        cache: "no-store",
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể tải đánh giá AI.");
      }
      setAiData(payload as AdminAiFeedbackSummary);
      setAiReviewFilter(nextReview);
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Tải đánh giá AI thất bại.",
      });
    } finally {
      setAiLoading(false);
    }
  }

  async function reviewAiItem(feedbackId: string, reviewStatus: AiFeedbackReviewStatus) {
    setPanelFeedback(null);
    try {
      const res = await fetch(`/api/admin/support/ai-feedback/${feedbackId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewStatus }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể cập nhật kiểm duyệt.");
      }
      setAiData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.id === feedbackId
              ? {
                  ...item,
                  review_status: payload.review_status as AiFeedbackReviewStatus,
                  reviewed_at: (payload.reviewed_at as string | null) ?? null,
                }
              : item,
          ),
        };
      });
      setPanelFeedback({ error: false, message: "Đã cập nhật trạng thái kiểm duyệt câu trả lời AI." });
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Cập nhật thất bại.",
      });
    }
  }

  function toggleService(key: SystemServiceKey) {
    setAnnServices((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  async function createAnnouncement(event: FormEvent) {
    event.preventDefault();
    if (annBusy) return;
    setAnnBusy(true);
    setPanelFeedback(null);
    try {
      const res = await fetch("/api/admin/support/announcements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: annTitle.trim(),
          body: annBody.trim(),
          severity: annSeverity,
          affectedServices: annServices,
          isActive: true,
        }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể tạo thông báo.");
      }
      setAnnouncements((prev) => [payload as SystemAnnouncement, ...prev]);
      setAnnTitle("");
      setAnnBody("");
      setAnnSeverity("info");
      setAnnServices([]);
      setPanelFeedback({ error: false, message: "Đã đăng thông báo hệ thống lên /status và banner." });
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Tạo thông báo thất bại.",
      });
    } finally {
      setAnnBusy(false);
    }
  }

  async function toggleAnnouncementActive(item: SystemAnnouncement) {
    setPanelFeedback(null);
    try {
      const res = await fetch(`/api/admin/support/announcements/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: item.title,
          body: item.body,
          severity: item.severity,
          affectedServices: item.affected_services ?? [],
          isActive: !item.is_active,
          startsAt: item.starts_at,
          endsAt: item.ends_at,
        }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể cập nhật thông báo.");
      }
      setAnnouncements((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, ...(payload as SystemAnnouncement) } : row)),
      );
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Cập nhật thông báo thất bại.",
      });
    }
  }

  async function deleteAnnouncement(id: string) {
    setPanelFeedback(null);
    try {
      const res = await fetch(`/api/admin/support/announcements/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error((payload as { error?: string } | null)?.error || "Không thể xóa thông báo.");
      }
      setAnnouncements((prev) => prev.filter((row) => row.id !== id));
      setPanelFeedback({ error: false, message: "Đã xóa thông báo hệ thống." });
    } catch (reason) {
      setPanelFeedback({
        error: true,
        message: reason instanceof Error ? reason.message : "Xóa thông báo thất bại.",
      });
    }
  }

  return (
    <section className={styles.section} aria-labelledby="admin-support-heading">
      <div className={styles.sectionHeading}>
        <h2 id="admin-support-heading">Hỗ trợ người dùng, Đánh giá AI &amp; Thông báo hệ thống</h2>
        <div className={styles.toolbar}>
          <Link className={styles.sectionLink} href="/status" prefetch={false}>
            Mở trang /status
          </Link>
          <Link className={styles.sectionLink} href="/help" prefetch={false}>
            Mở trang /help
          </Link>
        </div>
      </div>

      {panelFeedback && (
        <p
          className={styles.panelFeedback}
          role={panelFeedback.error ? "alert" : "status"}
          data-error={panelFeedback.error}
        >
          {panelFeedback.message}
        </p>
      )}

      {/* 1. Support tickets triage */}
      <div className={styles.subSection}>
        <h3 className={styles.subHeading}>Hàng đợi Báo lỗi &amp; Góp ý</h3>
        {!ticketsData ? (
          <p className={styles.empty}>
            Chưa có dữ liệu phiếu hỗ trợ. Áp dụng migration <code>202612250001_support_feedback_and_announcements.sql</code> để kích hoạt.
          </p>
        ) : (
          <>
            <div className={styles.metricsGrid}>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Mới tiếp nhận</span>
                <strong className={styles.metricValue}>{ticketsData.counts.open}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đã phân loại</span>
                <strong className={styles.metricValue}>{ticketsData.counts.triaged}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đang xử lý</span>
                <strong className={styles.metricValue}>{ticketsData.counts.in_progress}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đã khắc phục</span>
                <strong className={styles.metricValue}>{ticketsData.counts.resolved}</strong>
              </div>
            </div>

            <div className={styles.searchBar}>
              <select
                aria-label="Lọc phiếu theo trạng thái"
                className={styles.select}
                value={statusFilter}
                disabled={ticketsLoading}
                onChange={(e) => void refreshTickets(e.target.value, categoryFilter)}
              >
                <option value="">Tất cả trạng thái</option>
                {SUPPORT_TICKET_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {TICKET_STATUS_LABELS[item]}
                  </option>
                ))}
              </select>
              <select
                aria-label="Lọc phiếu theo phân loại"
                className={styles.select}
                value={categoryFilter}
                disabled={ticketsLoading}
                onChange={(e) => void refreshTickets(statusFilter, e.target.value)}
              >
                <option value="">Tất cả loại phiếu</option>
                {SUPPORT_TICKET_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {TICKET_CATEGORY_LABELS[item as SupportTicketCategory]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="button secondary small"
                disabled={ticketsLoading}
                onClick={() => void refreshTickets()}
              >
                {ticketsLoading ? "Đang tải..." : "Làm mới"}
              </button>
            </div>

            {ticketsData.items.length === 0 ? (
              <p className={styles.empty}>Không có phiếu hỗ trợ nào khớp bộ lọc hiện tại.</p>
            ) : (
              <ul className={styles.list}>
                {ticketsData.items.map((ticket) => (
                  <li className={styles.row} key={ticket.id}>
                    <div className={styles.rowMain}>
                      <div className={styles.rowTitle}>
                        <strong>{ticket.title}</strong>
                        <span className={styles.badge}>
                          {TICKET_CATEGORY_LABELS[ticket.category]}
                        </span>
                        <span className={styles.badge} data-tone={severityTone(ticket.severity)}>
                          {TICKET_SEVERITY_LABELS[ticket.severity]}
                        </span>
                        <span
                          className={styles.badge}
                          data-tone={ticket.status === "resolved" ? "ok" : undefined}
                        >
                          {TICKET_STATUS_LABELS[ticket.status]}
                        </span>
                      </div>
                      <p className={styles.rowDescription}>{ticket.description}</p>
                      {ticket.expected_behavior && (
                        <p className={styles.rowMeta}>
                          Kỳ vọng: {ticket.expected_behavior}
                        </p>
                      )}
                      {ticket.steps_to_reproduce && (
                        <p className={styles.rowMeta}>
                          Bước tái hiện: {ticket.steps_to_reproduce}
                        </p>
                      )}
                      <p className={styles.rowMeta}>
                        Người gửi: {ticket.reporter_username ?? "Chưa đặt username"}
                        {" · "}
                        {formatTime(ticket.created_at)}
                        {ticket.page_path ? ` · Trang: ${ticket.page_path}` : ""}
                        {ticket.trace_id && (
                          <>
                            {" · "}
                            {onInspectTrace ? (
                              <button
                                type="button"
                                className={styles.traceLinkButton}
                                onClick={() => onInspectTrace(ticket.trace_id!)}
                              >
                                Tra cứu trace: {ticket.trace_id.slice(0, 12)}...
                              </button>
                            ) : (
                              <span className={styles.auditCode}>trace: {ticket.trace_id}</span>
                            )}
                          </>
                        )}
                      </p>
                      {ticket.admin_note && (
                        <p className={styles.rowMeta}>
                          Phản hồi quản trị: {ticket.admin_note}
                        </p>
                      )}
                    </div>
                    <div className={styles.rowActions}>
                      <TicketTriageDisclosure
                        ticket={ticket}
                        onUpdated={(patch) => {
                          setTicketsData((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  items: prev.items.map((row) =>
                                    row.id === patch.id ? { ...row, ...patch } : row,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {/* 2. AI answer quality feedback curation */}
      <div className={styles.subSection}>
        <h3 className={styles.subHeading}>
          Kiểm duyệt đánh giá chất lượng câu trả lời AI (chỉ dùng đánh giá thủ công, không tự động huấn luyện)
        </h3>
        {!aiData ? (
          <p className={styles.empty}>Chưa có dữ liệu đánh giá câu trả lời AI.</p>
        ) : (
          <>
            <div className={styles.metricsGrid}>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Tổng đánh giá ({aiData.window_days} ngày)</span>
                <strong className={styles.metricValue}>{aiData.totals.total}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Tỷ lệ Hữu ích</span>
                <strong className={styles.metricValue}>
                  {Math.round(aiData.totals.helpful_rate * 1000) / 10}%
                </strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đánh giá Chưa ổn</span>
                <strong className={styles.metricValue}>{aiData.totals.unhelpful}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Chờ kiểm duyệt</span>
                <strong className={styles.metricValue}>{aiData.totals.pending_review}</strong>
              </div>
            </div>

            {aiData.reasons.length > 0 && (
              <div className={styles.searchBar}>
                {aiData.reasons.map((item) => (
                  <span key={item.reason} className={styles.badge}>
                    {AI_FEEDBACK_REASON_LABELS[item.reason as AiFeedbackReason] ?? item.reason}: {item.count}
                  </span>
                ))}
              </div>
            )}

            <div className={styles.searchBar}>
              <select
                aria-label="Lọc đánh giá AI theo trạng thái duyệt"
                className={styles.select}
                value={aiReviewFilter}
                disabled={aiLoading}
                onChange={(e) => void refreshAiFeedback(e.target.value)}
              >
                <option value="">Tất cả trạng thái duyệt</option>
                {AI_FEEDBACK_REVIEW_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {AI_FEEDBACK_REVIEW_LABELS[item]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="button secondary small"
                disabled={aiLoading}
                onClick={() => void refreshAiFeedback()}
              >
                {aiLoading ? "Đang tải..." : "Làm mới"}
              </button>
            </div>

            {aiData.items.length === 0 ? (
              <p className={styles.empty}>Chưa có đánh giá câu trả lời AI nào trong bộ lọc này.</p>
            ) : (
              <ul className={styles.list}>
                {aiData.items.map((item) => (
                  <li className={styles.row} key={item.id}>
                    <div className={styles.rowMain}>
                      <div className={styles.rowTitle}>
                        <span
                          className={styles.badge}
                          data-tone={item.rating === "helpful" ? "ok" : "warn"}
                        >
                          {item.rating === "helpful" ? "Hữu ích" : "Chưa ổn"}
                        </span>
                        {item.reason && (
                          <span className={styles.badge}>
                            {AI_FEEDBACK_REASON_LABELS[item.reason] ?? item.reason}
                          </span>
                        )}
                        <span className={styles.badge}>
                          {AI_FEEDBACK_REVIEW_LABELS[item.review_status]}
                        </span>
                        {item.generation_provider && (
                          <span className={styles.auditCode}>{item.generation_provider}</span>
                        )}
                      </div>
                      {item.comment && (
                        <p className={styles.rowDescription}>Góp ý: {item.comment}</p>
                      )}
                      {item.answer_preview && (
                        <p className={styles.rowMeta}>
                          Đoạn trả lời: {item.answer_preview}
                        </p>
                      )}
                      <p className={styles.rowMeta}>
                        Người đánh giá: {item.reporter_username ?? "Chưa rõ"} · {formatTime(item.created_at)}
                        {item.trace_id && onInspectTrace && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              className={styles.traceLinkButton}
                              onClick={() => onInspectTrace(item.trace_id!)}
                            >
                              Tra cứu trace: {item.trace_id.slice(0, 12)}...
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={() => void reviewAiItem(item.id, "verified_issue")}
                      >
                        Xác nhận lỗi
                      </button>
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={() => void reviewAiItem(item.id, "fixed")}
                      >
                        Đã cải thiện
                      </button>
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={() => void reviewAiItem(item.id, "dismissed")}
                      >
                        Bỏ qua
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {/* 3. System announcements CRUD */}
      <div className={styles.subSection}>
        <h3 className={styles.subHeading}>Thông báo bảo trì &amp; Sự cố dịch vụ (hiển thị tại /status và banner)</h3>
        <form className={styles.searchBar} onSubmit={createAnnouncement}>
          <input
            type="text"
            required
            minLength={3}
            maxLength={140}
            placeholder="Tiêu đề thông báo (ví dụ: Bảo trì OCR lúc 23:00)"
            aria-label="Tiêu đề thông báo hệ thống"
            value={annTitle}
            onChange={(e) => setAnnTitle(e.target.value)}
          />
          <input
            type="text"
            required
            minLength={3}
            maxLength={1000}
            placeholder="Nội dung thông báo rõ tác động tới người dùng..."
            aria-label="Nội dung thông báo hệ thống"
            value={annBody}
            onChange={(e) => setAnnBody(e.target.value)}
          />
          <select
            className={styles.select}
            aria-label="Mức độ thông báo"
            value={annSeverity}
            onChange={(e) => setAnnSeverity(e.target.value as AnnouncementSeverity)}
          >
            {ANNOUNCEMENT_SEVERITIES.map((sev) => (
              <option key={sev} value={sev}>
                {ANNOUNCEMENT_SEVERITY_LABELS[sev]}
              </option>
            ))}
          </select>
          <div className={styles.toolbar} role="group" aria-label="Dịch vụ bị ảnh hưởng">
            {SYSTEM_SERVICE_KEYS.map((key) => (
              <label key={key} style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
                <input
                  type="checkbox"
                  checked={annServices.includes(key)}
                  onChange={() => toggleService(key)}
                />
                <span>{SERVICE_LABELS[key]}</span>
              </label>
            ))}
          </div>
          <button type="submit" className="button small" disabled={annBusy}>
            {annBusy ? "Đang đăng..." : "Đăng thông báo"}
          </button>
        </form>

        {announcements.length === 0 ? (
          <p className={styles.empty}>Chưa có thông báo hệ thống nào.</p>
        ) : (
          <ul className={styles.list}>
            {announcements.map((item) => (
              <li className={styles.row} key={item.id}>
                <div className={styles.rowMain}>
                  <div className={styles.rowTitle}>
                    <strong>{item.title}</strong>
                    <span className={styles.badge} data-tone={severityTone(item.severity)}>
                      {ANNOUNCEMENT_SEVERITY_LABELS[item.severity]}
                    </span>
                    <span className={styles.badge} data-tone={item.is_active ? "ok" : undefined}>
                      {item.is_active ? "Đang hiển thị" : "Đã ẩn"}
                    </span>
                  </div>
                  <p className={styles.rowDescription}>{item.body}</p>
                  <p className={styles.rowMeta}>
                    Bắt đầu: {formatTime(item.starts_at)}
                    {item.affected_services.length > 0
                      ? ` · Ảnh hưởng: ${item.affected_services.map((key) => SERVICE_LABELS[key] ?? key).join(", ")}`
                      : ""}
                  </p>
                </div>
                <div className={styles.rowActions}>
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => void toggleAnnouncementActive(item)}
                  >
                    {item.is_active ? "Tạm ẩn" : "Hiển thị lại"}
                  </button>
                  <button
                    type="button"
                    className={`button secondary small ${styles.dangerButton}`}
                    onClick={() => void deleteAnnouncement(item.id)}
                  >
                    Xóa
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
