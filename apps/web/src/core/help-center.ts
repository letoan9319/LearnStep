import { normalizeSearch } from "./document-catalog";

export const FAQ_CATEGORIES = [
  { id: "all", label: "Tất cả chủ đề" },
  { id: "getting_started", label: "Tài liệu & OCR" },
  { id: "ai_tutor", label: "Trợ giảng AI & Socratic" },
  { id: "study_tools", label: "Kế hoạch, FSRS & Studio" },
  { id: "groups_classes", label: "Nhóm học & Lớp học phần" },
  { id: "quota_privacy", label: "Hạn mức, Trạng thái & Bảo mật" },
] as const;

export type FaqCategoryId = (typeof FAQ_CATEGORIES)[number]["id"];
export type FaqTopicCategoryId = Exclude<FaqCategoryId, "all">;

export type FaqItem = {
  id: string;
  category: FaqTopicCategoryId;
  question: string;
  answer: string;
  keywords: readonly string[];
  actionHref?: string;
  actionLabel?: string;
};

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: "doc-upload-limits",
    category: "getting_started",
    question: "LearnStep hỗ trợ định dạng và dung lượng tài liệu nào?",
    answer:
      "Bạn có thể tải lên giáo trình, bài giảng hoặc bài tập định dạng PDF và DOCX với dung lượng tối đa 20 MB mỗi tệp (tối đa 20 tài liệu cá nhân mỗi tài khoản). Với ảnh chụp đề bài dán trực tiếp trong khung hỏi đáp, hệ thống hỗ trợ PNG, JPEG và WebP tối đa 3 MB.",
    keywords: ["pdf", "docx", "20 mb", "3 mb", "dung luong", "tai len", "upload", "gioi han"],
    actionHref: "/study?library=personal",
    actionLabel: "Mở thư viện cá nhân",
  },
  {
    id: "doc-queued-offline",
    category: "getting_started",
    question: "Vì sao tài liệu mới tải lên hiển thị trạng thái chờ xử lý?",
    answer:
      "Quá trình tách trang, nhận dạng công thức (OCR) và lập chỉ mục tài liệu PDF/DOCX do máy xử lý nền (worker) đảm nhiệm. Nếu worker cục bộ đang tạm nghỉ, tệp của bạn vẫn được lưu an toàn và sẽ tự động xử lý ngay khi worker trực tuyến trở lại. Trong lúc chờ, bạn vẫn có thể hỏi trợ giảng từ kho tài liệu chung đã sẵn sàng.",
    keywords: ["cho xu ly", "queued", "worker", "offline", "ocr", "lap chi muc", "khong thay ready"],
    actionHref: "/status",
    actionLabel: "Kiểm tra trạng thái dịch vụ",
  },
  {
    id: "doc-shared-vs-personal",
    category: "getting_started",
    question: "Kho tài liệu chung và Tài liệu cá nhân khác nhau như thế nào?",
    answer:
      "Tài liệu cá nhân chỉ thuộc về riêng bạn (bảo vệ bằng phân quyền dữ liệu theo tài khoản) và không ai khác xem được trừ khi bạn tự chia sẻ vào nhóm học. Kho tài liệu chung gồm các giáo trình Giải tích, Đại số tuyến tính và Vật lý đã được kiểm duyệt sẵn để mọi người học sử dụng ngay.",
    keywords: ["kho chung", "tai lieu ca nhan", "rieng tu", "chia se", "giao trinh"],
    actionHref: "/study?library=knowledge",
    actionLabel: "Xem kho tài liệu chung",
  },
  {
    id: "ai-select-sources",
    category: "ai_tutor",
    question: "Làm sao để trợ giảng AI trả lời đúng theo giáo trình của tôi?",
    answer:
      "Trước khi đặt câu hỏi, hãy chọn từ 1 đến 5 tài liệu cùng môn học ở bảng nguồn bên cạnh. Khi có nguồn đã chọn, trợ giảng sẽ tìm đoạn liên quan trong giáo trình và đính kèm trích dẫn dạng [1], [2] để bạn bấm mở đúng trang tài liệu và đối chiếu.",
    keywords: ["trich dan", "nguon", "chon tai lieu", "rag", "giao trinh", "doi chieu"],
    actionHref: "/study",
    actionLabel: "Mở trợ giảng AI",
  },
  {
    id: "ai-socratic-mode",
    category: "ai_tutor",
    question: "Thang gợi ý Socratic hoạt động như thế nào?",
    answer:
      "Thay vì đưa ngay đáp án cuối cùng, LearnStep dẫn dắt theo từng bước gợi ý (nêu hướng tiếp cận, tách bước trung gian, rồi mới tổng hợp lời giải) để bạn thực sự hiểu bản chất bài toán. Dưới mỗi câu trả lời bạn có thể chọn 'Tôi thử hướng này...', 'Gợi ý thêm 1 bước' hoặc 'Ví dụ tương tự đổi số'.",
    keywords: ["socratic", "goi y", "lo dap an", "tung buoc", "thang goi y"],
  },
  {
    id: "ai-wrong-answer-feedback",
    category: "ai_tutor",
    question: "Tôi nên làm gì nếu trợ giảng AI giải sai, trích dẫn nhầm hoặc lỗi công thức LaTeX?",
    answer:
      "Hãy bấm nút 'Chưa ổn' ngay bên dưới câu trả lời đó và chọn đúng nguyên nhân (Sai kiến thức, Trích dẫn sai nguồn, Lộ đáp án Socratic, Lỗi công thức LaTeX hoặc Chậm/bị ngắt). Đánh giá của bạn sẽ được đưa vào hàng đợi kiểm duyệt để đội ngũ cải thiện chất lượng lời giải và kho tài liệu.",
    keywords: ["sai kien thuc", "ao giac", "hallucination", "latex", "danh gia", "chua on", "bao sai"],
  },
  {
    id: "ai-temp-chat",
    category: "ai_tutor",
    question: "Hội thoại tạm thời (Temporary chat) có lưu vào lịch sử không?",
    answer:
      "Hội thoại tạm thời được tự động dọn dẹp sau phiên học và không ghim lâu dài trong danh sách lịch sử của bạn. Nếu muốn giữ lại lời giải và thẻ nhớ để ôn tập về sau, hãy tắt chế độ hội thoại tạm thời trước khi hỏi.",
    keywords: ["tam thoi", "temporary", "lich su", "tu dong xoa", "luu hoi thoai"],
  },
  {
    id: "tools-fsrs-cards",
    category: "study_tools",
    question: "Thẻ ghi nhớ (Flashcards) và lịch ôn FSRS hoạt động ra sao?",
    answer:
      "Mỗi thẻ ghi nhớ trong Kế hoạch học tập tự động tính ngày ôn tiếp theo dựa trên mức độ nhớ của bạn (Quên, Khó, Tốt, Dễ) theo thuật toán lặp lại ngắt quãng FSRS. Mỗi kế hoạch hỗ trợ tối đa 500 thẻ và mỗi tài khoản tối đa 5.000 thẻ.",
    keywords: ["flashcard", "the nho", "fsrs", "on tap", "gioi han the", "ke hoach"],
  },
  {
    id: "tools-studio-video",
    category: "study_tools",
    question: "Vì sao tạo video bài giảng trong Studio cần chờ lâu hơn hoặc tạm khóa?",
    answer:
      "Study Studio có thể sinh flashcards, quiz và mindmap rất nhanh, nhưng tạo video bài giảng cần máy xử lý có GPU chuyên dụng để dựng hình và lồng tiếng. Mỗi tài khoản chạy tối đa 1 tác vụ video cùng lúc (và tổng tối đa 200 sản phẩm trong Studio).",
    keywords: ["studio", "video", "gpu", "flashcards", "quiz", "mindmap", "cho lau"],
  },
  {
    id: "groups-join-section",
    category: "groups_classes",
    question: "Làm thế nào để tham gia Lớp học phần của giảng viên?",
    answer:
      "Mở mục Nhóm học & Lớp học phần trong thanh bên trái, nhập mã tham gia (join code) do giảng viên cung cấp. Sau khi vào lớp, bạn sẽ truy cập được học liệu riêng của lớp, danh sách bài tập và kênh trao đổi của lớp (tối đa 200 thành viên mỗi lớp).",
    keywords: ["lop hoc phan", "ma tham gia", "join code", "giang vien", "bai tap", "nhom hoc"],
  },
  {
    id: "quota-ai-limits",
    category: "quota_privacy",
    question: "Hạn mức lượt hỏi AI được tính và làm mới khi nào?",
    answer:
      "Để đảm bảo tốc độ ổn định cho mọi người học, hệ thống áp dụng 3 lớp hạn mức: tối đa 1 yêu cầu mỗi 5 giây (chống gửi dồn), 50 lượt trong 5 giờ gần nhất và 100 lượt mỗi ngày. Hạn mức ngày tự động làm mới lúc 00:00 theo giờ Việt Nam (Asia/Ho_Chi_Minh). Bạn có thể xem số lượt còn lại ngay trên thanh công cụ.",
    keywords: ["han muc", "quota", "rate limit", "50 luot", "100 luot", "00:00", "reset", "429"],
  },
  {
    id: "privacy-data-protection",
    category: "quota_privacy",
    question: "Tài liệu cá nhân và lịch sử học của tôi có được giữ riêng tư không?",
    answer:
      "Có. Toàn bộ tài liệu cá nhân, hội thoại, thẻ ghi nhớ và phiếu hỗ trợ của bạn được bảo vệ bằng cơ chế kiểm soát truy cập theo từng dòng (Row-Level Security) trên cơ sở dữ liệu — người dùng khác không thể đọc hoặc sửa dữ liệu của bạn. Khi bạn gửi báo lỗi kỹ thuật, hệ thống chỉ đính kèm mã truy vết (trace_id) và kích thước màn hình nếu bạn chủ động bật tùy chọn gửi kèm chẩn đoán, tuyệt đối không tự động gửi nội dung hội thoại riêng tư.",
    keywords: ["quyen rieng tu", "bao mat", "rls", "trace_id", "chan doan", "du lieu ca nhan"],
  },
  {
    id: "bug-report-trace-id",
    category: "quota_privacy",
    question: "Mã truy vết (trace_id) là gì và vì sao nên gửi kèm khi báo lỗi?",
    answer:
      "Mỗi yêu cầu gửi tới máy chủ LearnStep đều có một mã truy vết duy nhất (trace_id). Khi gặp lỗi tải trang hoặc lỗi AI, việc giữ tùy chọn 'Đính kèm ngữ cảnh chẩn đoán' trong biểu mẫu Báo lỗi sẽ giúp quản trị viên tra cứu đúng nhật ký kỹ thuật của yêu cầu bị lỗi và xử lý nhanh hơn mà không cần bạn chụp lại nhiều thông tin phức tạp.",
    keywords: ["trace_id", "bao loi", "bug report", "ma su co", "chan doan", "ho tro"],
    actionHref: "/status",
    actionLabel: "Xem trạng thái hệ thống",
  },
];

export function searchFaqItems(
  query: string,
  category: FaqCategoryId = "all",
): FaqItem[] {
  const normalizedQuery = normalizeSearch(query);
  const terms = normalizedQuery ? normalizedQuery.split(" ").filter(Boolean) : [];

  return FAQ_ITEMS.filter((item) => {
    if (category !== "all" && item.category !== category) return false;
    if (terms.length === 0) return true;
    const haystack = normalizeSearch(
      [item.question, item.answer, ...item.keywords].join(" "),
    );
    return terms.every((term) => haystack.includes(term));
  });
}
