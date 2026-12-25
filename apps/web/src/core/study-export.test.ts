import { describe, expect, it } from "vitest";
import { buildPrintableCheatSheetHtml, exportCardsToAnkiCsv, exportPlanToMarkdown, safeExportSlug } from "./study-export";

describe("study-export", () => {
  it("exports UTF-8 BOM Anki CSV with RFC 4180 escaping", () => {
    const csv = exportCardsToAnkiCsv([
      { front: 'Đạo hàm "sin x"', back: "$\\cos x$, hàm chẵn" },
      { front: "   ", back: "bỏ qua" },
    ], "calculus deck");

    expect(csv.startsWith("\uFEFFFront,Back,Tags\n")).toBe(true);
    expect(csv).toContain('"Đạo hàm ""sin x"""');
    expect(csv).toContain('"$\\cos x$, hàm chẵn"');
    expect(csv).toContain("calculus-deck");
    expect(csv).not.toContain("bỏ qua");
  });

  it("exports clean markdown summary, notes, and cards", () => {
    const md = exportPlanToMarkdown(
      {
        topic: "Đạo hàm",
        subject: "calculus",
        goal: "Nắm quy tắc dây chuyền",
        summary: "Công thức cốt lõi $f'(x)$.",
        notes: [{ text: "Chú ý hàm hợp", source: "/study/documents/1" }],
      },
      [{ front: "$\\sin x$", back: "$\\cos x$" }, { front: "$|x|$", back: "Trị tuyệt đối |x|" }],
    );

    expect(md).toContain("# Đạo hàm");
    expect(md).toContain("## Tóm tắt trọng tâm");
    expect(md).toContain("1. Chú ý hàm hợp");
    expect(md).toContain("| $\\sin x$ | $\\cos x$ |");
    expect(md).toContain("| $&#124;x&#124;$ | Trị tuyệt đối &#124;x&#124; |");
  });

  it("builds safe printable A4 HTML with KaTeX rendering and escaped text", () => {
    const html = buildPrintableCheatSheetHtml(
      {
        topic: "Tích phân <script>alert(1)</script>",
        subject: "calculus",
        summary: "Ta có $\\int x\\,dx = \\frac{x^2}{2} + C$.",
      },
      [{ front: "Cận đối xứng", back: "$$\\int_{-a}^{a} x\\,dx = 0$$" }],
    );

    expect(html).toContain("@page { size: A4;");
    expect(html).toContain("katex");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(safeExportSlug("Đạo hàm & Ứng dụng!")).toBe("dao-ham-ung-dung");
  });
});
