import { describe, expect, it } from "vitest";
import {
  detectMentionToken,
  formatDateDivider,
  formatGroupMentions,
  insertMathTemplate,
  insertMentionToken,
  mergeChronologicalMessages,
  shouldGroupMessage,
  shouldShowPendingUserTurn,
} from "./chat-formatting";

describe("chat formatting helpers", () => {
  it("formats calendar date dividers relative to now", () => {
    const now = new Date(2026, 11, 16, 19, 0, 0);
    const today = new Date(2026, 11, 16, 8, 30, 0).toISOString();
    const yesterday = new Date(2026, 11, 15, 22, 0, 0).toISOString();
    const older = new Date(2026, 10, 4, 10, 0, 0).toISOString();

    expect(formatDateDivider(today, now)).toBe("Hôm nay");
    expect(formatDateDivider(yesterday, now)).toBe("Hôm qua");
    expect(formatDateDivider(older, now)).toBe("04/11/2026");
    expect(formatDateDivider("invalid", now)).toBe("");
  });

  it("groups consecutive messages within 5 minutes on the same day unless deleted or replying", () => {
    const base = new Date(2026, 11, 16, 10, 0, 0).getTime();
    const m1 = { user_id: "u1", created_at: new Date(base).toISOString() };
    const m2 = { user_id: "u1", created_at: new Date(base + 120_000).toISOString() };
    const m3 = { user_id: "u1", created_at: new Date(base + 360_000).toISOString() };

    expect(shouldGroupMessage(null, m1)).toBe(false);
    expect(shouldGroupMessage(m1, m2)).toBe(true);
    expect(shouldGroupMessage(m1, m3)).toBe(false);
    expect(shouldGroupMessage(m1, { ...m2, user_id: "u2" })).toBe(false);
    expect(shouldGroupMessage(m1, { ...m2, reply_to_id: "parent" })).toBe(false);
    expect(shouldGroupMessage(m1, { ...m2, deleted_at: m2.created_at })).toBe(false);
    expect(shouldGroupMessage({ ...m1, deleted_at: m1.created_at }, m2)).toBe(false);
  });

  it("merges paginated history and live updates without dropping older messages", () => {
    const merged = mergeChronologicalMessages(
      [
        { id: "b", created_at: "2026-12-16T02:00:00Z", content: "cũ" },
        { id: "c", created_at: "2026-12-16T03:00:00Z", content: "gốc" },
      ],
      [
        { id: "a", created_at: "2026-12-16T01:00:00Z", content: "cũ hơn" },
        { id: "c", created_at: "2026-12-16T03:00:00Z", content: "đã sửa" },
      ],
    );
    expect(merged.map((item) => [item.id, item.content])).toEqual([
      ["a", "cũ hơn"],
      ["b", "cũ"],
      ["c", "đã sửa"],
    ]);
  });

  it("detects and inserts @mention tokens safely", () => {
    expect(detectMentionToken("Chào @ali", 9)).toEqual({ start: 5, query: "ali" });
    expect(detectMentionToken("test@ali", 8)).toBeNull();
    expect(detectMentionToken("@", 1)).toEqual({ start: 0, query: "" });
    expect(insertMentionToken("Chào @ali nhé", 5, 9, "alice_01")).toEqual({
      text: "Chào @alice_01 nhé",
      cursor: 15,
    });
    expect(insertMentionToken("Hỏi @", 4, 5, "bob")).toEqual({
      text: "Hỏi @bob ",
      cursor: 9,
    });
  });

  it("wraps selection with math delimiters and formats mentions outside math/code", () => {
    expect(insertMathTemplate("Tính x^2", 5, 8)).toEqual({
      text: "Tính $x^2$",
      selectionStart: 6,
      selectionEnd: 9,
    });
    expect(insertMathTemplate("Tính ", 5, 5)).toEqual({
      text: "Tính $$",
      selectionStart: 6,
      selectionEnd: 6,
    });
    expect(
      formatGroupMentions("Nhờ @alice_01 xem `$x@bob_1$` và $@alice_01$ giùm @bob_2."),
    ).toBe("Nhờ **@alice_01** xem `$x@bob_1$` và $@alice_01$ giùm **@bob_2**.");
  });
});

describe("shouldShowPendingUserTurn", () => {
  it("returns false when there is no pending turn", () => {
    expect(shouldShowPendingUserTurn(null, "conv-1", [])).toBe(false);
  });

  it("hides the optimistic turn in a new conversation once a polled user message arrives", () => {
    const pending = { conversationId: "conv-new", baseMessageCount: 0 };
    expect(shouldShowPendingUserTurn(pending, "conv-new", [])).toBe(true);
    expect(shouldShowPendingUserTurn(pending, "conv-new", [{ role: "user" }])).toBe(false);
    expect(
      shouldShowPendingUserTurn(pending, "conv-new", [{ role: "user" }, { role: "assistant" }]),
    ).toBe(false);
  });

  it("tracks existing conversations by baseMessageCount so repeated questions still show optimistically", () => {
    const pending = { conversationId: "conv-1", baseMessageCount: 2 };
    const existing = [{ role: "user" }, { role: "assistant" }];
    expect(shouldShowPendingUserTurn(pending, "conv-1", existing)).toBe(true);
    expect(shouldShowPendingUserTurn(pending, "conv-1", [...existing, { role: "user" }])).toBe(false);
    expect(
      shouldShowPendingUserTurn(pending, "conv-1", [
        ...existing,
        { role: "user" },
        { role: "assistant" },
      ]),
    ).toBe(false);
  });

  it("hides the optimistic turn when switching to another conversation", () => {
    const pending = { conversationId: "conv-1", baseMessageCount: 0 };
    expect(shouldShowPendingUserTurn(pending, "conv-2", [])).toBe(false);
  });
});
