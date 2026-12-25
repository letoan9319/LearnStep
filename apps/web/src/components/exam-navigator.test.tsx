import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExamNavigator, formatTimerSeconds } from "./exam-navigator";

const noop = () => {};

describe("ExamNavigator", () => {
  it("formats countdown seconds and renders numbered question states", () => {
    expect(formatTimerSeconds(125)).toBe("02:05");
    expect(formatTimerSeconds(0)).toBe("00:00");

    const html = renderToStaticMarkup(
      <ExamNavigator
        total={4}
        answers={[0, null, 2, null]}
        flagged={[1]}
        timerMinutes={20}
        remainingSeconds={125}
        onChangeTimerMinutes={noop}
        onJump={noop}
      />,
    );
    expect(html).toContain("Đã chọn 2/4 câu");
    expect(html).toContain("1 đánh dấu");
    expect(html).toContain("02:05");
    expect(html).toContain('data-state="answered"');
    expect(html).toContain('data-state="flagged"');
    expect(html).toContain('data-state="unanswered"');

    const gradedHtml = renderToStaticMarkup(
      <ExamNavigator
        total={2}
        answers={[0, 1]}
        flagged={[]}
        results={[true, false]}
        readOnly
        onJump={noop}
      />,
    );
    expect(gradedHtml).toContain("Đúng 1/2 câu");
    expect(gradedHtml).toContain('data-state="correct"');
    expect(gradedHtml).toContain('data-state="wrong"');

    const fixedHtml = renderToStaticMarkup(
      <ExamNavigator
        total={20}
        answers={Array.from({ length: 20 }, (_, i) => (i < 5 ? 0 : null))}
        flagged={[]}
        fixedTimerMinutes={25}
        autoSubmitOnExpire
        remainingSeconds={1500}
        onJump={noop}
      />,
    );
    expect(fixedHtml).toContain("Thời gian cố định:");
    expect(fixedHtml).toContain("25 phút");
    expect(fixedHtml).toContain("25:00");
    expect(fixedHtml).not.toContain("<select");
    expect(fixedHtml).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
