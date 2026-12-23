"use client";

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
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_META,
  type EvaluatedFeatureFlags,
  type FeatureFlagKey,
  type FlagEvaluationReason,
} from "@/core/feature-flags";

type FeatureFlagContextValue = {
  flags: Record<FeatureFlagKey, boolean>;
  reasons: Partial<Record<FeatureFlagKey, FlagEvaluationReason>>;
  version: number;
  refreshFlags: () => Promise<void>;
};

const defaultContext: FeatureFlagContextValue = {
  flags: { ...DEFAULT_FEATURE_FLAGS },
  reasons: {},
  version: 0,
  refreshFlags: async () => undefined,
};

const FeatureFlagContext = createContext<FeatureFlagContextValue>(defaultContext);

export function FeatureFlagProvider({
  initialFlags,
  children,
}: {
  initialFlags?: Partial<EvaluatedFeatureFlags> | null;
  children: ReactNode;
}) {
  const [state, setState] = useState<{
    flags: Record<FeatureFlagKey, boolean>;
    reasons: Partial<Record<FeatureFlagKey, FlagEvaluationReason>>;
    version: number;
  }>(() => ({
    flags: { ...DEFAULT_FEATURE_FLAGS, ...(initialFlags?.flags ?? {}) },
    reasons: initialFlags?.reasons ?? {},
    version: initialFlags?.version ?? 0,
  }));

  const refreshFlags = useCallback(async () => {
    try {
      const response = await fetch("/api/flags", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = (await response.json()) as Partial<EvaluatedFeatureFlags>;
      if (data && data.flags && typeof data.flags === "object") {
        setState({
          flags: { ...DEFAULT_FEATURE_FLAGS, ...data.flags },
          reasons: data.reasons ?? {},
          version: typeof data.version === "number" ? data.version : 0,
        });
      }
    } catch {
      // Ignore refresh errors so offline or test environments keep initial flags.
    }
  }, []);

  useEffect(() => {
    void refreshFlags();
  }, [refreshFlags]);

  const value = useMemo<FeatureFlagContextValue>(
    () => ({
      flags: state.flags,
      reasons: state.reasons,
      version: state.version,
      refreshFlags,
    }),
    [state, refreshFlags],
  );

  return (
    <FeatureFlagContext.Provider value={value}>
      {children}
    </FeatureFlagContext.Provider>
  );
}

export function useFeatureFlags(): FeatureFlagContextValue {
  return useContext(FeatureFlagContext);
}

export function useFeatureFlag(key: FeatureFlagKey): boolean {
  const { flags } = useContext(FeatureFlagContext);
  return flags[key] ?? DEFAULT_FEATURE_FLAGS[key];
}

export function FeatureGate({
  flag,
  fallback = null,
  children,
}: {
  flag: FeatureFlagKey;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const enabled = useFeatureFlag(flag);
  return <>{enabled ? children : fallback}</>;
}

export function FeatureUnavailableNotice({ flag }: { flag: FeatureFlagKey }) {
  const meta = FEATURE_FLAG_META[flag];
  return (
    <section
      role="status"
      style={{
        margin: "16px",
        padding: "16px 20px",
        border: "1px solid var(--line)",
        borderRadius: "var(--radius-md)",
        background: "var(--surface)",
        color: "var(--text)",
      }}
    >
      <strong style={{ display: "block", marginBottom: "6px" }}>
        {meta.name} đang tạm ngưng
      </strong>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.92rem" }}>
        {meta.disabledMessage}
      </p>
    </section>
  );
}
