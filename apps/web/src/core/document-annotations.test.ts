import { describe, expect, it } from "vitest";
import {
  buildPageTutorPrompt,
  createAnnotationSchema,
  toggleAnnotationResolvedSchema,
} from "./document-annotations";

describe("document-annotations helpers", () => {
  it("validates annotation creation and resolved toggle payloads", () => {
    expect(
      createAnnotationSchema.safeParse({
        pageNumber: 4,
        content: "Mình chưa hiểu bước đổi biến ở cuối trang.",
        quote: "Đặt u = sin(x)",
        kind: "confused",
      }).success,
    ).toBe(true);

    expect(
      createAnnotationSchema.safeParse({
        pageNumber: 0,
        content: "",
        kind: "question",
      }).success,
    ).toBe(false);

    expect(toggleAnnotationResolvedSchema.safeParse({ resolved: true }).success).toBe(true);
  });

  it("builds a page-anchored tutor prompt with optional quote", () => {
    const withQuote = buildPageTutorPrompt("Giải tích 1.pdf", 12, "Định lý Lagrange");
    expect(withQuote).toContain("Giải tích 1.pdf");
    expect(withQuote).toContain("trang 12");
    expect(withQuote).toContain("Định lý Lagrange");

    const plain = buildPageTutorPrompt("Vật lý.pdf", 5);
    expect(plain).toContain("trang 5");
  });
});
