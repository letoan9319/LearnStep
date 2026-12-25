import { z } from "zod";
import { hasValidCardMath, sanitizeCardMath } from "./self-study-ai";
import { subjects, type Subject, uuid } from "./validation";

export type CourseLesson = { id: string; title: string; objectives: string[] };
export type CourseChapter = { id: string; number: number; title: string; summary: string; lessons: CourseLesson[] };

type Outline = [title: string, summary: string, lessons: [title: string, objectives: string[]][]][];

const outlines: Record<Subject, Outline> = {
  calculus: [
    ["Hàm số và giới hạn", "Ôn lại hàm số và làm quen với khái niệm giới hạn.", [
      ["Hàm số và đồ thị", ["Nhận biết tập xác định, tập giá trị và đồ thị của hàm sơ cấp", "Thực hiện phép hợp hàm và tìm hàm ngược"]],
      ["Giới hạn của hàm số", ["Hiểu định nghĩa giới hạn và giới hạn một phía", "Áp dụng các quy tắc cơ bản để tìm giới hạn"]],
      ["Các dạng vô định", ["Khử dạng 0/0 và ∞/∞ bằng biến đổi đại số", "Dùng các giới hạn đặc biệt và vô cùng bé tương đương"]],
    ]],
    ["Hàm số liên tục", "Tính liên tục và các định lý quan trọng trên đoạn.", [
      ["Liên tục tại một điểm", ["Kiểm tra tính liên tục của hàm tại một điểm", "Phân loại điểm gián đoạn"]],
      ["Liên tục trên khoảng và đoạn", ["Xét tính liên tục của hàm sơ cấp và hàm ghép", "Nhận biết vai trò của đoạn đóng"]],
      ["Định lý giá trị trung gian", ["Phát biểu định lý giá trị trung gian và định lý Weierstrass", "Chứng minh phương trình có nghiệm trên một khoảng"]],
    ]],
    ["Đạo hàm", "Khái niệm đạo hàm và các quy tắc tính.", [
      ["Định nghĩa và ý nghĩa đạo hàm", ["Dùng định nghĩa để tìm đạo hàm", "Hiểu ý nghĩa hình học và vật lý của đạo hàm"]],
      ["Các quy tắc đạo hàm", ["Áp dụng quy tắc tổng, tích, thương và hàm hợp", "Nắm đạo hàm của các hàm sơ cấp cơ bản"]],
      ["Đạo hàm cấp cao và vi phân", ["Tìm đạo hàm cấp cao", "Dùng vi phân để tính gần đúng"]],
    ]],
    ["Ứng dụng của đạo hàm", "Dùng đạo hàm để khảo sát hàm và tìm giới hạn.", [
      ["Định lý giá trị trung bình", ["Phát biểu định lý Rolle và Lagrange", "Áp dụng để chứng minh bất đẳng thức"]],
      ["Quy tắc L'Hôpital", ["Nhận biết điều kiện áp dụng quy tắc L'Hôpital", "Khử các dạng vô định bằng đạo hàm"]],
      ["Khảo sát hàm số và cực trị", ["Tìm khoảng đơn điệu, cực trị và điểm uốn", "Vận dụng vào bài toán tối ưu đơn giản"]],
    ]],
    ["Tích phân bất định", "Nguyên hàm và các phương pháp tìm nguyên hàm.", [
      ["Nguyên hàm và bảng cơ bản", ["Hiểu quan hệ giữa nguyên hàm và đạo hàm", "Dùng bảng nguyên hàm cơ bản"]],
      ["Phương pháp đổi biến", ["Chọn phép đổi biến phù hợp", "Tính nguyên hàm bằng đổi biến"]],
      ["Tích phân từng phần và hàm hữu tỉ", ["Áp dụng công thức tích phân từng phần", "Phân tích hàm hữu tỉ thành phân thức đơn giản"]],
    ]],
    ["Tích phân xác định", "Tích phân Riemann và định lý cơ bản của giải tích.", [
      ["Định nghĩa tích phân xác định", ["Hiểu tổng Riemann và ý nghĩa diện tích", "Nắm các tính chất của tích phân xác định"]],
      ["Định lý cơ bản của giải tích", ["Phát biểu công thức Newton-Leibniz", "Lấy đạo hàm của tích phân cận biến thiên"]],
      ["Tích phân suy rộng", ["Phân biệt tích phân suy rộng loại 1 và loại 2", "Xét sự hội tụ bằng định nghĩa và so sánh"]],
    ]],
    ["Ứng dụng của tích phân", "Tính diện tích, thể tích và độ dài bằng tích phân.", [
      ["Diện tích hình phẳng", ["Lập tích phân tính diện tích giữa các đường cong", "Chọn biến lấy tích phân phù hợp"]],
      ["Thể tích vật thể tròn xoay", ["Tính thể tích bằng phương pháp đĩa và vỏ trụ", "Nhận biết trục quay và miền quay"]],
      ["Độ dài cung và diện tích mặt", ["Tính độ dài đường cong phẳng", "Tính diện tích mặt tròn xoay"]],
    ]],
    ["Chuỗi số", "Chuỗi số và các tiêu chuẩn hội tụ.", [
      ["Khái niệm chuỗi số", ["Hiểu tổng riêng và sự hội tụ của chuỗi", "Nhận biết chuỗi hình học và điều kiện cần hội tụ"]],
      ["Chuỗi số dương", ["Áp dụng tiêu chuẩn so sánh, D'Alembert và Cauchy", "Dùng tiêu chuẩn tích phân"]],
      ["Chuỗi đan dấu", ["Áp dụng tiêu chuẩn Leibniz", "Phân biệt hội tụ tuyệt đối và bán hội tụ"]],
    ]],
  ],
  "linear-algebra": [
    ["Ma trận", "Các phép toán trên ma trận và ma trận khả nghịch.", [
      ["Khái niệm và các loại ma trận", ["Nhận biết cấp và các loại ma trận đặc biệt", "Hiểu ký hiệu phần tử của ma trận"]],
      ["Các phép toán ma trận", ["Thực hiện cộng, nhân vô hướng, nhân ma trận và chuyển vị", "Nắm các tính chất của phép nhân ma trận"]],
      ["Ma trận nghịch đảo", ["Kiểm tra ma trận khả nghịch", "Tìm ma trận nghịch đảo bằng biến đổi sơ cấp"]],
    ]],
    ["Định thức", "Định nghĩa, tính chất và cách tính định thức.", [
      ["Định nghĩa định thức", ["Tính định thức cấp 2 và cấp 3", "Hiểu khai triển theo hàng và cột"]],
      ["Tính chất định thức", ["Áp dụng tính chất để đơn giản hóa định thức", "Hiểu ảnh hưởng của phép biến đổi sơ cấp"]],
      ["Ứng dụng định thức", ["Tìm ma trận nghịch đảo bằng ma trận phụ hợp", "Áp dụng quy tắc Cramer"]],
    ]],
    ["Hệ phương trình tuyến tính", "Giải và biện luận hệ phương trình tuyến tính.", [
      ["Phương pháp Gauss", ["Đưa ma trận về dạng bậc thang", "Giải hệ bằng phương pháp khử Gauss"]],
      ["Hạng ma trận và định lý Kronecker-Capelli", ["Tính hạng của ma trận", "Biện luận số nghiệm của hệ"]],
      ["Hệ thuần nhất", ["Mô tả nghiệm tổng quát của hệ thuần nhất", "Hiểu cấu trúc tập nghiệm"]],
    ]],
    ["Không gian vectơ", "Không gian con, độc lập tuyến tính, cơ sở và số chiều.", [
      ["Không gian và không gian con", ["Kiểm tra các tiên đề không gian vectơ", "Nhận biết không gian con"]],
      ["Độc lập và phụ thuộc tuyến tính", ["Kiểm tra hệ vectơ độc lập tuyến tính", "Biểu diễn vectơ qua tổ hợp tuyến tính"]],
      ["Cơ sở, số chiều và tọa độ", ["Tìm cơ sở và số chiều", "Đổi tọa độ khi đổi cơ sở"]],
    ]],
    ["Ánh xạ tuyến tính", "Ánh xạ tuyến tính và ma trận biểu diễn.", [
      ["Định nghĩa ánh xạ tuyến tính", ["Kiểm tra một ánh xạ có tuyến tính không", "Nhận biết các ánh xạ tuyến tính thường gặp"]],
      ["Nhân và ảnh", ["Tìm nhân và ảnh của ánh xạ tuyến tính", "Áp dụng định lý số chiều"]],
      ["Ma trận của ánh xạ tuyến tính", ["Lập ma trận biểu diễn theo cơ sở", "Hiểu ma trận đồng dạng khi đổi cơ sở"]],
    ]],
    ["Trị riêng và vectơ riêng", "Trị riêng, vectơ riêng và chéo hóa ma trận.", [
      ["Trị riêng và vectơ riêng", ["Lập phương trình đặc trưng", "Tìm trị riêng và vectơ riêng"]],
      ["Chéo hóa ma trận", ["Nêu điều kiện chéo hóa được", "Chéo hóa ma trận vuông"]],
      ["Ứng dụng chéo hóa", ["Tính lũy thừa của ma trận", "Nhận biết ứng dụng trong hệ động lực rời rạc"]],
    ]],
    ["Không gian Euclid", "Tích vô hướng, trực giao và chéo hóa trực giao.", [
      ["Tích vô hướng và chuẩn", ["Tính tích vô hướng, độ dài và góc", "Nắm bất đẳng thức Cauchy-Schwarz"]],
      ["Trực giao hóa Gram-Schmidt", ["Kiểm tra hệ trực giao và trực chuẩn", "Áp dụng quá trình Gram-Schmidt"]],
      ["Chéo hóa trực giao", ["Chéo hóa trực giao ma trận đối xứng", "Hiểu tính chất trị riêng của ma trận đối xứng"]],
    ]],
    ["Dạng toàn phương", "Đưa dạng toàn phương về dạng chính tắc.", [
      ["Dạng toàn phương và ma trận", ["Viết ma trận của dạng toàn phương", "Đổi biến tuyến tính trên dạng toàn phương"]],
      ["Đưa về dạng chính tắc", ["Dùng phương pháp Lagrange", "Dùng chéo hóa trực giao"]],
      ["Dạng toàn phương xác định dấu", ["Áp dụng tiêu chuẩn Sylvester", "Phân loại dạng toàn phương"]],
    ]],
  ],
  physics: [
    ["Động học chất điểm", "Mô tả chuyển động bằng vị trí, vận tốc và gia tốc.", [
      ["Vận tốc và gia tốc", ["Phân biệt vận tốc trung bình và tức thời", "Tính gia tốc từ phương trình chuyển động"]],
      ["Chuyển động thẳng", ["Vận dụng cho chuyển động thẳng đều và biến đổi đều", "Đọc đồ thị vị trí và vận tốc"]],
      ["Chuyển động cong và ném xiên", ["Phân tích chuyển động ném xiên", "Tính gia tốc tiếp tuyến và pháp tuyến"]],
    ]],
    ["Động lực học chất điểm", "Các định luật Newton và các lực cơ học.", [
      ["Các định luật Newton", ["Phát biểu ba định luật Newton", "Vẽ giản đồ lực cho vật"]],
      ["Các lực cơ học", ["Tính trọng lực, phản lực, lực ma sát và lực đàn hồi", "Phân tích hệ vật có ròng rọc"]],
      ["Hệ quy chiếu phi quán tính", ["Hiểu lực quán tính", "Phân tích chuyển động trong hệ quy chiếu có gia tốc"]],
    ]],
    ["Công và năng lượng", "Công, động năng, thế năng và định luật bảo toàn cơ năng.", [
      ["Công và công suất", ["Tính công của lực không đổi và biến đổi", "Tính công suất"]],
      ["Động năng và thế năng", ["Áp dụng định lý động năng", "Hiểu lực thế và thế năng"]],
      ["Bảo toàn cơ năng", ["Áp dụng định luật bảo toàn cơ năng", "Xét trường hợp có lực ma sát"]],
    ]],
    ["Động lượng và va chạm", "Động lượng, xung lượng và các loại va chạm.", [
      ["Động lượng và xung lượng", ["Tính động lượng và xung lượng của lực", "Liên hệ xung lượng với biến thiên động lượng"]],
      ["Bảo toàn động lượng", ["Nhận biết hệ kín", "Áp dụng bảo toàn động lượng"]],
      ["Va chạm đàn hồi và mềm", ["Phân biệt va chạm đàn hồi và không đàn hồi", "Phân tích va chạm một chiều"]],
    ]],
    ["Cơ học vật rắn", "Chuyển động quay, momen quán tính và momen động lượng.", [
      ["Chuyển động quay của vật rắn", ["Mô tả chuyển động quay bằng vận tốc góc và gia tốc góc", "Liên hệ đại lượng góc và đại lượng dài"]],
      ["Momen lực và momen quán tính", ["Tính momen quán tính của vật đơn giản", "Áp dụng phương trình động lực học vật rắn quay"]],
      ["Momen động lượng", ["Áp dụng định luật bảo toàn momen động lượng", "Tính động năng quay"]],
    ]],
    ["Dao động cơ", "Dao động điều hòa, tắt dần và cưỡng bức.", [
      ["Dao động điều hòa", ["Viết phương trình dao động điều hòa", "Tính chu kỳ của con lắc lò xo và con lắc đơn"]],
      ["Năng lượng dao động", ["Tính năng lượng của dao động điều hòa", "Tổng hợp hai dao động cùng phương"]],
      ["Dao động tắt dần và cưỡng bức", ["Hiểu nguyên nhân dao động tắt dần", "Nhận biết hiện tượng cộng hưởng"]],
    ]],
    ["Nhiệt học", "Thuyết động học phân tử và nguyên lý thứ nhất nhiệt động lực học.", [
      ["Khí lý tưởng", ["Áp dụng phương trình trạng thái khí lý tưởng", "Hiểu ý nghĩa vi mô của nhiệt độ và áp suất"]],
      ["Nguyên lý thứ nhất", ["Tính nội năng, công và nhiệt lượng", "Áp dụng cho các quá trình đẳng tích, đẳng áp, đẳng nhiệt"]],
      ["Quá trình đoạn nhiệt", ["Viết phương trình quá trình đoạn nhiệt", "Tính công trong quá trình đoạn nhiệt"]],
    ]],
    ["Nguyên lý thứ hai nhiệt động lực học", "Máy nhiệt, chu trình Carnot và entropy.", [
      ["Máy nhiệt và máy lạnh", ["Tính hiệu suất máy nhiệt", "Tính hệ số làm lạnh"]],
      ["Chu trình Carnot", ["Mô tả các giai đoạn của chu trình Carnot", "Tính hiệu suất Carnot"]],
      ["Entropy", ["Hiểu khái niệm entropy", "Tính biến thiên entropy trong quá trình đơn giản"]],
    ]],
  ],
};

export const course: Record<Subject, CourseChapter[]> = Object.fromEntries(
  (Object.keys(outlines) as Subject[]).map(subject => [subject, outlines[subject].map(([title, summary, lessons], index) => ({
    id: `${subject}.c${index + 1}`,
    number: index + 1,
    title,
    summary,
    lessons: lessons.map(([lessonTitle, objectives], lessonIndex) => ({
      id: `${subject}.c${index + 1}.l${lessonIndex + 1}`,
      title: lessonTitle,
      objectives,
    })),
  }))]),
) as Record<Subject, CourseChapter[]>;

const allLessons = new Map<string, { subject: Subject; chapter: CourseChapter; lesson: CourseLesson; number: string }>();
for (const subject of Object.keys(course) as Subject[]) {
  for (const chapter of course[subject]) {
    chapter.lessons.forEach((lesson, index) =>
      allLessons.set(lesson.id, { subject, chapter, lesson, number: `${chapter.number}.${index + 1}` }));
  }
}

export const lessonIdSchema = z.string().refine(id => allLessons.has(id), "Bài học không tồn tại.");
export const findLesson = (id: string) => allLessons.get(id);
export const subjectLessons = (subject: Subject) => course[subject].flatMap(chapter => chapter.lessons);

export type LessonProgress = { lesson_id: string; best_score: number; attempts: number; passed_at: string | null };

export type LessonState = "passed" | "current" | "open" | "locked";

/** A lesson unlocks once every lesson before it in the course has been passed. */
export function lessonStates(subject: Subject, progress: LessonProgress[]) {
  const passed = new Set(progress.filter(item => item.passed_at).map(item => item.lesson_id));
  const states = new Map<string, LessonState>();
  let blocked = false;
  for (const lesson of subjectLessons(subject)) {
    if (passed.has(lesson.id) && !blocked) states.set(lesson.id, "passed");
    else if (!blocked) { states.set(lesson.id, "current"); blocked = true; }
    else states.set(lesson.id, passed.has(lesson.id) ? "open" : "locked");
  }
  return states;
}

export function nextLesson(subject: Subject, progress: LessonProgress[]) {
  const states = lessonStates(subject, progress);
  return subjectLessons(subject).find(lesson => states.get(lesson.id) === "current") ?? null;
}

export function courseProgress(subject: Subject, progress: LessonProgress[]) {
  const ids = new Set(subjectLessons(subject).map(lesson => lesson.id));
  const done = progress.filter(item => item.passed_at && ids.has(item.lesson_id)).length;
  return { done, total: ids.size };
}

export function chapterProgress(chapter: CourseChapter, progress: LessonProgress[]) {
  const passed = new Set(progress.filter(item => item.passed_at).map(item => item.lesson_id));
  return { done: chapter.lessons.filter(lesson => passed.has(lesson.id)).length, total: chapter.lessons.length };
}

export const PASS_SCORE = 70;

export type QuizItem = { question: string; options: string[]; correct: number; explanation?: string };
export type LessonSource = { label: string; document_id: string; document_name: string; page: number | null; chunk_id: string | null };

export type CourseVideo =
  | { provider: "youtube"; url: string; title: string }
  | { provider: "r2"; storage_path: string; title: string };

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const R2_COURSE_VIDEO_PATH_RE =
  /^course-videos\/(?:calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/;

/** Extract a safe 11-character YouTube video ID from watch, youtu.be, embed, or shorts HTTPS URLs. */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  let candidate: string | null = null;
  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (host === "youtube.com") {
    if (parsed.pathname === "/watch") {
      candidate = parsed.searchParams.get("v");
    } else if (parsed.pathname.startsWith("/embed/") || parsed.pathname.startsWith("/shorts/")) {
      candidate = parsed.pathname.split("/")[2] ?? null;
    }
  }
  return candidate && YOUTUBE_ID_RE.test(candidate) ? candidate : null;
}

export const courseVideoSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("youtube"),
    url: z.string().trim().min(1).max(300).refine(
      url => extractYouTubeVideoId(url) !== null,
      "Liên kết YouTube không hợp lệ. Dùng định dạng https://www.youtube.com/watch?v=... hoặc https://youtu.be/...",
    ),
    title: z.string().trim().max(200).optional(),
  }).strict(),
  z.object({
    provider: z.literal("r2"),
    storage_path: z.string().trim().max(200).regex(R2_COURSE_VIDEO_PATH_RE, "Đường dẫn video MP4 không hợp lệ."),
    title: z.string().trim().max(200).optional(),
  }).strict(),
]);

/** Curated reference videos shown when a lesson does not have a custom uploaded/linked video yet. */
export const sampleLessonVideos: Record<string, CourseVideo> = {
  "calculus.c1.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=WUvTyaaNkzM",
    title: "Bản chất Giải tích (3Blue1Brown)",
  },
  "calculus.c3.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=WUvTyaaNkzM",
    title: "Bản chất Đạo hàm và Giải tích (3Blue1Brown)",
  },
  "linear-algebra.c1.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=kjBOesZCoqc",
    title: "Tổng quan Đại số tuyến tính (3Blue1Brown)",
  },
  "linear-algebra.c4.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=fNk_zzaMoSs",
    title: "Vectơ và Không gian vectơ (3Blue1Brown)",
  },
  "physics.c1.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=ZM8ECpBuQYE",
    title: "Chuyển động thẳng (CrashCourse Physics)",
  },
  "physics.c2.l1": {
    provider: "youtube",
    url: "https://www.youtube.com/watch?v=kKKM8Y-u7ds",
    title: "Các định luật Newton (CrashCourse Physics)",
  },
};

export function resolveLessonVideo(
  lessonId: string,
  savedVideo?: CourseVideo | null,
): { video: CourseVideo; isSample: boolean } | null {
  if (savedVideo) return { video: savedVideo, isSample: false };
  const sample = sampleLessonVideos[lessonId];
  return sample ? { video: sample, isSample: true } : null;
}

export const COURSE_EXAM_COUNT = 20;
export type CourseQuizDifficulty = "easy" | "medium" | "hard";
export const courseQuizDifficultyLabels: Record<CourseQuizDifficulty, string> = {
  easy: "Dễ",
  medium: "Trung bình",
  hard: "Khó",
};
export type CourseExamDistribution = { easy: number; medium: number; hard: number };
export type CourseExamItem = {
  question: string;
  options: [string, string, string, string];
  correct: number;
  difficulty: CourseQuizDifficulty;
  explanation?: string;
};
export type PublicCourseExamQuestion = {
  question: string;
  options: string[];
  difficulty: CourseQuizDifficulty;
};
export const COURSE_EXAM_TIME_LIMIT_SECONDS = 25 * 60;
export const COURSE_DIAGNOSTIC_TIME_LIMIT_SECONDS = 10 * 60;

export type CourseExamSession = {
  session_id: string;
  lesson_id: string;
  created_at: string;
  time_limit_seconds?: number;
  expires_at?: string;
  server_now?: string;
  questions: PublicCourseExamQuestion[];
};

export type CourseRetakePersonalizationFocus = {
  last_score?: number | null;
  high_conf_wrong_count?: number;
  weakest_difficulty?: CourseQuizDifficulty | null;
  weak_stems?: string[];
};

const EXAM_DISTRIBUTIONS: ReadonlyArray<CourseExamDistribution> = [
  { easy: 12, medium: 6, hard: 2 },
  { easy: 11, medium: 7, hard: 2 },
  { easy: 12, medium: 7, hard: 1 },
];

function secureRandomUnit(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

/** Always guarantees total 20, hard in 1..2, and easy > medium > hard. */
export function pickCourseExamDistribution(rng: () => number = secureRandomUnit): CourseExamDistribution {
  const index = Math.min(
    EXAM_DISTRIBUTIONS.length - 1,
    Math.max(0, Math.floor(rng() * EXAM_DISTRIBUTIONS.length)),
  );
  return { ...EXAM_DISTRIBUTIONS[index] };
}

export const courseQuizSessionSubmitSchema = z.object({
  sessionId: uuid,
  answers: z.array(z.number().int().min(0).max(3).nullable()).length(COURSE_EXAM_COUNT),
  confidences: z.array(z.enum(["low", "medium", "high"]).nullable()).length(COURSE_EXAM_COUNT).optional(),
  timedOut: z.boolean().optional(),
}).strict();

export function courseExamPrompt(
  lessonId: string,
  dist: CourseExamDistribution,
  excludeStems: readonly string[] = [],
  lessonBody = "",
  personalizationFocus?: CourseRetakePersonalizationFocus | null,
): string {
  const found = findLesson(lessonId);
  if (!found) throw new Error("Bài học không tồn tại.");
  const { subject, chapter, lesson } = found;
  const total = dist.easy + dist.medium + dist.hard;
  const lines = [
    `Soạn ${total} câu trắc nghiệm tự kiểm tra kiến thức bài "${lesson.title}", chương ${chapter.number} "${chapter.title}", môn ${subjects[subject]}.`,
    `Mục tiêu cần kiểm tra: ${lesson.objectives.join("; ")}.`,
    `Phân bổ chính xác mức độ cho ${total} câu: đúng ${dist.easy} câu Dễ (nhận biết khái niệm, công thức), đúng ${dist.medium} câu Trung bình (áp dụng trực tiếp, phân biệt điều kiện), và đúng ${dist.hard} câu Khó (vận dụng tổng hợp, điều kiện biên hoặc bẫy thường gặp).`,
    "Mỗi câu có đúng 4 phương án A, B, C, D và đúng 1 phương án đúng. Công thức viết bằng $...$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Không thêm lời mở đầu hoặc kết luận. Chỉ viết đúng mẫu sau cho từng câu:",
    "Câu 1:\nMức độ: <Dễ|Trung bình|Khó>\nNội dung: <câu hỏi>\nA. <phương án>\nB. <phương án>\nC. <phương án>\nD. <phương án>\nĐáp án: <A|B|C|D>\nGiải thích: <một câu ngắn gọn>",
  ];
  const trimmedBody = lessonBody.trim().replace(/\s+/g, " ").slice(0, 1200);
  if (trimmedBody) {
    lines.push(`Tóm tắt nội dung bài học để bám sát: ${trimmedBody}`);
  }
  if (personalizationFocus && Array.isArray(personalizationFocus.weak_stems) && personalizationFocus.weak_stems.length > 0) {
    const hints = personalizationFocus.weak_stems
      .map(stem => stem.replace(/\s+/g, " ").trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 4);
    if (hints.length > 0) {
      const diffNote = personalizationFocus.weakest_difficulty
        ? ` (đặc biệt củng cố mức ${courseQuizDifficultyLabels[personalizationFocus.weakest_difficulty]})`
        : "";
      lines.push(
        `Cá nhân hóa cho người học (đã đồng ý): ưu tiên ra câu hỏi mới cùng khái niệm/dạng bài với các ý còn yếu hoặc hay nhầm gần đây${diffNote}, nhưng thay đổi số liệu và tình huống (không chép lại nguyên văn): ${hints.join("; ")}.`,
      );
    }
  }
  if (excludeStems.length > 0) {
    const blocked = excludeStems.map(stem => stem.replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean).slice(0, 20);
    if (blocked.length > 0) {
      lines.push(`Không lặp lại các câu hỏi đã có: ${blocked.join("; ")}.`);
    }
  }
  return lines.join("\n");
}

function normalizeExamDifficulty(raw: string): CourseQuizDifficulty | null {
  const clean = raw.replace(/\*/g, "").replace(/\s+/g, " ").trim().toLocaleLowerCase("vi-VN");
  if (clean === "dễ" || clean === "easy") return "easy";
  if (clean === "trung bình" || clean === "medium") return "medium";
  if (clean === "khó" || clean === "hard") return "hard";
  return null;
}

/** Parse "Câu N:" blocks with explicit "Mức độ:", 4 options A–D, "Đáp án:", and clean KaTeX. */
export function parseCourseExamBlocks(rawText: string): CourseExamItem[] {
  const items: CourseExamItem[] = [];
  const blocks = rawText.split(/^\s*\**\s*Câu\s+\d+\s*[:.)]\s*\**\s*/im).slice(1);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    let difficulty: CourseQuizDifficulty | null = null;
    const questionLines: string[] = [];
    const options: string[] = [];
    let correct = -1;
    let explanation = "";

    for (const line of lines) {
      const diffMatch = line.match(/^(?:[-*•]\s*)?\**(?:Mức\s+độ|Độ\s+khó)\**\s*:\s*(.+)$/i);
      if (diffMatch) {
        difficulty = normalizeExamDifficulty(diffMatch[1]);
        continue;
      }
      const promptMatch = line.match(/^(?:[-*•]\s*)?\**(?:Nội\s+dung|Câu\s+hỏi)\**\s*:\s*(.+)$/i);
      if (promptMatch && options.length === 0) {
        questionLines.push(promptMatch[1].trim());
        continue;
      }
      const keyMatch = line.match(/^\**Đáp\s+án\**\s*:\s*\**\s*([A-D])(?=$|[^\p{L}\p{N}_])/iu);
      if (keyMatch) {
        correct = keyMatch[1].toUpperCase().charCodeAt(0) - 65;
        continue;
      }
      const whyMatch = line.match(/^\**Giải\s+thích\**\s*:\s*(.+)$/i);
      if (whyMatch) {
        explanation = whyMatch[1].trim();
        continue;
      }
      const optMatch = line.match(/^\**([A-D])[.)]\**\s+(.+)$/);
      if (optMatch && options.length === optMatch[1].toUpperCase().charCodeAt(0) - 65) {
        options.push(optMatch[2].trim());
        continue;
      }
      if (options.length === 0 && correct === -1) {
        questionLines.push(line);
      }
    }

    if (!difficulty || options.length !== 4 || correct < 0 || correct > 3) continue;
    const question = sanitizeCardMath(questionLines.join(" ").replace(/\s*\[S\d{1,2}\]/g, "").trim());
    const cleanOptions = options.map(opt => sanitizeCardMath(opt.replace(/\s*\[S\d{1,2}\]/g, "").trim())) as [string, string, string, string];
    const cleanExplanation = explanation ? sanitizeCardMath(explanation.replace(/\s*\[S\d{1,2}\]/g, "").trim()).slice(0, 1200) : "";

    if (!question || question.length > 800 || !hasValidCardMath(question)) continue;
    if (cleanOptions.some(opt => !opt || opt.length > 400 || !hasValidCardMath(opt))) continue;
    if (cleanExplanation && !hasValidCardMath(cleanExplanation)) continue;

    items.push({
      question,
      options: cleanOptions,
      correct,
      difficulty,
      ...(cleanExplanation ? { explanation: cleanExplanation } : {}),
    });
  }
  return items;
}

function shuffleInPlace<T>(array: T[], rng: () => number): T[] {
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = array[i];
    array[i] = array[j];
    array[j] = tmp;
  }
  return array;
}

/** Deduplicate candidates by stem, pick exact easy/medium/hard counts, shuffle options & question order. */
export function assembleCourseExam(
  candidates: readonly CourseExamItem[],
  dist: CourseExamDistribution,
  rng: () => number = secureRandomUnit,
): { items: CourseExamItem[]; missing: CourseExamDistribution } {
  const seen = new Set<string>();
  const buckets: Record<CourseQuizDifficulty, CourseExamItem[]> = { easy: [], medium: [], hard: [] };
  for (const item of candidates) {
    const key = item.question.toLocaleLowerCase("vi-VN").replace(/[\s.,;:!?]+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    buckets[item.difficulty].push(item);
  }

  const picked: CourseExamItem[] = [];
  const missing: CourseExamDistribution = { easy: 0, medium: 0, hard: 0 };
  for (const level of ["easy", "medium", "hard"] as const) {
    const need = dist[level];
    const pool = shuffleInPlace([...buckets[level]], rng);
    const chosen = pool.slice(0, need);
    missing[level] = Math.max(0, need - chosen.length);
    for (const item of chosen) {
      const tagged = item.options.map((text, idx) => ({ text, isCorrect: idx === item.correct }));
      shuffleInPlace(tagged, rng);
      picked.push({
        ...item,
        options: tagged.map(entry => entry.text) as [string, string, string, string],
        correct: tagged.findIndex(entry => entry.isCorrect),
      });
    }
  }

  return { items: shuffleInPlace(picked, rng), missing };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const quizItemSchema = z.object({
  question: z.string().trim().min(1).max(600),
  options: z.array(z.string().trim().min(1).max(300)).min(2).max(5),
  correct: z.number().int().min(0).max(4),
  explanation: z.string().max(1000).optional(),
}).refine(item => item.correct < item.options.length, "Đáp án đúng không hợp lệ.");

export const lessonSaveSchema = z.object({
  lessonId: lessonIdSchema,
  body: z.string().max(40000),
  quiz: z.array(quizItemSchema).max(10),
  sources: z.array(z.object({
    label: z.string().regex(/^S\d{1,2}$/),
    document_id: z.string().regex(uuidPattern),
    document_name: z.string().min(1).max(300),
    page: z.number().int().nullable(),
    chunk_id: z.string().regex(uuidPattern).nullable(),
  })).max(20),
  publish: z.boolean(),
  video: courseVideoSchema.nullable().optional(),
}).strict().refine(value => !value.publish || value.body.trim().length > 0, "Bài giảng trống không thể công bố.");

export const quizSubmitSchema = z.object({ answers: z.array(z.number().int().min(0).max(4)).min(1).max(10) }).strict();

const QUIZ_HEADING = "## Câu hỏi kiểm tra";

/** Short request sent through the shared-library chat so the draft cites curriculum documents. */
export function draftPrompt(lessonId: string) {
  const found = findLesson(lessonId);
  if (!found) throw new Error("Bài học không tồn tại.");
  const { subject, chapter, lesson } = found;
  return [
    `Soạn bài giảng giải thích khái niệm cho sinh viên đại học, môn ${subjects[subject]}, chương ${chapter.number} "${chapter.title}", bài "${lesson.title}".`,
    `Mục tiêu bài học: ${lesson.objectives.join("; ")}.`,
    "Trình bày theo các mục: khái niệm và định nghĩa, công thức hoặc định lý chính, giải thích trực quan, 2 ví dụ có lời giải đầy đủ từng bước, lỗi thường gặp, tóm tắt.",
    `Cuối bài viết đúng tiêu đề "${QUIZ_HEADING}" rồi 4 câu trắc nghiệm theo mẫu:`,
    "Câu 1: <nội dung>\nA. <phương án>\nB. <phương án>\nC. <phương án>\nD. <phương án>\nĐáp án: <chữ cái>\nGiải thích: <một câu>",
  ].join("\n");
}

/** Learner request to the tutor for a lesson that has no reviewed lecture yet, or for extra help. */
export function tutorPrompt(lessonId: string) {
  const found = findLesson(lessonId);
  if (!found) throw new Error("Bài học không tồn tại.");
  const { subject, chapter, lesson } = found;
  return `Giảng giúp mình bài "${lesson.title}" (chương ${chapter.number}: ${chapter.title}, môn ${subjects[subject]}). `
    + `Mục tiêu: ${lesson.objectives.join("; ")}. Giải thích khái niệm, công thức chính kèm ví dụ minh họa dễ hiểu.`;
}

/** Split an AI draft into the lecture body and editable quiz items; unparseable questions are dropped. */
export function parseDraft(answer: string): { body: string; quiz: QuizItem[] } {
  const marker = answer.search(/^#{1,4}\s*Câu hỏi kiểm tra\s*$/im);
  if (marker === -1) return { body: answer.trim(), quiz: [] };
  return { body: answer.slice(0, marker).trim(), quiz: parseQuizBlocks(answer.slice(marker)) };
}

/** Read "Câu N:" multiple-choice blocks (options A–E, "Đáp án:", "Giải thích:"); drops invalid ones. */
export function parseQuizBlocks(text: string, limit = 20): QuizItem[] {
  const quiz: QuizItem[] = [];
  const blocks = text.split(/^\s*\**\s*Câu\s+\d+\s*[:.)]\s*\**\s*/im).slice(1);
  for (const block of blocks) {
    const lines = block.split("\n").map(line => line.trim()).filter(Boolean);
    const options: string[] = [];
    const question: string[] = [];
    let correct = -1;
    let explanation = "";
    for (const line of lines) {
      const option = line.match(/^\**([A-E])[.)]\**\s+(.+)$/);
      const key = line.match(/^\**Đáp án\**\s*:\s*\**\s*([A-E])\b/i);
      const why = line.match(/^\**Giải thích\**\s*:\s*(.+)$/i);
      if (key) correct = key[1].toUpperCase().charCodeAt(0) - 65;
      else if (why) explanation = why[1].trim();
      else if (option && options.length === option[1].charCodeAt(0) - 65) options.push(option[2].trim());
      else if (!options.length) question.push(line);
    }
    const item = { question: question.join(" ").trim(), options, correct, explanation: explanation || undefined };
    if (quizItemSchema.safeParse(item).success) quiz.push(item);
    if (quiz.length === limit) break;
  }
  return quiz;
}

/** Keep only citations the lecture body still uses, so learners never see dangling labels. */
export function usedSources(body: string, sources: LessonSource[]) {
  const labels = new Set(Array.from(body.matchAll(/\[(S\d{1,2})\]/g), match => match[1]));
  return sources.filter(source => labels.has(source.label));
}

export const CHAPTER_PREREQUISITES: Record<string, string[]> = {
  "calculus.c1": [],
  "calculus.c2": ["calculus.c1"],
  "calculus.c3": ["calculus.c1", "calculus.c2"],
  "calculus.c4": ["calculus.c3"],
  "calculus.c5": ["calculus.c3"],
  "calculus.c6": ["calculus.c5"],
  "calculus.c7": ["calculus.c6"],
  "calculus.c8": ["calculus.c1", "calculus.c6"],
  "linear-algebra.c1": [],
  "linear-algebra.c2": ["linear-algebra.c1"],
  "linear-algebra.c3": ["linear-algebra.c1", "linear-algebra.c2"],
  "linear-algebra.c4": ["linear-algebra.c3"],
  "linear-algebra.c5": ["linear-algebra.c4"],
  "linear-algebra.c6": ["linear-algebra.c2", "linear-algebra.c5"],
  "linear-algebra.c7": ["linear-algebra.c4", "linear-algebra.c6"],
  "linear-algebra.c8": ["linear-algebra.c6", "linear-algebra.c7"],
  "physics.c1": [],
  "physics.c2": ["physics.c1"],
  "physics.c3": ["physics.c1", "physics.c2"],
  "physics.c4": ["physics.c2", "physics.c3"],
  "physics.c5": ["physics.c2", "physics.c4"],
  "physics.c6": ["physics.c2", "physics.c3"],
  "physics.c7": ["physics.c3"],
  "physics.c8": ["physics.c7"],
};

export function findMissingPrerequisites(
  subject: Subject,
  targetChapterId: string,
  progress: readonly LessonProgress[],
): CourseChapter[] {
  const prereqIds = CHAPTER_PREREQUISITES[targetChapterId] ?? [];
  if (prereqIds.length === 0) return [];
  const passed = new Set(progress.filter(item => Boolean(item.passed_at)).map(item => item.lesson_id));
  const chapterMap = new Map(course[subject].map(chapter => [chapter.id, chapter]));
  const missing: CourseChapter[] = [];
  for (const id of prereqIds) {
    const ch = chapterMap.get(id);
    if (!ch) continue;
    if (!ch.lessons.every(lesson => passed.has(lesson.id))) {
      missing.push(ch);
    }
  }
  return missing;
}

export type DiagnosticQuestion = {
  chapterNumber: number;
  chapterId: string;
  question: string;
  options: [string, string, string, string];
  correct: number;
  explanation?: string;
};

export const courseDiagnosticSubmitSchema = z.object({
  subject: z.enum(["calculus", "linear-algebra", "physics"]),
  passedLessons: z.array(lessonIdSchema).max(24),
  score: z.number().int().min(0).max(100),
}).strict();

export function diagnosticExamPrompt(subject: Subject): string {
  const chapters = course[subject];
  const chapterLines = chapters
    .map(ch => `Chương ${ch.number}: ${ch.title} (${ch.summary})`)
    .join("; ");
  return [
    `Soạn ${chapters.length} câu trắc nghiệm chẩn đoán đầu vào môn ${subjects[subject]} dựa trên giáo trình của môn.`,
    `Mỗi câu đại diện đúng 1 chương theo thứ tự từ Chương 1 đến Chương ${chapters.length}: ${chapterLines}.`,
    "Mức độ: Trung bình. Mỗi câu kiểm tra đúng kiến thức nền tảng nhất của chương đó, có đúng 4 phương án A-D và đúng 1 phương án đúng. Công thức viết bằng $...$ cân bằng.",
    "Không thêm lời dẫn. Chỉ viết đúng mẫu sau cho từng câu:",
    "Câu 1:\nChương: <1-8>\nNội dung: <câu hỏi>\nA. <phương án>\nB. <phương án>\nC. <phương án>\nD. <phương án>\nĐáp án: <A|B|C|D>\nGiải thích: <một câu>",
  ].join("\n");
}

export function parseDiagnosticBlocks(subject: Subject, rawText: string): DiagnosticQuestion[] {
  const chapters = course[subject];
  const byNumber = new Map(chapters.map(ch => [ch.number, ch]));
  const items: DiagnosticQuestion[] = [];
  const seenChapters = new Set<number>();
  const blocks = rawText.split(/^\s*\**\s*Câu\s+\d+\s*[:.)]\s*\**\s*/im).slice(1);

  blocks.forEach((block, blockIdx) => {
    const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    let chapterNumber = blockIdx + 1;
    const questionLines: string[] = [];
    const options: string[] = [];
    let correct = -1;
    let explanation = "";

    for (const line of lines) {
      const chMatch = line.match(/^(?:[-*•]\s*)?\**Chương\**\s*:\s*(?:Chương\s*)?(\d+)/i);
      if (chMatch) {
        chapterNumber = Number(chMatch[1]);
        continue;
      }
      const promptMatch = line.match(/^(?:[-*•]\s*)?\**(?:Nội\s+dung|Câu\s+hỏi)\**\s*:\s*(.+)$/i);
      if (promptMatch && options.length === 0) {
        questionLines.push(promptMatch[1].trim());
        continue;
      }
      const keyMatch = line.match(/^\**Đáp\s+án\**\s*:\s*\**\s*([A-D])(?=$|[^\p{L}\p{N}_])/iu);
      if (keyMatch) {
        correct = keyMatch[1].toUpperCase().charCodeAt(0) - 65;
        continue;
      }
      const whyMatch = line.match(/^\**Giải\s+thích\**\s*:\s*(.+)$/i);
      if (whyMatch) {
        explanation = whyMatch[1].trim();
        continue;
      }
      const optMatch = line.match(/^\**([A-D])[.)]\**\s+(.+)$/);
      if (optMatch && options.length === optMatch[1].toUpperCase().charCodeAt(0) - 65) {
        options.push(optMatch[2].trim());
        continue;
      }
      if (options.length === 0 && correct === -1) {
        questionLines.push(line);
      }
    }

    const chapter = byNumber.get(chapterNumber);
    if (!chapter || seenChapters.has(chapterNumber) || options.length !== 4 || correct < 0 || correct > 3) {
      return;
    }
    const question = sanitizeCardMath(questionLines.join(" ").replace(/\s*\[S\d{1,2}\]/g, "").trim());
    const cleanOptions = options.map(opt => sanitizeCardMath(opt.replace(/\s*\[S\d{1,2}\]/g, "").trim())) as [string, string, string, string];
    const cleanExplanation = explanation ? sanitizeCardMath(explanation.replace(/\s*\[S\d{1,2}\]/g, "").trim()).slice(0, 1000) : "";

    if (!question || question.length > 800 || !hasValidCardMath(question)) return;
    if (cleanOptions.some(opt => !opt || opt.length > 400 || !hasValidCardMath(opt))) return;
    if (cleanExplanation && !hasValidCardMath(cleanExplanation)) return;

    seenChapters.add(chapterNumber);
    items.push({
      chapterNumber,
      chapterId: chapter.id,
      question,
      options: cleanOptions,
      correct,
      ...(cleanExplanation ? { explanation: cleanExplanation } : {}),
    });
  });

  return items.sort((a, b) => a.chapterNumber - b.chapterNumber);
}

export function evaluateDiagnosticResult(
  subject: Subject,
  items: readonly DiagnosticQuestion[],
  answers: readonly (number | null)[],
): {
  score: number;
  correctCount: number;
  total: number;
  passedChapterIds: string[];
  passedLessonIds: string[];
  weakChapterIds: string[];
} {
  const chapters = course[subject];
  const answeredRight = new Set<string>();
  let correctCount = 0;

  items.forEach((item, index) => {
    if (answers[index] === item.correct) {
      answeredRight.add(item.chapterId);
      correctCount += 1;
    }
  });

  const passedChapterSet = new Set<string>();
  const weakChapterIds: string[] = [];
  for (const ch of chapters) {
    const prereqs = CHAPTER_PREREQUISITES[ch.id] ?? [];
    const prereqsOk = prereqs.every(pid => passedChapterSet.has(pid));
    if (answeredRight.has(ch.id) && prereqsOk) {
      passedChapterSet.add(ch.id);
    } else {
      weakChapterIds.push(ch.id);
    }
  }

  const passedChapterIds = chapters.filter(ch => passedChapterSet.has(ch.id)).map(ch => ch.id);
  const passedLessonIds = chapters
    .filter(ch => passedChapterSet.has(ch.id))
    .flatMap(ch => ch.lessons.map(lesson => lesson.id));
  const total = items.length;
  const score = total > 0 ? Math.round((100 * correctCount) / total) : 0;

  return { score, correctCount, total, passedChapterIds, passedLessonIds, weakChapterIds };
}
