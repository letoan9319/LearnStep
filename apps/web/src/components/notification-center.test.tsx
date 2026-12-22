import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  NotificationCenter,
  resolveSourceType,
  sourceTypeLabel,
  unreadMessageCount,
  type NotificationItem,
} from "./notification-center";

const baseItem: NotificationItem = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "group_message",
  title: "Giải tích A1 · @minhanh",
  body: "Bài 4 chương 2 dùng tích phân từng phần nhé",
  group_id: "22222222-2222-4222-8222-222222222222",
  direct_thread_id: null,
  unread_count: 3,
  sender_name: "@minhanh",
  source_name: "Giải tích A1",
  source_type: "group",
  created_at: "2026-12-22T05:30:00Z",
  read_at: null,
};

describe("NotificationCenter message-only helpers and rendering", () => {
  it("resolves source type and labels accurately across group, class section, class announcement, and direct", () => {
    expect(resolveSourceType(baseItem)).toBe("group");
    expect(sourceTypeLabel("group")).toBe("Nhóm học");

    expect(resolveSourceType({ ...baseItem, source_type: "class_section" })).toBe("class_section");
    expect(sourceTypeLabel("class_section")).toBe("Lớp học phần");

    expect(resolveSourceType({ ...baseItem, source_type: "class_announcement" })).toBe("class_announcement");
    expect(sourceTypeLabel("class_announcement")).toBe("Thông báo lớp");

    expect(resolveSourceType({
      ...baseItem,
      kind: "direct_message",
      group_id: null,
      direct_thread_id: "33333333-3333-4333-8333-333333333333",
      source_type: null,
    })).toBe("direct");
    expect(sourceTypeLabel("direct")).toBe("Nhắn riêng");

    // Legacy fallback without source_type column
    expect(resolveSourceType({
      ...baseItem,
      source_type: null,
      title: "Thông báo lớp MATH101 · @gv_an",
    })).toBe("class_announcement");
  });

  it("aggregates grouped unread counts accurately and preserves hidden overflow counts", () => {
    expect(unreadMessageCount(null)).toBeUndefined();
    expect(unreadMessageCount({ items: [baseItem], unread: 0 })).toBe(0);

    // 1 grouped unread row with 3 messages + 1 direct unread row with 2 messages = 5
    expect(unreadMessageCount({
      unread: 2,
      items: [
        baseItem,
        {
          ...baseItem,
          id: "44444444-4444-4444-8444-444444444444",
          kind: "direct_message",
          group_id: null,
          direct_thread_id: "55555555-5555-4555-8555-555555555555",
          unread_count: 2,
          read_at: null,
        },
        {
          ...baseItem,
          id: "66666666-6666-4666-8666-666666666666",
          unread_count: 9,
          read_at: "2026-12-22T05:35:00Z",
        },
      ],
    })).toBe(5);

    // Overflow beyond 50 fetched items still reflects total unread
    expect(unreadMessageCount({
      unread: 72,
      items: [baseItem],
    })).toBe(74);
  });

  it("renders message-focused trigger label in SSR", () => {
    const html = renderToStaticMarkup(
      <NotificationCenter onOpenGroup={() => {}} onOpenDirectThread={() => {}} />,
    );
    expect(html).toContain('aria-label="Thông báo tin nhắn"');
    expect(html).toContain('title="Thông báo tin nhắn"');
  });
});
