"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { avatarIds, avatarLabels, type AvatarId } from "@/core/pixel-packs";
import { DEFAULT_STUDY_PREFERENCES, type StudyPreferences } from "@/core/study-preferences";
import type { UserPermissions } from "@/core/roles";
import type { ThemePreference } from "@/core/theme";
import { SelectField } from "./select-field";
import { useTheme } from "./theme-provider";
import { PixelAvatar } from "./pixel-avatar";
import { useLearningConsent } from "./learning-consent-provider";
import styles from "./study-settings.module.css";

export function StudySettings({ preferences, onChange, storageAvailable, avatar, username, permissions, onAvatarChange, onOpenSupport }: {
  preferences: StudyPreferences;
  onChange: (patch: Partial<StudyPreferences>) => void;
  storageAvailable: boolean;
  avatar: AvatarId | null;
  username: string;
  permissions?: UserPermissions;
  onAvatarChange: (avatar: AvatarId | null) => void;
  onOpenSupport?: (tab?: "report" | "history" | "faq") => void;
}) {
  const { preference, setPreference } = useTheme();
  const {
    consent,
    personalizationFeatureEnabled,
    saving: consentSaving,
    updateConsent,
    clearConfidenceData,
    openConsentModal,
  } = useLearningConsent();
  const [privacyNotice, setPrivacyNotice] = useState("");
  const [privacyError, setPrivacyError] = useState("");
  const [selectedAvatar, setSelectedAvatar] = useState(avatar);
  useEffect(() => {
    setSelectedAvatar(avatar);
  }, [avatar]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [avatarError, setAvatarError] = useState("");

  async function saveAvatar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || selectedAvatar === avatar) return;
    setSaving(true);
    setStatus("");
    setAvatarError("");
    try {
      const response = await fetch("/api/profile/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatar: selectedAvatar }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error ?? "Chưa lưu được ảnh đại diện.");
      onAvatarChange(result.avatar);
      setStatus("Đã lưu ảnh đại diện.");
    } catch (error) {
      setAvatarError(error instanceof Error ? error.message : "Chưa lưu được ảnh đại diện.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.settingsPanel} aria-label="Cài đặt học tập">
      <div className={styles.inner}>
        <section className={styles.group} aria-labelledby="settings-profile">
          <h2 id="settings-profile">Hồ sơ cá nhân</h2>
          {permissions && (
            <div className={styles.identityRow}>
              <strong>{username}</strong>
              <span
                className={styles.roleBadge}
                data-role={permissions.isAdmin ? "admin" : permissions.isLecturer ? "lecturer" : permissions.canManageKnowledge ? "content_manager" : "user"}
              >
                {permissions.roleLabel}
              </span>
            </div>
          )}
          <form onSubmit={saveAvatar}>
            <fieldset className={styles.avatarPicker} disabled={saving}>
              <legend>Ảnh đại diện</legend>
              <div className={styles.avatarOptions}>
                {[null, ...avatarIds].map((id) => <label key={id ?? "default"} className={styles.avatarOption}>
                  <input type="radio" name="avatar" className="sr-only" checked={selectedAvatar === id}
                    onChange={() => { setSelectedAvatar(id); setStatus(""); setAvatarError(""); }} />
                  <PixelAvatar className={styles.avatarPreview} avatar={id} username={username} />
                  <span>{id ? avatarLabels[id] : "Chữ cái mặc định"}</span>
                </label>)}
              </div>
            </fieldset>
            <div className={styles.settingsFooter}>
              <button type="submit" disabled={saving || selectedAvatar === avatar}>{saving ? "Đang lưu…" : "Lưu ảnh đại diện"}</button>
              {status && <p role="status">{status}</p>}
              {avatarError && <p role="alert">{avatarError}</p>}
            </div>
          </form>
        </section>
        <section className={styles.group} aria-labelledby="settings-appearance">
          <h2 id="settings-appearance">Giao diện & đọc</h2>
          <div className={styles.settingRow}>
            <div><label htmlFor="setting-theme">Chế độ hiển thị</label><p>Chọn sáng, tối hoặc theo cài đặt thiết bị.</p></div>
            <SelectField id="setting-theme" label="Chế độ hiển thị" value={preference}
              className={styles.select} onChange={(value) => setPreference(value as ThemePreference)}
              options={[{ value: "system", label: "Theo thiết bị" }, { value: "light", label: "Sáng" }, { value: "dark", label: "Tối" }]} />
          </div>
          <div className={styles.settingRow}>
            <div><label htmlFor="setting-font">Cỡ chữ lời giải</label><p>Áp dụng cho nội dung hội thoại và đoạn nguồn.</p></div>
            <SelectField id="setting-font" label="Cỡ chữ lời giải" value={preferences.answerFontSize}
              className={styles.select} onChange={(value) => onChange({ answerFontSize: value as StudyPreferences["answerFontSize"] })}
              options={[{ value: "normal", label: "Tiêu chuẩn" }, { value: "large", label: "Lớn hơn" }]} />
          </div>
        </section>
        <section className={styles.group} aria-labelledby="settings-chat">
          <h2 id="settings-chat">Hội thoại</h2>
          <div className={styles.settingRow}>
            <div><label htmlFor="setting-enter">Nhấn Enter để gửi</label><p id="setting-enter-description">{preferences.sendWithEnter
              ? "Enter gửi câu hỏi; Shift + Enter xuống dòng."
              : "Enter xuống dòng; Ctrl + Enter hoặc Command + Enter để gửi."}</p></div>
            <input id="setting-enter" className={styles.switch} type="checkbox" role="switch"
              checked={preferences.sendWithEnter} aria-describedby="setting-enter-description"
              onChange={(event) => onChange({ sendWithEnter: event.target.checked })} />
          </div>
          <div className={styles.settingRow}>
            <div><label htmlFor="setting-scroll">Tự cuộn theo câu trả lời</label><p id="setting-scroll-description">Theo dõi phần trả lời mới khi bạn đang ở cuối hội thoại. Cuộn lên để đọc mà không bị kéo xuống.</p></div>
            <input id="setting-scroll" className={styles.switch} type="checkbox" role="switch"
              checked={preferences.autoScroll} aria-describedby="setting-scroll-description"
              onChange={(event) => onChange({ autoScroll: event.target.checked })} />
          </div>
        </section>
        <section className={styles.group} aria-labelledby="settings-learning-privacy">
          <h2 id="settings-learning-privacy">Điều khoản dữ liệu &amp; Cá nhân hóa học tập</h2>
          {personalizationFeatureEnabled && (
            <div className={styles.settingRow}>
              <div>
                <label htmlFor="setting-personalization-consent">
                  Thu thập độ tự tin (2 mốc) &amp; cá nhân hóa lộ trình
                </label>
                <p id="setting-personalization-desc">
                  Chỉ dùng cho mục đích tối ưu trải nghiệm và hiệu quả học của riêng bạn (phát hiện ngộ nhận, câu đoán trúng, gợi ý bước học và thẻ FSRS). Không chia sẻ bên thứ ba.
                  {consent.personalization_enabled && consent.accepted_at
                    ? ` Đang bật (phiên bản ${consent.consent_version}).`
                    : consent.decided
                      ? " Đang tắt (chế độ học tiêu chuẩn)."
                      : " Chưa bật."}
                </p>
              </div>
              <input
                id="setting-personalization-consent"
                className={styles.switch}
                type="checkbox"
                role="switch"
                checked={consent.personalization_enabled}
                disabled={consentSaving}
                aria-describedby="setting-personalization-desc"
                onChange={async (event) => {
                  const next = event.target.checked;
                  setPrivacyNotice("");
                  setPrivacyError("");
                  if (next && !consent.decided) {
                    openConsentModal();
                    return;
                  }
                  try {
                    await updateConsent(next);
                    setPrivacyNotice(
                      next
                        ? "Đã bật thu thập độ tự tin và cá nhân hóa học tập."
                        : "Đã tắt cá nhân hóa học tập. Các bài làm mới sẽ không lưu tín hiệu độ tự tin.",
                    );
                  } catch (err) {
                    setPrivacyError(
                      err instanceof Error ? err.message : "Chưa cập nhật được cài đặt quyền riêng tư.",
                    );
                  }
                }}
              />
            </div>
          )}
          <div className={styles.settingRow}>
            <div>
              <label>Điều khoản sử dụng &amp; Xóa tín hiệu độ tự tin</label>
              <p>Xem toàn văn điều khoản dữ liệu học tập hoặc xóa sạch dữ liệu độ tự tin đã lưu trước đó.</p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <button
                type="button"
                className="button secondary small"
                onClick={openConsentModal}
              >
                Xem bảng điều khoản
              </button>
              <Link className="button secondary small" href="/terms" prefetch={false}>
                Toàn văn /terms
              </Link>
              <button
                type="button"
                className="button secondary small"
                disabled={consentSaving}
                onClick={async () => {
                  if (
                    typeof window !== "undefined" &&
                    !window.confirm(
                      "Xóa toàn bộ dữ liệu độ tự tin đã lưu trên các bài kiểm tra, bài luyện tập và thẻ ghi nhớ của bạn?",
                    )
                  ) {
                    return;
                  }
                  setPrivacyNotice("");
                  setPrivacyError("");
                  try {
                    const res = await clearConfidenceData();
                    const total =
                      res.cleared_course_sessions +
                      res.cleared_practice_attempts +
                      res.cleared_cards;
                    setPrivacyNotice(
                      total > 0
                        ? `Đã xóa dữ liệu độ tự tin trên ${res.cleared_course_sessions} bài kiểm tra, ${res.cleared_practice_attempts} bài luyện tập và ${res.cleared_cards} thẻ nhớ.`
                        : "Hiện không có dữ liệu độ tự tin nào được lưu.",
                    );
                  } catch (err) {
                    setPrivacyError(
                      err instanceof Error ? err.message : "Chưa xóa được dữ liệu độ tự tin.",
                    );
                  }
                }}
              >
                Xóa dữ liệu độ tự tin
              </button>
            </div>
          </div>
          {privacyNotice && <p role="status">{privacyNotice}</p>}
          {privacyError && <p role="alert">{privacyError}</p>}
        </section>
        <section className={styles.group} aria-labelledby="settings-support">
          <h2 id="settings-support">Hỗ trợ, FAQ &amp; Trạng thái hệ thống</h2>
          <div className={styles.settingRow}>
            <div>
              <label>Báo lỗi và góp ý</label>
              <p>Gửi báo lỗi kỹ thuật kèm mã truy vết (trace_id) tùy chọn hoặc theo dõi phiếu đã gửi.</p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {onOpenSupport && (
                <>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => onOpenSupport("report")}
                  >
                    Gửi báo lỗi / Góp ý
                  </button>
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => onOpenSupport("history")}
                  >
                    Phiếu đã gửi
                  </button>
                </>
              )}
              <Link className="button secondary small" href="/help" prefetch={false}>
                Trung tâm trợ giúp (FAQ)
              </Link>
              <Link className="button secondary small" href="/status" prefetch={false}>
                Trạng thái hệ thống
              </Link>
            </div>
          </div>
        </section>
        <div className={styles.settingsFooter}>
          <p role="status">{storageAvailable ? "Thay đổi được lưu tự động trên trình duyệt này."
            : "Thay đổi đang áp dụng ở tab này. Trình duyệt chưa cho phép lưu cài đặt."}</p>
          <button type="button" onClick={() => { onChange({ ...DEFAULT_STUDY_PREFERENCES }); setPreference("system"); }}>Khôi phục mặc định</button>
        </div>
      </div>
    </section>
  );
}
