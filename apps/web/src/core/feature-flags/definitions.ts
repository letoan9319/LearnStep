import type { AppRole } from "@/core/roles";

export const FEATURE_FLAG_KEYS = [
  "ops.direct_deploy_chat",
  "ops.chat_web_search",
  "ops.question_image_ocr",
  "ops.studio_video",
  "ops.r2_uploads",
  "ops.course_ai_exam",
  "feature.study_studio",
  "feature.document_annotations",
  "feature.course_diagnostic",
  "feature.learning_insights",
  "feature.course_sections",
  "feature.study_groups",
  "feature.direct_messages",
  "feature.support_center",
  "feature.ai_message_feedback",
  "feature.system_announcements",
  "feature.learning_personalization",
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

export type FeatureFlagCategory =
  | "ops_kill_switch"
  | "release"
  | "permission"
  | "experiment";

export type FlagEvaluationReason =
  | "ENV_OVERRIDE"
  | "AUTO_KILL_SWITCH"
  | "DISABLED"
  | "DENY_LIST"
  | "ALLOW_LIST"
  | "ROLE_MISMATCH"
  | "DEFAULT_ON"
  | "ROLLOUT_0"
  | "ROLLOUT_INCLUDED"
  | "ROLLOUT_EXCLUDED"
  | "FALLBACK_DEFAULT";

export type FeatureFlagRule = {
  id: string;
  key: FeatureFlagKey;
  name: string;
  description: string;
  category: FeatureFlagCategory;
  enabled: boolean;
  rollout_percentage: number;
  allowed_roles: AppRole[];
  allow_user_ids: string[];
  deny_user_ids: string[];
  owner: string;
  expires_at: string | null;
  auto_kill_enabled: boolean;
  auto_kill_threshold: number;
  auto_kill_min_samples: number;
  auto_kill_window_minutes: number;
  tripped_at: string | null;
  tripped_reason: string | null;
  version: number;
  last_evaluated_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type FeatureFlagAdminItem = FeatureFlagRule & {
  eval_count_24h: number;
  request_count_24h: number;
  server_error_count_24h: number;
  client_error_count_24h: number;
  error_rate_24h: number;
  is_stale: boolean;
};

export type FlagEvaluationContext = {
  userId?: string | null;
  roles?: ReadonlyArray<string> | null;
};

export type FlagEvaluationResult = {
  key: FeatureFlagKey;
  enabled: boolean;
  reason: FlagEvaluationReason;
  version: number;
};

export type EvaluatedFeatureFlags = {
  flags: Record<FeatureFlagKey, boolean>;
  reasons: Record<FeatureFlagKey, FlagEvaluationReason>;
  version: number;
};

const FEATURE_FLAG_KEY_SET: ReadonlySet<string> = new Set(FEATURE_FLAG_KEYS);

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return FEATURE_FLAG_KEY_SET.has(value);
}

export const DEFAULT_FEATURE_FLAGS: Record<FeatureFlagKey, boolean> = {
  "ops.direct_deploy_chat": true,
  "ops.chat_web_search": true,
  "ops.question_image_ocr": true,
  "ops.studio_video": true,
  "ops.r2_uploads": true,
  "ops.course_ai_exam": true,
  "feature.study_studio": true,
  "feature.document_annotations": true,
  "feature.course_diagnostic": true,
  "feature.learning_insights": true,
  "feature.course_sections": true,
  "feature.study_groups": true,
  "feature.direct_messages": true,
  "feature.support_center": true,
  "feature.ai_message_feedback": true,
  "feature.system_announcements": true,
  "feature.learning_personalization": true,
};

export const FEATURE_FLAG_META: Record<
  FeatureFlagKey,
  { name: string; category: FeatureFlagCategory; disabledMessage: string }
> = {
  "ops.direct_deploy_chat": {
    name: "Direct Deploy Chat",
    category: "ops_kill_switch",
    disabledMessage:
      "Chế độ gọi AI trực tiếp đang tạm ngưng bảo trì. Yêu cầu sẽ được chuyển qua worker xử lý nếu sẵn sàng.",
  },
  "ops.chat_web_search": {
    name: "Chat Web Search",
    category: "ops_kill_switch",
    disabledMessage:
      "Tìm kiếm web đang tạm ngưng bảo trì. Hệ thống chỉ trả lời dựa trên kho tài liệu đã kiểm chứng.",
  },
  "ops.question_image_ocr": {
    name: "Question Image OCR",
    category: "ops_kill_switch",
    disabledMessage:
      "Tính năng gửi ảnh đề bài và OCR đang tạm ngưng để bảo trì. Vui lòng nhập văn bản câu hỏi.",
  },
  "ops.studio_video": {
    name: "Studio Video Pipeline",
    category: "ops_kill_switch",
    disabledMessage:
      "Tính năng tạo video bài giảng Studio đang tạm ngưng bảo trì. Vui lòng thử lại sau.",
  },
  "ops.r2_uploads": {
    name: "Cloudflare R2 Uploads",
    category: "ops_kill_switch",
    disabledMessage:
      "Tính năng tải tệp mới đang tạm khóa để bảo trì lưu trữ. Bạn vẫn có thể đọc các tài liệu hiện có.",
  },
  "ops.course_ai_exam": {
    name: "Course AI Exam Generator",
    category: "ops_kill_switch",
    disabledMessage:
      "Tính năng sinh đề kiểm tra 20 câu bằng AI đang tạm ngưng bảo trì. Vui lòng thử lại sau.",
  },
  "feature.study_studio": {
    name: "Study Studio",
    category: "release",
    disabledMessage:
      "Không gian Studio đang tạm ẩn để bảo trì hoặc chưa được mở cho tài khoản của bạn.",
  },
  "feature.document_annotations": {
    name: "Document Annotations",
    category: "release",
    disabledMessage:
      "Tính năng ghi chú trực tiếp trên PDF đang tạm ngưng bảo trì.",
  },
  "feature.course_diagnostic": {
    name: "Course Diagnostic Test",
    category: "release",
    disabledMessage:
      "Bài kiểm tra chẩn đoán đầu vào đang tạm ngưng bảo trì.",
  },
  "feature.learning_insights": {
    name: "Learning Insights & Focus",
    category: "release",
    disabledMessage:
      "Bảng phân tích học tập và phiên tập trung đang tạm ngưng bảo trì.",
  },
  "feature.course_sections": {
    name: "Course Sections & Assignments",
    category: "permission",
    disabledMessage:
      "Tính năng học phần và bài tập lớp học hiện chưa được mở cho tài khoản của bạn.",
  },
  "feature.study_groups": {
    name: "Study Groups",
    category: "release",
    disabledMessage:
      "Tính năng nhóm học tập cộng đồng đang tạm ngưng bảo trì.",
  },
  "feature.direct_messages": {
    name: "Direct Messages",
    category: "release",
    disabledMessage:
      "Tính năng nhắn tin trực tiếp đang tạm ngưng bảo trì.",
  },
  "feature.support_center": {
    name: "Support Center & Tickets",
    category: "release",
    disabledMessage:
      "Chức năng gửi báo lỗi và góp ý hiện đang tạm ngưng bảo trì. Vui lòng thử lại sau.",
  },
  "feature.ai_message_feedback": {
    name: "AI Answer Quality Feedback",
    category: "release",
    disabledMessage:
      "Chức năng đánh giá câu trả lời AI hiện đang tạm ngưng bảo trì.",
  },
  "feature.system_announcements": {
    name: "System Announcements Banner",
    category: "release",
    disabledMessage:
      "Thông báo hệ thống đang tạm ẩn.",
  },
  "feature.learning_personalization": {
    name: "Learning Personalization & 2x2 Calibration",
    category: "release",
    disabledMessage:
      "Tính năng cá nhân hóa học tập và độ tự tin hiện đang tạm ngưng bảo trì.",
  },
};
