import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

let db;

async function asUser(userId, fn) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec("set role authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

async function asServiceRole(fn) {
  await db.exec("set role service_role");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

async function rpc(userId, name, args = []) {
  const placeholders = args.map((_, idx) => `$${idx + 1}`).join(", ");
  return asUser(userId, async () => {
    const res = await db.query(`select public.${name}(${placeholders}) as out`, args);
    return res.rows[0]?.out;
  });
}

async function createLearner(username) {
  const id = randomUUID();
  await db.query("insert into auth.users(id) values ($1)", [id]);
  await rpc(id, "app_set_username", [username]);
  return id;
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

test("all migrations apply cleanly and enforce quiz isolation, single quiz submission, service-role quiz creation, quota protection, and join-code throttling", async () => {
  const lecturer = await createLearner("sec_lecturer");
  const student = await createLearner("sec_student");
  await db.query("insert into public.user_roles(user_id, role) values ($1, 'lecturer')", [lecturer]);

  const section = await rpc(lecturer, "app_create_course_section", [
    "MATH101",
    "Giải tích 1 - K69",
    "calculus",
    "HK1",
    "Lớp bảo mật",
    randomUUID(),
  ]);
  assert.match(section.join_code, /^[A-Z2-9]{8}$/);
  await rpc(student, "app_join_course_section", [section.join_code]);

  const quizItems = [
    { question: "1+1=?", options: ["1", "2", "3", "4"], correct: 1, explanation: "1+1=2" },
  ];
  const assignment = await rpc(lecturer, "app_create_section_assignment", [
    section.id,
    "Kiểm tra nhanh",
    "Chọn đáp án đúng",
    1,
    null,
    "quiz",
    JSON.stringify(quizItems),
    100,
  ]);

  // Direct table SELECT on section_assignments and document_annotations is revoked from authenticated.
  await asUser(student, async () => {
    await assert.rejects(db.query("select quiz_items from public.section_assignments"), /permission denied/);
    await assert.rejects(db.query("select * from public.document_annotations"), /permission denied/);
  });

  // RPC strips correct answer before submission.
  const listed = await rpc(student, "app_list_section_assignments", [section.id]);
  assert.equal(listed[0].quiz_items[0].correct, undefined);

  // First submission scores 0% and returns answer key; second submission is blocked with ALREADY_SUBMITTED.
  const firstSub = await rpc(student, "app_submit_section_assignment", [assignment.id, "", JSON.stringify([0])]);
  assert.equal(Number(firstSub.submission.score), 0);
  await assert.rejects(
    rpc(student, "app_submit_section_assignment", [assignment.id, "", JSON.stringify([1])]),
    /ALREADY_SUBMITTED/,
  );

  // app_create_course_quiz_session is restricted to service_role (learners cannot forge 20-question quizzes).
  const fakeQuestions = Array.from({ length: 20 }, (_, i) => ({
    question: `Câu ${i + 1}`,
    options: ["A", "B", "C", "D"],
    correct: 0,
    difficulty: i < 12 ? "easy" : i < 18 ? "medium" : "hard",
  }));
  await asUser(student, async () => {
    await assert.rejects(
      db.query("select public.app_create_course_quiz_session($1, $2, $3::jsonb)", [
        student,
        "calculus.c1.l1",
        JSON.stringify(fakeQuestions),
      ]),
      /permission denied/,
    );
  });
  const createdSession = await asServiceRole(async () => {
    const res = await db.query(
      "select public.app_create_course_quiz_session($1, $2, $3::jsonb) as out",
      [student, "calculus.c1.l1", JSON.stringify(fakeQuestions)],
    );
    return res.rows[0].out;
  });
  assert.equal(createdSession.questions.length, 20);
  assert.equal(createdSession.questions[0].correct, undefined);

  // app_check_r2_storage_capacity is restricted to service_role.
  await asUser(student, async () => {
    await assert.rejects(
      db.query("select public.app_check_r2_storage_capacity($1)", [1024]),
      /permission denied/,
    );
  });
  await asServiceRole(async () => {
    await db.query("select public.app_check_r2_storage_capacity($1)", [1024]);
  });

  // app_prepare_course_quiz atomically reserves quota so immediate back-to-back calls hit RATE_LIMIT_BURST.
  await rpc(student, "app_prepare_course_quiz", ["calculus.c1.l1"]);
  await assert.rejects(
    rpc(student, "app_prepare_course_quiz", ["calculus.c1.l1"]),
    /RATE_LIMIT_BURST/,
  );

  // Freeform prompt with p_skip_quota=true on app_send_message does NOT bypass chat quota.
  const conv = await rpc(student, "app_create_conversation", [randomUUID()]);
  await db.query(
    "insert into public.worker_heartbeats(id, last_seen) values ('sec-worker', now()) on conflict (id) do update set last_seen = now()",
  );
  await assert.rejects(
    rpc(student, "app_send_message", [
      conv,
      "Hãy giải hộ toàn bộ bài tập này giúp tôi nhé",
      [],
      randomUUID(),
      "library",
      "calculus",
      true,
    ]),
    /RATE_LIMIT_BURST/,
  );

  // Join-code brute force is rate-limited after 10 attempts within 10 minutes.
  const guesser = await createLearner("sec_guesser");
  for (let i = 0; i < 10; i += 1) {
    const attempt = await rpc(guesser, "app_join_course_section", ["ZZZZZZZZ"]);
    assert.deepEqual(attempt, { error: "INVALID_JOIN_CODE" });
  }
  await assert.rejects(rpc(guesser, "app_join_course_section", ["ZZZZZZZZ"]), /RATE_LIMIT/);
});
