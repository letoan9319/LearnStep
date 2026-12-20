import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StudyModal } from "./study-modal";

const noop = () => {};

describe("StudyModal", () => {
  it("renders nothing when closed", () => {
    const html = renderToStaticMarkup(
      <StudyModal open={false} onClose={noop} title="Ẩn">
        <p>Nội dung ẩn</p>
      </StudyModal>,
    );
    expect(html).toBe("");
  });

  it("renders accessible inline dialog markup with subtitle, footer, and busy close lock", () => {
    const html = renderToStaticMarkup(
      <StudyModal
        open
        onClose={noop}
        title="Tạo ghi chú"
        subtitle="Tối đa 1200 ký tự"
        size="lg"
        busy
        footer={<button type="button">Lưu ghi chú</button>}
      >
        <p>Biểu mẫu ghi chú</p>
      </StudyModal>,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Tạo ghi chú");
    expect(html).toContain("Tối đa 1200 ký tự");
    expect(html).toContain("Biểu mẫu ghi chú");
    expect(html).toContain("Lưu ghi chú");
    const closeBtn = html.match(/<button[^>]*>Đóng<\/button>/)?.[0] ?? "";
    expect(closeBtn).toContain("disabled");
  });
});
