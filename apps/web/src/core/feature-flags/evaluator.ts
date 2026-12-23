import { createHash } from "node:crypto";
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  isFeatureFlagKey,
  type EvaluatedFeatureFlags,
  type FeatureFlagKey,
  type FeatureFlagRule,
  type FlagEvaluationContext,
  type FlagEvaluationReason,
  type FlagEvaluationResult,
} from "./definitions";

export function computeRolloutBucket(flagKey: string, userId?: string | null): number {
  const input = `${flagKey}:${userId ?? ""}`;
  const digest = createHash("sha256").update(input, "utf8").digest();
  return digest.readUInt32BE(0) % 100;
}

function parseBooleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return undefined;
}

function flagKeyToEnvName(key: FeatureFlagKey): string {
  return `FEATURE_FLAG_${key.replace(/[^a-z0-9]/gi, "_").toUpperCase()}`;
}

export function parseEnvFlagOverrides(
  env: Record<string, string | undefined> = process.env,
): Partial<Record<FeatureFlagKey, boolean>> {
  const overrides: Partial<Record<FeatureFlagKey, boolean>> = {};

  const rawJson = env.FEATURE_FLAGS_OVERRIDE?.trim();
  if (rawJson) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!isFeatureFlagKey(key)) continue;
          const boolVal = parseBooleanValue(value);
          if (boolVal !== undefined) {
            overrides[key] = boolVal;
          }
        }
      }
    } catch {
      // Ignore malformed JSON override so the app continues with DB rules.
    }
  }

  // Individual FEATURE_FLAG_<KEY> env vars take precedence over JSON blob.
  for (const key of FEATURE_FLAG_KEYS) {
    const envVal = env[flagKeyToEnvName(key)];
    if (envVal === undefined) continue;
    const boolVal = parseBooleanValue(envVal);
    if (boolVal !== undefined) {
      overrides[key] = boolVal;
    }
  }

  return overrides;
}

export function evaluateFlagRule(
  rule: FeatureFlagRule | undefined,
  key: FeatureFlagKey,
  context: FlagEvaluationContext = {},
  envOverrides?: Partial<Record<FeatureFlagKey, boolean>>,
): FlagEvaluationResult {
  if (envOverrides && Object.prototype.hasOwnProperty.call(envOverrides, key)) {
    const override = envOverrides[key];
    if (typeof override === "boolean") {
      return {
        key,
        enabled: override,
        reason: "ENV_OVERRIDE",
        version: rule?.version ?? 0,
      };
    }
  }

  if (!rule) {
    return {
      key,
      enabled: DEFAULT_FEATURE_FLAGS[key],
      reason: "FALLBACK_DEFAULT",
      version: 0,
    };
  }

  if (rule.tripped_at !== null) {
    return { key, enabled: false, reason: "AUTO_KILL_SWITCH", version: rule.version };
  }

  if (!rule.enabled) {
    return { key, enabled: false, reason: "DISABLED", version: rule.version };
  }

  const userId = context.userId ? String(context.userId) : null;
  if (userId && Array.isArray(rule.deny_user_ids) && rule.deny_user_ids.includes(userId)) {
    return { key, enabled: false, reason: "DENY_LIST", version: rule.version };
  }

  if (userId && Array.isArray(rule.allow_user_ids) && rule.allow_user_ids.includes(userId)) {
    return { key, enabled: true, reason: "ALLOW_LIST", version: rule.version };
  }

  const allowedRoles = Array.isArray(rule.allowed_roles) ? rule.allowed_roles : [];
  if (allowedRoles.length > 0) {
    const userRoles = context.roles ? Array.from(context.roles) : [];
    const matched = userRoles.some((role) => allowedRoles.includes(role as FeatureFlagRule["allowed_roles"][number]));
    if (!matched) {
      return { key, enabled: false, reason: "ROLE_MISMATCH", version: rule.version };
    }
  }

  if (rule.rollout_percentage >= 100) {
    return { key, enabled: true, reason: "DEFAULT_ON", version: rule.version };
  }

  if (rule.rollout_percentage <= 0) {
    return { key, enabled: false, reason: "ROLLOUT_0", version: rule.version };
  }

  const bucket = computeRolloutBucket(rule.key, userId);
  if (bucket < rule.rollout_percentage) {
    return { key, enabled: true, reason: "ROLLOUT_INCLUDED", version: rule.version };
  }

  return { key, enabled: false, reason: "ROLLOUT_EXCLUDED", version: rule.version };
}

export function evaluateAllFlags(
  rules: ReadonlyArray<FeatureFlagRule>,
  context: FlagEvaluationContext = {},
  envOverrides?: Partial<Record<FeatureFlagKey, boolean>>,
): EvaluatedFeatureFlags {
  const byKey = new Map<string, FeatureFlagRule>();
  let maxVersion = 0;
  for (const rule of rules) {
    byKey.set(rule.key, rule);
    if (rule.version > maxVersion) maxVersion = rule.version;
  }

  const flags = {} as Record<FeatureFlagKey, boolean>;
  const reasons = {} as Record<FeatureFlagKey, FlagEvaluationReason>;

  for (const key of FEATURE_FLAG_KEYS) {
    const result = evaluateFlagRule(byKey.get(key), key, context, envOverrides);
    flags[key] = result.enabled;
    reasons[key] = result.reason;
  }

  return { flags, reasons, version: maxVersion };
}
