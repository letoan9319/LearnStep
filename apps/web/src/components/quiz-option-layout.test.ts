import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readCss(relPath: string): string {
  return readFileSync(path.join(webSrc, relPath), "utf8");
}

function readBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
}

describe("Quiz option horizontal and vertical center alignment", () => {
  it("prevents learning-plans.module.css fieldset rules from leaking into CoursePath", () => {
    const css = readCss("components/learning-plans.module.css");
    expect(css).not.toMatch(/\.plans\s+fieldset\b/);
    expect(css).not.toMatch(/\.plans\s+form\b/);
    expect(css).toMatch(/\.workspace\s+fieldset\s+label\b/);
  });

  it("resets global radio margins/padding without overriding sr-only inputs", () => {
    const css = readCss("app/globals.css");
    expect(css).toContain('input:where(:not([type="checkbox"]):not([type="radio"]))');
    const radioBlock = readBlock(css, 'input[type="radio"]:where(:not(.sr-only))');
    expect(radioBlock).toContain("margin: 0");
    expect(radioBlock).toContain("padding: 0");
    expect(radioBlock).toContain("flex-shrink: 0");
  });

  it.each([
    ["components/course-path.module.css", ".option", '.option input[type="radio"]'],
    ["components/self-study-ai.module.css", ".option", '.option input[type="radio"]'],
    ["components/interleaved-practice-modal.module.css", ".option", '.option input[type="radio"]'],
    ["components/study-studio.module.css", ".quizOption", '.quizOption input[type="radio"]'],
    ["components/section-assignments-modal.module.css", ".quizOpt", '.quizOpt input[type="radio"]'],
  ])("centers radio vertically on the left with answer content on the right in %s", (file, optionSelector, radioSelector) => {
    const css = readCss(file);
    const optionBlock = readBlock(css, optionSelector);
    const radioBlock = readBlock(css, radioSelector);

    expect(optionBlock).toContain("display: flex");
    expect(optionBlock).toContain("align-items: center");
    expect(radioBlock).toContain("margin: 0");
    expect(radioBlock).toContain("flex: 0 0 auto");
  });
});
