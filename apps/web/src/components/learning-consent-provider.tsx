"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_LEARNING_CONSENT,
  LEARNING_CONSENT_SECTIONS,
  LEARNING_CONSENT_VERSION,
  type LearningConsentState,
} from "@/core/learning-consent";
import { workspaceApi, WorkspaceApiError } from "@/core/workspace-api";
import { useFeatureFlag } from "./feature-flag-provider";
import { StudyModal } from "./study-modal";
import styles from "./learning-consent-modal.module.css";

type ClearResult = {
  cleared_course_sessions: number;
  cleared_practice_attempts: number;
  cleared_cards: number;
};

type LearningConsentContextValue = {
  consent: LearningConsentState;
  loading: boolean;
  personalizationFeatureEnabled: boolean;
  personalizationActive: boolean;
  saving: boolean;
  updateConsent: (enabled: boolean) => Promise<LearningConsentState>;
  clearConfidenceData: () => Promise<ClearResult>;
  openConsentModal: () => void;
  refreshConsent: () => Promise<void>;
};

const defaultContext: LearningConsentContextValue = {
  consent: DEFAULT_LEARNING_CONSENT,
  loading: false,
  personalizationFeatureEnabled: true,
  personalizationActive: false,
  saving: false,
  updateConsent: async (enabled) => ({
    ...DEFAULT_LEARNING_CONSENT,
    decided: true,
    personalization_enabled: enabled,
  }),
  clearConfidenceData: async () => ({
    cleared_course_sessions: 0,
    cleared_practice_attempts: 0,
    cleared_cards: 0,
  }),
  openConsentModal: () => undefined,
  refreshConsent: async () => undefined,
};

const LearningConsentContext =
  createContext<LearningConsentContextValue>(defaultContext);

export function LearningConsentModal({
  open,
  saving,
  error,
  currentEnabled,
  onAccept,
  onDecline,
  onClose,
}: {
  open: boolean;
  saving: boolean;
  error: string;
  currentEnabled: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onClose: () => void;
}) {
  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title="Điều khoản dữ liệu & Cá nhân hóa học tập"
      subtitle={`Phiên bản ${LEARNING_CONSENT_VERSION} · Chỉ phục vụ tối ưu trải nghiệm và hiệu quả học của bạn`}
      size="lg"
      busy={saving}
      footer={
        <div className={styles.actions}>
          <Link className="text-link" href="/terms" prefetch={false}>
            Mở toàn văn Điều khoản (/terms)
          </Link>
          <div className={styles.buttons}>
            <button
              type="button"
              className="button secondary small"
              disabled={saving}
              onClick={onDecline}
            >
              {currentEnabled ? "Tắt cá nhân hóa" : "Chỉ học chế độ tiêu chuẩn"}
            </button>
            <button
              type="button"
              className="button small"
              disabled={saving}
              onClick={onAccept}
            >
              {saving ? "Đang lưu..." : "Đồng ý & Bật cá nhân hóa"}
            </button>
          </div>
        </div>
      }
    >
      <div className={styles.body}>
        <p className={styles.intro}>
          Khi bạn bật cá nhân hóa, bạn có thể chọn mức độ tự tin 2 mốc (Chưa chắc / Chắc chắn) trong lúc làm bài kiểm tra và luyện tập để hệ thống phát hiện lỗi ngộ nhận, câu đoán trúng và đề xuất bước ôn tập tối ưu nhất.
        </p>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {LEARNING_CONSENT_SECTIONS.map((section) => (
          <section key={section.id} className={styles.section}>
            <h3>{section.title}</h3>
            <ul>
              {section.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </section>
        ))}
        <p className={styles.footerNote}>
          Bạn có thể thay đổi lựa chọn hoặc xóa toàn bộ dữ liệu độ tự tin bất cứ lúc nào trong mục Hồ sơ và cài đặt.
        </p>
      </div>
    </StudyModal>
  );
}

export function LearningConsentProvider({
  initialConsent = null,
  children,
}: {
  initialConsent?: LearningConsentState | null;
  children: ReactNode;
}) {
  const personalizationFeatureEnabled = useFeatureFlag("feature.learning_personalization");
  const [consent, setConsent] = useState<LearningConsentState>(
    initialConsent ?? DEFAULT_LEARNING_CONSENT,
  );
  const [loading, setLoading] = useState(!initialConsent);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalError, setModalError] = useState("");

  const refreshConsent = useCallback(async () => {
    try {
      const data = await workspaceApi<LearningConsentState>("consent");
      if (data && typeof data === "object") {
        setConsent(data);
      }
    } catch {
      // Keep default/initial state cleanly if offline.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialConsent) {
      void refreshConsent();
    }
  }, [initialConsent, refreshConsent]);

  const updateConsent = useCallback(async (enabled: boolean) => {
    setSaving(true);
    setModalError("");
    try {
      const saved = await workspaceApi<LearningConsentState>("consent", "POST", {
        enabled,
        version: LEARNING_CONSENT_VERSION,
      });
      setConsent(saved);
      setModalOpen(false);
      window.dispatchEvent(new CustomEvent("learnstep:consent-changed", { detail: saved }));
      return saved;
    } catch (reason) {
      const message =
        reason instanceof WorkspaceApiError
          ? reason.message
          : "Chưa lưu được lựa chọn điều khoản dữ liệu học tập.";
      setModalError(message);
      throw reason;
    } finally {
      setSaving(false);
    }
  }, []);

  const clearConfidenceData = useCallback(async () => {
    setSaving(true);
    try {
      const result = await workspaceApi<ClearResult>("consent/data", "DELETE");
      window.dispatchEvent(new CustomEvent("learnstep:consent-changed"));
      return result;
    } finally {
      setSaving(false);
    }
  }, []);

  const openConsentModal = useCallback(() => {
    setModalError("");
    setModalOpen(true);
  }, []);

  const personalizationActive =
    personalizationFeatureEnabled && consent.personalization_enabled;

  const value = useMemo<LearningConsentContextValue>(
    () => ({
      consent,
      loading,
      personalizationFeatureEnabled,
      personalizationActive,
      saving,
      updateConsent,
      clearConfidenceData,
      openConsentModal,
      refreshConsent,
    }),
    [
      consent,
      loading,
      personalizationFeatureEnabled,
      personalizationActive,
      saving,
      updateConsent,
      clearConfidenceData,
      openConsentModal,
      refreshConsent,
    ],
  );

  return (
    <LearningConsentContext.Provider value={value}>
      {children}
      <LearningConsentModal
        open={modalOpen}
        saving={saving}
        error={modalError}
        currentEnabled={consent.personalization_enabled}
        onAccept={() => void updateConsent(true)}
        onDecline={() => void updateConsent(false)}
        onClose={() => setModalOpen(false)}
      />
    </LearningConsentContext.Provider>
  );
}

export function useLearningConsent(): LearningConsentContextValue {
  return useContext(LearningConsentContext);
}
