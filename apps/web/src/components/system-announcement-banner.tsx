"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ANNOUNCEMENT_SEVERITY_LABELS,
  type PublicSystemStatus,
  type SystemAnnouncement,
} from "@/core/support-types";
import { useFeatureFlag } from "./feature-flag-provider";
import styles from "./system-announcement-banner.module.css";

const DISMISSED_STORAGE_KEY = "learnstep_dismissed_announcements_v1";

function readDismissedIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveDismissedIds(ids: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(ids.slice(-30)));
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

export function SystemAnnouncementBanner({
  mode = "study",
}: {
  mode?: "study" | "public";
}) {
  const flagEnabled = useFeatureFlag("feature.system_announcements");
  const enabled = mode === "public" ? true : flagEnabled;
  const [items, setItems] = useState<SystemAnnouncement[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);

  useEffect(() => {
    setDismissed(readDismissedIds());
  }, []);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        if (mode === "public") {
          const res = await fetch("/api/public/status", { cache: "no-store" });
          if (!res.ok) return;
          const payload = (await res.json()) as Partial<PublicSystemStatus>;
          if (!cancelled && payload.announcements_enabled && Array.isArray(payload.announcements)) {
            setItems(payload.announcements);
          }
          return;
        }
        const res = await fetch("/api/support/announcements", { cache: "no-store" });
        if (!res.ok) return;
        const payload = await res.json();
        if (!cancelled && Array.isArray(payload)) {
          setItems(payload as SystemAnnouncement[]);
        }
      } catch {
        // Silent fallback so banner never blocks core flows.
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, mode]);

  const visible = items.filter((item) => !dismissed.includes(item.id));
  if (!enabled || visible.length === 0) return null;

  function dismiss(id: string) {
    setDismissed((prev) => {
      const next = prev.includes(id) ? prev : [...prev, id];
      saveDismissedIds(next);
      return next;
    });
  }

  return (
    <div className={styles.bannerList} aria-label="Thông báo hệ thống">
      {visible.slice(0, 2).map((item) => (
        <div
          key={item.id}
          className={styles.banner}
          data-severity={item.severity}
          role={item.severity === "incident" ? "alert" : "status"}
        >
          <div className={styles.bannerCopy}>
            <span className={styles.bannerTag}>
              {ANNOUNCEMENT_SEVERITY_LABELS[item.severity]}
            </span>
            <strong>{item.title}</strong>
            <span>{item.body}</span>
          </div>
          <div className={styles.bannerActions}>
            <Link className={styles.bannerLink} href="/status" prefetch={false}>
              Xem trạng thái
            </Link>
            <button
              type="button"
              className={styles.dismissBtn}
              aria-label={`Ẩn thông báo ${item.title}`}
              onClick={() => dismiss(item.id)}
            >
              Ẩn
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
