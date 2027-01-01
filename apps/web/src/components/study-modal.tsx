"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./study-modal.module.css";

export type StudyModalSize = "sm" | "md" | "lg" | "xl";

type StudyModalProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: StudyModalSize;
  busy?: boolean;
  headerActions?: ReactNode;
  footer?: ReactNode;
  closeLabel?: string;
  children: ReactNode;
};

// Track stacked open modals so closing one modal does not unlock body scroll early.
let openModalCount = 0;
let previousBodyOverflow = "";

export function StudyModal({
  open,
  onClose,
  title,
  subtitle,
  size = "md",
  busy = false,
  headerActions,
  footer,
  closeLabel = "Đóng",
  children,
}: StudyModalProps) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);

  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
  }, [onClose, busy]);

  useBackLayer(open, BACK_LEVEL.dialog, () => {
    if (!busyRef.current) onCloseRef.current();
  });

  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const priorActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (openModalCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openModalCount += 1;

    // Move focus into the dialog container without scrolling the viewport behind it.
    dialogRef.current?.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) {
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) {
        document.body.style.overflow = previousBodyOverflow;
        previousBodyOverflow = "";
      }
      if (priorActive && priorActive.isConnected) {
        priorActive.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  // Render inline rather than via portal so SSR markup tests can inspect open dialog contents.
  return (
    <div
      className={styles.backdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className={`${styles.dialog} ${styles[size]}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
      >
        <div className={styles.header}>
          <div className={styles.heading}>
            <h2 id={titleId}>{title}</h2>
            {subtitle && (
              <p id={subtitleId} className={styles.subtitle}>
                {subtitle}
              </p>
            )}
          </div>
          <div className={styles.headerActions}>
            {headerActions}
            <button
              type="button"
              className={styles.closeButton}
              onClick={onClose}
              disabled={busy}
            >
              {closeLabel}
            </button>
          </div>
        </div>
        <div className={styles.body}>{children}</div>
        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>
  );
}
