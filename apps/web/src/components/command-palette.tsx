"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeSearch } from "@/core/document-catalog";
import { StudyModal } from "./study-modal";
import styles from "./command-palette.module.css";

export type CommandPaletteItem = {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  badge?: string;
  onSelect: () => void;
};

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = normalizeSearch(query);
    if (!q) {
      const perGroup = new Map<string, number>();
      const balanced: CommandPaletteItem[] = [];
      for (const item of items) {
        const seen = perGroup.get(item.group) ?? 0;
        if (seen >= 6) continue;
        perGroup.set(item.group, seen + 1);
        balanced.push(item);
        if (balanced.length >= 24) break;
      }
      return balanced;
    }
    return items.filter((item) => {
      const hay = normalizeSearch(`${item.label} ${item.subtitle ?? ""} ${item.group}`);
      return hay.includes(q);
    }).slice(0, 30);
  }, [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ item: CommandPaletteItem; index: number }>>();
    filtered.forEach((item, index) => {
      const bucket = map.get(item.group) ?? [];
      bucket.push({ item, index });
      map.set(item.group, bucket);
    });
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(0);
  }, [activeIndex, filtered.length]);

  function runItem(item: CommandPaletteItem) {
    onClose();
    item.onSelect();
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (!filtered.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filtered[activeIndex];
      if (target) runItem(target);
    }
  }

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title="Tìm nhanh"
      subtitle="Chuyển nhanh tới hội thoại, tài liệu, bài học hoặc nhóm học."
      size="md"
    >
      <div className={styles.palette} onKeyDown={handleKeyDown}>
        <input
          ref={inputRef}
          type="search"
          className={styles.searchInput}
          placeholder="Tìm tài liệu, phiên học, bài học hoặc thao tác..."
          aria-label="Tìm kiếm nhanh toàn hệ thống"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
        />
        {grouped.length === 0 ? (
          <p className={styles.empty}>Không tìm thấy kết quả phù hợp.</p>
        ) : (
          <div className={styles.groups} role="listbox" aria-label="Kết quả tìm nhanh">
            {grouped.map(([groupName, entries]) => (
              <section key={groupName} className={styles.group}>
                <h3 className={styles.groupTitle}>{groupName}</h3>
                <ul className={styles.list}>
                  {entries.map(({ item, index }) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        className={styles.item}
                        data-active={index === activeIndex || undefined}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => runItem(item)}
                      >
                        <span className={styles.itemMain}>
                          <strong>{item.label}</strong>
                          {item.subtitle && <span>{item.subtitle}</span>}
                        </span>
                        {item.badge && <span className={styles.itemBadge}>{item.badge}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        <p className={styles.hint}>Mũi tên lên/xuống để chọn · Enter để mở · Esc để đóng</p>
      </div>
    </StudyModal>
  );
}
