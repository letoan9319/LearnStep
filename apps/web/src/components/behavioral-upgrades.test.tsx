import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudyStreak } from "@/core/types";
import { DocumentAnnotationsPanel } from "./document-annotations-panel";
import { FlashcardBoard } from "./flashcard-board";
import { MindMapViewer } from "./mindmap-viewer";
import { SectionInsightsModal } from "./section-insights-modal";
import { StudyStreakCard } from "./study-streak";

describe("behavioral upgrade UI components", () => {
  it("renders streak freeze shield count, frozen day marker, and freeze/recover controls", () => {
    const streak: StudyStreak = {
      current: 5,
      longest: 10,
      total_days: 14,
      today: "2026-12-21",
      today_completed: true,
      last_study_date: "2026-12-21",
      timezone: "Asia/Ho_Chi_Minh",
      freezes_available: 1,
      recoverable_date: "2026-12-20",
      can_recover_today: true,
      week: Array.from({ length: 7 }, (_, i) => ({
        date: `2026-12-${15 + i}`,
        completed: i === 6,
        frozen: i === 5,
      })),
    };
    const html = renderToStaticMarkup(<StudyStreakCard data={streak} onStreakAction={() => undefined} />);
    expect(html).toContain("Khiên bảo vệ: 1/2");
    expect(html).toContain("Dùng khiên giữ chuỗi (1/2)");
    expect(html).toContain("Khôi phục ngày qua");
    expect(html).toContain("is-frozen");
    expect(html).toContain("Đã bảo vệ");
  });

  it("renders cloze front blanks and image occlusion overlays in FlashcardBoard", () => {
    const clozeHtml = renderToStaticMarkup(
      <FlashcardBoard
        items={[{ id: "c1", front: "Đạo hàm của $\\sin x$ là {{\\cos x::lượng giác}}", back: "Ghi nhớ" }]}
        index={0}
        onIndexChange={() => undefined}
        flipped={false}
        onFlip={() => undefined}
      />,
    );
    expect(clozeHtml).toContain("Điền khuyết");
    expect(clozeHtml).toContain("[... lượng giác ...]");

    const occHtml = renderToStaticMarkup(
      <FlashcardBoard
        items={[
          {
            id: "c2",
            front: "Nhãn bị che là gì?",
            back: "Lực ma sát",
            occlusion: {
              imageUrl: "/api/documents/11111111-1111-4111-8111-111111111111/figures/22222222-2222-4222-8222-222222222222",
              documentName: "VatLy.pdf",
              page: 2,
              masks: [{ id: "m1", x: 10, y: 15, w: 20, h: 12, label: "Ô 1" }],
            },
          },
        ]}
        index={0}
        onIndexChange={() => undefined}
        flipped={false}
        onFlip={() => undefined}
      />,
    );
    expect(occHtml).toContain("Hình che nhãn");
    expect(occHtml).toContain("Ô 1");
  });

  it("renders metacognitive self-check toggles in MindMapViewer", () => {
    const html = renderToStaticMarkup(
      <MindMapViewer
        data={{
          root: "Đạo hàm",
          summary: "Khái niệm cốt lõi",
          branches: [{ id: "b1", label: "Quy tắc chuỗi", summary: "Hàm hợp", children: [] }],
        }}
        onAskNode={() => undefined}
      />,
    );
    expect(html).toContain("Đã nắm");
    expect(html).toContain("Còn mơ hồ");
  });

  it("renders page-anchored annotations panel and hot document pages in SectionInsightsModal", () => {
    const docId = "11111111-1111-4111-8111-111111111111";
    const panelHtml = renderToStaticMarkup(
      <DocumentAnnotationsPanel
        documentId={docId}
        documentName="Giải tích 1.pdf"
        activePage={4}
        onSelectPage={() => undefined}
        initialData={{
          can_moderate: true,
          page_counts: [{ page_number: 4, total: 2, confused: 1, unresolved: 1 }],
          annotations: [
            {
              id: "a1",
              document_id: docId,
              user_id: "u1",
              username: "minh",
              page_number: 4,
              quote: "Định lý Rolle",
              content: "Tại sao cần khả vi trên khoảng mở?",
              kind: "confused",
              parent_id: null,
              resolved: false,
              created_at: "2026-12-21T01:00:00Z",
              can_resolve: true,
              can_delete: true,
            },
          ],
        }}
      />,
    );
    expect(panelHtml).toContain("Thảo luận theo trang");
    expect(panelHtml).toContain("Hỏi trợ giảng về trang 4");
    expect(panelHtml).toContain("Tr.4 (2 · 1 khó)");
    expect(panelHtml).toContain("Tại sao cần khả vi trên khoảng mở?");

    const insightsHtml = renderToStaticMarkup(
      <SectionInsightsModal
        open
        onClose={() => undefined}
        section={{ id: "s1", code: "MI1111", title: "Giải tích I" }}
        initialData={{
          section_id: "s1",
          enrolled_students: 20,
          active_students_7d: 12,
          total_assignments: 1,
          avg_completion_rate: 80,
          avg_score: 8.5,
          assignments: [],
          top_missed_questions: [],
          hot_document_pages: [
            {
              document_id: docId,
              document_name: "Giải tích 1.pdf",
              page_number: 4,
              total_count: 5,
              confused_count: 3,
              unresolved_count: 2,
            },
          ],
        }}
      />,
    );
    expect(insightsHtml).toContain("Bản đồ trang khó hiểu");
    expect(insightsHtml).toContain("Giải tích 1.pdf · Trang 4");
    expect(insightsHtml).toContain("3 khó hiểu");
  });
});
