import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AppError from "@/app/error";
import { HelpCenterClient } from "@/app/help/help-center-client";
import NotFound from "@/app/not-found";
import { StatusClient } from "@/app/status/status-client";
import type { PublicSystemStatus } from "@/core/support-types";
import { AiMessageFeedbackBar } from "./ai-message-feedback";

describe("Support, Help, Status, Error pages, and AI feedback UI", () => {
  it("renders searchable Help Center FAQ without emojis", () => {
    const html = renderToStaticMarkup(<HelpCenterClient />);
    expect(html).toContain("TRUNG TÂM TRỢ GIÚP");
    expect(html).toContain("Bạn đang cần hỗ trợ điều gì?");
    expect(html).toContain("Tài liệu &amp; OCR");
    expect(html).toContain("Thang gợi ý Socratic");
    expect(html).toContain('href="/study?support=bug"');
    expect(html).toContain('href="/status"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders Public System Status with service health matrix and active announcements", () => {
    const sampleStatus: PublicSystemStatus = {
      checked_at: "2026-12-25T03:00:00.000Z",
      overall: "maintenance",
      announcements_enabled: true,
      services: [
        {
          key: "web",
          label: "Ứng dụng web & API",
          state: "operational",
          summary: "Hoạt động ổn định.",
        },
        {
          key: "document_ocr",
          label: "Xử lý tài liệu & OCR",
          state: "maintenance",
          summary: "Tính năng OCR ảnh đề bài đang tạm ngưng bảo trì.",
        },
      ],
      announcements: [
        {
          id: "ann-1",
          title: "Bảo trì OCR định kỳ",
          body: "Tạm ngưng quét ảnh bài tập trong 15 phút.",
          severity: "maintenance",
          affected_services: ["document_ocr"],
          starts_at: "2026-12-25T02:55:00.000Z",
          ends_at: null,
          created_at: "2026-12-25T02:55:00.000Z",
        },
      ],
    };

    const html = renderToStaticMarkup(<StatusClient initialStatus={sampleStatus} />);
    expect(html).toContain("Hệ thống đang có lịch bảo trì một phần");
    expect(html).toContain("Bảo trì OCR định kỳ");
    expect(html).toContain("Xử lý tài liệu &amp; OCR");
    expect(html).toContain("Đang bảo trì");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders AI Message Feedback bar with neutral Hữu ích / Chưa ổn actions", () => {
    const html = renderToStaticMarkup(
      <AiMessageFeedbackBar
        messageId="318b12a1-0c59-45a3-bd28-5304d98b92e9"
        value={null}
        onSaved={() => undefined}
        onRemoved={() => undefined}
      />,
    );
    expect(html).toContain("Hữu ích");
    expect(html).toContain("Chưa ổn");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders custom Vietnamese Error and 404 boundaries cleanly with incident digest", () => {
    const err = Object.assign(new Error("Render boom"), { digest: "dig-99887766" });
    const errHtml = renderToStaticMarkup(<AppError error={err} reset={() => undefined} />);
    expect(errHtml).toContain("Đã xảy ra lỗi không mong muốn");
    expect(errHtml).toContain("dig-99887766");
    expect(errHtml).toContain("Báo lỗi này");
    expect(errHtml).not.toMatch(/\p{Extended_Pictographic}/u);

    const notFoundHtml = renderToStaticMarkup(<NotFound />);
    expect(notFoundHtml).toContain("404");
    expect(notFoundHtml).toContain("Đường dẫn bạn mở không tồn tại");
    expect(notFoundHtml).toContain('href="/help"');
    expect(notFoundHtml).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
