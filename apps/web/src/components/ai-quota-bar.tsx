"use client";

import { useEffect, useState } from "react";
import {
  computeLiveQuota,
  formatRemainingTime,
  formatResetClock,
  quotaRatio,
  quotaSeverity,
  secondsUntilReset,
} from "@/core/ai-quota";
import type { AiQuota } from "@/core/types";
import styles from "./ai-quota-bar.module.css";

export type AiQuotaBarProps = {
  variant: "toolbar" | "popover" | "inline" | "card";
  quota: AiQuota | null;
  loading?: boolean;
  error?: string;
  expanded?: boolean;
  controlsId?: string;
  buttonId?: string;
  onClick?: () => void;
  nowMs?: number;
};

function QuotaMeter({
  value,
  max,
  severity,
  label,
}: {
  value: number;
  max: number;
  severity: ReturnType<typeof quotaSeverity>;
  label: string;
}) {
  const pct = quotaRatio(value, max);
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(max, Math.max(0, value))}
    >
      <span className={styles.fill} data-severity={severity} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function AiQuotaBar({
  variant,
  quota,
  loading = false,
  error = "",
  expanded,
  controlsId,
  buttonId,
  onClick,
  nowMs,
}: AiQuotaBarProps) {
  const [internalNow, setInternalNow] = useState(() => Date.now());
  const effectiveNow = nowMs ?? internalNow;
  const live = computeLiveQuota(quota, effectiveNow);

  useEffect(() => {
    if (nowMs !== undefined || !quota) return;
    const hasShortTimer =
      Boolean(quota.burst.reset_at) ||
      (quota.retry_after_seconds > 0 && quota.retry_after_seconds <= 3600);
    const intervalMs = hasShortTimer ? 1000 : 15000;
    const timer = window.setInterval(() => setInternalNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [nowMs, quota]);

  const dailyRatio = live ? quotaRatio(live.daily.used, live.daily.limit) : 0;
  const w5hRatio = live ? quotaRatio(live.window_5h.used, live.window_5h.limit) : 0;
  const peakRatio = Math.max(dailyRatio, w5hRatio);
  const overallSeverity = live
    ? live.limited
      ? "critical"
      : quotaSeverity(peakRatio, live.exempt)
    : "normal";

  if (variant === "toolbar") {
    const labelText = live
      ? live.exempt
        ? `Quản trị · ${live.daily.used}`
        : `Còn ${live.daily.remaining}/${live.daily.limit}`
      : loading
        ? "…"
        : "Hạn mức";
    const ariaText = live
      ? live.exempt
        ? `Hạn mức AI: tài khoản quản trị được miễn trừ, đã dùng ${live.daily.used} lượt hôm nay`
        : `Hạn mức AI: còn ${live.daily.remaining} trên ${live.daily.limit} lượt hôm nay, ${live.window_5h.remaining} trên ${live.window_5h.limit} lượt trong 5 giờ`
      : "Xem hạn mức yêu cầu AI";

    return (
      <button
        type="button"
        id={buttonId}
        className={styles.toolbarButton}
        data-severity={overallSeverity}
        aria-label={ariaText}
        aria-expanded={expanded}
        aria-controls={controlsId}
        onClick={onClick}
      >
        <span className={styles.toolbarText}>{labelText}</span>
        {live && (
          <span className={styles.miniTrack} aria-hidden="true">
            <span
              className={styles.fill}
              data-severity={overallSeverity}
              style={{ width: `${dailyRatio}%` }}
            />
          </span>
        )}
      </button>
    );
  }

  if (variant === "inline") {
    if (!live && !loading && !error) return null;
    const hintText = !live
      ? error || "Đang tải hạn mức AI…"
      : live.exempt
        ? "Quản trị · không giới hạn"
        : live.blocked_by === "burst"
          ? `Đợi ${formatRemainingTime(live.retry_after_seconds)}`
          : live.blocked_by === "window_5h"
            ? `Hết lượt 5h · mở lại sau ${formatRemainingTime(live.retry_after_seconds)}`
            : live.blocked_by === "daily"
              ? `Hết lượt ngày · làm mới lúc ${formatResetClock(live.daily.reset_at)}`
              : "Làm mới 00:00 giờ VN";

    return (
      <div
        className={styles.inlineStrip}
        data-severity={overallSeverity}
        aria-label="Hạn mức Chat AI"
      >
        <div className={styles.inlineMain}>
          {live && (
            <div className={styles.inlineTrackWrap}>
              <QuotaMeter
                value={peakRatio}
                max={100}
                severity={overallSeverity}
                label="Mức sử dụng hạn mức AI"
              />
            </div>
          )}
          <span className={styles.inlineCounts}>
            {live
              ? live.exempt
                ? `Hạn mức AI: 5h ${live.window_5h.used} · Ngày ${live.daily.used}`
                : `Còn ${live.window_5h.remaining}/${live.window_5h.limit} (5h) · ${live.daily.remaining}/${live.daily.limit} (ngày)`
              : "Hạn mức AI"}
          </span>
        </div>
        <span className={styles.inlineHint} role={live?.limited ? "status" : undefined}>
          {hintText}
        </span>
      </div>
    );
  }

  const w5hWait = live ? secondsUntilReset(live.window_5h.reset_at, effectiveNow) : 0;
  const dailyWait = live ? secondsUntilReset(live.daily.reset_at, effectiveNow) : 0;
  const badgeText = !live
    ? loading
      ? "Đang tải"
      : "Chưa sẵn sàng"
    : live.exempt
      ? "Quản trị"
      : live.limited
        ? "Đang giới hạn"
        : `Còn ${live.daily.remaining}/${live.daily.limit}`;

  const body = !live ? (
    error ? (
      <p className={styles.errorText}>{error}</p>
    ) : (
      <p className={styles.subtext}>Đang tải thông tin hạn mức AI…</p>
    )
  ) : (
    <div className={styles.rows}>
      <div className={styles.row}>
        <div className={styles.rowHead}>
          <span>Chu kỳ 5 giờ</span>
          <strong>
            {live.window_5h.used}/{live.window_5h.limit} lượt
          </strong>
        </div>
        <QuotaMeter
          value={live.window_5h.used}
          max={live.window_5h.limit}
          severity={quotaSeverity(w5hRatio, live.exempt)}
          label="Hạn mức AI trong 5 giờ"
        />
        <p className={styles.subtext}>
          {live.window_5h.used === 0
            ? `Còn đủ ${live.window_5h.limit} lượt trong cửa sổ 5 giờ.`
            : `Còn ${live.window_5h.remaining} lượt · Hồi lượt cũ nhất lúc ${formatResetClock(live.window_5h.reset_at)} (sau ${formatRemainingTime(w5hWait)}).`}
        </p>
      </div>

      <div className={styles.row}>
        <div className={styles.rowHead}>
          <span>Hôm nay (giờ Việt Nam)</span>
          <strong>
            {live.daily.used}/{live.daily.limit} lượt
          </strong>
        </div>
        <QuotaMeter
          value={live.daily.used}
          max={live.daily.limit}
          severity={quotaSeverity(dailyRatio, live.exempt)}
          label="Hạn mức AI trong ngày"
        />
        <p className={styles.subtext}>
          Còn {live.daily.remaining} lượt · Làm mới lúc 00:00 (sau {formatRemainingTime(dailyWait)}).
        </p>
      </div>

      {live.exempt && (
        <p className={styles.subtext}>
          Tài khoản quản trị được miễn trừ giới hạn tốc độ nhưng vẫn ghi nhận lượt sử dụng.
        </p>
      )}
    </div>
  );

  if (variant === "card") {
    return (
      <section className={styles.card} aria-labelledby="overview-ai-quota">
        <div className={styles.header}>
          <h2 id="overview-ai-quota">Hạn mức Chat AI</h2>
          <span className={styles.badge} data-severity={overallSeverity}>
            {badgeText}
          </span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <div className={styles.popoverContent}>
      <div className={styles.header}>
        <strong>Hạn mức Chat AI</strong>
        <span className={styles.badge} data-severity={overallSeverity}>
          {badgeText}
        </span>
      </div>
      {body}
    </div>
  );
}
