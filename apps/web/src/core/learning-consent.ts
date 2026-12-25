import { z } from "zod";

export const LEARNING_CONSENT_VERSION = "2026-12-v1";

export type LearningConsentState = {
  decided: boolean;
  consent_version: string;
  personalization_enabled: boolean;
  accepted_at: string | null;
  revoked_at: string | null;
  updated_at: string | null;
};

export const DEFAULT_LEARNING_CONSENT: LearningConsentState = {
  decided: false,
  consent_version: LEARNING_CONSENT_VERSION,
  personalization_enabled: false,
  accepted_at: null,
  revoked_at: null,
  updated_at: null,
};

export const learningConsentUpdateSchema = z
  .object({
    enabled: z.boolean(),
    version: z.string().trim().min(3).max(32).optional(),
  })
  .strict();

export const LEARNING_CONSENT_SECTIONS = [
  {
    id: "purpose",
    title: "1. Mục đích duy nhất: Tối ưu trải nghiệm và hiệu quả học tập",
    points: [
      "Dữ liệu quá trình học tập chỉ được dùng để cá nhân hóa lộ trình học của chính bạn: phân loại lỗi ngộ nhận (tự tin cao nhưng sai), phát hiện câu đoán trúng còn mong manh, gợi ý bước học tiếp theo, ưu tiên thẻ ghi nhớ FSRS và điều chỉnh trọng tâm gợi ý Socratic của trợ giảng AI.",
      "LearnStep cam kết không bán, không chia sẻ dữ liệu học tập cho bên thứ ba, không dùng cho quảng cáo và không chấm điểm xếp hạng công khai so sánh giữa các người học.",
    ],
  },
  {
    id: "scope",
    title: "2. Phạm vi dữ liệu thu thập khi bạn bật cá nhân hóa",
    points: [
      "Mức độ tự tin 2 mốc (Chưa chắc / Chắc chắn) bạn chọn kèm từng câu hỏi kiểm tra hoặc luyện tập.",
      "Thống kê kết quả theo mức độ câu hỏi (Dễ / Trung bình / Khó), trạng thái hoàn thành bài kiểm tra theo mốc thời gian cố định và tần suất quên thẻ ghi nhớ FSRS.",
      "Các câu làm sai hoặc đoán trúng dùng để tạo thẻ củng cố và gợi ý ôn tập riêng cho tài khoản của bạn.",
    ],
  },
  {
    id: "control",
    title: "3. Quyền kiểm soát và bảo mật dữ liệu của bạn",
    points: [
      "Toàn bộ dữ liệu học tập được cô lập theo từng tài khoản bằng cơ chế kiểm soát truy cập theo dòng (Row-Level Security) trên cơ sở dữ liệu.",
      "Việc bật cá nhân hóa hoàn toàn tự nguyện. Nếu bạn từ chối, bạn vẫn sử dụng đầy đủ bài giảng, bài kiểm tra qua bài, trợ giảng AI và thẻ ghi nhớ ở chế độ tiêu chuẩn.",
      "Bạn có thể bật lại, tắt đi hoặc xóa toàn bộ dữ liệu độ tự tin đã thu thập bất kỳ lúc nào trong mục Hồ sơ và cài đặt.",
    ],
  },
] as const;
