"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { PixelNavigationIcon } from "./sidebar-icon";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./notification-center.module.css";

type NotificationSourceType = "group" | "class_section" | "class_announcement" | "direct";

export type NotificationItem = {
  id: string;
  kind: string;
  title: string;
  body: string;
  conversation_id?: string | null;
  group_id: string | null;
  direct_thread_id?: string | null;
  unread_count?: number | null;
  sender_name?: string | null;
  source_name?: string | null;
  source_type?: NotificationSourceType | null;
  created_at: string;
  read_at: string | null;
};

type NotificationSnapshot = { items: NotificationItem[]; unread: number };

async function readResponse(response: Response) {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof result?.error === "string" ? result.error : "Không thể tải thông báo. Vui lòng thử lại.");
  }
  return result;
}

function notificationTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function resolveSourceType(item: NotificationItem): NotificationSourceType {
  if (
    item.source_type === "group"
    || item.source_type === "class_section"
    || item.source_type === "class_announcement"
    || item.source_type === "direct"
  ) {
    return item.source_type;
  }
  if (item.kind === "direct_message" || item.direct_thread_id) return "direct";
  if (item.title.startsWith("Thông báo lớp")) return "class_announcement";
  return "group";
}

export function sourceTypeLabel(sourceType: NotificationSourceType): string {
  switch (sourceType) {
    case "direct":
      return "Nhắn riêng";
    case "class_announcement":
      return "Thông báo lớp";
    case "class_section":
      return "Lớp học phần";
    default:
      return "Nhóm học";
  }
}

export function unreadMessageCount(snapshot: NotificationSnapshot | null): number | undefined {
  if (!snapshot) return undefined;
  if (snapshot.unread === 0) return 0;
  let visibleUnread = 0;
  let visibleUnreadRows = 0;
  for (const item of snapshot.items) {
    if (!item.read_at) {
      visibleUnreadRows += 1;
      visibleUnread += Math.max(1, Number(item.unread_count) || 1);
    }
  }
  const hiddenUnreadRows = Math.max(0, snapshot.unread - visibleUnreadRows);
  return visibleUnread + hiddenUnreadRows;
}

export function NotificationCenter({ onOpenConversation, onOpenGroup, onOpenDirectThread }: {
  onOpenConversation?: (id: string) => void;
  onOpenGroup: (id: string) => void;
  onOpenDirectThread?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useBackLayer(open, BACK_LEVEL.drawer, () => setOpen(false));
  const [snapshot, setSnapshot] = useState<NotificationSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const readController = useRef<AbortController | null>(null);
  const mutations = useRef(new Set<AbortController>());
  const requestVersion = useRef(0);
  const alive = useRef(false);
  const titleId = useId();
  const panelId = useId();

  const refresh = useCallback(async (replace = false) => {
    if (readController.current && !replace) return;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    const version = ++requestVersion.current;
    try {
      const result = await readResponse(await fetch("/api/notifications", { cache: "no-store", signal: controller.signal }));
      if (!Array.isArray(result?.items) || !Number.isInteger(result.unread) || result.unread < 0) {
        throw new Error("Dữ liệu thông báo chưa hợp lệ. Vui lòng thử lại.");
      }
      if (!alive.current || version !== requestVersion.current) return;
      setSnapshot(result);
      setError("");
    } catch (failure) {
      if (!controller.signal.aborted && alive.current && version === requestVersion.current) {
        setError(failure instanceof Error ? failure.message : "Không thể tải thông báo. Vui lòng thử lại.");
      }
    } finally {
      if (readController.current === controller) readController.current = null;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15_000);
    const onFocus = () => { void refresh(true); };
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      requestVersion.current += 1;
      readController.current?.abort();
      readController.current = null;
      for (const controller of mutations.current) controller.abort();
      mutations.current.clear();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    void refresh(true);
    function dismissOutside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function dismissEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissEscape);
    };
  }, [open, refresh]);

  async function markRead(item?: NotificationItem) {
    if (busy) return;
    const controller = new AbortController();
    mutations.current.add(controller);
    setBusy(item?.id ?? "all");
    try {
      if (!item?.read_at) {
        await readResponse(await fetch("/api/notifications/read", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item ? { id: item.id } : {}),
          signal: controller.signal,
        }));
      }
      if (!alive.current || controller.signal.aborted) return;
      requestVersion.current += 1;
      readController.current?.abort();
      readController.current = null;
      setSnapshot((current) => {
        if (!current) return current;
        const wasUnread = item ? current.items.some((entry) => entry.id === item.id && !entry.read_at) : false;
        return {
          items: current.items.map((entry) => !item || entry.id === item.id ? { ...entry, read_at: entry.read_at ?? new Date().toISOString() } : entry),
          unread: item ? Math.max(0, current.unread - (wasUnread ? 1 : 0)) : 0,
        };
      });
      setError("");
      if (item?.group_id || item?.direct_thread_id || item?.conversation_id) {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
        if (item.group_id) onOpenGroup(item.group_id);
        else if (item.direct_thread_id) onOpenDirectThread?.(item.direct_thread_id);
        else if (item.conversation_id) onOpenConversation?.(item.conversation_id);
      }
      void refresh(true);
    } catch (failure) {
      if (!controller.signal.aborted && alive.current) setError(failure instanceof Error ? failure.message : "Chưa thể đánh dấu đã đọc. Vui lòng thử lại.");
    } finally {
      mutations.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setBusy(null);
    }
  }

  const totalUnread = unreadMessageCount(snapshot);
  return (
    <div className={styles.root} ref={root}>
      <button ref={trigger} type="button" className={styles.trigger}
        aria-label={`Thông báo tin nhắn${totalUnread === undefined ? "" : totalUnread > 0 ? `, ${totalUnread} tin nhắn chưa đọc` : ", đã đọc tất cả"}`}
        title="Thông báo tin nhắn" aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}>
        <PixelNavigationIcon name="bell" className={styles.bell} />
        {totalUnread !== undefined && totalUnread > 0 && <span className={styles.badge} aria-hidden="true">{totalUnread > 99 ? "99+" : totalUnread}</span>}
      </button>
      {open && <div id={panelId} ref={panel} tabIndex={-1} role="dialog" aria-labelledby={titleId} className={styles.panel}>
        <header className={styles.heading}>
          <div>
            <h2 id={titleId}>Thông báo tin nhắn</h2>
            <p>{totalUnread === undefined ? "Tin nhắn từ nhóm học và nhắn riêng" : totalUnread > 0 ? `${totalUnread} tin nhắn chưa đọc` : "Bạn đã đọc tất cả tin nhắn"}</p>
          </div>
          <button type="button" className={styles.close} aria-label="Đóng thông báo" onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}>Đóng</button>
        </header>
        <div className={styles.actions}>
          <span>Tin nhắn gần đây</span>
          <button type="button" disabled={busy !== null || !snapshot || snapshot.unread === 0} onClick={() => void markRead()}>
            {busy === "all" ? "Đang lưu..." : "Đánh dấu tất cả đã đọc"}
          </button>
        </div>
        {error && <div role="alert" className={styles.error}><p>{error}</p><button type="button" onClick={() => void refresh(true)}>Thử tải lại</button></div>}
        {!snapshot && !error && <p className={styles.empty} role="status">Đang tải thông báo...</p>}
        {snapshot && snapshot.items.length === 0 && (
          <div className={styles.empty}>
            <strong>Chưa có tin nhắn mới</strong>
            <p>Tin nhắn từ nhóm học, lớp học phần và nhắn riêng sẽ xuất hiện tại đây.</p>
          </div>
        )}
        {snapshot && snapshot.items.length > 0 && <ul className={styles.list}>
          {snapshot.items.map((item) => {
            const sourceType = resolveSourceType(item);
            const sourceLabel = sourceTypeLabel(sourceType);
            const groupedCount = Math.max(1, Number(item.unread_count) || 1);
            const showGroupedCount = !item.read_at && groupedCount > 1;
            const isDirect = sourceType === "direct";
            const headingText = isDirect
              ? (item.sender_name || item.source_name || item.title)
              : (item.source_name || item.title);
            const showSenderPrefix = !isDirect && Boolean(item.sender_name && item.source_name);
            const canOpen = Boolean(item.group_id || item.direct_thread_id || item.conversation_id);
            return (
              <li key={item.id} data-unread={!item.read_at}>
                <button
                  type="button"
                  className={styles.item}
                  disabled={busy !== null}
                  onClick={() => void markRead(item)}
                  aria-label={`${sourceLabel}: ${headingText}${showGroupedCount ? `, ${groupedCount} tin mới` : ""}${item.read_at ? "" : ", chưa đọc"}${canOpen ? ", mở cuộc trò chuyện" : ", đánh dấu đã đọc"}`}
                >
                  <span className={styles.marker} aria-hidden="true" />
                  <span className={styles.itemBody}>
                    <span className={styles.metaRow}>
                      <span className={styles.sourceTag} data-source={sourceType}>{sourceLabel}</span>
                      {showGroupedCount && <span className={styles.countPill}>{groupedCount} tin mới</span>}
                    </span>
                    <strong>{headingText}</strong>
                    {item.body && (
                      <span className={styles.preview}>
                        {showSenderPrefix && <b className={styles.sender}>{item.sender_name}: </b>}
                        {item.body}
                      </span>
                    )}
                    <small>
                      <time dateTime={item.created_at}>{notificationTime(item.created_at)}</time>
                      {busy === item.id && " · Đang mở..."}
                    </small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>}
      </div>}
    </div>
  );
}
