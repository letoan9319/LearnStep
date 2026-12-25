"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { searchFaqItems } from "@/core/help-center";
import { collectOptInDiagnostics, getLatestTraceId } from "@/core/recent-traces";
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_SEVERITIES,
  type SupportTicket,
  type SupportTicketCategory,
  type SupportTicketSeverity,
  type SupportTicketStatus,
} from "@/core/support-types";
import { workspaceApi, WorkspaceApiError } from "@/core/workspace-api";
import { useFeatureFlags } from "./feature-flag-provider";
import { StudyModal } from "./study-modal";
import styles from "./support-dialog.module.css";

export type SupportDialogTab = "report" | "history" | "faq";

const USER_CATEGORY_META: Record<
  SupportTicketCategory,
  {
    label: string;
    hint: string;
    titlePlaceholder: string;
    descriptionLabel: string;
    descriptionPlaceholder: string;
  }
> = {
  bug: {
    label: "Gặp sự cố",
    hint: "Trang lỗi, không tải được hoặc hoạt động sai",
    titlePlaceholder: "Ví dụ: Không mở được trang giáo trình khi bấm vào trích dẫn",
    descriptionLabel: "Chuyện gì đã xảy ra?",
    descriptionPlaceholder:
      "Kể ngắn gọn điều bạn đang làm và lỗi hiển thị trên màn hình (nếu có)...",
  },
  content_issue: {
    label: "Sai nội dung bài học",
    hint: "Nhầm đáp án, sai công thức hoặc tài liệu",
    titlePlaceholder: "Ví dụ: Câu 4 bài đạo hàm bị nhầm đáp án đúng",
    descriptionLabel: "Nội dung nào chưa chính xác?",
    descriptionPlaceholder:
      "Cho biết tên môn, tên bài hoặc câu hỏi và chỗ bạn thấy chưa đúng...",
  },
  ux_feedback: {
    label: "Góp ý giao diện",
    hint: "Chỗ khó dùng, bố cục lệch hoặc bất tiện",
    titlePlaceholder: "Ví dụ: Nút nộp bài trên điện thoại hơi khó bấm",
    descriptionLabel: "Bạn muốn cải thiện điểm nào?",
    descriptionPlaceholder: "Chia sẻ điều khiến bạn thấy bất tiện khi sử dụng...",
  },
  feature_request: {
    label: "Đề xuất tính năng",
    hint: "Ý tưởng giúp việc học hiệu quả hơn",
    titlePlaceholder: "Ví dụ: Thêm phím tắt chuyển nhanh giữa các thẻ ghi nhớ",
    descriptionLabel: "Bạn muốn tính năng này giúp gì?",
    descriptionPlaceholder:
      "Mô tả ý tưởng hoặc tình huống học tập bạn muốn LearnStep hỗ trợ thêm...",
  },
};

const USER_IMPACT_LABELS: Record<SupportTicketSeverity, string> = {
  low: "Không gấp",
  medium: "Hơi bất tiện",
  high: "Cản trở việc học",
  critical: "Không thể học tiếp",
};

const USER_STATUS_LABELS: Record<SupportTicketStatus, string> = {
  open: "Đã nhận",
  triaged: "Đang xem xét",
  in_progress: "Đang xử lý",
  resolved: "Đã xong",
  wont_fix: "Đã đóng",
};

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
  const [includeDiagnostics, setIncludeDiagnostics] = useState(
    initialCategory === "bug" || initialCategory === "content_issue",
  );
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

  const activeCategoryMeta = USER_CATEGORY_META[category];

  useEffect(() => {
    if (!open) return;
    setTab(supportCenterEnabled ? initialTab : "faq");
    setCategory(initialCategory);
    setIncludeDiagnostics(initialCategory === "bug" || initialCategory === "content_issue");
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
          : "Chưa tải được lịch sử phản hồi của bạn.",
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
      setFeedback({ error: true, message: "Hãy nhập tóm tắt ngắn từ 3 ký tự trở lên." });
      return;
    }
    if (cleanDesc.length < 10) {
      setFeedback({
        error: true,
        message: "Hãy mô tả rõ hơn một chút (ít nhất 10 ký tự) để chúng tôi hiểu vấn đề.",
      });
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
        message:
          "Cảm ơn bạn đã gửi phản hồi. Bạn có thể xem tiến độ và lời nhắn từ đội ngũ trong mục Lịch sử gửi.",
      });
    } catch (reason) {
      setFeedback({
        error: true,
        message:
          reason instanceof WorkspaceApiError
            ? reason.message
            : "Chưa gửi được phản hồi lúc này. Bạn vui lòng thử lại sau ít phút.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title="Hỗ trợ & Góp ý"
      subtitle="Gửi góp ý, báo sự cố hoặc xem nhanh các câu hỏi thường gặp."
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
              Gửi phản hồi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={styles.tabBtn}
              data-active={tab === "history"}
              onClick={() => setTab("history")}
            >
              Lịch sử gửi {tickets.length > 0 ? `(${tickets.length})` : ""}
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
          Câu hỏi thường gặp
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

          <div className={styles.field}>
            <span className={styles.fieldHeading} id="support-category-label">
              Bạn đang cần hỗ trợ điều gì?
            </span>
            <div
              className={styles.categoryGrid}
              role="group"
              aria-labelledby="support-category-label"
            >
              {SUPPORT_TICKET_CATEGORIES.map((item) => {
                const meta = USER_CATEGORY_META[item];
                const selected = category === item;
                return (
                  <button
                    key={item}
                    type="button"
                    className={styles.categoryCard}
                    aria-pressed={selected}
                    data-active={selected}
                    onClick={() => {
                      setCategory(item);
                      setIncludeDiagnostics(item === "bug" || item === "content_issue");
                    }}
                  >
                    <strong>{meta.label}</strong>
                    <span>{meta.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className={styles.field}>
            <label htmlFor="support-title">Tóm tắt ngắn</label>
            <input
              id="support-title"
              type="text"
              required
              minLength={3}
              maxLength={160}
              placeholder={activeCategoryMeta.titlePlaceholder}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="support-description">{activeCategoryMeta.descriptionLabel}</label>
            <textarea
              id="support-description"
              required
              rows={4}
              minLength={10}
              maxLength={4000}
              placeholder={activeCategoryMeta.descriptionPlaceholder}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          {(category === "bug" || category === "content_issue") && (
            <details className={styles.moreDetails}>
              <summary className={styles.moreSummary}>
                Thêm chi tiết để chúng tôi xử lý nhanh hơn (không bắt buộc)
              </summary>
              <div className={styles.moreBody}>
                <div className={styles.field}>
                  <span className={styles.fieldHeading} id="support-impact-label">
                    Mức độ ảnh hưởng đến việc học của bạn
                  </span>
                  <div
                    className={styles.impactRow}
                    role="group"
                    aria-labelledby="support-impact-label"
                  >
                    {SUPPORT_TICKET_SEVERITIES.map((item) => {
                      const active = severity === item;
                      return (
                        <button
                          key={item}
                          type="button"
                          className={styles.impactPill}
                          aria-pressed={active}
                          data-active={active}
                          onClick={() => setSeverity(item)}
                        >
                          {USER_IMPACT_LABELS[item]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {category === "bug" && (
                  <div className={styles.row2}>
                    <div className={styles.field}>
                      <label htmlFor="support-steps">
                        Bạn đã bấm vào đâu trước khi gặp lỗi?
                      </label>
                      <textarea
                        id="support-steps"
                        rows={3}
                        maxLength={2000}
                        placeholder={"Ví dụ:\n1. Mở bài học hoặc tài liệu...\n2. Bấm vào nút..."}
                        value={stepsToReproduce}
                        onChange={(event) => setStepsToReproduce(event.target.value)}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor="support-expected">
                        Bạn mong đợi màn hình sẽ hiện gì?
                      </label>
                      <textarea
                        id="support-expected"
                        rows={3}
                        maxLength={1500}
                        placeholder="Ví dụ: Mở đúng trang giáo trình ở phần trích dẫn"
                        value={expectedBehavior}
                        onChange={(event) => setExpectedBehavior(event.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            </details>
          )}

          <div className={styles.diagBox}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={includeDiagnostics}
                onChange={(event) => setIncludeDiagnostics(event.target.checked)}
              />
              <span className={styles.checkCopy}>
                <strong>
                  Tự động gửi kèm thông tin trang hiện tại để đội ngũ tìm lỗi nhanh hơn
                </strong>
                <span className={styles.hint}>
                  Chỉ gửi địa chỉ trang đang mở, cỡ màn hình và mã lỗi hệ thống. Không gửi nội dung hội thoại hay tài liệu cá nhân của bạn.
                </span>
              </span>
            </label>
          </div>

          <div className={styles.actions}>
            <div className={styles.actionGroup}>
              <Link className="text-link" href="/help" prefetch={false}>
                Trung tâm trợ giúp
              </Link>
              <Link className="text-link" href="/status" prefetch={false}>
                Trạng thái hệ thống
              </Link>
            </div>
            <button type="submit" className="button small" disabled={submitting}>
              {submitting ? "Đang gửi..." : "Gửi phản hồi"}
            </button>
          </div>
        </form>
      )}

      {tab === "history" && supportCenterEnabled && (
        <div className={styles.form}>
          <div className={styles.actions}>
            <p className={styles.hint}>
              Chỉ bạn và đội ngũ hỗ trợ LearnStep mới xem được các phản hồi này.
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
            <p className={styles.empty}>Bạn chưa gửi góp ý hoặc báo sự cố nào.</p>
          ) : (
            <ul className={styles.ticketList}>
              {tickets.map((ticket) => (
                <li key={ticket.id} className={styles.ticketCard}>
                  <div className={styles.ticketHeader}>
                    <strong>{ticket.title}</strong>
                    <div className={styles.badges}>
                      <span className={styles.badge}>
                        {USER_CATEGORY_META[ticket.category]?.label ?? ticket.category}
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
                        {USER_STATUS_LABELS[ticket.status] ?? ticket.status}
                      </span>
                      {ticket.category === "bug" &&
                        (ticket.severity === "high" || ticket.severity === "critical") && (
                          <span
                            className={styles.badge}
                            data-tone={ticket.severity === "critical" ? "critical" : "high"}
                          >
                            {USER_IMPACT_LABELS[ticket.severity]}
                          </span>
                        )}
                    </div>
                  </div>
                  <p className={styles.hint}>{ticket.description}</p>
                  <div className={styles.traceMeta}>
                    <span>Gửi lúc {formatDate(ticket.created_at)}</span>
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
            placeholder="Tìm nhanh câu hỏi (ví dụ: tải tài liệu, lượt hỏi AI, thẻ ghi nhớ)..."
            aria-label="Tìm nhanh câu hỏi thường gặp"
            value={faqQuery}
            onChange={(event) => setFaqQuery(event.target.value)}
          />
          <div className={styles.faqList}>
            {faqResults.length === 0 ? (
              <p className={styles.empty}>
                Không có câu hỏi khớp với “{faqQuery}”. Bạn hãy chuyển sang mục Gửi phản hồi để hỏi trực tiếp đội ngũ nhé.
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
                Mở Trung tâm trợ giúp
              </Link>
              <Link className="text-link" href="/status" prefetch={false}>
                Trạng thái hệ thống
              </Link>
            </div>
            {supportCenterEnabled && (
              <button
                type="button"
                className="button small"
                onClick={() => setTab("report")}
              >
                Gửi phản hồi cho chúng tôi
              </button>
            )}
          </div>
        </div>
      )}
    </StudyModal>
  );
}
