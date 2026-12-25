import { normalizeSearch } from "./document-catalog";

export const FAQ_CATEGORIES = [
  { id: "all", label: "Tất cả chủ đề" },
  { id: "getting_started", label: "Tài liệu học tập" },
  { id: "ai_tutor", label: "Trợ giảng AI" },
  { id: "study_tools", label: "Kế hoạch, Thẻ nhớ & Studio" },
  { id: "groups_classes", label: "Nhóm học & Lớp học phần" },
  { id: "quota_privacy", label: "Lượt hỏi AI & Quyền riêng tư" },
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
      "Bạn có thể tải lên giáo trình, bài giảng hoặc bài tập định dạng PDF và DOCX với dung lượng tối đa 20 MB mỗi tệp (tối đa 20 tài liệu cá nhân mỗi tài khoản). Với ảnh chụp đề bài dán trực tiếp vào khung hỏi đáp, hệ thống hỗ trợ PNG, JPEG và WebP tối đa 3 MB.",
    keywords: ["pdf", "docx", "20 mb", "3 mb", "dung luong", "tai len", "upload", "gioi han"],
    actionHref: "/study?library=personal",
    actionLabel: "Mở thư viện cá nhân",
  },
  {
    id: "doc-queued-offline",
    category: "getting_started",
    question: "Vì sao tài liệu mới tải lên hiển thị trạng thái chờ xử lý?",
    answer:
      "Sau khi tải lên, hệ thống cần đọc nội dung và nhận dạng công thức trong tệp PDF/DOCX trước khi trợ giảng sử dụng được. Nếu máy chủ xử lý tài liệu đang bận hoặc tạm nghỉ, tệp của bạn vẫn được lưu an toàn và sẽ tự động xử lý ngay khi hệ thống sẵn sàng. Trong lúc chờ, bạn vẫn có thể hỏi trợ giảng từ kho giáo trình chung.",
    keywords: ["cho xu ly", "queued", "worker", "offline", "ocr", "lap chi muc", "khong thay ready"],
    actionHref: "/status",
    actionLabel: "Xem trạng thái hệ thống",
  },
  {
    id: "doc-shared-vs-personal",
    category: "getting_started",
    question: "Kho tài liệu chung và Tài liệu cá nhân khác nhau như thế nào?",
    answer:
      "Tài liệu cá nhân chỉ riêng bạn xem được và không ai khác có thể truy cập trừ khi bạn chủ động chia sẻ vào nhóm học. Kho tài liệu chung gồm các giáo trình Giải tích, Đại số tuyến tính và Vật lý đã được chuẩn bị sẵn để mọi người học dùng ngay.",
    keywords: ["kho chung", "tai lieu ca nhan", "rieng tu", "chia se", "giao trinh"],
    actionHref: "/study?library=knowledge",
    actionLabel: "Xem kho tài liệu chung",
  },
  {
    id: "ai-select-sources",
    category: "ai_tutor",
    question: "Làm sao để trợ giảng AI trả lời bám sát giáo trình của tôi?",
    answer:
      "Trước khi đặt câu hỏi, hãy chọn từ 1 đến 5 tài liệu cùng môn học ở bảng nguồn bên cạnh. Khi có nguồn đã chọn, trợ giảng sẽ tìm đoạn liên quan trong giáo trình và đính kèm trích dẫn để bạn bấm mở đúng trang tài liệu và đối chiếu.",
    keywords: ["trich dan", "nguon", "chon tai lieu", "rag", "giao trinh", "doi chieu"],
    actionHref: "/study",
    actionLabel: "Mở trợ giảng AI",
  },
  {
    id: "ai-socratic-mode",
    category: "ai_tutor",
    question: "Vì sao trợ giảng thường gợi ý từng bước thay vì đưa ngay đáp án?",
    answer:
      "LearnStep được thiết kế để giúp bạn hiểu bản chất bài toán thay vì chép đáp án. Trợ giảng sẽ dẫn dắt từng bước (gợi hướng làm, tách bước trung gian rồi mới tổng hợp lời giải). Dưới mỗi câu trả lời, bạn có thể bấm 'Tôi thử hướng này...', 'Gợi ý thêm 1 bước' hoặc 'Ví dụ tương tự đổi số'.",
    keywords: ["socratic", "goi y", "lo dap an", "tung buoc", "thang goi y"],
  },
  {
    id: "ai-wrong-answer-feedback",
    category: "ai_tutor",
    question: "Tôi nên làm gì nếu trợ giảng giải sai, trích dẫn nhầm hoặc lỗi công thức?",
    answer:
      "Hãy bấm nút 'Chưa ổn' ngay bên dưới câu trả lời đó và chọn lý do phù hợp (Sai kiến thức, Trích dẫn sai nguồn, Đưa đáp án ngay thay vì gợi ý, Lỗi hiển thị công thức hoặc Trả lời chậm/bị ngắt). Đánh giá của bạn sẽ giúp đội ngũ LearnStep xem xét và cải thiện chất lượng lời giải.",
    keywords: ["sai kien thuc", "ao giac", "hallucination", "latex", "danh gia", "chua on", "bao sai"],
  },
  {
    id: "ai-temp-chat",
    category: "ai_tutor",
    question: "Hội thoại tạm thời có lưu vào lịch sử không?",
    answer:
      "Hội thoại tạm thời sẽ tự động dọn dẹp sau phiên học và không lưu lâu dài trong danh sách lịch sử của bạn. Nếu muốn giữ lại lời giải và tạo thẻ nhớ để ôn tập về sau, hãy tắt chế độ hội thoại tạm thời trước khi hỏi.",
    keywords: ["tam thoi", "temporary", "lich su", "tu dong xoa", "luu hoi thoai"],
  },
  {
    id: "tools-fsrs-cards",
    category: "study_tools",
    question: "Thẻ ghi nhớ và lịch nhắc ôn hoạt động ra sao?",
    answer:
      "Mỗi thẻ ghi nhớ trong Kế hoạch học tập tự động tính ngày ôn tiếp theo dựa trên mức độ nhớ của bạn (Quên, Khó, Tốt, Dễ), giúp nhắc ôn lại đúng lúc bạn sắp quên. Mỗi kế hoạch hỗ trợ tối đa 500 thẻ và mỗi tài khoản tối đa 5.000 thẻ.",
    keywords: ["flashcard", "the nho", "fsrs", "on tap", "gioi han the", "ke hoach"],
  },
  {
    id: "tools-studio-video",
    category: "study_tools",
    question: "Vì sao tạo video bài giảng trong Studio cần chờ lâu hơn các mục khác?",
    answer:
      "Study Studio tạo thẻ nhớ, câu hỏi trắc nghiệm và sơ đồ tư duy rất nhanh, còn video bài giảng cần thời gian dựng hình và lồng tiếng nên sẽ mất vài phút hoặc tạm chờ khi máy xử lý đang bận. Mỗi tài khoản tạo tối đa 1 video cùng lúc (và tổng tối đa 200 nội dung trong Studio).",
    keywords: ["studio", "video", "gpu", "flashcards", "quiz", "mindmap", "cho lau"],
  },
  {
    id: "groups-join-section",
    category: "groups_classes",
    question: "Làm thế nào để tham gia Lớp học phần của giảng viên?",
    answer:
      "Mở mục Nhóm học & Lớp học phần ở thanh bên trái, nhập mã lớp do giảng viên cung cấp. Sau khi vào lớp, bạn sẽ xem được học liệu riêng, danh sách bài tập và kênh trao đổi của lớp (tối đa 200 thành viên mỗi lớp).",
    keywords: ["lop hoc phan", "ma tham gia", "ma lop", "join code", "giang vien", "bai tap", "nhom hoc"],
  },
  {
    id: "quota-ai-limits",
    category: "quota_privacy",
    question: "Số lượt hỏi AI được tính và làm mới khi nào?",
    answer:
      "Để trợ giảng phản hồi ổn định cho mọi người học, mỗi tài khoản có tối đa 50 lượt hỏi trong 5 giờ gần nhất và 100 lượt mỗi ngày (giữa các lần gửi cách nhau vài giây). Số lượt ngày sẽ tự động làm mới lúc 00:00 mỗi ngày theo giờ Việt Nam. Bạn có thể xem số lượt còn lại ngay trên thanh công cụ.",
    keywords: ["han muc", "quota", "rate limit", "luot hoi", "50 luot", "100 luot", "00:00", "reset", "429"],
  },
  {
    id: "privacy-data-protection",
    category: "quota_privacy",
    question: "Tài liệu cá nhân và lịch sử học của tôi có được giữ riêng tư không?",
    answer:
      "Có. Toàn bộ tài liệu cá nhân, hội thoại, thẻ ghi nhớ và phản hồi của bạn đều được bảo mật riêng theo tài khoản — người khác không thể xem hoặc chỉnh sửa. Khi bạn gửi báo sự cố, hệ thống chỉ gửi kèm thông tin trang hiện tại nếu bạn đồng ý tích chọn, tuyệt đối không gửi nội dung hội thoại hay tài liệu cá nhân của bạn.",
    keywords: ["quyen rieng tu", "bao mat", "rls", "trace_id", "chan doan", "du lieu ca nhan"],
  },
  {
    id: "bug-report-trace-id",
    category: "quota_privacy",
    question: "Tùy chọn gửi kèm thông tin trang hiện tại khi báo sự cố dùng để làm gì?",
    answer:
      "Khi bạn gặp lỗi không tải được trang hoặc trợ giảng phản hồi bất thường, việc giữ tích chọn gửi kèm thông tin trang hiện tại sẽ giúp đội ngũ LearnStep tìm nhanh nguyên nhân lỗi (như địa chỉ trang đang mở, cỡ màn hình và mã lỗi tự động của hệ thống) mà bạn không cần tự ghi chép phức tạp. Hệ thống tuyệt đối không gửi nội dung trò chuyện hay tài liệu riêng của bạn.",
    keywords: ["trace_id", "ma truy vet", "bao loi", "bug report", "ma su co", "chan doan", "ho tro"],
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
