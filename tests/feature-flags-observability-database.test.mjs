import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

let db;

async function asRole(role, userId, fn) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

const asUser = (userId, fn) => asRole("authenticated", userId, fn);
const asAnon = (fn) => asRole("anon", "", fn);
const asServiceRole = (fn) => asRole("service_role", "", fn);

async function rpc(userId, name, args = []) {
  const placeholders = args.map((_, idx) => `$${idx + 1}`).join(", ");
  return asUser(userId, async () => {
    const res = await db.query(`select public.${name}(${placeholders}) as out`, args);
    return res.rows[0]?.out;
  });
}

async function serviceRpc(name, args = []) {
  const placeholders = args.map((_, idx) => `$${idx + 1}`).join(", ");
  return asServiceRole(async () => {
    const res = await db.query(`select public.${name}(${placeholders}) as out`, args);
    return res.rows[0]?.out;
  });
}

async function createAccount(username, roles = []) {
  const id = randomUUID();
  await db.query("insert into auth.users(id) values ($1)", [id]);
  await rpc(id, "app_set_username", [username]);
  for (const role of roles) {
    await db.query("insert into public.user_roles(user_id, role) values ($1, $2)", [id, role]);
  }
  return id;
}

function nodeRolloutBucket(flagKey, userId) {
  const digest = createHash("sha256").update(`${flagKey}:${userId}`, "utf8").digest();
  return digest.readUInt32BE(0) % 100;
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select on storage.objects to authenticated;
    create schema pgmq;
    create function pgmq.create(text) returns void language sql as $$ select $$;
    create function pgmq.send(text, jsonb) returns bigint language sql as $$ select 1::bigint $$;
  `);

  const migrationsDir = new URL("../supabase/migrations/", import.meta.url);
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    const sql = await readFile(new URL(name, migrationsDir), "utf8");
    await db.exec(
      sql
        .replace("create extension if not exists pgmq;", "")
        .split("create extension if not exists pg_cron;")[0],
    );
  }
});

after(async () => {
  await db?.close();
});

test("seeds 17 feature flags and denies direct access and unauthorized RPCs", async () => {
  const admin = await createAccount("ff_admin", ["admin"]);
  const lecturer = await createAccount("ff_lecturer", ["lecturer"]);
  const learner = await createAccount("ff_learner");

  const rules = await serviceRpc("app_list_feature_flag_rules");
  assert.equal(rules.length, 17);
  const expectedKeys = [
    "feature.ai_message_feedback",
    "feature.course_diagnostic",
    "feature.course_sections",
    "feature.direct_messages",
    "feature.document_annotations",
    "feature.learning_insights",
    "feature.learning_personalization",
    "feature.study_groups",
    "feature.study_studio",
    "feature.support_center",
    "feature.system_announcements",
    "ops.chat_web_search",
    "ops.course_ai_exam",
    "ops.direct_deploy_chat",
    "ops.question_image_ocr",
    "ops.r2_uploads",
    "ops.studio_video",
  ];
  assert.deepEqual(rules.map((r) => r.key), expectedKeys);

  // Direct table access on app_private tables is denied for authenticated and anon.
  for (const table of [
    "app_private.feature_flags",
    "app_private.telemetry_rollups",
    "app_private.telemetry_events",
  ]) {
    await asUser(admin, async () => {
      await assert.rejects(db.query(`select * from ${table}`), /permission denied/);
    });
    await asAnon(async () => {
      await assert.rejects(db.query(`select * from ${table}`), /permission denied/);
    });
  }

  // service_role-only RPCs reject authenticated callers.
  await asUser(admin, async () => {
    await assert.rejects(db.query("select public.app_list_feature_flag_rules()"), /permission denied/);
    await assert.rejects(
      db.query("select public.app_ingest_telemetry_batch('[]'::jsonb, '[]'::jsonb, false)"),
      /permission denied/,
    );
    await assert.rejects(
      db.query("select public.app_attach_job_trace($1, $2)", [
        randomUUID(),
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      ]),
      /permission denied/,
    );
  });

  // Admin RPCs reject learner and lecturer.
  for (const nonAdmin of [learner, lecturer]) {
    await assert.rejects(rpc(nonAdmin, "app_admin_list_feature_flags"), /FORBIDDEN/);
    await assert.rejects(
      rpc(nonAdmin, "app_admin_update_feature_flag", ["feature.study_studio", false]),
      /FORBIDDEN/,
    );
    await assert.rejects(rpc(nonAdmin, "app_admin_observability_overview", [24]), /FORBIDDEN/);
    await assert.rejects(rpc(nonAdmin, "app_admin_trace_lookup", ["4bf92f3577b34da6a3ce929d0e0e4736"]), /FORBIDDEN/);
  }
});

test("enforces evaluation precedence, never leaks targeting lists, and matches Node SHA-256 rollout buckets", async () => {
  const admin = await createAccount("ff_prec_admin", ["admin"]);
  const allowedUser = await createAccount("ff_allowed");
  const deniedUser = await createAccount("ff_denied");
  const lecturer = await createAccount("ff_prec_lecturer", ["lecturer"]);
  const regularUser = await createAccount("ff_regular");

  // SHA-256 parity between PostgreSQL and Node.js across 20 random UUIDs.
  for (let i = 0; i < 20; i++) {
    const uid = randomUUID();
    const flagKey = i % 2 === 0 ? "feature.study_studio" : "ops.direct_deploy_chat";
    const res = await db.query(
      "select app_private.flag_rollout_bucket($1, $2::uuid) as bucket",
      [flagKey, uid],
    );
    assert.equal(res.rows[0].bucket, nodeRolloutBucket(flagKey, uid));
  }

  // Verify user RPC does not leak targeting lists.
  const myFlags = await rpc(regularUser, "app_get_my_feature_flags");
  assert.equal("allow_user_ids" in myFlags, false);
  assert.equal("deny_user_ids" in myFlags, false);
  assert.equal(myFlags.flags["feature.study_studio"], true);
  assert.equal(myFlags.reasons["feature.study_studio"], "DEFAULT_ON");

  // Configure role gate + allow list + deny list + rollout 0%.
  const updated = await asUser(admin, async () => {
    const res = await db.query(
      `select public.app_admin_update_feature_flag(
        p_key => 'feature.study_studio',
        p_enabled => true,
        p_rollout_percentage => 0,
        p_allowed_roles => array['lecturer']::text[],
        p_allow_user_ids => array[$1::uuid, $2::uuid],
        p_deny_user_ids => array[$2::uuid]
      ) as out`,
      [allowedUser, deniedUser],
    );
    return res.rows[0].out;
  });
  assert.equal(updated.version, 2);

  // DENY_LIST beats ALLOW_LIST.
  const deniedEval = await rpc(deniedUser, "app_get_my_feature_flags");
  assert.equal(deniedEval.flags["feature.study_studio"], false);
  assert.equal(deniedEval.reasons["feature.study_studio"], "DENY_LIST");

  // ALLOW_LIST beats ROLE_MISMATCH and rollout 0%.
  const allowedEval = await rpc(allowedUser, "app_get_my_feature_flags");
  assert.equal(allowedEval.flags["feature.study_studio"], true);
  assert.equal(allowedEval.reasons["feature.study_studio"], "ALLOW_LIST");

  // ROLE_MISMATCH beats rollout 0%.
  const regularEval = await rpc(regularUser, "app_get_my_feature_flags");
  assert.equal(regularEval.flags["feature.study_studio"], false);
  assert.equal(regularEval.reasons["feature.study_studio"], "ROLE_MISMATCH");

  // Matching role falls through to rollout 0%.
  const lecturerEval = await rpc(lecturer, "app_get_my_feature_flags");
  assert.equal(lecturerEval.flags["feature.study_studio"], false);
  assert.equal(lecturerEval.reasons["feature.study_studio"], "ROLLOUT_0");

  // DISABLED beats ALLOW_LIST.
  await asUser(admin, async () => {
    await db.query(
      "select public.app_admin_update_feature_flag(p_key => 'feature.study_studio', p_enabled => false)",
    );
  });
  const disabledEval = await rpc(allowedUser, "app_get_my_feature_flags");
  assert.equal(disabledEval.flags["feature.study_studio"], false);
  assert.equal(disabledEval.reasons["feature.study_studio"], "DISABLED");

  // Restore flag and check app_admin_overview + audit log.
  await asUser(admin, async () => {
    await db.query(
      `select public.app_admin_update_feature_flag(
        p_key => 'feature.study_studio',
        p_enabled => true,
        p_rollout_percentage => 100,
        p_allowed_roles => array[]::text[],
        p_allow_user_ids => array[]::uuid[],
        p_deny_user_ids => array[]::uuid[]
      )`,
    );
  });

  const overview = await rpc(admin, "app_admin_overview");
  assert.equal(overview.feature_flags.total, 17);
  assert.equal(overview.feature_flags.enabled, 17);
  assert.equal(overview.feature_flags.tripped, 0);
  assert.ok(overview.recent_audit.some((entry) => entry.action === "update_feature_flag"));
});

test("auto kill-switch ignores 4xx errors, respects min_samples, trips on server errors, and resets cleanly", async () => {
  const admin = await createAccount("ff_kill_admin", ["admin"]);
  const learner = await createAccount("ff_kill_learner");
  const nowIso = new Date().toISOString();

  // 1. 100% client 4xx errors must NOT trip the flag.
  const r1 = await serviceRpc("app_ingest_telemetry_batch", [
    JSON.stringify([
      {
        bucket_start: nowIso,
        source: "web_api",
        metric_key: "POST /api/conversations/:id/messages",
        flag_key: "ops.direct_deploy_chat",
        total_count: 20,
        error_count: 0,
        client_error_count: 20,
        duration_sum_ms: 400,
        duration_max_ms: 50,
        duration_p95_ms: 40,
      },
    ]),
    "[]",
    false,
  ]);
  assert.deepEqual(r1.tripped_flags, []);

  // 2. Below min_samples (4 < 5) must NOT trip the flag even with 100% server errors.
  const r2 = await serviceRpc("app_ingest_telemetry_batch", [
    JSON.stringify([
      {
        bucket_start: nowIso,
        source: "ai_provider",
        metric_key: "deploy",
        flag_key: "ops.chat_web_search",
        total_count: 4,
        error_count: 4,
        client_error_count: 0,
        duration_sum_ms: 8000,
        duration_max_ms: 2500,
        duration_p95_ms: 2400,
      },
    ]),
    "[]",
    false,
  ]);
  assert.deepEqual(r2.tripped_flags, []);

  // 3. Meeting min_samples (6 >= 5) and threshold (4/6 >= 0.50) DOES trip ops.direct_deploy_chat.
  const r3 = await serviceRpc("app_ingest_telemetry_batch", [
    JSON.stringify([
      {
        bucket_start: nowIso,
        source: "ai_provider",
        metric_key: "deploy",
        flag_key: "ops.direct_deploy_chat",
        total_count: 6,
        error_count: 4,
        client_error_count: 0,
        duration_sum_ms: 15000,
        duration_max_ms: 5000,
        duration_p95_ms: 4500,
      },
    ]),
    "[]",
    false,
  ]);
  assert.deepEqual(r3.tripped_flags, ["ops.direct_deploy_chat"]);

  // Verify user sees AUTO_KILL_SWITCH and enabled=false.
  const trippedFlags = await rpc(learner, "app_get_my_feature_flags");
  assert.equal(trippedFlags.flags["ops.direct_deploy_chat"], false);
  assert.equal(trippedFlags.reasons["ops.direct_deploy_chat"], "AUTO_KILL_SWITCH");

  // Verify audit log recorded trip_feature_flag and telemetry_events recorded critical event.
  const overviewTripped = await rpc(admin, "app_admin_overview");
  assert.equal(overviewTripped.feature_flags.tripped, 1);
  assert.ok(overviewTripped.recent_audit.some((entry) => entry.action === "trip_feature_flag"));

  const obs = await rpc(admin, "app_admin_observability_overview", [24]);
  assert.equal(obs.flag_summary.tripped, 1);
  assert.ok(
    obs.recent_events.some(
      (ev) => ev.event_name === "feature_flag.auto_kill_tripped" && ev.severity === "critical",
    ),
  );

  // Admin resets the tripped flag.
  const reset = await asUser(admin, async () => {
    const res = await db.query(
      "select public.app_admin_update_feature_flag(p_key => 'ops.direct_deploy_chat', p_reset_trip => true) as out",
    );
    return res.rows[0].out;
  });
  assert.equal(reset.tripped_at, null);
  assert.equal(reset.tripped_reason, null);

  const restored = await rpc(learner, "app_get_my_feature_flags");
  assert.equal(restored.flags["ops.direct_deploy_chat"], true);
  assert.equal(restored.reasons["ops.direct_deploy_chat"], "DEFAULT_ON");

  const overviewRestored = await rpc(admin, "app_admin_overview");
  assert.equal(overviewRestored.feature_flags.tripped, 0);
  assert.ok(overviewRestored.recent_audit.some((entry) => entry.action === "reset_feature_flag"));
});

test("attaches valid W3C traceparent to jobs, serves trace lookup, and prunes expired telemetry", async () => {
  const admin = await createAccount("ff_trace_admin", ["admin"]);
  const learner = await createAccount("ff_trace_learner");
  const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
  const validTraceparent = `00-${traceId}-00f067aa0ba902b7-01`;

  // Create a real job row to test app_attach_job_trace.
  const jobInsert = await db.query(
    "insert into public.jobs(user_id, kind, request_key) values ($1, 'chat', $2) returning id",
    [learner, randomUUID()],
  );
  const jobId = jobInsert.rows[0].id;

  const attached = await serviceRpc("app_attach_job_trace", [jobId, validTraceparent]);
  assert.equal(attached, true);

  const jobRow = await db.query("select payload from public.jobs where id = $1", [jobId]);
  assert.equal(jobRow.rows[0].payload.traceparent, validTraceparent);

  // Reject malformed traceparent strings.
  await assert.rejects(
    serviceRpc("app_attach_job_trace", [jobId, "invalid-trace"]),
    /INVALID_INPUT/,
  );

  // Insert recent and expired telemetry rollups/events.
  const oldRollupIso = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
  const oldEventIso = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();

  await serviceRpc("app_ingest_telemetry_batch", [
    JSON.stringify([
      {
        bucket_start: oldRollupIso,
        source: "web_api",
        metric_key: "GET /api/old",
        flag_key: "",
        total_count: 1,
        error_count: 0,
        client_error_count: 0,
        duration_sum_ms: 10,
        duration_max_ms: 10,
        duration_p95_ms: 10,
      },
    ]),
    JSON.stringify([
      {
        trace_id: traceId,
        span_id: "00f067aa0ba902b7",
        source: "web_api",
        severity: "info",
        event_name: "api.request.start",
        route_or_job: "POST /api/conversations/:id/messages",
        status_code: 202,
        duration_ms: 42,
        user_id: learner,
        message: "queued chat job",
        created_at: nowIso,
      },
      {
        trace_id: traceId,
        span_id: "11f067aa0ba902b8",
        parent_span_id: "00f067aa0ba902b7",
        source: "worker",
        severity: "error",
        event_name: "job.failed",
        route_or_job: "chat",
        duration_ms: 1200,
        error_type: "TimeoutError",
        message: "upstream timeout",
        created_at: nowIso,
      },
      {
        trace_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        span_id: "22f067aa0ba902b9",
        source: "system",
        severity: "info",
        event_name: "old.event",
        message: "expired event",
        created_at: oldEventIso,
      },
    ]),
    true,
  ]);

  const events = await rpc(admin, "app_admin_trace_lookup", [traceId]);
  assert.equal(events.length, 2);
  assert.equal(events[0].source, "web_api");
  assert.equal(events[1].source, "worker");

  // Verify TTL pruning removed the 15-day rollup and 8-day event.
  const oldEventsCheck = await db.query(
    "select count(*)::int as cnt from app_private.telemetry_events where event_name = 'old.event'",
  );
  assert.equal(oldEventsCheck.rows[0].cnt, 0);

  const oldRollupCheck = await db.query(
    "select count(*)::int as cnt from app_private.telemetry_rollups where metric_key = 'GET /api/old'",
  );
  assert.equal(oldRollupCheck.rows[0].cnt, 0);
});
