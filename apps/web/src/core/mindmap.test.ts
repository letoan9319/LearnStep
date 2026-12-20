import { describe, expect, it } from "vitest";
import { mindMapNodeTutorPrompt, mindMapPrompt, parseMindMap, readMindMapPayload } from "./mindmap";

describe("mindmap", () => {
  it("builds a structured mind map prompt recognized by the server", () => {
    const prompt = mindMapPrompt("Đạo hàm và ứng dụng", "calculus", true);
    expect(prompt).toContain('Sơ đồ tư duy về "Đạo hàm và ứng dụng", môn Giải tích');
    expect(prompt).toContain("Nhánh 1:");
    expect(prompt).toContain("dựa trên tài liệu đã chọn");
  });

  it("parses template branches, children, root, summary, and sanitizes math", () => {
    const parsed = parseMindMap([
      "Gốc: Đạo hàm",
      "Tóm tắt: Tốc độ biến thiên tức thời của hàm số $f(x)$.",
      "Nhánh 1: Định nghĩa | Giới hạn tỷ số gia",
      "  - Ý 1.1: Công thức | `\\frac{f(x+h)-f(x)}{h}`",
      "  - Ý 1.2: Ý nghĩa hình học | Hệ số góc tiếp tuyến",
      "Nhánh 2: Quy tắc tính | Các phép toán cơ bản",
      "  - Ý 2.1: Đạo hàm tích | $(uv)' = u'v + uv'$",
    ].join("\n"));

    expect(parsed).not.toBeNull();
    expect(parsed?.root).toBe("Đạo hàm");
    expect(parsed?.branches).toHaveLength(2);
    expect(parsed?.branches[0].children[0].summary).toContain("$\\frac{f(x+h)-f(x)}{h}$");
    expect(parsed?.branches[1].children[0].label).toBe("Đạo hàm tích");
  });

  it("returns null when fewer than two branches exist", () => {
    expect(parseMindMap("Gốc: Chủ đề\nNhánh 1: Duy nhất")).toBeNull();
  });

  it("reads saved payloads and builds node tutor prompts", () => {
    const data = readMindMapPayload({
      mindmap: {
        root: "Ma trận",
        summary: "Mảng số hai chiều.",
        branches: [{ id: "b-1", label: "Định thức", summary: "Giá trị đặc trưng", children: [] }],
      },
    });
    expect(data?.root).toBe("Ma trận");
    expect(mindMapNodeTutorPrompt("Định thức", "Giá trị đặc trưng", "Ma trận")).toContain("Định thức");
  });
});
