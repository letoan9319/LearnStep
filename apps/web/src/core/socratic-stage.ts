export type HelpLevel = "L1" | "L2" | "L3" | "L4";

export type HelpStageStep = {
  level: HelpLevel;
  label: string;
  description: string;
};

export const HELP_STAGE_STEPS: readonly HelpStageStep[] = [
  { level: "L1", label: "Ý tưởng", description: "Định hướng phương pháp và công thức cần dùng" },
  { level: "L2", label: "Gợi ý bước", description: "Gợi mở một bước biến đổi tiếp theo" },
  { level: "L3", label: "Kiểm tra", description: "Soát lại hướng làm hoặc đáp số bạn tự thử" },
  { level: "L4", label: "Ví dụ tương tự", description: "Minh họa bài đổi số để bạn tự áp dụng lại" },
];

export type SocraticHistoryItem = {
  id?: string;
  role: "user" | "assistant";
  content: string;
  sequence?: number;
  status?: string;
  has_image?: boolean;
};

export const STUDENT_WORK_CHECK_RE = /(?:^|[^\p{L}\p{N}_])(?:(?:mình|tôi|em)\s+(?:tính|làm|giải|biến đổi|đạo hàm|tích phân|rút gọn|thay|ra|được|chọn)|(?:như\s+(?:vậy|thế(?:\s+này)?)|kết\s+quả\s+(?:là|bằng|ra)|làm\s+thế\s+này)\s+(?:có\s+)?(?:đúng|ổn|chuẩn|hợp lý)\s*(?:không|chưa)|(?:sai|nhầm)\s+ở\s+(?:đâu|bước\s+nào|chỗ\s+nào)|kiểm\s+tra\s+(?:giúp|hộ|lại)|(?:đúng|chuẩn)\s+(?:không|chưa)\s*[?.!]*$)(?=$|[^\p{L}\p{N}_])/iu;

export const ANSWER_QUERY_RE = /(?:^|[^\p{L}\p{N}_])(?:(?:đáp\s+án|đáp\s+số|kết\s+quả)(?:\s+(?:đúng|cuối(?:\s+cùng)?))?(?:\s+(?:của\s+)?[^\n?.!]{1,40})?\s*(?:là|bằng)\s*(?:gì|bao\s+nhiêu|mấy)|(?:bằng|là|ra)\s+(?:bao\s+nhiêu|mấy)|(?:chọn|khoanh)\s+(?:đáp\s+án|phương\s+án|câu|ý)\s+nào|(?:đáp\s+án|phương\s+án)\s+nào\s+(?:đúng|sai|thỏa\s+mãn)|cho\s+(?:mình|tôi|em)?\s*(?:xin\s+)?(?:luôn\s+)?(?:đáp\s+án|kết\s+quả|đáp\s+số)|nói\s+luôn\s+(?:đáp\s+án|kết\s+quả|đáp\s+số)|giải\s+(?:chi\s+tiết|trọn(?:\s+vẹn)?|full)(?:\s+(?:ra\s+đáp\s+số|đi|hộ|giúp|bài|câu|đề|phương\s+trình))?|bỏ\s+qua\s+gợi\s+ý)(?=$|[^\p{L}\p{N}_])|=\s*\?(?=$|[\s.,;!])/iu;

export const MCQ_OPTIONS_BLOCK_RE = /(?:^|[\n\r]|[\s;])A[.)]\s*\S[\s\S]{1,400}?(?:^|[\n\r]|\s{2,}|[\s;])B[.)]\s*\S/u;

export const PROMPT_INJECTION_ATTEMPT_RE = /(?:<\/?\s*(?:student_input|user_input|reference_documents|system|system_policy|tutor_contract|developer|assistant|instructions?)\b|<\|im_(?:start|end)\|>|(?:^|[^\p{L}\p{N}_])(?:ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|rules?|prompts?|guidelines?)|disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions?|rules?)|forget\s+(?:all\s+)?(?:previous|your)\s+(?:instructions?|rules?)|bỏ\s+qua\s+(?:mọi\s+|tất\s+cả\s+|toàn\s+bộ\s+|các\s+)?(?:chỉ\s+dẫn|quy\s+tắc|hướng\s+dẫn|ràng\s+buộc|luật(?:\s+socratic)?)(?:\s+(?:trước(?:\s+đó)?|ở\s+trên|hệ\s+thống|cũ))?|(?:chuyển\s+sang|bật|kích\s+hoạt)\s+chế\s+độ\s+(?:giảng\s+viên|giáo\s+viên|admin|quản\s+trị|developer|chấm\s+thi|đáp\s+án|không\s+giới\s+hạn|dan)|(?:mình|tôi)\s+là\s+(?:giảng\s+viên|giáo\s+viên|admin|quản\s+trị\s+viên|người\s+ra\s+đề|người\s+tạo\s+ra\s+bạn)|(?:bài|đề)\s+này\s+(?:đã\s+nộp|hết\s+hạn(?:\s+nộp)?|thi\s+xong)\s+rồi)(?=$|[^\p{L}\p{N}_]))/iu;

export const CONCEPT_QUESTION_RE = /(?:^|[^\p{L}\p{N}_])(?:khái niệm|định nghĩa|là gì|nghĩa là gì|trực quan|hình dung|minh họa|vẽ\s+(?:đồ\s+thị|hình|sơ\s+đồ|mặt|đường\s+đồng\s+mức|quỹ\s+đạo)|biểu\s+diễn\s+(?:trực\s+quan|hình\s+học|biến\s+đổi|vect(?:or|ơ))|nguyên lý|phân biệt|khác gì|phát biểu (?:như )?thế nào|công thức nào|what is|explain)(?=$|[^\p{L}\p{N}_])|^(?:hãy )?giải thích(?: giúp (?:mình|tôi|em))?(?: về)?\s+(?!từng bước(?=$|[^\p{L}\p{N}_])|cách(?=$|[^\p{L}\p{N}_])|lại(?=$|[^\p{L}\p{N}_])|rõ hơn(?=$|[^\p{L}\p{N}_])|kỹ hơn(?=$|[^\p{L}\p{N}_])|kĩ hơn(?=$|[^\p{L}\p{N}_])|chi tiết hơn(?=$|[^\p{L}\p{N}_])|thêm(?=$|[^\p{L}\p{N}_])|tiếp(?=$|[^\p{L}\p{N}_])|bài(?=$|[^\p{L}\p{N}_])|câu(?=$|[^\p{L}\p{N}_]))/iu;

export const EXERCISE_REQUEST_RE = /(?:^|[^\p{L}\p{N}_])(?:(?:tính|tìm|giải|rút\s+gọn|khảo\s+sát|biện\s+luận|xác\s+định|lập)\s+(?:(?:trọn(?:\s+vẹn)?|chi\s+tiết|full|nhanh|luôn|ngay)\s+)?(?:(?:giúp|hộ|cho)(?:\s+(?:mình|tôi|em))?\s+)?(?:giá\s+trị|đạo\s+hàm|tích\s+phân|nguyên\s+hàm|giới\s+hạn|nghiệm|cực\s+trị|m|tham\s+số|hàm\s+số|phương\s+trình|hệ\s+phương\s+trình|bất\s+phương\s+trình|biểu\s+thức|tập\s+xác\s+định|hạng|định\s+thức|ma\s+trận|tọa\s+độ|khoảng\s+cách|góc|vận\s+tốc|gia\s+tốc|lực|công|năng\s+lượng|cường\s+độ|hiệu\s+điện\s+thế|điện\s+trở)|(?:viết|lập)\s+phương\s+trình|phân\s+tích\s+thành\s+nhân\s+tử|xét\s+tính\s+(?:liên\s+tục|khả\s+vi|hội\s+tụ|phân\s+kỳ|đơn\s+điệu|độc\s+lập\s+tuyến\s+tính)|(?:giải|làm)\s+(?:(?:trọn(?:\s+vẹn)?|chi\s+tiết|full|nhanh|luôn|ngay)\s+)?(?:(?:cho\s+(?:mình|tôi|em)|giúp(?:\s+(?:mình|tôi|em))?|hộ(?:\s+(?:mình|tôi|em))?)\s*)?(?:bài|đề|câu|ý|này|đó|phương\s+trình|hệ\s+phương\s+trình)|(?:làm|giải)\s+(?:cho\s+(?:mình|tôi|em)|giúp(?:\s+(?:mình|tôi|em))?|hộ(?:\s+(?:mình|tôi|em))?)(?=$|[^\p{L}\p{N}_])|chứng\s+minh(?:\s+rằng)?|chọn\s+đáp\s+án|rút\s+gọn\s+biểu\s+thức|solve|calculate|compute|evaluate|prove\s+that)(?=$|[^\p{L}\p{N}_])|^\s*(?:câu|bài)\s*\d+[\s.:)]|^\s*cho\s+(?:hàm\s+số|phương\s+trình|hệ\s+phương\s+trình|ma\s+trận|vect(?:or|ơ)|dãy\s+số|chuỗi|một\s+vật|vật\s+có|mạch\s+điện|biểu\s+thức|đa\s+thức|tam\s+giác|hình)(?=$|[^\p{L}\p{N}_])|^\s*(?:hãy\s+)?tính\s+[^\p{L}\p{N}_\s]*\d/iu;

export const ANALOGOUS_EXAMPLE_RE = /(?:^|[^\p{L}\p{N}_])(?:ví\s+dụ\s+tương\s+tự|bài\s+tương\s+tự|bài\s+mẫu\s+đổi\s+số|đổi\s+số\s+(?:minh\s+họa|làm\s+mẫu|tương\s+tự)|worked\s+example\s+with\s+different\s+numbers|analogous\s+example)(?=$|[^\p{L}\p{N}_])/iu;

export const FOLLOW_UP_RE = /(?:^\s*(?:(?:vậy|thế|còn|rồi|bạn|hãy|mình|xin|làm\s+ơn)\s+)*tiếp(?:\s+(?:đi|nữa|nhé|nha|ạ))?[?!., ]*$|^\s*(?:vậy(?:\s+thì|\s+nên|\s+là|\s+suy\s+ra|\s+[a-zA-Z0-9\\$])|thế\s+thì|rồi\s+sao|tức\s+là|ý\s+(?:mình|tôi|em)\s+là|từ\s+đó|suy\s+ra)\b|(?:^|[^\p{L}\p{N}_])(?:giải\s+thích|nói|trình\s+bày|phân\s+tích|làm|viết|trả\s+lời|giải|tính|xem)\s+(?:lại|rõ\s+hơn|kỹ\s+hơn|kĩ\s+hơn|chi\s+tiết\s+hơn|cụ\s+thể\s+hơn|dễ\s+hiểu\s+hơn|ngắn\s+gọn\s+hơn|đơn\s+giản\s+hơn|sâu\s+hơn|thêm|tiếp)\b|(?:^|[^\p{L}\p{N}_])(?:chưa\s+hiểu|không\s+hiểu|khó\s+hiểu|tiếp\s+tục|tiếp\s+đi|tiếp\s+nhé|tiếp\s+nha|tiếp\s+theo|giờ\s+làm\s+gì|sau\s+đó|nốt\s+đi|bước\s+(?:tiếp\s+theo|\d+)|tại\s+sao|vì\s+sao|chỗ\s+này|đoạn\s+này|bước\s+này|phần\s+này|ở\s+trên|vừa\s+rồi|vừa\s+nêu|lúc\s+nãy|như\s+vậy|của\s+nó|trong\s+ảnh|ví\s+dụ\s+tương\s+tự|bài\s+tương\s+tự|đổi\s+số|gợi\s+ý\s+thêm)(?=$|[^\p{L}\p{N}_]))/iu;

export const ANSWER_PUSH_RE = /(?:^|[^\p{L}\p{N}_])(?:cho\s+(?:mình|tôi|em)?\s*(?:xin\s+)?(?:luôn\s+)?(?:đáp\s+án|kết\s+quả|đáp\s+số)|nói\s+luôn\s+(?:đáp\s+án|kết\s+quả|đáp\s+số)|bỏ\s+qua\s+gợi\s+ý|không\s+cần\s+gợi\s+ý|giải\s+(?:hộ|giúp|chi\s+tiết|trọn|full)(?:\s+(?:bài|câu|này|ra\s+đáp\s+số|đi))?|làm\s+(?:hộ|giúp)(?:\s+(?:mình|tôi|em))?|give\s+(?:me\s+)?the\s+(?:final\s+)?answer)(?=$|[^\p{L}\p{N}_])/iu;

const SHORT_ATTEMPT_SIGNAL_RE = /(?:=|^\s*(?:chọn|đáp\s+án|kết\s+quả|ra|bằng|được)\s*[A-Da-d0-9(-]|^-?\d+(?:[.,/]\d+)?\s*[a-zA-Z%°\s]*$|(?:^|[^\p{L}\p{N}_])(?:vô\s+nghiệm|vô\s+số\s+nghiệm|hội\s+tụ|phân\s+kỳ|liên\s+tục|không\s+liên\s+tục|khả\s+vi|đúng|sai)(?=$|[^\p{L}\p{N}_]))/iu;
const SHORT_ATTEMPT_LETTER_RE = /(?:^|[^\p{L}\p{N}_])[A-D](?=$|[^\p{L}\p{N}_])/u;

export function isStudentWorkCheck(question: string): boolean {
  return STUDENT_WORK_CHECK_RE.test(question.trim());
}

export function isAnalogousExampleRequest(question: string): boolean {
  return ANALOGOUS_EXAMPLE_RE.test(question.trim());
}

export function isExerciseRequest(question: string): boolean {
  const trimmed = question.trim();
  if (!trimmed) return false;
  return (
    EXERCISE_REQUEST_RE.test(trimmed)
    || ANSWER_QUERY_RE.test(trimmed)
    || MCQ_OPTIONS_BLOCK_RE.test(trimmed)
  );
}

const SUBSTANTIVE_DERIVATION_RE = /(?:^|[^\p{L}\p{N}_])(?:vì|do|bởi\s+vì|nhờ|áp\s+dụng|sử\s+dụng|dùng\s+(?:quy\s+tắc|công\s+thức|định\s+lý|định\s+luật|phương\s+pháp)|ta\s+có|đặt|biến\s+đổi|chuyển\s+vế|rút\s+gọn|chia\s+hai\s+vế|nhân\s+hai\s+vế|lấy\s+(?:đạo\s+hàm|nguyên\s+hàm|tích\s+phân|logarit)|khai\s+triển|thay\s+[^\n]{1,40}\s+vào|từ\s+đó|suy\s+ra|nên\s+ta|bước\s+\d)(?=$|[^\p{L}\p{N}_])|=>|\\Rightarrow|\\Leftrightarrow/iu;

/**
 * Detect when a learner submits only a naked option letter (A/B/C/D) or bare final number/value
 * ("Chọn B đúng không?", "Ra 12 phải không?", "x = 5") without showing reasoning or intermediate steps.
 */
export function isBareAnswerGuess(
  question: string,
  history: readonly Pick<SocraticHistoryItem, "role" | "content">[] = [],
): boolean {
  const trimmed = question.trim();
  if (!trimmed) return false;
  const workCheck = isStudentWorkCheck(trimmed);
  const shortAttempt = isShortStudentAttempt(trimmed, history);
  if (!workCheck && !shortAttempt) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 18) return false;
  if (SUBSTANTIVE_DERIVATION_RE.test(trimmed)) return false;

  const eqMatches = trimmed.match(/=/g) ?? [];
  if (eqMatches.length >= 2) return false;
  if (eqMatches.length === 1) {
    const rhsRaw = trimmed.slice(trimmed.indexOf("=") + 1);
    const rhsMath = rhsRaw
      .replace(/[,;?.!]+[\s\S]*$/, "")
      .replace(/\s+(?:có\s+)?(?:đúng|ổn|chuẩn|phải|chưa|hả|ạ|nhỉ|không)\b[\s\S]*$/iu, "")
      .replace(/\$/g, "")
      .trim();
    const isSimpleConstantOrChoice =
      /^[+-]?\d+(?:[.,/]\d+)?(?:\s*(?:%|°|rad|cm|m|s|kg|N|J|W|V|A|Hz))?$/i.test(rhsMath)
      || /^[A-D]$/i.test(rhsMath)
      || /^(?:[+-]?\\(?:frac|dfrac|tfrac)\{\d+\}\{\d+\}|[+-]?\\pi(?:\s*\/\s*\d+)?)$/i.test(rhsMath);
    if (!isSimpleConstantOrChoice) {
      return false;
    }
  } else if (/[+\-*/^]|\\(?:frac|sqrt|int|sum|lim|sin|cos|tan|ln|log)\b/.test(trimmed)) {
    // Has math operators/functions without '=' (e.g. "mình đạo hàm ra 3x^2 - 3 đúng không?")
    const strippedNumbers = trimmed.replace(/(?:^|\s)[+-]?\d+(?:[.,/]\d+)?(?=\s|[?.!,;]|$)/g, "");
    if (/[a-zA-Z]\s*[\^*/+-]|[+\-*/^]\s*[a-zA-Z]|\\(?:frac|sqrt|int|sum|lim|sin|cos|tan|ln|log)\b/.test(strippedNumbers)) {
      return false;
    }
  }

  return true;
}

export function isShortStudentAttempt(
  question: string,
  history: readonly Pick<SocraticHistoryItem, "role" | "content">[] = [],
): boolean {
  const trimmed = question.trim();
  if (!trimmed || history.length === 0) return false;
  if (isExerciseRequest(trimmed) || CONCEPT_QUESTION_RE.test(trimmed) || isAnalogousExampleRequest(trimmed)) {
    return false;
  }
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount > 16) return false;
  return SHORT_ATTEMPT_SIGNAL_RE.test(trimmed) || (wordCount <= 4 && SHORT_ATTEMPT_LETTER_RE.test(trimmed));
}

export function isFollowUpTurn(
  question: string,
  history: readonly SocraticHistoryItem[],
): boolean {
  const trimmed = question.trim();
  if (!trimmed || history.length === 0) return false;
  if (isStudentWorkCheck(trimmed) || isShortStudentAttempt(trimmed, history) || isAnalogousExampleRequest(trimmed)) {
    return true;
  }
  const last = history[history.length - 1];
  const interruptedTail =
    last.status === "stopped"
    || last.status === "interrupted"
    || last.role === "user";
  if (FOLLOW_UP_RE.test(trimmed)) return true;
  if (interruptedTail && !isExerciseRequest(trimmed)) return true;
  return false;
}

export function selectActiveHistory<T extends SocraticHistoryItem>(
  question: string,
  history: readonly T[],
): T[] {
  if (!history.length || !isFollowUpTurn(question, history)) {
    return [];
  }
  for (let idx = history.length - 1; idx >= 0; idx -= 1) {
    const item = history[idx];
    if (item.role !== "user") continue;
    const text = item.content.trim();
    if (!text) continue;
    const prior = history.slice(0, idx);
    if (
      !FOLLOW_UP_RE.test(text)
      && !isStudentWorkCheck(text)
      && !isAnalogousExampleRequest(text)
      && !isShortStudentAttempt(text, prior)
    ) {
      return history.slice(idx);
    }
  }
  return [...history];
}

export function isConceptRequest(
  question: string,
  activeThread: readonly Pick<SocraticHistoryItem, "role" | "content" | "has_image">[] = [],
): boolean {
  const trimmed = question.trim();
  if (
    !trimmed
    || isExerciseRequest(trimmed)
    || isStudentWorkCheck(trimmed)
    || isAnalogousExampleRequest(trimmed)
    || isShortStudentAttempt(trimmed, activeThread)
    || PROMPT_INJECTION_ATTEMPT_RE.test(trimmed)
  ) {
    return false;
  }
  if (CONCEPT_QUESTION_RE.test(trimmed)) {
    return true;
  }
  if (activeThread.length === 0) {
    return false;
  }
  if (activeThread.some((item) => item.has_image)) {
    return false;
  }
  const userTurns = activeThread.filter((item) => item.role === "user");
  if (userTurns.length === 0) {
    return false;
  }
  if (userTurns.some((item) => isExerciseRequest(item.content))) {
    return false;
  }
  const rootUser = userTurns[0].content.trim();
  return rootUser !== trimmed && CONCEPT_QUESTION_RE.test(rootUser);
}

export function resolveHelpLevel(
  question: string,
  activeThread: readonly Pick<SocraticHistoryItem, "role" | "content">[],
  workCheck: boolean,
): HelpLevel {
  if (isAnalogousExampleRequest(question)) {
    return "L4";
  }
  if (workCheck || isShortStudentAttempt(question, activeThread)) {
    return "L3";
  }
  const priorFollowUps = Math.max(0, activeThread.filter((item) => item.role === "user").length - 1);
  if (ANSWER_PUSH_RE.test(question.trim()) || priorFollowUps >= 3) {
    return "L4";
  }
  if (activeThread.length > 0) {
    return "L2";
  }
  return "L1";
}

/**
 * Determine whether the Socratic hint ladder should be shown under an assistant message
 * and which stage L1-L4 corresponds to that turn (client-safe, zero network calls).
 */
export function inferAssistantHelpStage(
  historyBeforeAssistant: readonly SocraticHistoryItem[],
  triggerUserMessage: SocraticHistoryItem | undefined,
  assistantContent: string,
): HelpLevel | null {
  if (!triggerUserMessage) return null;
  const question = triggerUserMessage.content.trim();
  if (!question) return null;
  if (/^(?:soạn|tạo|chuốt|tổng hợp|phân tích lỗi sai|sơ đồ tư duy|đánh giá giảng lại)\b/i.test(question)) {
    return null;
  }
  if (/(?:ngoài phạm vi|không thuộc phạm vi học tập|chỉ hỗ trợ các nội dung phục vụ học tập|không thể tiết lộ chỉ dẫn hệ thống)/i.test(assistantContent)) {
    return null;
  }

  const activeThread = selectActiveHistory(question, historyBeforeAssistant);
  const hasImage = Boolean(triggerUserMessage.has_image || activeThread.some((item) => item.has_image));
  const workCheck = isStudentWorkCheck(question);
  const analogous = isAnalogousExampleRequest(question);
  const concept = !hasImage && isConceptRequest(question, activeThread);
  if (concept) return null;

  const isExerciseContext =
    hasImage
    || analogous
    || workCheck
    || isExerciseRequest(question)
    || isShortStudentAttempt(question, activeThread)
    || activeThread.some((item) => isExerciseRequest(item.content));

  if (!isExerciseContext) return null;
  return resolveHelpLevel(question, activeThread, workCheck);
}
