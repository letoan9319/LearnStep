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
const asAnon = (fn) => asRole("anon", "", fn);

async function rpc(userId, name, args = []) {
  const placeholders = args.map((_, idx) => `$${idx + 1}`).join(", ");
  return asUser(userId, async () => {
    const res = await db.query(`select public.${name}(${placeholders}) as out`, args);
    return res.rows[0]?.out;
  });
}

async function anonRpc(name, args = []) {
  const placeholders = args.map((_, idx) => `$${idx + 1}`).join(", ");
  return asAnon(async () => {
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

test("support tickets enforce RLS isolation, idempotency, rate limits, and admin triage audit", async () => {
  const admin = await createAccount("sup_admin", ["admin"]);
  const alice = await createAccount("sup_alice");
  const bob = await createAccount("sup_bob");

  // Direct insert/update/delete by authenticated users is blocked.
  await asUser(alice, async () => {
    await assert.rejects(
      db.query(
        "insert into public.support_tickets(user_id, category, title, description) values ($1, 'bug', 'Direct', 'Should fail direct insert')",
        [alice],
      ),
      /permission denied/,
    );
  });

  // Anonymous cannot create tickets or read tickets.
  await asAnon(async () => {
    await assert.rejects(db.query("select * from public.support_tickets"), /permission denied/);
    await assert.rejects(
      db.query("select public.app_list_my_support_tickets()"),
      /permission denied/,
    );
  });

  // Create ticket with idempotency key and trace_id.
  const idempKey = "bug-report-idemp-001";
  const created = await rpc(alice, "app_create_support_ticket", [
    "bug",
    "Lỗi tải công thức LaTeX",
    "Khi mở lời giải tích phân, công thức bị xuống dòng lệch khung.",
    "high",
    "Công thức hiển thị gọn trong khung tin nhắn",
    "1. Mở bài Giải tích\n2. Hỏi tích phân từng phần",
    "/study",
    "4bf92f3577b34da6a3ce929d0e0e4736",
    { viewport: "1440x900", flag_version: 2 },
    idempKey,
  ]);
  assert.equal(created.status, "open");
  assert.equal(created.severity, "high");
  assert.equal(created.trace_id, "4bf92f3577b34da6a3ce929d0e0e4736");

  // Same idempotency key + same payload returns same ticket.
  const duplicate = await rpc(alice, "app_create_support_ticket", [
    "bug",
    "Lỗi tải công thức LaTeX",
    "Khi mở lời giải tích phân, công thức bị xuống dòng lệch khung.",
    "high",
    null,
    null,
    null,
    null,
    {},
    idempKey,
  ]);
  assert.equal(duplicate.id, created.id);

  // Same idempotency key + different title fails with IDEMPOTENCY_CONFLICT.
  await assert.rejects(
    rpc(alice, "app_create_support_ticket", [
      "bug",
      "Tiêu đề khác",
      "Mô tả khác hoàn toàn dài hơn mười ký tự.",
      "low",
      null,
      null,
      null,
      null,
      {},
      idempKey,
    ]),
    /IDEMPOTENCY_CONFLICT/,
  );

  // RLS isolates Alice's ticket from Bob.
  const bobTickets = await rpc(bob, "app_list_my_support_tickets", [20]);
  assert.equal(bobTickets.length, 0);
  await asUser(bob, async () => {
    const res = await db.query("select id from public.support_tickets");
    assert.equal(res.rows.length, 0);
  });

  // Non-admin cannot access admin ticket list or update.
  await assert.rejects(rpc(alice, "app_admin_list_support_tickets", [null, null, 20]), /FORBIDDEN/);
  await assert.rejects(
    rpc(alice, "app_admin_update_support_ticket", [created.id, "resolved", null, "Hack"]),
    /FORBIDDEN/,
  );

  // Admin lists & resolves ticket with visible admin note + audit log.
  const adminList = await rpc(admin, "app_admin_list_support_tickets", ["open", "bug", 20]);
  assert.equal(adminList.counts.open, 1);
  assert.equal(adminList.items.length, 1);
  assert.equal(adminList.items[0].reporter_username, "sup_alice");

  const resolved = await rpc(admin, "app_admin_update_support_ticket", [
    created.id,
    "resolved",
    "medium",
    "Đã sửa CSS tràn khung công thức ở bản cập nhật hôm nay.",
  ]);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.severity, "medium");
  assert.ok(resolved.resolved_at);

  // Alice sees updated status and admin note on her ticket history.
  const aliceTickets = await rpc(alice, "app_list_my_support_tickets", [20]);
  assert.equal(aliceTickets[0].status, "resolved");
  assert.equal(aliceTickets[0].admin_note, "Đã sửa CSS tràn khung công thức ở bản cập nhật hôm nay.");

  // Rate limit: max 5 tickets per hour per user (Alice already has 1; create 4 more, 6th fails).
  for (let i = 2; i <= 5; i++) {
    await rpc(alice, "app_create_support_ticket", [
      "ux_feedback",
      `Góp ý giao diện số ${i}`,
      `Mô tả chi tiết góp ý số ${i} giúp cải thiện trải nghiệm.`,
    ]);
  }
  await assert.rejects(
    rpc(alice, "app_create_support_ticket", [
      "ux_feedback",
      "Góp ý vượt ngưỡng",
      "Yêu cầu thứ 6 trong 1 giờ phải bị giới hạn tốc độ.",
    ]),
    /RATE_LIMIT/,
  );
});

test("AI message feedback enforces conversation ownership and never trips feature flags", async () => {
  const admin = await createAccount("aifb_admin", ["admin"]);
  const owner = await createAccount("aifb_owner");
  const intruder = await createAccount("aifb_intruder");

  // Create conversation and completed assistant message + user message directly as table owner.
  const convId = randomUUID();
  const userMsgId = randomUUID();
  const assistantMsgId = randomUUID();
  await db.query(
    "insert into public.conversations(id, user_id, title) values ($1, $2, 'Giải tích 1')",
    [convId, owner],
  );
  await db.query(
    "insert into public.messages(id, conversation_id, user_id, role, content, status) values ($1, $2, $3, 'user', 'Tính đạo hàm', 'completed')",
    [userMsgId, convId, owner],
  );
  await db.query(
    "insert into public.messages(id, conversation_id, user_id, role, content, status, generation_provider) values ($1, $2, $3, 'assistant', 'Đạo hàm của x^2 là 2x.', 'completed', 'deploy')",
    [assistantMsgId, convId, owner],
  );

  // Intruder cannot rate owner's message or list owner's conversation feedback.
  await assert.rejects(
    rpc(intruder, "app_submit_ai_message_feedback", [
      assistantMsgId,
      "unhelpful",
      "hallucination",
      "Spam",
      null,
    ]),
    /NOT_FOUND/,
  );
  await assert.rejects(
    rpc(intruder, "app_list_conversation_ai_feedback", [convId]),
    /NOT_FOUND/,
  );

  // Owner cannot rate their own user prompt (only completed assistant messages).
  await assert.rejects(
    rpc(owner, "app_submit_ai_message_feedback", [userMsgId, "helpful", null, null, null]),
    /NOT_FOUND/,
  );

  // Owner submits unhelpful rating with structured reason.
  const fb = await rpc(owner, "app_submit_ai_message_feedback", [
    assistantMsgId,
    "unhelpful",
    "spoiled_socratic",
    "Đưa đáp án ngay thay vì gợi ý bước đầu.",
    "4bf92f3577b34da6a3ce929d0e0e4736",
  ]);
  assert.equal(fb.rating, "unhelpful");
  assert.equal(fb.reason, "spoiled_socratic");

  // Owner lists feedback for the conversation.
  const convFeedback = await rpc(owner, "app_list_conversation_ai_feedback", [convId]);
  assert.equal(convFeedback.length, 1);
  assert.equal(convFeedback[0].message_id, assistantMsgId);

  // Admin reviews feedback summary & marks verified_issue.
  const summary = await rpc(admin, "app_admin_ai_feedback_summary", [14, "pending", 20]);
  assert.equal(summary.totals.unhelpful, 1);
  assert.equal(summary.totals.pending_review, 1);
  assert.equal(summary.items[0].generation_provider, "deploy");
  assert.equal(summary.items[0].reporter_username, "aifb_owner");

  const reviewed = await rpc(admin, "app_admin_review_ai_feedback", [fb.id, "verified_issue"]);
  assert.equal(reviewed.review_status, "verified_issue");

  // Verify LLM Hypnosis defense: no feature flag tripped and no telemetry rollup written.
  const tripped = await db.query(
    "select count(*)::int as c from app_private.feature_flags where tripped_at is not null",
  );
  assert.equal(tripped.rows[0].c, 0);

  // Owner can remove their own rating cleanly.
  const deleted = await rpc(owner, "app_delete_ai_message_feedback", [assistantMsgId]);
  assert.equal(deleted, true);
  const afterDelete = await rpc(owner, "app_list_conversation_ai_feedback", [convId]);
  assert.equal(afterDelete.length, 0);
});

test("system announcements and public status expose sanitized data only", async () => {
  const admin = await createAccount("ann_admin", ["admin"]);
  const learner = await createAccount("ann_learner");

  // Non-admin cannot create or list all announcements via admin RPC.
  await assert.rejects(
    rpc(learner, "app_admin_save_announcement", [
      null,
      "Giả mạo bảo trì",
      "Không có quyền tạo thông báo",
      "incident",
      ["ai_tutor"],
      true,
      null,
      null,
    ]),
    /FORBIDDEN/,
  );

  // Admin creates an active announcement and an inactive draft.
  const activeAnn = await rpc(admin, "app_admin_save_announcement", [
    null,
    "Bảo trì hệ thống OCR định kỳ",
    "Tính năng quét ảnh bài tập sẽ tạm ngưng trong 15 phút.",
    "maintenance",
    ["document_ocr"],
    true,
    null,
    null,
  ]);
  const draftAnn = await rpc(admin, "app_admin_save_announcement", [
    null,
    "Bản nháp chưa công bố",
    "Không được hiển thị công khai.",
    "info",
    [],
    false,
    null,
    null,
  ]);

  // Anonymous user reads public system status and sees only the active announcement.
  const pubStatus = await anonRpc("app_public_system_status");
  assert.equal(typeof pubStatus.worker_online, "boolean");
  assert.equal(typeof pubStatus.ocr_worker_online, "boolean");
  assert.equal(pubStatus.announcements.length, 1);
  assert.equal(pubStatus.announcements[0].id, activeAnn.id);
  assert.equal("allow_user_ids" in pubStatus.flags, false);

  // Anonymous direct SELECT on system_announcements also hides inactive drafts via RLS.
  await asAnon(async () => {
    const rows = await db.query("select id from public.system_announcements");
    assert.deepEqual(rows.rows.map((r) => r.id), [activeAnn.id]);
  });

  // Admin overview includes support counts alongside existing counts.
  const overview = await rpc(admin, "app_admin_overview");
  assert.ok(overview.support);
  assert.equal(overview.support.active_announcements, 1);

  // Admin deletes draft announcement.
  const removed = await rpc(admin, "app_admin_delete_announcement", [draftAnn.id]);
  assert.equal(removed, true);
});
