import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudyStreak } from "@/core/types";
import { FlashcardBoard } from "./flashcard-board";
import { MindMapViewer } from "./mindmap-viewer";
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
});
