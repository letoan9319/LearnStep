import { describe, expect, it } from "vitest";
import { resolveWebProvider, safeExternalUrl } from "./web-source";

describe("web-source URL and domain matching", () => {
  it("matches exact domains and real subdomains without matching spoofed lookalike hosts", () => {
    expect(resolveWebProvider({ url: "https://en.wikipedia.org/wiki/Derivative", kind: "web" })).toBe("Wikipedia");
    expect(resolveWebProvider({ url: "https://wikipedia.org/wiki/Derivative", kind: "web" })).toBe("Wikipedia");
    expect(resolveWebProvider({ url: "https://arxiv.org/abs/2404.13208", kind: "article" })).toBe("arXiv");
    expect(resolveWebProvider({ url: "https://api.openalex.org/works/W1", kind: "article" })).toBe("OpenAlex");
    expect(resolveWebProvider({ url: "https://vi.wikibooks.org/wiki/Toan", kind: "web" })).toBe("Wikibooks");

    expect(resolveWebProvider({ url: "https://evilwikipedia.org/wiki/Fake", kind: "web" })).toBe("evilwikipedia.org");
    expect(resolveWebProvider({ url: "https://notarxiv.org/abs/1234", kind: "article" })).toBe("Bài báo");
    expect(resolveWebProvider({ url: "https://fakeopenalex.org/W1", kind: "web" })).toBe("fakeopenalex.org");
    expect(resolveWebProvider({ url: "https://mywikibooks.org/x", kind: "web" })).toBe("mywikibooks.org");
  });

  it("allows only http and https external URLs", () => {
    expect(safeExternalUrl("https://en.wikipedia.org/wiki/Math")).toBe("https://en.wikipedia.org/wiki/Math");
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
  });
});
