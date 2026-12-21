import { describe, expect, it } from "vitest";
import {
  HELP_STAGE_STEPS,
  inferAssistantHelpStage,
  isAnalogousExampleRequest,
  resolveHelpLevel,
  selectActiveHistory,
} from "./socratic-stage";

describe("socratic-stage helpers", () => {
  it("defines 4 ordered Socratic stages L1-L4", () => {
    expect(HELP_STAGE_STEPS.map((step) => step.level)).toEqual(["L1", "L2", "L3", "L4"]);
  });

  it("classifies analogous example requests as follow-ups at stage L4", () => {
    const history = [
      { id: "u1", role: "user" as const, content: "Giải phương trình 2x + 4 = 10", sequence: 1 },
      { id: "a1", role: "assistant" as const, content: "Chuyển hằng số sang vế phải.", sequence: 2 },
    ];
    expect(isAnalogousExampleRequest("Cho mình 1 ví dụ tương tự đổi số")).toBe(true);
    expect(isAnalogousExampleRequest("Định nghĩa đạo hàm là gì?")).toBe(false);
    const active = selectActiveHistory("Cho mình ví dụ tương tự đổi số", history);
    expect(active).toHaveLength(2);
    expect(resolveHelpLevel("Cho mình ví dụ tương tự đổi số", active, false)).toBe("L4");
  });

  it("infers stage L1-L4 under exercise assistant replies and hides ladder for concept or structured turns", () => {
    const u1 = { id: "u1", role: "user" as const, content: "Tính đạo hàm của y = x^3 - 3x", sequence: 1 };
    const a1 = { id: "a1", role: "assistant" as const, content: "Dùng quy tắc đạo hàm tổng và lũy thừa.", sequence: 2 };
    const u2 = { id: "u2", role: "user" as const, content: "Gợi ý thêm 1 bước", sequence: 3 };
    const u3 = { id: "u3", role: "user" as const, content: "Tôi thử hướng này: y' = 3x^2 - 3, đúng chưa?", sequence: 5 };
    const uConcept = { id: "uc", role: "user" as const, content: "Định nghĩa đạo hàm là gì?", sequence: 1 };
    const uCard = { id: "uk", role: "user" as const, content: "Soạn 10 thẻ ghi nhớ về đạo hàm", sequence: 1 };

    expect(inferAssistantHelpStage([], u1, "Dùng quy tắc lũy thừa.")).toBe("L1");
    expect(inferAssistantHelpStage([u1, a1], u2, "Lấy đạo hàm từng hạng tử.")).toBe("L2");
    expect(inferAssistantHelpStage([u1, a1], u3, "Bạn làm đúng rồi.")).toBe("L3");
    expect(inferAssistantHelpStage([u1, a1], { id: "u4", role: "user", content: "Cho mình ví dụ tương tự đổi số" }, "Ví dụ tương tự (đổi số): ...")).toBe("L4");
    expect(inferAssistantHelpStage([], uConcept, "Đạo hàm là giới hạn tỉ số số gia.")).toBeNull();
    expect(inferAssistantHelpStage([], uCard, "Thẻ 1: ...")).toBeNull();
    expect(inferAssistantHelpStage([], u1, "Câu hỏi này ngoài phạm vi học tập.")).toBeNull();
  });
});
