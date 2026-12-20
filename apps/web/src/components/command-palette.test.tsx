import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandPalette } from "./command-palette";

describe("CommandPalette", () => {
  it("renders grouped quick search items and shortcut hint when open", () => {
    const html = renderToStaticMarkup(
      <CommandPalette
        open
        onClose={() => {}}
        items={[
          { id: "a-1", group: "Thao tác nhanh", label: "Phiên chat mới", badge: "Lệnh", onSelect: () => {} },
          { id: "d-1", group: "Tài liệu", label: "Giáo trình Giải tích 1.pdf", subtitle: "Giải tích", onSelect: () => {} },
        ]}
      />,
    );

    expect(html).toContain("Tìm nhanh");
    expect(html).toContain("Thao tác nhanh");
    expect(html).toContain("Phiên chat mới");
    expect(html).toContain("Giáo trình Giải tích 1.pdf");
    expect(html).toContain("Enter để mở");
  });

  it("renders empty state when no items exist", () => {
    const html = renderToStaticMarkup(<CommandPalette open onClose={() => {}} items={[]} />);
    expect(html).toContain("Không tìm thấy kết quả phù hợp.");
  });
});
