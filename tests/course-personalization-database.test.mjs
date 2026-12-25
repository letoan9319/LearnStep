import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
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

async function createAccount(username) {
  const id = randomUUID();
  await db.query("insert into auth.users(id) values ($1)", [id]);
  await rpc(id, "app_set_username", [username]);
  return id;
}

function makeCourseQuestions() {
  return Array.from({ length: 20 }, (_, i) => ({
    question: `Câu hỏi Giải tích số ${i + 1}: tính đạo hàm bậc ${i + 1}`,
    options: ["Phương án A", "Phương án B", "Phương án C", "Phương án D"],
    correct: i % 4,
    explanation: `Giải thích chi tiết cho câu ${i + 1}.`,
    difficulty: i < 12 ? "easy" : i < 18 ? "medium" : "hard",
  }));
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

test("learning consent enforces opt-in, isolates RLS, strips unconsented confidence, and erases stored data", async () => {
  const alice = await createAccount("pers_alice");
  const bob = await createAccount("pers_bob");

  // Initially undecided and disabled.
  const initial = await rpc(alice, "app_get_learning_consent");
  assert.equal(initial.decided, false);
  assert.equal(initial.personalization_enabled, false);

  // Without consent, submitting course quiz strips confidences while still grading normally.
  const q1 = makeCourseQuestions();
  const s1 = await serviceRpc("app_create_course_quiz_session", [
    alice,
    "calculus.c1.l1",
    JSON.stringify(q1),
  ]);
  assert.equal(s1.time_limit_seconds, 1500);
  assert.ok(s1.expires_at);
  assert.ok(s1.server_now);

  // Active quiz exposes server timer fields.
  const active = await rpc(alice, "app_get_active_course_quiz", ["calculus.c1.l1"]);
  assert.equal(active.session_id, s1.session_id);
  assert.equal(active.time_limit_seconds, 1500);
  assert.ok(active.expires_at);

  // Submit with null entries (timeout auto-submit) + confidences while NOT consented.
  const answers1 = q1.map((q, idx) => (idx < 14 ? q.correct : null));
  const confs1 = q1.map((_, idx) => (idx % 2 === 0 ? "high" : "low"));
  const graded1 = await rpc(alice, "app_submit_course_quiz_session", [
    s1.session_id,
    answers1,
    confs1,
    true,
  ]);
  assert.equal(graded1.correct_count, 14);
  assert.equal(graded1.score, 70);
  assert.equal(graded1.passed, true);
  assert.equal(graded1.timed_out, true);
  assert.equal(graded1.time_limit_seconds, 1500);
  assert.equal(graded1.results.every((r) => r.confidence === null), true);

  // Now Alice accepts learning data consent.
  const accepted = await rpc(alice, "app_set_learning_consent", [true, "2026-12-v1"]);
  assert.equal(accepted.decided, true);
  assert.equal(accepted.personalization_enabled, true);
  assert.ok(accepted.accepted_at);
  assert.equal(accepted.revoked_at, null);

  // RLS prevents Bob from seeing Alice's consent record.
  await asUser(bob, async () => {
    const rows = await db.query("select user_id from public.user_learning_consents");
    assert.equal(rows.rows.length, 0);
  });

  // With consent enabled, 2-level confidences persist and populate 2x2 calibration + fragile items + retake focus.
  const q2 = makeCourseQuestions();
  const s2 = await serviceRpc("app_create_course_quiz_session", [
    alice,
    "calculus.c1.l2",
    JSON.stringify(q2),
  ]);
  // 0..9: high + right (mastered = 10)
  // 10..12: low + right (fragile = 3)
  // 13..16: high + wrong (misconception = 4)
  // 17..19: low + wrong (gap = 3)
  const answers2 = q2.map((q, idx) => (idx <= 12 ? q.correct : (q.correct + 1) % 4));
  const confs2 = q2.map((_, idx) =>
    idx <= 9 ? "high" : idx <= 12 ? "low" : idx <= 16 ? "high" : "low",
  );
  const graded2 = await rpc(alice, "app_submit_course_quiz_session", [
    s2.session_id,
    answers2,
    confs2,
    false,
  ]);
  assert.equal(graded2.correct_count, 13);
  assert.equal(graded2.passed, false);
  assert.equal(graded2.results[10].confidence, "low");
  assert.equal(graded2.results[13].confidence, "high");

  const insights = await rpc(alice, "app_learning_insights");
  assert.equal(insights.consent.personalization_enabled, true);
  assert.equal(insights.calibration.high_conf_right, 10);
  assert.equal(insights.calibration.low_conf_right, 3);
  assert.equal(insights.calibration.high_conf_wrong, 4);
  assert.equal(insights.calibration.low_conf_wrong, 3);
  assert.equal(insights.fragile_items.length, 3);
  assert.equal(insights.timing_stats.completed_exams, 2);
  assert.equal(insights.timing_stats.timed_out_exams, 1);

  // Preparing a retake returns opt-in personalization focus with misconception count and weak stems.
  const prep = await rpc(alice, "app_prepare_course_quiz", ["calculus.c1.l2"]);
  assert.ok(prep.personalization_focus);
  assert.equal(prep.personalization_focus.high_conf_wrong_count, 4);
  assert.ok(prep.personalization_focus.weak_stems.length > 0);

  // One-click save remediation FSRS cards auto-creates a consolidation self-study plan.
  const cardSaved = await rpc(alice, "app_save_course_remediation_cards", [
    "calculus",
    "Củng cố Giải tích C1",
    JSON.stringify([
      {
        id: randomUUID(),
        front: "Đạo hàm của x^3 là gì?",
        back: "3x^2",
        misconception: true,
      },
    ]),
  ]);
  assert.equal(cardSaved.added, 1);
  assert.ok(cardSaved.plan_id);

  // Clear stored confidence signals and revoke consent.
  const cleared = await rpc(alice, "app_clear_learning_confidence_data");
  assert.equal(cleared.cleared_course_sessions, 1);
  assert.equal(cleared.cleared_cards, 1);

  const revoked = await rpc(alice, "app_set_learning_consent", [false, "2026-12-v1"]);
  assert.equal(revoked.personalization_enabled, false);
  assert.ok(revoked.revoked_at);

  const insightsAfter = await rpc(alice, "app_learning_insights");
  assert.equal(insightsAfter.calibration.total_rated, 0);
  assert.equal(insightsAfter.fragile_items.length, 0);
});
