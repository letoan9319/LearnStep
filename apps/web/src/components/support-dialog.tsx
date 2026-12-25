"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { searchFaqItems } from "@/core/help-center";
import { collectOptInDiagnostics, getLatestTraceId } from "@/core/recent-traces";
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_SEVERITIES,
  TICKET_CATEGORY_LABELS,
  TICKET_SEVERITY_LABELS,
  TICKET_STATUS_LABELS,
  type SupportTicket,
  type SupportTicketCategory,
  type SupportTicketSeverity,
} from "@/core/support-types";
import { workspaceApi, WorkspaceApiError } from "@/core/workspace-api";
import { useFeatureFlags } from "./feature-flag-provider";
import { StudyModal } from "./study-modal";
import styles from "./support-dialog.module.css";

export type SupportDialogTab = "report" | "history" | "faq";

const dateTimeFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? "" : dateTimeFormat.format(parsed);
}

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `sup-${crypto.randomUUID()}`;
  }
  return `sup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function SupportDialog({
  open,
  initialTab = "report",
  initialCategory = "bug",
  initialTraceId = null,
  activeView = "study",
  supportCenterEnabled = true,
  onClose,
}: {
  open: boolean;
  initialTab?: SupportDialogTab;
  initialCategory?: SupportTicketCategory;
  initialTraceId?: string | null;
  activeView?: string;
  supportCenterEnabled?: boolean;
  onClose: () => void;
}) {
  const { version: flagVersion } = useFeatureFlags();
  const [tab, setTab] = useState<SupportDialogTab>(
    supportCenterEnabled ? initialTab : "faq",
  );
  const [category, setCategory] = useState<SupportTicketCategory>(initialCategory);
  const [severity, setSeverity] = useState<SupportTicketSeverity>("medium");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [expectedBehavior, setExpectedBehavior] = useState("");
  const [stepsToReproduce, setStepsToReproduce] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(initialCategory === "bug");
  const [detectedTraceId, setDetectedTraceId] = useState<string | null>(initialTraceId);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const idempKeyRef = useRef<string>(createIdempotencyKey());

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketsLoaded, setTicketsLoaded] = useState(false);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState("");

  const [faqQuery, setFaqQuery] = useState("");
  const faqResults = useMemo(() => searchFaqItems(faqQuery, "all"), [faqQuery]);

  useEffect(() => {
    if (!open) return;
    setTab(supportCenterEnabled ? initialTab : "faq");
    setCategory(initialCategory);
    setIncludeDiagnostics(initialCategory === "bug");
    setDetectedTraceId(initialTraceId || getLatestTraceId());
    setFeedback(null);
  }, [open, initialTab, initialCategory, initialTraceId, supportCenterEnabled]);

  const loadTickets = useCallback(async () => {
    if (!supportCenterEnabled) return;
    setTicketsLoading(true);
    setTicketsError("");
    try {
      const data = await workspaceApi<SupportTicket[]>("support/tickets?limit=25");
      setTickets(Array.isArray(data) ? data : []);
      setTicketsLoaded(true);
    } catch (reason) {
      setTicketsError(
        reason instanceof WorkspaceApiError
          ? reason.message
          : "Chưa tải được danh sách phiếu hỗ trợ.",
      );
    } finally {
      setTicketsLoading(false);
    }
  }, [supportCenterEnabled]);

  useEffect(() => {
    if (open && tab === "history" && !ticketsLoaded && !ticketsLoading) {
      void loadTickets();
    }
  }, [open, tab, ticketsLoaded, ticketsLoading, loadTickets]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!supportCenterEnabled || submitting) return;
    const cleanTitle = title.trim();
    const cleanDesc = description.trim();
    if (cleanTitle.length < 3) {
      setFeedback({ error: true, message: "Tiêu đề cần ít nhất 3 ký tự." });
      return;
    }
    if (cleanDesc.length < 10) {
      setFeedback({ error: true, message: "Mô tả chi tiết cần ít nhất 10 ký tự." });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const pagePath =
        typeof window !== "undefined" ? window.location.pathname.slice(0, 160) : "/study";
      const payload = {
        key: idempKeyRef.current,
        category,
        severity: category === "bug" || category === "content_issue" ? severity : "low",
        title: cleanTitle,
        description: cleanDesc,
        expectedBehavior: expectedBehavior.trim() || null,
        stepsToReproduce: stepsToReproduce.trim() || null,
        pagePath,
        traceId: includeDiagnostics ? detectedTraceId : null,
        diagnostics: includeDiagnostics
          ? collectOptInDiagnostics({ pagePath, activeView, flagVersion })
          : {},
      };
      const created = await workspaceApi<SupportTicket>("support/tickets", "POST", payload);
      setTickets((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setTicketsLoaded(true);
      setTitle("");
      setDescription("");
      setExpectedBehavior("");
      setStepsToReproduce("");
      idempKeyRef.current = createIdempotencyKey();
      setFeedback({
        error: false,
        message: "Đã tiếp nhận phiếu hỗ trợ của bạn. Bạn có thể theo dõi trạng thái ở mục Phiếu đã gửi.",
      });
    } catch (reason) {
      setFeedback({
        error: true,
        message:
          reason instanceof WorkspaceApiError
            ? reason.message
            : "Chưa gửi được phiếu hỗ trợ. Vui lòng thử lại.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title="Trung tâm hỗ trợ & Phản hồi"
      subtitle="Tra cứu nhanh FAQ, gửi báo lỗi kèm mã truy vết hoặc theo dõi phiếu đã gửi."
      size="lg"
    >
      <div className={styles.tabs} role="tablist" aria-label="Mục hỗ trợ">
        {supportCenterEnabled && (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "report"}
              className={styles.tabBtn}
              data-active={tab === "report"}
              onClick={() => setTab("report")}
            >
              Gửi báo lỗi / Góp ý
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={styles.tabBtn}
              data-active={tab === "history"}
              onClick={() => setTab("history")}
            >
              Phiếu đã gửi {tickets.length > 0 ? `(${tickets.length})` : ""}
            </button>
          </>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === "faq"}
          className={styles.tabBtn}
          data-active={tab === "faq"}
          onClick={() => setTab("faq")}
        >
          FAQ nhanh
        </button>
      </div>

      {tab === "report" && supportCenterEnabled && (
        <form className={styles.form} onSubmit={handleSubmit}>
          {feedback && (
            <p
              className={styles.feedback}
              role={feedback.error ? "alert" : "status"}
              data-error={feedback.error}
            >
              {feedback.message}
            </p>
          )}

          <div className={styles.row2}>
            <div className={styles.field}>
              <label htmlFor="support-category">Loại phản hồi</label>
              <select
                id="support-category"
                value={category}
                onChange={(event) => {
                  const next = event.target.value as SupportTicketCategory;
                  setCategory(next);
                  setIncludeDiagnostics(next === "bug");
                }}
              >
                {SUPPORT_TICKET_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {TICKET_CATEGORY_LABELS[item]}
                  </option>
                ))}
              </select>
            </div>
            {(category === "bug" || category === "content_issue") && (
              <div className={styles.field}>
                <label htmlFor="support-severity">Mức độ ảnh hưởng</label>
                <select
                  id="support-severity"
                  value={severity}
                  onChange={(event) =>
                    setSeverity(event.target.value as SupportTicketSeverity)
                  }
                >
                  {SUPPORT_TICKET_SEVERITIES.map((item) => (
                    <option key={item} value={item}>
                      {TICKET_SEVERITY_LABELS[item]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className={styles.field}>
            <label htmlFor="support-title">Tiêu đề ngắn gọn</label>
            <input
              id="support-title"
              type="text"
              required
              minLength={3}
              maxLength={160}
              placeholder={
                category === "bug"
                  ? "Ví dụ: Không mở được trích dẫn trang PDF trên Giải tích 1"
                  : "Ví dụ: Gợi ý thêm phím tắt chuyển nhanh giữa các thẻ ghi nhớ"
              }
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="support-description">
              {category === "bug" ? "Hiện tượng thực tế bạn gặp phải" : "Mô tả chi tiết"}
            </label>
            <textarea
              id="support-description"
              required
              rows={4}
              minLength={10}
              maxLength={4000}
              placeholder={
                category === "bug"
                  ? "Mô tả chuyện gì đã xảy ra, thông báo lỗi hiển thị (nếu có)..."
                  : "Chia sẻ bối cảnh sử dụng và điều bạn mong muốn cải thiện..."
              }
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          {category === "bug" && (
            <div className={styles.row2}>
              <div className={styles.field}>
                <label htmlFor="support-expected">Kết quả mong đợi (tùy chọn)</label>
                <textarea
                  id="support-expected"
                  rows={2}
                  maxLength={1500}
                  placeholder="Hệ thống nên phản hồi như thế nào?"
                  value={expectedBehavior}
                  onChange={(event) => setExpectedBehavior(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="support-steps">Các bước tái hiện (tùy chọn)</label>
                <textarea
                  id="support-steps"
                  rows={2}
                  maxLength={2000}
                  placeholder="1. Mở tài liệu...\n2. Bấm vào..."
                  value={stepsToReproduce}
                  onChange={(event) => setStepsToReproduce(event.target.value)}
                />
              </div>
            </div>
          )}

          <div className={styles.diagBox}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={includeDiagnostics}
                onChange={(event) => setIncludeDiagnostics(event.target.checked)}
              />
              <span>
                Đính kèm ngữ cảnh chẩn đoán kỹ thuật (mã truy vết trace_id, đường dẫn trang, kích thước màn hình và phiên bản cấu hình — không gửi nội dung chat hay tài liệu riêng)
              </span>
            </label>
            {includeDiagnostics && (
              <div className={styles.traceMeta}>
                <span>Mã truy vết gần nhất:</span>
                <span className={styles.traceCode}>
                  {detectedTraceId || "Chưa có mã truy vết lỗi nào"}
                </span>
              </div>
            )}
          </div>

          <div className={styles.actions}>
            <div className={styles.actionGroup}>
              <Link className="text-link" href="/help" prefetch={false}>
                Mở trang FAQ đầy đủ
              </Link>
              <Link className="text-link" href="/status" prefetch={false}>
                Trạng thái hệ thống
              </Link>
            </div>
            <div className={styles.actionGroup}>
              <button type="button" className="button secondary small" onClick={onClose}>
                Đóng
              </button>
              <button type="submit" className="button small" disabled={submitting}>
                {submitting ? "Đang gửi..." : "Gửi phiếu hỗ trợ"}
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === "history" && supportCenterEnabled && (
        <div className={styles.form}>
          <div className={styles.actions}>
            <p className={styles.hint}>
              Chỉ bạn và quản trị viên có thể xem danh sách phiếu hỗ trợ của tài khoản này.
            </p>
            <button
              type="button"
              className="button secondary small"
              disabled={ticketsLoading}
              onClick={() => void loadTickets()}
            >
              {ticketsLoading ? "Đang tải..." : "Làm mới"}
            </button>
          </div>
          {ticketsError && (
            <p className={styles.feedback} role="alert" data-error="true">
              {ticketsError}
            </p>
          )}
          {!ticketsLoading && tickets.length === 0 ? (
            <p className={styles.empty}>Bạn chưa gửi phiếu báo lỗi hoặc góp ý nào.</p>
          ) : (
            <ul className={styles.ticketList}>
              {tickets.map((ticket) => (
                <li key={ticket.id} className={styles.ticketCard}>
                  <div className={styles.ticketHeader}>
                    <strong>{ticket.title}</strong>
                    <div className={styles.badges}>
                      <span className={styles.badge}>
                        {TICKET_CATEGORY_LABELS[ticket.category]}
                      </span>
                      <span
                        className={styles.badge}
                        data-tone={
                          ticket.status === "resolved"
                            ? "resolved"
                            : ticket.status === "in_progress"
                              ? "in_progress"
                              : undefined
                        }
                      >
                        {TICKET_STATUS_LABELS[ticket.status]}
                      </span>
                      {ticket.category === "bug" && (
                        <span
                          className={styles.badge}
                          data-tone={
                            ticket.severity === "critical"
                              ? "critical"
                              : ticket.severity === "high"
                                ? "high"
                                : undefined
                          }
                        >
                          {TICKET_SEVERITY_LABELS[ticket.severity]}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className={styles.hint}>{ticket.description}</p>
                  <div className={styles.traceMeta}>
                    <span>Gửi lúc {formatDate(ticket.created_at)}</span>
                    {ticket.trace_id && (
                      <span className={styles.traceCode}>trace: {ticket.trace_id}</span>
                    )}
                  </div>
                  {ticket.admin_note && (
                    <div className={styles.adminReply}>
                      <strong>Phản hồi từ đội ngũ hỗ trợ</strong>
                      <span>{ticket.admin_note}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === "faq" && (
        <div className={styles.form}>
          <input
            type="search"
            placeholder="Tìm nhanh trong câu hỏi thường gặp..."
            aria-label="Tìm nhanh trong FAQ"
            value={faqQuery}
            onChange={(event) => setFaqQuery(event.target.value)}
          />
          <div className={styles.faqList}>
            {faqResults.length === 0 ? (
              <p className={styles.empty}>
                Không có câu hỏi khớp với “{faqQuery}”. Hãy chuyển sang mục Gửi báo lỗi / Góp ý.
              </p>
            ) : (
              faqResults.map((item) => (
                <details key={item.id} className={styles.faqItem} open={Boolean(faqQuery.trim())}>
                  <summary>{item.question}</summary>
                  <p>{item.answer}</p>
                </details>
              ))
            )}
          </div>
          <div className={styles.actions}>
            <div className={styles.actionGroup}>
              <Link className="text-link" href="/help" prefetch={false}>
                Mở trang Trung tâm trợ giúp đầy đủ
              </Link>
              <Link className="text-link" href="/status" prefetch={false}>
                Xem trạng thái hệ thống
              </Link>
            </div>
            {supportCenterEnabled && (
              <button
                type="button"
                className="button small"
                onClick={() => setTab("report")}
              >
                Chuyển sang gửi báo lỗi / góp ý
              </button>
            )}
          </div>
        </div>
      )}
    </StudyModal>
  );
}
