import { telemetry } from "@/core/observability/telemetry";
import {
  isFeatureFlagKey,
  type EvaluatedFeatureFlags,
  type FeatureFlagKey,
  type FeatureFlagRule,
  type FlagEvaluationContext,
  type FlagEvaluationResult,
} from "./definitions";
import { evaluateAllFlags, evaluateFlagRule, parseEnvFlagOverrides } from "./evaluator";

export type FeatureFlagLoader = () => Promise<FeatureFlagRule[]>;

export type FeatureFlagRegistryOptions = {
  ttlMs?: number;
  staleMaxAgeMs?: number;
  loader?: FeatureFlagLoader;
  now?: () => number;
  getEnv?: () => Record<string, string | undefined>;
  onEvaluated?: (result: FlagEvaluationResult) => void;
};

async function defaultLoadFeatureFlagRules(): Promise<FeatureFlagRule[]> {
  if (process.env.VITEST === "true" && process.env.LEARNSTEP_ENABLE_TEST_TELEMETRY !== "1") {
    return [];
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return [];
  }
  const { serviceClient } = await import("@/core/supabase-server");
  const { data, error } = await serviceClient().rpc("app_list_feature_flag_rules");
  if (error || !Array.isArray(data)) {
    throw error ?? new Error("Invalid feature flag rules payload");
  }
  return data.filter(
    (item): item is FeatureFlagRule =>
      Boolean(item) && typeof item === "object" && typeof item.key === "string" && isFeatureFlagKey(item.key),
  );
}

export class FeatureFlagRegistry {
  private readonly ttlMs: number;
  private readonly staleMaxAgeMs: number;
  private readonly loader: FeatureFlagLoader;
  private readonly now: () => number;
  private readonly getEnv: () => Record<string, string | undefined>;
  private readonly onEvaluated?: (result: FlagEvaluationResult) => void;

  private rulesByKey = new Map<string, FeatureFlagRule>();
  private rulesList: FeatureFlagRule[] = [];
  private loadedAt: number | null = null;
  private inflightRefresh: Promise<FeatureFlagRule[]> | null = null;

  constructor(options: FeatureFlagRegistryOptions = {}) {
    this.ttlMs = options.ttlMs ?? 15_000;
    this.staleMaxAgeMs = options.staleMaxAgeMs ?? 300_000;
    this.loader = options.loader ?? defaultLoadFeatureFlagRules;
    this.now = options.now ?? Date.now;
    this.getEnv = options.getEnv ?? (() => process.env);
    this.onEvaluated = options.onEvaluated;
  }

  private applyRules(rules: FeatureFlagRule[]): void {
    const nextMap = new Map<string, FeatureFlagRule>();
    for (const rule of rules) {
      nextMap.set(rule.key, rule);
    }
    this.rulesByKey = nextMap;
    this.rulesList = rules;
    this.loadedAt = this.now();
  }

  private refresh(): Promise<FeatureFlagRule[]> {
    if (this.inflightRefresh) return this.inflightRefresh;
    this.inflightRefresh = (async () => {
      try {
        const fresh = await this.loader();
        this.applyRules(fresh);
        return fresh;
      } finally {
        this.inflightRefresh = null;
      }
    })();
    return this.inflightRefresh;
  }

  async getRules(): Promise<FeatureFlagRule[]> {
    const age = this.loadedAt === null ? Infinity : this.now() - this.loadedAt;
    if (age < this.ttlMs) {
      return this.rulesList;
    }
    if (this.loadedAt !== null && age < this.staleMaxAgeMs) {
      // Stale-while-revalidate: serve cached rules immediately and refresh once in background.
      void this.refresh().catch(() => undefined);
      return this.rulesList;
    }
    try {
      return await this.refresh();
    } catch {
      return this.rulesList;
    }
  }

  invalidateCache(): void {
    this.loadedAt = null;
  }

  requiresRoles(key?: FeatureFlagKey): boolean {
    if (key) {
      const rule = this.rulesByKey.get(key);
      return Boolean(rule && Array.isArray(rule.allowed_roles) && rule.allowed_roles.length > 0);
    }
    for (const rule of this.rulesList) {
      if (Array.isArray(rule.allowed_roles) && rule.allowed_roles.length > 0) {
        return true;
      }
    }
    return false;
  }

  getSnapshotVersion(): number {
    let maxVersion = 0;
    for (const rule of this.rulesList) {
      if (rule.version > maxVersion) maxVersion = rule.version;
    }
    return maxVersion;
  }

  async getBooleanDetails(
    key: FeatureFlagKey,
    context: FlagEvaluationContext = {},
  ): Promise<FlagEvaluationResult> {
    await this.getRules();
    const envOverrides = parseEnvFlagOverrides(this.getEnv());
    const result = evaluateFlagRule(this.rulesByKey.get(key), key, context, envOverrides);
    this.onEvaluated?.(result);
    return result;
  }

  async isEnabled(
    key: FeatureFlagKey,
    context: FlagEvaluationContext = {},
  ): Promise<boolean> {
    const result = await this.getBooleanDetails(key, context);
    return result.enabled;
  }

  async evaluateAll(
    context: FlagEvaluationContext = {},
  ): Promise<EvaluatedFeatureFlags> {
    const rules = await this.getRules();
    const envOverrides = parseEnvFlagOverrides(this.getEnv());
    return evaluateAllFlags(rules, context, envOverrides);
  }
}

export function createFeatureFlagRegistry(
  options: FeatureFlagRegistryOptions = {},
): FeatureFlagRegistry {
  return new FeatureFlagRegistry(options);
}

export const featureFlags = createFeatureFlagRegistry({
  onEvaluated: (result) => {
    telemetry.recordFlagEvaluation(result.key, result.enabled, result.reason);
  },
});

telemetry.setOnFlagsTripped(() => {
  featureFlags.invalidateCache();
});
