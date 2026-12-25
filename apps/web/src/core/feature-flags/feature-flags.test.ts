import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  isFeatureFlagKey,
  type FeatureFlagRule,
} from "./definitions";
import {
  computeRolloutBucket,
  evaluateAllFlags,
  evaluateFlagRule,
  parseEnvFlagOverrides,
} from "./evaluator";
import { createFeatureFlagRegistry } from "./server";

function makeRule(overrides: Partial<FeatureFlagRule> = {}): FeatureFlagRule {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    key: "feature.study_studio",
    name: "Study Studio",
    description: "",
    category: "release",
    enabled: true,
    rollout_percentage: 100,
    allowed_roles: [],
    allow_user_ids: [],
    deny_user_ids: [],
    owner: "studio",
    expires_at: null,
    auto_kill_enabled: false,
    auto_kill_threshold: 0.5,
    auto_kill_min_samples: 5,
    auto_kill_window_minutes: 5,
    tripped_at: null,
    tripped_reason: null,
    version: 1,
    last_evaluated_at: null,
    updated_by: null,
    created_at: "2026-12-23T00:00:00.000Z",
    updated_at: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

describe("feature flag definitions & evaluator", () => {
  it("recognizes all 16 seeded keys", () => {
    expect(FEATURE_FLAG_KEYS).toHaveLength(16);
    for (const key of FEATURE_FLAG_KEYS) {
      expect(isFeatureFlagKey(key)).toBe(true);
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(true);
    }
    expect(isFeatureFlagKey("unknown.flag")).toBe(false);
  });

  it("computes deterministic SHA-256 rollout buckets matching Postgres logic", () => {
    const vectors = [
      ["feature.study_studio", "11111111-1111-1111-1111-111111111111"],
      ["ops.direct_deploy_chat", "22222222-2222-2222-2222-222222222222"],
      ["feature.study_groups", null],
    ] as const;

    for (const [flagKey, userId] of vectors) {
      const expected =
        createHash("sha256")
          .update(`${flagKey}:${userId ?? ""}`, "utf8")
          .digest()
          .readUInt32BE(0) % 100;
      const actual = computeRolloutBucket(flagKey, userId);
      expect(actual).toBe(expected);
      expect(actual).toBeGreaterThanOrEqual(0);
      expect(actual).toBeLessThan(100);
    }
  });

  it("parses JSON and per-key env overrides and ignores invalid JSON", () => {
    const parsed = parseEnvFlagOverrides({
      FEATURE_FLAGS_OVERRIDE: JSON.stringify({
        "ops.studio_video": false,
        "feature.study_studio": true,
        "unknown.key": false,
      }),
      FEATURE_FLAG_OPS_R2_UPLOADS: "0",
      FEATURE_FLAG_FEATURE_STUDY_STUDIO: "false",
    });
    expect(parsed).toEqual({
      "ops.studio_video": false,
      "feature.study_studio": false,
      "ops.r2_uploads": false,
    });

    const malformed = parseEnvFlagOverrides({
      FEATURE_FLAGS_OVERRIDE: "{not-json",
      FEATURE_FLAG_OPS_CHAT_WEB_SEARCH: "true",
    });
    expect(malformed).toEqual({ "ops.chat_web_search": true });
  });

  it("enforces exact precedence across all evaluation reasons", () => {
    const userA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const userB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const bucketA = computeRolloutBucket("feature.study_studio", userA);

    // ENV_OVERRIDE beats everything including AUTO_KILL_SWITCH.
    expect(
      evaluateFlagRule(
        makeRule({ tripped_at: "2026-12-23T00:00:00Z", enabled: false }),
        "feature.study_studio",
        { userId: userA },
        { "feature.study_studio": true },
      ),
    ).toMatchObject({ enabled: true, reason: "ENV_OVERRIDE" });

    // Missing rule falls back to default.
    expect(
      evaluateFlagRule(undefined, "feature.study_studio", { userId: userA }),
    ).toEqual({
      key: "feature.study_studio",
      enabled: true,
      reason: "FALLBACK_DEFAULT",
      version: 0,
    });

    // AUTO_KILL_SWITCH beats DISABLED and ALLOW_LIST.
    expect(
      evaluateFlagRule(
        makeRule({ tripped_at: "2026-12-23T00:00:00Z", enabled: true, allow_user_ids: [userA] }),
        "feature.study_studio",
        { userId: userA },
      ),
    ).toMatchObject({ enabled: false, reason: "AUTO_KILL_SWITCH" });

    // DISABLED beats ALLOW_LIST.
    expect(
      evaluateFlagRule(
        makeRule({ enabled: false, allow_user_ids: [userA] }),
        "feature.study_studio",
        { userId: userA },
      ),
    ).toMatchObject({ enabled: false, reason: "DISABLED" });

    // DENY_LIST beats ALLOW_LIST.
    expect(
      evaluateFlagRule(
        makeRule({ allow_user_ids: [userA], deny_user_ids: [userA] }),
        "feature.study_studio",
        { userId: userA },
      ),
    ).toMatchObject({ enabled: false, reason: "DENY_LIST" });

    // ALLOW_LIST beats ROLE_MISMATCH and rollout 0.
    expect(
      evaluateFlagRule(
        makeRule({ allowed_roles: ["lecturer"], allow_user_ids: [userA], rollout_percentage: 0 }),
        "feature.study_studio",
        { userId: userA, roles: [] },
      ),
    ).toMatchObject({ enabled: true, reason: "ALLOW_LIST" });

    // ROLE_MISMATCH.
    expect(
      evaluateFlagRule(
        makeRule({ allowed_roles: ["lecturer"], rollout_percentage: 100 }),
        "feature.study_studio",
        { userId: userB, roles: [] },
      ),
    ).toMatchObject({ enabled: false, reason: "ROLE_MISMATCH" });

    // DEFAULT_ON and ROLLOUT_0.
    expect(
      evaluateFlagRule(makeRule({ rollout_percentage: 100 }), "feature.study_studio", { userId: userA }),
    ).toMatchObject({ enabled: true, reason: "DEFAULT_ON" });
    expect(
      evaluateFlagRule(makeRule({ rollout_percentage: 0 }), "feature.study_studio", { userId: userA }),
    ).toMatchObject({ enabled: false, reason: "ROLLOUT_0" });

    // ROLLOUT_INCLUDED vs ROLLOUT_EXCLUDED.
    expect(
      evaluateFlagRule(
        makeRule({ rollout_percentage: Math.min(99, bucketA + 1) }),
        "feature.study_studio",
        { userId: userA },
      ),
    ).toMatchObject({ enabled: true, reason: "ROLLOUT_INCLUDED" });

    if (bucketA > 0) {
      expect(
        evaluateFlagRule(
          makeRule({ rollout_percentage: bucketA }),
          "feature.study_studio",
          { userId: userA },
        ),
      ).toMatchObject({ enabled: false, reason: "ROLLOUT_EXCLUDED" });
    }

    const all = evaluateAllFlags([makeRule({ version: 4, enabled: false })], { userId: userA });
    expect(all.flags["feature.study_studio"]).toBe(false);
    expect(all.reasons["feature.study_studio"]).toBe("DISABLED");
    expect(all.flags["ops.r2_uploads"]).toBe(true);
    expect(all.reasons["ops.r2_uploads"]).toBe("FALLBACK_DEFAULT");
    expect(all.version).toBe(4);
  });
});

describe("FeatureFlagRegistry caching & resilience", () => {
  it("caches within TTL, deduplicates concurrent refreshes, supports stale-while-revalidate, and invalidates", async () => {
    let clock = 1_000;
    let enabled = true;
    const loader = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return [makeRule({ enabled, version: enabled ? 1 : 2 })];
    });
    const onEvaluated = vi.fn();

    const registry = createFeatureFlagRegistry({
      ttlMs: 15_000,
      staleMaxAgeMs: 60_000,
      loader,
      now: () => clock,
      getEnv: () => ({}),
      onEvaluated,
    });

    // 10 concurrent calls on cold cache trigger only 1 loader call (singleflight).
    const initial = await Promise.all(
      Array.from({ length: 10 }, () => registry.isEnabled("feature.study_studio")),
    );
    expect(initial.every((v) => v === true)).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(onEvaluated).toHaveBeenCalledTimes(10);

    // Within TTL: served directly from L1 cache.
    clock += 10_000;
    enabled = false;
    expect(await registry.isEnabled("feature.study_studio")).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);

    // Beyond TTL but within staleMaxAgeMs: serves stale value immediately and refreshes in background.
    clock += 10_000;
    expect(await registry.isEnabled("feature.study_studio")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(await registry.isEnabled("feature.study_studio")).toBe(false);
    expect(registry.getSnapshotVersion()).toBe(2);

    // Explicit invalidation forces next read to hit loader.
    registry.invalidateCache();
    enabled = true;
    expect(await registry.isEnabled("feature.study_studio")).toBe(true);
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it("fails open to default values when loader rejects on cold cache", async () => {
    const loader = vi.fn(async () => {
      throw new Error("DB unreachable");
    });
    const registry = createFeatureFlagRegistry({
      loader,
      getEnv: () => ({}),
    });

    const detail = await registry.getBooleanDetails("ops.direct_deploy_chat");
    expect(detail).toEqual({
      key: "ops.direct_deploy_chat",
      enabled: true,
      reason: "FALLBACK_DEFAULT",
      version: 0,
    });
  });
});
