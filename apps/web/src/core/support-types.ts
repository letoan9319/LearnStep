export const SUPPORT_TICKET_CATEGORIES = [
  "bug",
  "feature_request",
  "ux_feedback",
  "content_issue",
] as const;
export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];

export const SUPPORT_TICKET_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type SupportTicketSeverity = (typeof SUPPORT_TICKET_SEVERITIES)[number];

export const SUPPORT_TICKET_STATUSES = [
  "open",
  "triaged",
  "in_progress",
  "resolved",
  "wont_fix",
] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const AI_FEEDBACK_RATINGS = ["helpful", "unhelpful"] as const;
export type AiFeedbackRating = (typeof AI_FEEDBACK_RATINGS)[number];

export const AI_FEEDBACK_REASONS = [
  "hallucination",
  "wrong_citation",
  "spoiled_socratic",
  "formatting_latex",
  "incomplete_or_slow",
  "other",
] as const;
export type AiFeedbackReason = (typeof AI_FEEDBACK_REASONS)[number];

export const AI_FEEDBACK_REVIEW_STATUSES = [
  "pending",
  "verified_issue",
  "dismissed",
  "fixed",
] as const;
export type AiFeedbackReviewStatus = (typeof AI_FEEDBACK_REVIEW_STATUSES)[number];

export const ANNOUNCEMENT_SEVERITIES = [
  "info",
  "warning",
  "incident",
  "maintenance",
] as const;
export type AnnouncementSeverity = (typeof ANNOUNCEMENT_SEVERITIES)[number];

export const SYSTEM_SERVICE_KEYS = [
  "ai_tutor",
  "document_ocr",
  "storage",
  "studio",
  "web",
] as const;
export type SystemServiceKey = (typeof SYSTEM_SERVICE_KEYS)[number];

export type SupportTicket = {
  id: string;
  category: SupportTicketCategory;
  severity: SupportTicketSeverity;
  status: SupportTicketStatus;
  title: string;
  description: string;
  expected_behavior: string | null;
  steps_to_reproduce: string | null;
  page_path: string | null;
  trace_id: string | null;
  admin_note: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AdminSupportTicket = SupportTicket & {
  user_id: string;
  reporter_username: string | null;
  diagnostics: Record<string, unknown> | null;
  resolved_by: string | null;
  resolved_by_username: string | null;
};

export type AdminSupportTicketsResponse = {
  counts: {
    open: number;
    triaged: number;
    in_progress: number;
    resolved: number;
    wont_fix: number;
    total: number;
  };
  items: AdminSupportTicket[];
};

export type ConversationAiFeedbackItem = {
  message_id: string;
  rating: AiFeedbackRating;
  reason: AiFeedbackReason | null;
  comment: string | null;
  updated_at: string;
};

export type AdminAiFeedbackItem = {
  id: string;
  user_id: string;
  reporter_username: string | null;
  conversation_id: string;
  message_id: string;
  rating: AiFeedbackRating;
  reason: AiFeedbackReason | null;
  comment: string | null;
  generation_provider: string | null;
  trace_id: string | null;
  review_status: AiFeedbackReviewStatus;
  reviewed_at: string | null;
  answer_preview: string;
  created_at: string;
  updated_at: string;
};

export type AdminAiFeedbackSummary = {
  window_days: number;
  totals: {
    total: number;
    helpful: number;
    unhelpful: number;
    pending_review: number;
    helpful_rate: number;
  };
  reasons: Array<{ reason: string; count: number }>;
  items: AdminAiFeedbackItem[];
};

export type SystemAnnouncement = {
  id: string;
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  affected_services: SystemServiceKey[];
  is_active?: boolean;
  starts_at: string;
  ends_at: string | null;
  created_by?: string | null;
  created_by_username?: string | null;
  created_at: string;
  updated_at?: string;
};

export type ServiceHealthState = "operational" | "degraded" | "maintenance";

export type PublicServiceStatusItem = {
  key: SystemServiceKey;
  label: string;
  state: ServiceHealthState;
  summary: string;
};

export type PublicSystemStatus = {
  checked_at: string;
  overall: ServiceHealthState;
  announcements_enabled: boolean;
  services: PublicServiceStatusItem[];
  announcements: SystemAnnouncement[];
};

export const TICKET_CATEGORY_LABELS: Record<SupportTicketCategory, string> = {
  bug: "Báo lỗi kỹ thuật",
  feature_request: "Đề xuất tính năng",
  ux_feedback: "Góp ý trải nghiệm",
  content_issue: "Báo sai nội dung học liệu",
};

export const TICKET_SEVERITY_LABELS: Record<SupportTicketSeverity, string> = {
  low: "Thấp",
  medium: "Trung bình",
  high: "Cao",
  critical: "Nghiêm trọng",
};

export const TICKET_STATUS_LABELS: Record<SupportTicketStatus, string> = {
  open: "Mới tiếp nhận",
  triaged: "Đã phân loại",
  in_progress: "Đang xử lý",
  resolved: "Đã khắc phục",
  wont_fix: "Không áp dụng",
};

export const AI_FEEDBACK_REASON_LABELS: Record<AiFeedbackReason, string> = {
  hallucination: "Sai kiến thức / Ảo giác",
  wrong_citation: "Trích dẫn sai nguồn",
  spoiled_socratic: "Lộ đáp án thay vì gợi ý Socratic",
  formatting_latex: "Lỗi công thức LaTeX / đồ thị",
  incomplete_or_slow: "Trả lời chậm hoặc bị ngắt",
  other: "Lý do khác",
};

export const AI_FEEDBACK_REVIEW_LABELS: Record<AiFeedbackReviewStatus, string> = {
  pending: "Chờ kiểm duyệt",
  verified_issue: "Đã xác nhận lỗi",
  dismissed: "Không phải lỗi",
  fixed: "Đã cải thiện",
};

export const ANNOUNCEMENT_SEVERITY_LABELS: Record<AnnouncementSeverity, string> = {
  info: "Thông tin",
  warning: "Cảnh báo",
  incident: "Sự cố dịch vụ",
  maintenance: "Bảo trì hệ thống",
};

export const SERVICE_LABELS: Record<SystemServiceKey, string> = {
  web: "Ứng dụng web & API",
  ai_tutor: "Trợ giảng AI",
  document_ocr: "Xử lý tài liệu & OCR",
  storage: "Lưu trữ tệp học tập",
  studio: "Study Studio (Video & Quiz)",
};
