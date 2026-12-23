"use client";

import { useState, type FormEvent } from "react";
import type { FeatureFlagAdminItem, FeatureFlagCategory } from "@/core/feature-flags";
import { appRoles, roleLabels } from "@/core/roles";
import styles from "./admin.module.css";

const categoryLabels: Record<FeatureFlagCategory, string> = {
  ops_kill_switch: "Kill-Switch vận hành",
  release: "Phát hành tính năng",
  permission: "Phân quyền",
  experiment: "Thử nghiệm",
};

function FlagConfigForm({
  flag,
  pending,
  onSubmit,
}: {
  flag: FeatureFlagAdminItem;
  pending: boolean;
  onSubmit: (key: string, body: Record<string, unknown>) => Promise<void>;
}) {
  const [rollout, setRollout] = useState(String(flag.rollout_percentage));
  const [roles, setRoles] = useState<string[]>(flag.allowed_roles ?? []);
  const [autoKill, setAutoKill] = useState(flag.auto_kill_enabled);
  const [threshold, setThreshold] = useState(String(flag.auto_kill_threshold));
  const [minSamples, setMinSamples] = useState(String(flag.auto_kill_min_samples));
  const [windowMinutes, setWindowMinutes] = useState(String(flag.auto_kill_window_minutes));

  const toggleRole = (role: string) => {
    setRoles((prev) => (prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedRollout = Math.min(100, Math.max(0, Math.round(Number(rollout) || 0)));
    const parsedThreshold = Math.min(1, Math.max(0.05, Number(threshold) || 0.5));
    const parsedSamples = Math.min(10000, Math.max(3, Math.round(Number(minSamples) || 5)));
    const parsedWindow = Math.min(60, Math.max(1, Math.round(Number(windowMinutes) || 5)));
    void onSubmit(flag.key, {
      rolloutPercentage: parsedRollout,
      allowedRoles: roles,
      autoKillEnabled: autoKill,
      autoKillThreshold: parsedThreshold,
      autoKillMinSamples: parsedSamples,
      autoKillWindowMinutes: parsedWindow,
    });
  };

  return (
    <form className={styles.disclosureForm} onSubmit={handleSubmit}>
      <label>
        Tỷ lệ rollout (%)
        <input
          type="number"
          min={0}
          max={100}
          value={rollout}
          onChange={(e) => setRollout(e.target.value)}
          disabled={pending}
        />
      </label>
      <div className={styles.fieldBlock}>
        <span className={styles.fieldLabel}>Giới hạn vai trò (bỏ trống = tất cả)</span>
        <div className={styles.checkGroup}>
          {appRoles.map((role) => (
            <label key={role} className={styles.checkItem}>
              <input
                type="checkbox"
                checked={roles.includes(role)}
                onChange={() => toggleRole(role)}
                disabled={pending}
              />
              <span>{roleLabels[role]}</span>
            </label>
          ))}
        </div>
      </div>
      <label className={styles.checkItem}>
        <input
          type="checkbox"
          checked={autoKill}
          onChange={(e) => setAutoKill(e.target.checked)}
          disabled={pending}
        />
        <span>Bật Auto Kill-Switch (chỉ tính lỗi 5xx/provider)</span>
      </label>
      <div className={styles.flagFieldGrid}>
        <label>
          Ngưỡng lỗi (0.05 - 1)
          <input
            type="number"
            min={0.05}
            max={1}
            step={0.05}
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            disabled={pending}
          />
        </label>
        <label>
          Số mẫu tối thiểu
          <input
            type="number"
            min={3}
            max={10000}
            value={minSamples}
            onChange={(e) => setMinSamples(e.target.value)}
            disabled={pending}
          />
        </label>
        <label>
          Cửa sổ trượt (phút)
          <input
            type="number"
            min={1}
            max={60}
            value={windowMinutes}
            onChange={(e) => setWindowMinutes(e.target.value)}
            disabled={pending}
          />
        </label>
      </div>
      <button type="submit" className="button small" disabled={pending}>
        {pending ? "Đang lưu..." : "Lưu cấu hình cờ"}
      </button>
    </form>
  );
}

export function FeatureFlagsPanel({
  initialFlags,
}: {
  initialFlags: FeatureFlagAdminItem[];
}) {
  const [flags, setFlags] = useState<FeatureFlagAdminItem[]>(initialFlags);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);

  async function reloadFlags() {
    setRefreshing(true);
    try {
      const response = await fetch("/api/admin/flags", { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data)) {
        throw new Error((data as { error?: string } | null)?.error || "Không thể tải danh sách feature flag.");
      }
      setFlags(data as FeatureFlagAdminItem[]);
      setFeedback(null);
    } catch (error) {
      setFeedback({
        error: true,
        message: error instanceof Error ? error.message : "Không thể tải danh sách feature flag.",
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function patchFlag(key: string, body: Record<string, unknown>) {
    setBusyKey(key);
    setFeedback(null);
    try {
      const response = await fetch(`/api/admin/flags/${encodeURIComponent(key)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const updated = await response.json().catch(() => null);
      if (!response.ok || !updated || typeof updated !== "object") {
        throw new Error((updated as { error?: string } | null)?.error || "Không thể cập nhật feature flag.");
      }
      setFlags((prev) =>
        prev.map((item) =>
          item.key === key
            ? {
                ...item,
                ...(updated as Partial<FeatureFlagAdminItem>),
              }
            : item,
        ),
      );
      setFeedback({
        error: false,
        message: `Đã cập nhật cờ ${key} thành công.`,
      });
    } catch (error) {
      setFeedback({
        error: true,
        message: error instanceof Error ? error.message : "Không thể cập nhật feature flag.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section className={styles.section} aria-labelledby="admin-feature-flags-heading">
      <div className={styles.sectionHeading}>
        <h2 id="admin-feature-flags-heading">Quản trị Feature Flags &amp; Kill-Switch</h2>
        <div className={styles.toolbar}>
          <span>{flags.length} cờ</span>
          <button
            type="button"
            className="button secondary small"
            disabled={refreshing}
            onClick={() => void reloadFlags()}
          >
            {refreshing ? "Đang tải..." : "Làm mới"}
          </button>
        </div>
      </div>

      {feedback && (
        <p
          className={styles.panelFeedback}
          role={feedback.error ? "alert" : "status"}
          data-error={feedback.error}
        >
          {feedback.message}
        </p>
      )}

      {flags.length > 0 ? (
        <ul className={styles.list}>
          {flags.map((flag) => {
            const isTripped = flag.tripped_at !== null;
            const pending = busyKey === flag.key;
            const errorRatePct = Math.round((flag.error_rate_24h || 0) * 1000) / 10;
            return (
              <li className={styles.row} key={flag.key}>
                <div className={styles.rowMain}>
                  <div className={styles.rowTitle}>
                    <strong>{flag.name}</strong>
                    <span className={styles.auditCode}>{flag.key}</span>
                    <span className={styles.badge}>
                      {categoryLabels[flag.category] ?? flag.category}
                    </span>
                    {isTripped ? (
                      <span className={styles.badge} data-tone="danger">
                        Tự động ngắt
                      </span>
                    ) : flag.enabled ? (
                      <span className={styles.badge} data-tone="ok">
                        Đang bật
                      </span>
                    ) : (
                      <span className={styles.badge} data-tone="warn">
                        Đã tắt
                      </span>
                    )}
                    {flag.is_stale && (
                      <span className={styles.badge} data-tone="warn">
                        Cờ cũ
                      </span>
                    )}
                  </div>
                  {flag.description && <p className={styles.rowDescription}>{flag.description}</p>}
                  <p className={styles.rowMeta}>
                    Rollout: {flag.rollout_percentage}%
                    {" · "}
                    Phiên bản: v{flag.version}
                    {" · "}
                    Phụ trách: {flag.owner}
                    {" · "}
                    24h: {flag.eval_count_24h} lượt đánh giá, {flag.request_count_24h} req,{" "}
                    {flag.server_error_count_24h} lỗi 5xx ({errorRatePct}%), {flag.client_error_count_24h} lỗi 4xx
                  </p>
                  {isTripped && flag.tripped_reason && (
                    <p className={styles.tripReason} role="alert">
                      {flag.tripped_reason}
                    </p>
                  )}
                </div>
                <div className={styles.rowActions}>
                  {isTripped && (
                    <button
                      type="button"
                      className="button small"
                      disabled={pending}
                      onClick={() => void patchFlag(flag.key, { resetTrip: true })}
                    >
                      Khôi phục Kill-Switch
                    </button>
                  )}
                  <button
                    type="button"
                    className={`button secondary small ${flag.enabled ? styles.dangerButton : ""}`}
                    disabled={pending}
                    onClick={() => void patchFlag(flag.key, { enabled: !flag.enabled })}
                  >
                    {flag.enabled ? "Tắt cờ" : "Bật cờ"}
                  </button>
                  <details className={styles.disclosure}>
                    <summary>Cấu hình nâng cao</summary>
                    <FlagConfigForm flag={flag} pending={pending} onSubmit={patchFlag} />
                  </details>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.empty}>
          Chưa có dữ liệu feature flag. Áp dụng migration <code>202612230001_feature_flags_and_observability.sql</code> để kích hoạt.
        </p>
      )}
    </section>
  );
}
