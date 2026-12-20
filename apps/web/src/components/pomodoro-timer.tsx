"use client";

import { useCallback, useEffect, useState } from "react";
import { StudyModal } from "./study-modal";
import styles from "./pomodoro-timer.module.css";

type PresetKey = "25-5" | "50-10";
type FocusSummary = {
  today_minutes: number;
  week_minutes: number;
  sessions_count: number;
};

const PRESETS: Record<PresetKey, { label: string; workMinutes: number; breakMinutes: number }> = {
  "25-5": { label: "25 / 5 phút", workMinutes: 25, breakMinutes: 5 },
  "50-10": { label: "50 / 10 phút", workMinutes: 50, breakMinutes: 10 },
};

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function PomodoroTimer({
  planId,
  subject,
  topic,
  onLogged,
}: {
  planId?: string | null;
  subject?: string | null;
  topic?: string | null;
  onLogged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<PresetKey>("25-5");
  const [phase, setPhase] = useState<"work" | "break">("work");
  const [running, setRunning] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(PRESETS["25-5"].workMinutes * 60);
  const [summary, setSummary] = useState<FocusSummary | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const totalSeconds = (phase === "work" ? PRESETS[preset].workMinutes : PRESETS[preset].breakMinutes) * 60;
  const elapsedSeconds = Math.max(0, totalSeconds - remainingSeconds);
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);

  const loadSummary = useCallback(async () => {
    try {
      const response = await fetch("/api/focus", { signal: AbortSignal.timeout(10000) });
      if (!response.ok) return;
      const data = await response.json() as FocusSummary;
      if (typeof data.today_minutes === "number") setSummary(data);
    } catch {
      // Non-blocking readout.
    }
  }, []);

  useEffect(() => {
    if (open) void loadSummary();
  }, [open, loadSummary]);

  const recordMinutes = useCallback(async (minutes: number) => {
    const clamped = Math.min(180, Math.max(1, Math.round(minutes)));
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/focus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planId: planId ?? null,
          subject: subject ?? null,
          topic: topic ? topic.slice(0, 180) : null,
          minutes: clamped,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Không lưu được phiên tập trung.");
      }
      setStatus(`Đã lưu ${clamped} phút tập trung và cập nhật chuỗi học.`);
      onLogged?.();
      void loadSummary();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không lưu được phiên tập trung.");
    } finally {
      setSaving(false);
    }
  }, [loadSummary, onLogged, planId, subject, topic]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((current) => {
        if (current <= 1) {
          setRunning(false);
          if (phase === "work") {
            void recordMinutes(PRESETS[preset].workMinutes);
            setPhase("break");
            return PRESETS[preset].breakMinutes * 60;
          }
          setPhase("work");
          setStatus("Hết giờ nghỉ, sẵn sàng cho phiên tập trung tiếp theo.");
          return PRESETS[preset].workMinutes * 60;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase, preset, recordMinutes, running]);

  function selectPreset(next: PresetKey) {
    setRunning(false);
    setPreset(next);
    setPhase("work");
    setRemainingSeconds(PRESETS[next].workMinutes * 60);
    setStatus("");
    setError("");
  }

  function resetClock() {
    setRunning(false);
    setRemainingSeconds(totalSeconds);
    setStatus("");
    setError("");
  }

  async function finishAndLog() {
    if (phase !== "work" || elapsedMinutes < 1 || saving) return;
    setRunning(false);
    await recordMinutes(elapsedMinutes);
    setRemainingSeconds(PRESETS[preset].workMinutes * 60);
  }

  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        data-running={running || undefined}
        onClick={() => setOpen(true)}
      >
        {running ? `${phase === "work" ? "Tập trung" : "Nghỉ"} ${formatClock(remainingSeconds)}` : "Tập trung (Pomodoro)"}
      </button>

      <StudyModal
        open={open}
        onClose={() => setOpen(false)}
        title="Đồng hồ tập trung (Pomodoro)"
        subtitle="Hoàn thành phiên học sẽ tự động lưu số phút và cộng vào chuỗi ngày học."
        size="md"
      >
        <div className={styles.body}>
          <div className={styles.presetRow} role="group" aria-label="Chọn nhịp Pomodoro">
            {(Object.keys(PRESETS) as PresetKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={styles.preset}
                aria-pressed={preset === key}
                disabled={running}
                onClick={() => selectPreset(key)}
              >
                {PRESETS[key].label}
              </button>
            ))}
          </div>

          <div className={styles.clockCard}>
            <span className={styles.phase}>
              {phase === "work" ? "Phiên tập trung" : "Giờ nghỉ ngắn"}
            </span>
            <strong className={styles.clock} aria-live="off">
              {formatClock(remainingSeconds)}
            </strong>
            <progress
              value={elapsedSeconds}
              max={Math.max(1, totalSeconds)}
              aria-label="Tiến độ phiên hiện tại"
            />
          </div>

          <div className={styles.controls}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => setRunning((value) => !value)}
            >
              {running ? "Tạm dừng" : elapsedSeconds > 0 ? "Tiếp tục" : "Bắt đầu"}
            </button>
            <button type="button" className={styles.btn} onClick={resetClock}>
              Đặt lại
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={phase !== "work" || elapsedMinutes < 1 || saving}
              onClick={() => void finishAndLog()}
            >
              {saving ? "Đang lưu…" : "Hoàn thành & lưu"}
            </button>
          </div>

          {status && <p className={styles.status} role="status">{status}</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}

          <div className={styles.stats} aria-label="Thống kê tập trung">
            <div className={styles.stat}>
              <strong>{summary?.today_minutes ?? 0}</strong>
              <span>Phút hôm nay</span>
            </div>
            <div className={styles.stat}>
              <strong>{summary?.week_minutes ?? 0}</strong>
              <span>Phút 7 ngày</span>
            </div>
            <div className={styles.stat}>
              <strong>{summary?.sessions_count ?? 0}</strong>
              <span>Phiên 7 ngày</span>
            </div>
          </div>
        </div>
      </StudyModal>
    </>
  );
}
