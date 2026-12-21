"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import katex from "katex";
import styles from "./chat-visual.module.css";

export type StageMode = "cinema" | "paper";

/** Manim smooth easing: S-curve matching 3Blue1Brown's rate_functions.smooth. */
export function manimSmooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

/** Normalized phase sub-interval [start, end] mapped through Manim smooth easing. */
export function phaseProgress(globalProgress: number, start: number, end: number): number {
  if (end <= start) return globalProgress >= end ? 1 : 0;
  return manimSmooth((globalProgress - start) / (end - start));
}

/** Convert plain math expressions used inside visual JSON into readable LaTeX for KaTeX. */
export function exprToTex(raw: string): string {
  let text = raw.trim();
  if (!text) return "";

  text = text
    .replace(/\u03c0/g, "\\pi ")
    .replace(/\u03b1/g, "\\alpha ")
    .replace(/\u03b2/g, "\\beta ")
    .replace(/\u03b8/g, "\\theta ")
    .replace(/\u03bb/g, "\\lambda ")
    .replace(/\u03c9/g, "\\omega ")
    .replace(/\u2207/g, "\\nabla ")
    .replace(/\u00b7/g, " \\cdot ")
    .replace(/\u00d7/g, " \\times ")
    .replace(/\bgrad\s*([a-zA-Z])\b/gi, "\\nabla $1")
    .replace(/\bsqrt\s*\(([^()]+)\)/gi, "\\sqrt{$1}")
    .replace(/\babs\s*\(([^()]+)\)/gi, "\\left|$1\\right|")
    .replace(/\b(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|exp|ln|log)\b/gi, "\\$1")
    .replace(/\bpi\b/gi, "\\pi")
    .replace(/\balpha\b/gi, "\\alpha")
    .replace(/\bbeta\b/gi, "\\beta")
    .replace(/\btheta\b/gi, "\\theta")
    .replace(/\blambda\b/gi, "\\lambda")
    .replace(/\bomega\b/gi, "\\omega")
    .replace(/([a-zA-Z0-9)])\s*\*\s*(?=[a-zA-Z\\(])/g, "$1 ")
    .replace(/\*/g, " \\cdot ")
    .replace(/\^\s*(-?[a-zA-Z0-9.]+)/g, "^{$1}")
    .replace(/_([a-zA-Z0-9]{2,})/g, "_{\\text{$1}}");

  return text;
}

export function VisualTex({
  tex,
  display = false,
  className,
}: {
  tex: string;
  display?: boolean;
  className?: string;
}) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: "ignore",
        trust: false,
      });
    } catch {
      return "";
    }
  }, [tex, display]);

  if (!html) {
    return <span className={className}>{tex}</span>;
  }

  return (
    <span
      className={className}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * Finite Manim-style playback clock. Defaults to progress=1 so SSR and initial
 * frames display the complete diagram immediately; calling play() runs 0 -> 1.
 */
export function useManimPlayback(durationMs = 2400) {
  const [progress, setProgress] = useState(1);
  const [playing, setPlaying] = useState(false);
  const rafRef = useRef<number | null>(null);

  const stop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setPlaying(false);
    setProgress(1);
  }, []);

  const play = useCallback(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setProgress(1);
      setPlaying(false);
      return;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setProgress(0);
    setPlaying(true);
    const startedAt = performance.now();
    const tick = (now: number) => {
      const linear = Math.min(1, Math.max(0, (now - startedAt) / durationMs));
      setProgress(manimSmooth(linear));
      if (linear < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        setPlaying(false);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [durationMs]);

  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    },
    [],
  );

  return { progress, playing, play, stop };
}

export function ManimStageBar({
  playing,
  onTogglePlay,
  stageMode,
  onToggleStageMode,
  leftSlot,
  rightSlot,
}: {
  playing: boolean;
  onTogglePlay: () => void;
  stageMode?: StageMode;
  onToggleStageMode?: () => void;
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
}) {
  return (
    <div className={styles.controlBar}>
      <div className={styles.controlGroup}>
        <button
          type="button"
          className={styles.modeButton}
          data-active={playing}
          onClick={onTogglePlay}
        >
          {playing ? "Dừng" : "Phát hoạt hình"}
        </button>
        {leftSlot}
      </div>
      <div className={styles.controlGroup}>
        {rightSlot}
        {onToggleStageMode && stageMode && (
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={onToggleStageMode}
          >
            {stageMode === "cinema" ? "Nền sáng" : "Sân khấu tối"}
          </button>
        )}
      </div>
    </div>
  );
}
