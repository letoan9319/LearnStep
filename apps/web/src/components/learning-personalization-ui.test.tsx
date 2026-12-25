import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TermsPage from "@/app/terms/page";
import { LearningConsentModal } from "./learning-consent-provider";

describe("Learning terms and personalization consent UI", () => {
  it("renders public /terms page with strict learning-only purpose limitation and zero emojis", () => {
    const html = renderToStaticMarkup(<TermsPage />);
    expect(html).toContain("Điều khoản sử dụng và dữ liệu cá nhân hóa học tập");
    expect(html).toContain("Chưa chắc / Chắc chắn");
    expect(html).toContain("không bán, không chia sẻ dữ liệu học tập cho bên thứ ba");
    expect(html).toContain("Row-Level Security");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders LearningConsentModal cleanly with explicit opt-in and standard-mode decline choices", () => {
    const html = renderToStaticMarkup(
      <LearningConsentModal
        open
        saving={false}
        error=""
        currentEnabled={false}
        onAccept={() => undefined}
        onDecline={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Điều khoản dữ liệu &amp; Cá nhân hóa học tập");
    expect(html).toContain("Đồng ý &amp; Bật cá nhân hóa");
    expect(html).toContain("Chỉ học chế độ tiêu chuẩn");
    expect(html).toContain('href="/terms"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
