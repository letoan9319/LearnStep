import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { snippetForMessage, StudyGroups } from "./study-groups";

describe("StudyGroups UI & helpers", () => {
  it("renders Lớp học phần, Nhóm tự học, and Nhắn riêng community tabs with search and create controls", () => {
    const html = renderToStaticMarkup(
      <StudyGroups userId="user-1" username="minh_anh" />,
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain("Lớp học phần");
    expect(html).toContain("Nhóm tự học");
    expect(html).toContain("Nhắn riêng");
    expect(html).toContain('aria-selected="false">Lớp học phần</button>');
    expect(html).toContain('aria-selected="true">Nhóm tự học</button>');
    expect(html).toContain('aria-selected="false">Nhắn riêng</button>');
    expect(html).toContain("Tạo nhóm");
    expect(html).toContain("Tìm nhóm học");
    expect(html).toContain("Bài khó cũng dễ hơn khi có bạn học");
    expect(html).toContain("/stickers/steppy/static/book-peek.webp");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("opens Nhắn riêng mode directly when initialDirectThreadId is supplied", () => {
    const html = renderToStaticMarkup(
      <StudyGroups
        userId="user-1"
        username="minh_anh"
        initialDirectThreadId="318b12a1-0c59-45a3-bd28-5304d98b92e9"
      />,
    );

    expect(html).toContain('aria-selected="true">Nhắn riêng</button>');
    expect(html).toContain("Tìm bạn học theo username");
    expect(html).toContain("Trao đổi riêng 1-1 với bạn học");
    expect(html).toContain("/stickers/steppy/static/hello.webp");
  });

  it("formats reply and pin snippets cleanly for revoked, sticker, image, and text messages", () => {
    expect(
      snippetForMessage({ content: "secret", has_image: true, deleted_at: "2026-12-16T00:00:00Z" }),
    ).toBe("Tin nhắn đã được thu hồi");

    expect(
      snippetForMessage({ content: "", sticker_id: "hello" }),
    ).toContain("[Nhãn dán:");
    expect(
      snippetForMessage({ content: "", sticker_id: "wave" }),
    ).toBe("[Nhãn dán: Vẫy chào]");
    expect(
      snippetForMessage({ content: "", sticker_id: "deadline" }),
    ).toBe("[Nhãn dán: Chạy deadline]");

    expect(
      snippetForMessage({ content: " ", has_image: true }),
    ).toBe("[Hình ảnh]");

    expect(
      snippetForMessage({ content: "Đề câu 3", has_image: true }),
    ).toBe("[Ảnh] Đề câu 3");

    expect(
      snippetForMessage({ content: "  Tính đạo hàm cấp hai  " }),
    ).toBe("Tính đạo hàm cấp hai");
  });
});
