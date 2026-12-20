import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioItem } from "@/core/types";
import {
  buildStudioTitle,
  formatDuration,
  readFlashcards,
  readQuizPayload,
  StudyStudio,
} from "./study-studio";

const noop = () => {};

function makeItem(overrides: Partial<StudioItem>): StudioItem {
  return {
    id: "318b12a1-0c59-45a3-bd28-5304d98b92e9",
    user_id: "user-1",
    conversation_id: "conv-1",
    kind: "video",
    title: "Video: Đạo hàm",
    topic: "Giải thích ý nghĩa hình học của đạo hàm",
    subject: "calculus",
    status: "ready",
    progress_message: null,
    error: null,
    payload: {},
    source_count: 1,
    storage_provider: "r2",
    storage_path: "studio-videos/user-1/item-1.mp4",
    subtitle_path: "studio-videos/user-1/item-1.srt",
    duration_seconds: 125,
    size_bytes: 1200000,
    job_id: "job-1",
    created_at: "2026-12-16T08:00:00Z",
    updated_at: "2026-12-16T08:02:00Z",
    ...overrides,
  };
}

describe("StudyStudio", () => {
  it("renders Studio header, collapse control, three action tiles, and empty state", () => {
    const html = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
      />,
    );

    expect(html).toContain("Studio");
    expect(html).toContain('aria-label="Thu gọn Studio"');
    expect(html).toContain("Video giải thích");
    expect(html).toContain("Sơ đồ tư duy");
    expect(html).toContain("Thẻ ghi nhớ");
    expect(html).toContain("Bài kiểm tra");
    expect(html).toContain("0 mục");
    expect(html).toContain("Chưa có nội dung nào.");
  });

  it("renders video creation drawer with quality, VieNeuTTS voice options, and prefilled topic", () => {
    const html = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={["doc-1"]}
        chatSubject="calculus"
        defaultTopic="Ý nghĩa hình học của đạo hàm"
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="video"
      />,
    );

    expect(html).toContain("Tạo Video giải thích");
    expect(html).toContain("Ý nghĩa hình học của đạo hàm");
    expect(html).toContain("Tất cả môn học");
    expect(html).toContain("720p (Cân bằng)");
    expect(html).toContain("1080p (Cao)");
    expect(html).toContain("Trúc Ly");
    expect(html).toContain("Tạo video");

    const allSubjectsHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject=""
        defaultTopic="Tổng ôn"
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="video"
      />,
    );
    expect(allSubjectsHtml).toMatch(/<option[^>]*selected=""[^>]*value=""[^>]*>Tất cả môn học<\/option>|<option[^>]*value=""[^>]*selected=""[^>]*>Tất cả môn học<\/option>/);

    const flashcardHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic="Chuỗi lũy thừa"
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="flashcards"
      />,
    );
    expect(flashcardHtml).toContain('role="dialog"');
    expect(flashcardHtml).toContain('aria-modal="true"');
    expect(flashcardHtml).toContain("Số lượng thẻ (tối đa 50)");
    expect(flashcardHtml).toContain('type="number"');
    expect(flashcardHtml).toContain('min="1"');
    expect(flashcardHtml).toContain('max="50"');
    expect(flashcardHtml).toContain("Chọn nhanh số lượng thẻ");
    expect(flashcardHtml).toContain(">50<");
  });

  it("renders running video progress with stop control alongside ready flashcards and quiz items", () => {
    const runningVideo = makeItem({
      id: "vid-run",
      title: "Video: Tích phân",
      status: "running",
      progress_message: "[2/5] Đang tạo giọng đọc VieNeuTTS...",
      duration_seconds: null,
      source_count: 0,
    });
    const cardsItem = makeItem({
      id: "cards-1",
      kind: "flashcards",
      title: "Thẻ ghi nhớ: Ma trận",
      topic: "Ma trận khả nghịch",
      source_count: 2,
      payload: {
        cards: [
          { id: "c1", front: "Điều kiện khả nghịch?", back: "$\\det(A) \\neq 0$" },
          { id: "c2", front: "Nghịch đảo $A^{-1}$?", back: "$\\frac{1}{\\det A} \\text{adj}(A)$" },
        ],
      },
    });
    const quizItem = makeItem({
      id: "quiz-1",
      kind: "quiz",
      title: "Bài kiểm tra: Giới hạn",
      topic: "Giới hạn hàm số",
      source_count: 0,
      payload: {
        items: [
          { question: "$\\lim_{x\\to 0} \\frac{\\sin x}{x} = ?$", options: ["0", "1", "2", "Không tồn tại"], correct: 1 },
        ],
        lastScore: { correct: 1, total: 1, answers: [1], updatedAt: "2026-12-16T08:10:00Z" },
      },
    });

    const html = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject=""
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[runningVideo, cardsItem, quizItem]}
      />,
    );

    expect(html).toContain("3 mục");
    expect(html).toContain("[2/5] Đang tạo giọng đọc VieNeuTTS...");
    expect(html).toContain('aria-label="Dừng tạo Video: Tích phân"');
    expect(html).toContain("2 thẻ · Thẻ ghi nhớ · 2 nguồn");
    expect(html).toContain("1 câu · 1/1 đúng");
  });

  it("renders video player modal, FlashcardBoard modal, and Quiz modal", () => {
    const readyVideo = makeItem({ id: "vid-1", title: "Video: Đạo hàm" });
    const videoHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject=""
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[readyVideo]}
        initialViewerItem={readyVideo}
      />,
    );
    expect(videoHtml).toContain('src="/api/studio/vid-1/video"');
    expect(videoHtml).toContain("Thanh tiến trình video");
    expect(videoHtml).toContain("Tua lùi 5 giây");
    expect(videoHtml).toContain("Tua tới 5 giây");
    expect(videoHtml).toContain("1x");
    expect(videoHtml).toContain('href="/api/studio/vid-1/video?download=1"');
    expect(videoHtml).toContain("Tải MP4");

    const readyCards = makeItem({
      id: "cards-2",
      kind: "flashcards",
      title: "Thẻ ghi nhớ: Tích phân",
      payload: {
        cards: [{ id: "c1", front: "Công thức Newton-Leibniz?", back: "$\\int_a^b f(x)dx = F(b) - F(a)$" }],
      },
    });
    const cardsHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject=""
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[readyCards]}
        initialViewerItem={readyCards}
      />,
    );
    expect(cardsHtml).toContain("Thẻ 1/1");
    expect(cardsHtml).toContain('class="katex"');

    const readyQuiz = makeItem({
      id: "quiz-2",
      kind: "quiz",
      title: "Bài kiểm tra: Sóng cơ",
      payload: {
        items: [
          {
            question: "Bước sóng $\\lambda$ liên hệ với chu kỳ $T$ thế nào?",
            options: ["$\\lambda = vT$", "$\\lambda = v/T$", "$\\lambda = T/v$", "$\\lambda = v + T$"],
            correct: 0,
            explanation: "Quãng đường sóng truyền trong một chu kỳ là $\\lambda = vT$.",
          },
        ],
        lastScore: null,
      },
    });
    const quizHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="physics"
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[readyQuiz]}
        initialViewerItem={readyQuiz}
      />,
    );
    expect(quizHtml).toContain("Câu 1.");
    expect(quizHtml).toContain("Nộp bài");
    expect(quizHtml).toContain('class="katex"');

    const submittedQuiz = makeItem({
      id: "quiz-3",
      kind: "quiz",
      title: "Bài kiểm tra: Sóng cơ",
      payload: {
        items: [
          {
            question: "Bước sóng liên hệ với chu kỳ thế nào?",
            options: ["vT", "v/T", "T/v", "v + T"],
            correct: 0,
            explanation: "Quãng đường sóng truyền trong một chu kỳ.",
          },
        ],
        lastScore: { correct: 0, total: 1, answers: [1], updatedAt: "2026-12-20T00:00:00Z" },
      },
    });
    const submittedHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="physics"
        defaultTopic=""
        workerOnline
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[submittedQuiz]}
        initialViewerItem={submittedQuiz}
      />,
    );
    expect(submittedHtml).toContain("Đáp án đúng");
    expect(submittedHtml).toContain("Bạn chọn");
    expect(submittedHtml).toContain("Chưa đúng · Bạn chọn B · Đáp án đúng: A.");
    expect(submittedHtml).toContain("Quãng đường sóng truyền trong một chu kỳ.");
  });

  it("formats durations, titles, and parses payloads safely", () => {
    expect(formatDuration(125)).toBe("2:05");
    expect(formatDuration(null)).toBeNull();
    expect(buildStudioTitle("video", "  Đạo   hàm  ")).toBe("Video: Đạo hàm");
    expect(readFlashcards({ cards: [{ front: "A", back: "B" }, { front: "", back: "bad" }] })).toEqual([
      { id: "card-0", front: "A", back: "B" },
    ]);
    expect(readQuizPayload({ items: [{ question: "Q", options: ["1", "2"], correct: 1 }] }).items).toHaveLength(1);
  });

  it("gates video creation on local worker while allowing flashcards via serverless Deploy API", () => {
    const videoOfflineHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic="Ý nghĩa đạo hàm"
        workerOnline
        localWorkerOnline={false}
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="video"
      />,
    );
    expect(videoOfflineHtml).toContain("Tính năng tạo video hiện tạm chưa khả dụng. Vui lòng thử lại sau.");
    expect(videoOfflineHtml).not.toContain("Manim + VieNeuTTS");
    const videoSubmitBtn = videoOfflineHtml.match(/<button[^>]*>Tạo video<\/button>/)?.[0] ?? "";
    expect(videoSubmitBtn).toContain("disabled");
    expect(videoOfflineHtml).toContain("Giao diện video");
    expect(videoOfflineHtml).toContain("Nền tối");
    expect(videoOfflineHtml).toContain("Nền sáng");

    const flashcardsServerlessHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic="Ý nghĩa đạo hàm"
        workerOnline
        localWorkerOnline={false}
        quotaBlocked={false}
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="flashcards"
      />,
    );
    expect(flashcardsServerlessHtml).not.toContain("Trợ giảng hiện chưa sẵn sàng.");
    expect(flashcardsServerlessHtml).toContain("Mức độ");
    expect(flashcardsServerlessHtml).toContain("Dễ");
    expect(flashcardsServerlessHtml).toContain("Trung bình");
    expect(flashcardsServerlessHtml).toContain("Khó");
    const flashSubmitBtn = flashcardsServerlessHtml.match(/<button[^>]*>Tạo thẻ ghi nhớ<\/button>/)?.[0] ?? "";
    expect(flashSubmitBtn).not.toContain("disabled");

    // Chat-only quota: quotaBlocked must not disable Studio flashcards or video creation.
    const quotaBlockedFlashcards = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic="Ý nghĩa đạo hàm"
        workerOnline
        localWorkerOnline
        quotaBlocked
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="flashcards"
      />,
    );
    expect(quotaBlockedFlashcards).not.toContain("Tài khoản đang tạm chạm hạn mức AI.");
    const qbFlashBtn = quotaBlockedFlashcards.match(/<button[^>]*>Tạo thẻ ghi nhớ<\/button>/)?.[0] ?? "";
    expect(qbFlashBtn).not.toContain("disabled");

    const mindMapHtml = renderToStaticMarkup(
      <StudyStudio
        conversationId="conv-1"
        temporary={false}
        selectedDocuments={[]}
        chatSubject="calculus"
        defaultTopic="Đạo hàm"
        workerOnline
        quotaBlocked
        onQuotaChanged={noop}
        onCollapse={noop}
        initialItems={[]}
        initialDrawer="mindmap"
      />,
    );
    expect(mindMapHtml).toContain("Tạo Sơ đồ tư duy");
    const mindMapBtn = mindMapHtml.match(/<button[^>]*>Tạo sơ đồ tư duy<\/button>/)?.[0] ?? "";
    expect(mindMapBtn).not.toContain("disabled");
    expect(buildStudioTitle("mindmap", "Đạo hàm")).toBe("Sơ đồ tư duy: Đạo hàm");
  });
});
