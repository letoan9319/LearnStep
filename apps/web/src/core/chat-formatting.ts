export function isSameCalendarDay(aIso: string, bIso: string): boolean {
  const a = new Date(aIso);
  const b = new Date(bIso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatDateDivider(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = (lhs: Date, rhs: Date) =>
    lhs.getFullYear() === rhs.getFullYear() &&
    lhs.getMonth() === rhs.getMonth() &&
    lhs.getDate() === rhs.getDate();

  if (sameDay(date, now)) return "Hôm nay";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(date, yesterday)) return "Hôm qua";
  return date.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export type GroupableChatMessage = {
  user_id: string;
  created_at: string;
  deleted_at?: string | null;
  reply_to_id?: string | null;
};

export function shouldGroupMessage(
  prev: GroupableChatMessage | null | undefined,
  curr: GroupableChatMessage,
): boolean {
  if (!prev) return false;
  if (prev.user_id !== curr.user_id) return false;
  if (prev.deleted_at || curr.deleted_at) return false;
  if (curr.reply_to_id) return false;
  if (!isSameCalendarDay(prev.created_at, curr.created_at)) return false;
  const prevMs = Date.parse(prev.created_at);
  const currMs = Date.parse(curr.created_at);
  if (Number.isNaN(prevMs) || Number.isNaN(currMs)) return false;
  return currMs >= prevMs && currMs - prevMs < 5 * 60_000;
}

export function mergeChronologicalMessages<T extends { id: string; created_at: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  const merged = new Map<string, T>();
  for (const item of existing) merged.set(item.id, item);
  for (const item of incoming) merged.set(item.id, item);
  return Array.from(merged.values()).sort((a, b) => {
    const delta = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (!Number.isNaN(delta) && delta !== 0) return delta;
    return a.id.localeCompare(b.id);
  });
}

export function detectMentionToken(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  if (cursor < 0 || cursor > text.length) return null;
  let i = cursor - 1;
  while (i >= 0) {
    const ch = text[i];
    if (ch === "@") {
      if (i > 0 && !/[\s(]/.test(text[i - 1])) return null;
      const query = text.slice(i + 1, cursor);
      if (!/^[a-z0-9_]{0,24}$/i.test(query)) return null;
      return { start: i, query };
    }
    if (/[\s\n\r]/.test(ch)) return null;
    i -= 1;
  }
  return null;
}

export function insertMentionToken(
  text: string,
  start: number,
  cursor: number,
  username: string,
): { text: string; cursor: number } {
  const prefix = text.slice(0, start);
  const suffix = text.slice(cursor);
  const token = `@${username}`;
  const hasTrailingSpace = suffix.startsWith(" ");
  const nextText = `${prefix}${token}${hasTrailingSpace ? "" : " "}${suffix}`;
  const nextCursor = start + token.length + 1;
  return { text: nextText, cursor: nextCursor };
}

export function insertMathTemplate(
  text: string,
  start: number,
  end: number,
): { text: string; selectionStart: number; selectionEnd: number } {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  const selected = text.slice(safeStart, safeEnd);
  const nextText = `${text.slice(0, safeStart)}$${selected}$${text.slice(safeEnd)}`;
  return {
    text: nextText,
    selectionStart: safeStart + 1,
    selectionEnd: safeStart + 1 + selected.length,
  };
}

const PROTECTED_SEGMENT_RE = /(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^\n$]+?\$)/g;
const MENTION_MATCH_RE = /(^|[\s(,.;:!?])(@[a-z][a-z0-9_]{2,23})(?=$|[\s),.;:!?])/g;

/**
 * Bold valid @username mentions outside code blocks and math formulas so
 * Markdown highlights them cleanly without corrupting LaTeX or inline code.
 */
export function formatGroupMentions(content: string): string {
  if (!content.includes("@")) return content;
  return content
    .split(PROTECTED_SEGMENT_RE)
    .map((segment, index) => (index % 2 === 1 ? segment : segment.replace(MENTION_MATCH_RE, "$1**$2**")))
    .join("");
}

export type PendingUserTurnRef = {
  conversationId: string;
  baseMessageCount: number;
};

/**
 * Hide the optimistic pending turn once polled DB messages already contain
 * the newly inserted user turn for the same conversation.
 */
export function shouldShowPendingUserTurn(
  pending: PendingUserTurnRef | null,
  activeConversationId: string | null,
  messages: ReadonlyArray<{ role: string }>,
): boolean {
  if (!pending) return false;
  if (activeConversationId && pending.conversationId !== activeConversationId) {
    return false;
  }
  return !messages.slice(pending.baseMessageCount).some((item) => item.role === "user");
}
