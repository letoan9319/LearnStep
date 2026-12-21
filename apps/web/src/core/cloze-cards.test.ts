import { describe, expect, it } from "vitest";
import {
  cardOcclusionSchema,
  hasClozeSyntax,
  renderClozeBack,
  renderClozeFront,
  toAnkiCloze,
} from "./cloze-cards";
import { exportCardsToAnkiCsv } from "./study-export";

describe("cloze-cards helpers", () => {
  it("detects, renders front/back, and exports Anki cloze syntax", () => {
    const raw = "Định lý {{Rolle::điều kiện f(a)=f(b)}} yêu cầu hàm {{liên tục}} trên đoạn đóng.";
    expect(hasClozeSyntax(raw)).toBe(true);
    expect(hasClozeSyntax("Thẻ bình thường")).toBe(false);
    expect(renderClozeFront(raw)).toBe("Định lý [... điều kiện f(a)=f(b) ...] yêu cầu hàm [...] trên đoạn đóng.");
    expect(renderClozeBack(raw)).toBe("Định lý **Rolle** yêu cầu hàm **liên tục** trên đoạn đóng.");
    expect(toAnkiCloze(raw)).toBe(
      "Định lý {{c1::Rolle::điều kiện f(a)=f(b)}} yêu cầu hàm {{c2::liên tục}} trên đoạn đóng.",
    );

    const csv = exportCardsToAnkiCsv([{ front: raw, back: "Xem lại giả thiết" }], "calculus");
    expect(csv).toContain("{{c1::Rolle::điều kiện f(a)=f(b)}}");
    expect(csv).toContain("{{c2::liên tục}}");
  });

  it("accepts only internal document/figure URLs for image occlusion payloads", () => {
    const valid = cardOcclusionSchema.safeParse({
      imageUrl: "/api/documents/11111111-1111-4111-8111-111111111111/figures/22222222-2222-4222-8222-222222222222",
      documentName: "Vat ly.pdf",
      page: 3,
      masks: [{ id: "m1", x: 10, y: 20, w: 25, h: 12, label: "Lực ma sát" }],
    });
    expect(valid.success).toBe(true);

    const external = cardOcclusionSchema.safeParse({
      imageUrl: "https://evil.example/image.png",
      masks: [{ id: "m1", x: 10, y: 20, w: 25, h: 12 }],
    });
    expect(external.success).toBe(false);
  });
});
