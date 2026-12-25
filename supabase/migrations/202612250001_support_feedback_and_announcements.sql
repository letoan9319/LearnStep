-- Support tickets (Feedback & Bug Reports), AI answer quality feedback,
-- public system status & maintenance announcements, and feature flags.

-- 1. Extend admin audit log actions.
alter table app_private.admin_audit_log
  drop constraint if exists admin_audit_log_action_check,
  add constraint admin_audit_log_action_check
    check (action in (
      'grant_role',
      'revoke_role',
      'delete_group',
      'update_document',
      'delete_document',
      'update_feature_flag',
      'trip_feature_flag',
      'reset_feature_flag',
      'update_support_ticket',
      'create_announcement',
      'update_announcement',
      'delete_announcement'
    ));

-- 2. Seed support, AI feedback, and announcement feature flags.
insert into app_private.feature_flags (
  key, name, description, category, enabled, rollout_percentage, owner,
  auto_kill_enabled, auto_kill_threshold, auto_kill_min_samples, auto_kill_window_minutes
)
values
  (
    'feature.support_center',
    'Support Center & Tickets',
    'Bat/tat bieu mau gui bao loi, gop y va theo doi lich su phieu ho tro trong ung dung.',
    'release', true, 100, 'support',
    false, 0.500, 5, 5
  ),
  (
    'feature.ai_message_feedback',
    'AI Answer Quality Feedback',
    'Bat/tat thanh danh gia chat luong cau tra loi AI (Huu ich / Chua on) phuc vu kiem duyet.',
    'release', true, 100, 'ai-platform',
    false, 0.500, 5, 5
  ),
  (
    'feature.system_announcements',
    'System Announcements Banner',
    'Bat/tat banner thong bao su co va bao tri he thong tren giao dien nguoi dung.',
    'release', true, 100, 'infra',
    false, 0.500, 5, 5
  )
on conflict (key) do nothing;

-- 3. User support tickets (Bug reports, feature requests, UX/content feedback).
create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null
    check (category in ('bug', 'feature_request', 'ux_feedback', 'content_issue')),
  severity text not null default 'medium'
    check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null default 'open'
    check (status in ('open', 'triaged', 'in_progress', 'resolved', 'wont_fix')),
  title text not null check (length(btrim(title)) between 3 and 160),
  description text not null check (length(btrim(description)) between 10 and 4000),
  expected_behavior text null check (expected_behavior is null or length(expected_behavior) <= 1500),
  steps_to_reproduce text null check (steps_to_reproduce is null or length(steps_to_reproduce) <= 2000),
  page_path text null check (page_path is null or length(page_path) <= 200),
  trace_id text null
    check (trace_id is null or (length(trace_id) between 8 and 64 and trace_id ~ '^[A-Za-z0-9_-]+$')),
  diagnostics jsonb not null default '{}'::jsonb
    check (jsonb_typeof(diagnostics) = 'object' and pg_column_size(diagnostics) <= 4096),
  admin_note text null check (admin_note is null or length(admin_note) <= 2000),
  resolved_by uuid null references auth.users(id) on delete set null,
  resolved_at timestamptz null,
  idempotency_key text null
    check (idempotency_key is null or length(idempotency_key) between 8 and 80),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create index if not exists support_tickets_user_created_idx
  on public.support_tickets(user_id, created_at desc);
create index if not exists support_tickets_status_created_idx
  on public.support_tickets(status, created_at desc);
create index if not exists support_tickets_trace_idx
  on public.support_tickets(trace_id)
  where trace_id is not null;
create unique index if not exists support_tickets_user_idemp_idx
  on public.support_tickets(user_id, idempotency_key)
  where idempotency_key is not null;

alter table public.support_tickets enable row level security;
revoke all on public.support_tickets from public, anon, authenticated;
grant select on public.support_tickets to authenticated;

drop policy if exists support_tickets_select_own on public.support_tickets;
create policy support_tickets_select_own
  on public.support_tickets
  for select
  to authenticated
  using (user_id = auth.uid());

-- 4. AI message quality feedback (curated evaluation signals only; never auto-trained).
create table if not exists public.ai_message_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  rating text not null check (rating in ('helpful', 'unhelpful')),
  reason text null
    check (
      reason is null or reason in (
        'hallucination',
        'wrong_citation',
        'spoiled_socratic',
        'formatting_latex',
        'incomplete_or_slow',
        'other'
      )
    ),
  comment text null check (comment is null or length(comment) <= 1000),
  generation_provider text null check (generation_provider is null or length(generation_provider) <= 40),
  trace_id text null
    check (trace_id is null or (length(trace_id) between 8 and 64 and trace_id ~ '^[A-Za-z0-9_-]+$')),
  review_status text not null default 'pending'
    check (review_status in ('pending', 'verified_issue', 'dismissed', 'fixed')),
  reviewed_by uuid null references auth.users(id) on delete set null,
  reviewed_at timestamptz null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (user_id, message_id)
);

create index if not exists ai_message_feedback_conv_user_idx
  on public.ai_message_feedback(user_id, conversation_id);
create index if not exists ai_message_feedback_review_idx
  on public.ai_message_feedback(review_status, rating, created_at desc);

alter table public.ai_message_feedback enable row level security;
revoke all on public.ai_message_feedback from public, anon, authenticated;
grant select on public.ai_message_feedback to authenticated;

drop policy if exists ai_message_feedback_select_own on public.ai_message_feedback;
create policy ai_message_feedback_select_own
  on public.ai_message_feedback
  for select
  to authenticated
  using (user_id = auth.uid());

-- 5. System announcements (active notices visible publicly; managed by admins only).
create table if not exists public.system_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 3 and 140),
  body text not null check (length(btrim(body)) between 3 and 1000),
  severity text not null default 'info'
    check (severity in ('info', 'warning', 'incident', 'maintenance')),
  affected_services text[] not null default array[]::text[]
    check (affected_services <@ array['ai_tutor', 'document_ocr', 'storage', 'studio', 'web']::text[]),
  is_active boolean not null default true,
  starts_at timestamptz not null default clock_timestamp(),
  ends_at timestamptz null,
  created_by uuid null references auth.users(id) on delete set null,
  updated_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (ends_at is null or ends_at > starts_at)
);

create index if not exists system_announcements_active_idx
  on public.system_announcements(is_active, starts_at desc);

alter table public.system_announcements enable row level security;
revoke all on public.system_announcements from public, anon, authenticated;
grant select on public.system_announcements to anon, authenticated;

drop policy if exists system_announcements_select_active on public.system_announcements;
create policy system_announcements_select_active
  on public.system_announcements
  for select
  to anon, authenticated
  using (
    is_active = true
    and starts_at <= clock_timestamp()
    and (ends_at is null or ends_at > clock_timestamp())
  );

-- 6. User RPCs: Support tickets.
create or replace function public.app_create_support_ticket(
  p_category text,
  p_title text,
  p_description text,
  p_severity text default 'medium',
  p_expected_behavior text default null,
  p_steps_to_reproduce text default null,
  p_page_path text default null,
  p_trace_id text default null,
  p_diagnostics jsonb default '{}'::jsonb,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_category text := lower(btrim(coalesce(p_category, '')));
  v_severity text := lower(btrim(coalesce(nullif(p_severity, ''), 'medium')));
  v_title text := btrim(coalesce(p_title, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_expected text := nullif(btrim(coalesce(p_expected_behavior, '')), '');
  v_steps text := nullif(btrim(coalesce(p_steps_to_reproduce, '')), '');
  v_path text := nullif(btrim(coalesce(p_page_path, '')), '');
  v_trace text := nullif(btrim(coalesce(p_trace_id, '')), '');
  v_diag jsonb := coalesce(p_diagnostics, '{}'::jsonb);
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_existing public.support_tickets;
  v_hour_count integer;
  v_day_count integer;
  v_row public.support_tickets;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  if v_category not in ('bug', 'feature_request', 'ux_feedback', 'content_issue') then
    raise exception 'INVALID_INPUT';
  end if;
  if v_severity not in ('low', 'medium', 'high', 'critical') then
    raise exception 'INVALID_INPUT';
  end if;
  if length(v_title) not between 3 and 160 then
    raise exception 'INVALID_INPUT';
  end if;
  if length(v_description) not between 10 and 4000 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_expected is not null and length(v_expected) > 1500 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_steps is not null and length(v_steps) > 2000 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_path is not null and length(v_path) > 200 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_trace is not null and (length(v_trace) not between 8 and 64 or v_trace !~ '^[A-Za-z0-9_-]+$') then
    raise exception 'INVALID_INPUT';
  end if;
  if jsonb_typeof(v_diag) <> 'object' or pg_column_size(v_diag) > 4096 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_key is not null and length(v_key) not between 8 and 80 then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtext('support_ticket:' || actor::text));

  if v_key is not null then
    select * into v_existing
    from public.support_tickets
    where user_id = actor and idempotency_key = v_key;

    if found then
      if v_existing.category <> v_category
         or v_existing.title <> v_title
         or v_existing.description <> v_description then
        raise exception 'IDEMPOTENCY_CONFLICT';
      end if;
      return jsonb_build_object(
        'id', v_existing.id,
        'category', v_existing.category,
        'severity', v_existing.severity,
        'status', v_existing.status,
        'title', v_existing.title,
        'description', v_existing.description,
        'expected_behavior', v_existing.expected_behavior,
        'steps_to_reproduce', v_existing.steps_to_reproduce,
        'page_path', v_existing.page_path,
        'trace_id', v_existing.trace_id,
        'admin_note', v_existing.admin_note,
        'resolved_at', v_existing.resolved_at,
        'created_at', v_existing.created_at,
        'updated_at', v_existing.updated_at
      );
    end if;
  end if;

  select
    count(*) filter (where created_at >= clock_timestamp() - interval '1 hour')::int,
    count(*) filter (where created_at >= clock_timestamp() - interval '24 hours')::int
  into v_hour_count, v_day_count
  from public.support_tickets
  where user_id = actor
    and created_at >= clock_timestamp() - interval '24 hours';

  if v_hour_count >= 5 or v_day_count >= 15 then
    raise exception 'RATE_LIMIT';
  end if;

  insert into public.support_tickets (
    user_id,
    category,
    severity,
    title,
    description,
    expected_behavior,
    steps_to_reproduce,
    page_path,
    trace_id,
    diagnostics,
    idempotency_key
  )
  values (
    actor,
    v_category,
    v_severity,
    v_title,
    v_description,
    v_expected,
    v_steps,
    v_path,
    v_trace,
    v_diag,
    v_key
  )
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'category', v_row.category,
    'severity', v_row.severity,
    'status', v_row.status,
    'title', v_row.title,
    'description', v_row.description,
    'expected_behavior', v_row.expected_behavior,
    'steps_to_reproduce', v_row.steps_to_reproduce,
    'page_path', v_row.page_path,
    'trace_id', v_row.trace_id,
    'admin_note', v_row.admin_note,
    'resolved_at', v_row.resolved_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.app_list_my_support_tickets(p_limit integer default 20)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.created_at desc, t.id desc)
    from (
      select
        st.id,
        st.category,
        st.severity,
        st.status,
        st.title,
        st.description,
        st.expected_behavior,
        st.steps_to_reproduce,
        st.page_path,
        st.trace_id,
        st.admin_note,
        st.resolved_at,
        st.created_at,
        st.updated_at
      from public.support_tickets st
      where st.user_id = actor
      order by st.created_at desc, st.id desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

-- 7. User RPCs: AI message quality feedback.
create or replace function public.app_submit_ai_message_feedback(
  p_message_id uuid,
  p_rating text,
  p_reason text default null,
  p_comment text default null,
  p_trace_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_rating text := lower(btrim(coalesce(p_rating, '')));
  v_reason text := nullif(lower(btrim(coalesce(p_reason, ''))), '');
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_trace text := nullif(btrim(coalesce(p_trace_id, '')), '');
  v_conv_id uuid;
  v_provider text;
  v_recent_count integer;
  v_row public.ai_message_feedback;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_message_id is null then raise exception 'INVALID_INPUT'; end if;
  if v_rating not in ('helpful', 'unhelpful') then
    raise exception 'INVALID_INPUT';
  end if;
  if v_rating = 'helpful' then
    v_reason := null;
  elsif v_reason is not null and v_reason not in (
    'hallucination',
    'wrong_citation',
    'spoiled_socratic',
    'formatting_latex',
    'incomplete_or_slow',
    'other'
  ) then
    raise exception 'INVALID_INPUT';
  end if;
  if v_comment is not null and length(v_comment) > 1000 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_trace is not null and (length(v_trace) not between 8 and 64 or v_trace !~ '^[A-Za-z0-9_-]+$') then
    raise exception 'INVALID_INPUT';
  end if;

  -- Strictly verify ownership and assistant message eligibility.
  select m.conversation_id, m.generation_provider
  into v_conv_id, v_provider
  from public.messages m
  join public.conversations c on c.id = m.conversation_id
  where m.id = p_message_id
    and m.user_id = actor
    and c.user_id = actor
    and m.role = 'assistant'
    and m.status = 'completed';

  if not found then
    raise exception 'NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_feedback:' || actor::text));

  select count(*)::int
  into v_recent_count
  from public.ai_message_feedback
  where user_id = actor
    and updated_at >= clock_timestamp() - interval '1 hour';

  if v_recent_count >= 60 then
    raise exception 'RATE_LIMIT';
  end if;

  insert into public.ai_message_feedback (
    user_id,
    conversation_id,
    message_id,
    rating,
    reason,
    comment,
    generation_provider,
    trace_id
  )
  values (
    actor,
    v_conv_id,
    p_message_id,
    v_rating,
    v_reason,
    v_comment,
    v_provider,
    v_trace
  )
  on conflict (user_id, message_id) do update
    set rating = excluded.rating,
        reason = excluded.reason,
        comment = excluded.comment,
        trace_id = coalesce(excluded.trace_id, public.ai_message_feedback.trace_id),
        review_status = case
          when public.ai_message_feedback.rating <> excluded.rating
            or coalesce(public.ai_message_feedback.reason, '') <> coalesce(excluded.reason, '')
          then 'pending'
          else public.ai_message_feedback.review_status
        end,
        updated_at = clock_timestamp()
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'conversation_id', v_row.conversation_id,
    'message_id', v_row.message_id,
    'rating', v_row.rating,
    'reason', v_row.reason,
    'comment', v_row.comment,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.app_delete_ai_message_feedback(p_message_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_deleted integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_message_id is null then raise exception 'INVALID_INPUT'; end if;

  delete from public.ai_message_feedback
  where user_id = actor and message_id = p_message_id;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

create or replace function public.app_list_conversation_ai_feedback(p_conversation_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_conversation_id is null then raise exception 'INVALID_INPUT'; end if;

  perform 1 from public.conversations
  where id = p_conversation_id and user_id = actor;
  if not found then raise exception 'NOT_FOUND'; end if;

  return coalesce((
    select jsonb_agg(row_to_json(fb) order by fb.updated_at desc)
    from (
      select
        f.message_id,
        f.rating,
        f.reason,
        f.comment,
        f.updated_at
      from public.ai_message_feedback f
      where f.user_id = actor
        and f.conversation_id = p_conversation_id
    ) fb
  ), '[]'::jsonb);
end;
$$;

revoke all on function
  public.app_create_support_ticket(text, text, text, text, text, text, text, text, jsonb, text),
  public.app_list_my_support_tickets(integer),
  public.app_submit_ai_message_feedback(uuid, text, text, text, text),
  public.app_delete_ai_message_feedback(uuid),
  public.app_list_conversation_ai_feedback(uuid)
  from public, anon, authenticated;

grant execute on function
  public.app_create_support_ticket(text, text, text, text, text, text, text, text, jsonb, text),
  public.app_list_my_support_tickets(integer),
  public.app_submit_ai_message_feedback(uuid, text, text, text, text),
  public.app_delete_ai_message_feedback(uuid),
  public.app_list_conversation_ai_feedback(uuid)
  to authenticated;

-- 8. Public sanitized service status RPC (no secrets, user IDs, or hostnames).
create or replace function public.app_public_system_status()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_worker_online boolean;
  v_ocr_worker_online boolean;
  v_flags jsonb;
  v_announcements jsonb;
begin
  select exists (
    select 1 from public.worker_heartbeats
    where last_seen > now() - interval '60 seconds'
  ) into v_worker_online;

  select exists (
    select 1 from public.worker_heartbeats
    where id = 'learnstep-mineru'
      and last_seen > now() - interval '35 seconds'
  ) into v_ocr_worker_online;

  select jsonb_build_object(
    'direct_deploy_chat', coalesce((select enabled and tripped_at is null from app_private.feature_flags where key = 'ops.direct_deploy_chat'), true),
    'question_image_ocr', coalesce((select enabled and tripped_at is null from app_private.feature_flags where key = 'ops.question_image_ocr'), true),
    'r2_uploads', coalesce((select enabled and tripped_at is null from app_private.feature_flags where key = 'ops.r2_uploads'), true),
    'studio_video', coalesce((select enabled and tripped_at is null from app_private.feature_flags where key = 'ops.studio_video'), true),
    'system_announcements', coalesce((select enabled and tripped_at is null from app_private.feature_flags where key = 'feature.system_announcements'), true)
  ) into v_flags;

  select coalesce((
    select jsonb_agg(row_to_json(a) order by a.priority asc, a.starts_at desc)
    from (
      select
        sa.id,
        sa.title,
        sa.body,
        sa.severity,
        sa.affected_services,
        sa.starts_at,
        sa.ends_at,
        sa.created_at,
        case sa.severity
          when 'incident' then 1
          when 'maintenance' then 2
          when 'warning' then 3
          else 4
        end as priority
      from public.system_announcements sa
      where sa.is_active = true
        and sa.starts_at <= clock_timestamp()
        and (sa.ends_at is null or sa.ends_at > clock_timestamp())
      order by priority asc, sa.starts_at desc
      limit 10
    ) a
  ), '[]'::jsonb)
  into v_announcements;

  return jsonb_build_object(
    'checked_at', clock_timestamp(),
    'worker_online', v_worker_online,
    'ocr_worker_online', v_ocr_worker_online,
    'flags', v_flags,
    'announcements', v_announcements
  );
end;
$$;

revoke all on function public.app_public_system_status()
  from public, anon, authenticated;
grant execute on function public.app_public_system_status()
  to anon, authenticated;

-- 9. Admin RPCs: Support ticket triage, AI feedback curation, Announcements CRUD.
create or replace function public.app_admin_list_support_tickets(
  p_status text default null,
  p_category text default null,
  p_limit integer default 50
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_category text := nullif(lower(btrim(coalesce(p_category, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_counts jsonb;
  v_items jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if v_status is not null and v_status not in ('open', 'triaged', 'in_progress', 'resolved', 'wont_fix') then
    raise exception 'INVALID_INPUT';
  end if;
  if v_category is not null and v_category not in ('bug', 'feature_request', 'ux_feedback', 'content_issue') then
    raise exception 'INVALID_INPUT';
  end if;

  select jsonb_build_object(
    'open', count(*) filter (where status = 'open')::int,
    'triaged', count(*) filter (where status = 'triaged')::int,
    'in_progress', count(*) filter (where status = 'in_progress')::int,
    'resolved', count(*) filter (where status = 'resolved')::int,
    'wont_fix', count(*) filter (where status = 'wont_fix')::int,
    'total', count(*)::int
  ) into v_counts
  from public.support_tickets;

  select coalesce((
    select jsonb_agg(row_to_json(row_item) order by row_item.created_at desc, row_item.id desc)
    from (
      select
        st.id,
        st.user_id,
        rep.username as reporter_username,
        st.category,
        st.severity,
        st.status,
        st.title,
        st.description,
        st.expected_behavior,
        st.steps_to_reproduce,
        st.page_path,
        st.trace_id,
        st.diagnostics,
        st.admin_note,
        st.resolved_by,
        res.username as resolved_by_username,
        st.resolved_at,
        st.created_at,
        st.updated_at
      from public.support_tickets st
      left join public.profiles rep on rep.id = st.user_id
      left join public.profiles res on res.id = st.resolved_by
      where (v_status is null or st.status = v_status)
        and (v_category is null or st.category = v_category)
      order by st.created_at desc, st.id desc
      limit v_limit
    ) row_item
  ), '[]'::jsonb)
  into v_items;

  return jsonb_build_object(
    'counts', v_counts,
    'items', v_items
  );
end;
$$;

create or replace function public.app_admin_update_support_ticket(
  p_ticket_id uuid,
  p_status text,
  p_severity text default null,
  p_admin_note text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_severity text := nullif(lower(btrim(coalesce(p_severity, ''))), '');
  v_note text := case when p_admin_note is null then null else nullif(btrim(p_admin_note), '') end;
  v_existing public.support_tickets;
  v_updated public.support_tickets;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if p_ticket_id is null then raise exception 'INVALID_INPUT'; end if;
  if v_status not in ('open', 'triaged', 'in_progress', 'resolved', 'wont_fix') then
    raise exception 'INVALID_INPUT';
  end if;
  if v_severity is not null and v_severity not in ('low', 'medium', 'high', 'critical') then
    raise exception 'INVALID_INPUT';
  end if;
  if v_note is not null and length(v_note) > 2000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_existing
  from public.support_tickets
  where id = p_ticket_id
  for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  update public.support_tickets
  set
    status = v_status,
    severity = coalesce(v_severity, severity),
    admin_note = case when p_admin_note is null then admin_note else v_note end,
    resolved_by = case
      when v_status in ('resolved', 'wont_fix') then actor
      else null
    end,
    resolved_at = case
      when v_status in ('resolved', 'wont_fix') then coalesce(resolved_at, clock_timestamp())
      else null
    end,
    updated_at = clock_timestamp()
  where id = p_ticket_id
  returning * into v_updated;

  insert into app_private.admin_audit_log (actor_id, action, target_id, detail)
  values (
    actor,
    'update_support_ticket',
    v_updated.id,
    jsonb_build_object(
      'title', v_updated.title,
      'previous_status', v_existing.status,
      'status', v_updated.status,
      'severity', v_updated.severity
    )
  );

  return jsonb_build_object(
    'id', v_updated.id,
    'status', v_updated.status,
    'severity', v_updated.severity,
    'admin_note', v_updated.admin_note,
    'resolved_by', v_updated.resolved_by,
    'resolved_at', v_updated.resolved_at,
    'updated_at', v_updated.updated_at
  );
end;
$$;

create or replace function public.app_admin_ai_feedback_summary(
  p_days integer default 14,
  p_review_status text default null,
  p_limit integer default 40
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_days integer := least(greatest(coalesce(p_days, 14), 1), 90);
  v_review text := nullif(lower(btrim(coalesce(p_review_status, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_totals jsonb;
  v_reasons jsonb;
  v_items jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if v_review is not null and v_review not in ('pending', 'verified_issue', 'dismissed', 'fixed') then
    raise exception 'INVALID_INPUT';
  end if;

  select jsonb_build_object(
    'total', count(*)::int,
    'helpful', count(*) filter (where rating = 'helpful')::int,
    'unhelpful', count(*) filter (where rating = 'unhelpful')::int,
    'pending_review', count(*) filter (where rating = 'unhelpful' and review_status = 'pending')::int,
    'helpful_rate', case
      when count(*) > 0 then round((count(*) filter (where rating = 'helpful'))::numeric / count(*)::numeric, 4)
      else 0
    end
  ) into v_totals
  from public.ai_message_feedback
  where created_at >= v_since;

  select coalesce((
    select jsonb_agg(row_to_json(r) order by r.count desc)
    from (
      select coalesce(reason, 'unspecified') as reason, count(*)::int as count
      from public.ai_message_feedback
      where created_at >= v_since and rating = 'unhelpful'
      group by coalesce(reason, 'unspecified')
    ) r
  ), '[]'::jsonb)
  into v_reasons;

  select coalesce((
    select jsonb_agg(row_to_json(item) order by item.created_at desc, item.id desc)
    from (
      select
        f.id,
        f.user_id,
        p.username as reporter_username,
        f.conversation_id,
        f.message_id,
        f.rating,
        f.reason,
        f.comment,
        f.generation_provider,
        f.trace_id,
        f.review_status,
        f.reviewed_at,
        left(coalesce(m.content, ''), 240) as answer_preview,
        f.created_at,
        f.updated_at
      from public.ai_message_feedback f
      left join public.profiles p on p.id = f.user_id
      left join public.messages m on m.id = f.message_id
      where f.created_at >= v_since
        and (v_review is null or f.review_status = v_review)
      order by f.created_at desc, f.id desc
      limit v_limit
    ) item
  ), '[]'::jsonb)
  into v_items;

  return jsonb_build_object(
    'window_days', v_days,
    'totals', v_totals,
    'reasons', v_reasons,
    'items', v_items
  );
end;
$$;

create or replace function public.app_admin_review_ai_feedback(
  p_feedback_id uuid,
  p_review_status text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_status text := lower(btrim(coalesce(p_review_status, '')));
  v_updated public.ai_message_feedback;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if p_feedback_id is null or v_status not in ('pending', 'verified_issue', 'dismissed', 'fixed') then
    raise exception 'INVALID_INPUT';
  end if;

  update public.ai_message_feedback
  set
    review_status = v_status,
    reviewed_by = case when v_status = 'pending' then null else actor end,
    reviewed_at = case when v_status = 'pending' then null else clock_timestamp() end,
    updated_at = clock_timestamp()
  where id = p_feedback_id
  returning * into v_updated;

  if not found then raise exception 'NOT_FOUND'; end if;

  return jsonb_build_object(
    'id', v_updated.id,
    'review_status', v_updated.review_status,
    'reviewed_at', v_updated.reviewed_at
  );
end;
$$;

create or replace function public.app_admin_list_announcements(p_limit integer default 30)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 100);
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  return coalesce((
    select jsonb_agg(row_to_json(item) order by item.created_at desc, item.id desc)
    from (
      select
        sa.id,
        sa.title,
        sa.body,
        sa.severity,
        sa.affected_services,
        sa.is_active,
        sa.starts_at,
        sa.ends_at,
        sa.created_by,
        cp.username as created_by_username,
        sa.created_at,
        sa.updated_at
      from public.system_announcements sa
      left join public.profiles cp on cp.id = sa.created_by
      order by sa.created_at desc, sa.id desc
      limit v_limit
    ) item
  ), '[]'::jsonb);
end;
$$;

create or replace function public.app_admin_save_announcement(
  p_id uuid default null,
  p_title text default null,
  p_body text default null,
  p_severity text default 'info',
  p_affected_services text[] default array[]::text[],
  p_is_active boolean default true,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_severity text := lower(btrim(coalesce(nullif(p_severity, ''), 'info')));
  v_services text[] := coalesce(p_affected_services, array[]::text[]);
  v_starts timestamptz := coalesce(p_starts_at, clock_timestamp());
  v_row public.system_announcements;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if length(v_title) not between 3 and 140 then raise exception 'INVALID_INPUT'; end if;
  if length(v_body) not between 3 and 1000 then raise exception 'INVALID_INPUT'; end if;
  if v_severity not in ('info', 'warning', 'incident', 'maintenance') then
    raise exception 'INVALID_INPUT';
  end if;
  if not (v_services <@ array['ai_tutor', 'document_ocr', 'storage', 'studio', 'web']::text[]) then
    raise exception 'INVALID_INPUT';
  end if;
  if p_ends_at is not null and p_ends_at <= v_starts then
    raise exception 'INVALID_INPUT';
  end if;

  if p_id is null then
    insert into public.system_announcements (
      title, body, severity, affected_services, is_active, starts_at, ends_at, created_by, updated_by
    )
    values (
      v_title, v_body, v_severity, v_services, coalesce(p_is_active, true), v_starts, p_ends_at, actor, actor
    )
    returning * into v_row;

    insert into app_private.admin_audit_log (actor_id, action, target_id, detail)
    values (
      actor,
      'create_announcement',
      v_row.id,
      jsonb_build_object('title', v_row.title, 'severity', v_row.severity, 'is_active', v_row.is_active)
    );
  else
    update public.system_announcements
    set
      title = v_title,
      body = v_body,
      severity = v_severity,
      affected_services = v_services,
      is_active = coalesce(p_is_active, is_active),
      starts_at = coalesce(p_starts_at, starts_at),
      ends_at = p_ends_at,
      updated_by = actor,
      updated_at = clock_timestamp()
    where id = p_id
    returning * into v_row;

    if not found then raise exception 'NOT_FOUND'; end if;

    insert into app_private.admin_audit_log (actor_id, action, target_id, detail)
    values (
      actor,
      'update_announcement',
      v_row.id,
      jsonb_build_object('title', v_row.title, 'severity', v_row.severity, 'is_active', v_row.is_active)
    );
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'title', v_row.title,
    'body', v_row.body,
    'severity', v_row.severity,
    'affected_services', v_row.affected_services,
    'is_active', v_row.is_active,
    'starts_at', v_row.starts_at,
    'ends_at', v_row.ends_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.app_admin_delete_announcement(p_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_row public.system_announcements;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;
  if p_id is null then raise exception 'INVALID_INPUT'; end if;

  delete from public.system_announcements
  where id = p_id
  returning * into v_row;

  if not found then return false; end if;

  insert into app_private.admin_audit_log (actor_id, action, target_id, detail)
  values (
    actor,
    'delete_announcement',
    v_row.id,
    jsonb_build_object('title', v_row.title)
  );

  return true;
end;
$$;

revoke all on function
  public.app_admin_list_support_tickets(text, text, integer),
  public.app_admin_update_support_ticket(uuid, text, text, text),
  public.app_admin_ai_feedback_summary(integer, text, integer),
  public.app_admin_review_ai_feedback(uuid, text),
  public.app_admin_list_announcements(integer),
  public.app_admin_save_announcement(uuid, text, text, text, text[], boolean, timestamptz, timestamptz),
  public.app_admin_delete_announcement(uuid)
  from public, anon, authenticated;

grant execute on function
  public.app_admin_list_support_tickets(text, text, integer),
  public.app_admin_update_support_ticket(uuid, text, text, text),
  public.app_admin_ai_feedback_summary(integer, text, integer),
  public.app_admin_review_ai_feedback(uuid, text),
  public.app_admin_list_announcements(integer),
  public.app_admin_save_announcement(uuid, text, text, text, text[], boolean, timestamptz, timestamptz),
  public.app_admin_delete_announcement(uuid)
  to authenticated;

-- 10. Extend app_admin_overview() with optional support summary while preserving all existing keys.
create or replace function public.app_admin_overview()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  m text := to_char(now() at time zone 'UTC', 'YYYY-MM');
  lim app_private.storage_quota_limits;
  row_usage app_private.storage_usage_monthly;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  select * into lim from app_private.storage_quota_limits where id = 1;
  select * into row_usage from app_private.storage_usage_monthly where month_key = m;

  return jsonb_build_object(
    'counts', jsonb_build_object(
      'users', (select count(*)::int from auth.users),
      'profiles', (select count(*)::int from public.profiles),
      'admins', (select count(*)::int from public.user_roles where role = 'admin'),
      'lecturers', (select count(*)::int from public.user_roles where role = 'lecturer'),
      'content_managers', (select count(*)::int from public.user_roles where role = 'content_manager'),
      'ready_documents', (select count(*)::int from app_private.document_index where status = 'ready' and id = original_id),
      'published_documents', (
        select count(*)::int
        from public.knowledge_documents k
        join app_private.document_index d on d.id = k.document_id and d.id = d.original_id
        where d.status = 'ready'
      ),
      'study_groups', (select count(*)::int from public.study_groups),
      'active_jobs', (select count(*)::int from public.jobs where status in ('queued', 'running'))
    ),
    'storage_quota', jsonb_build_object(
      'month_key', m,
      'used_bytes', (select coalesce(sum(size_bytes), 0)::bigint from public.documents where storage_provider = 'r2' and status <> 'deleted')
        + (select coalesce(sum(size_bytes), 0) from app_private.document_originals),
      'storage_limit_bytes', lim.storage_limit_bytes,
      'storage_free_tier_bytes', lim.storage_free_tier_bytes,
      'class_a_ops', coalesce(row_usage.class_a_ops, 0),
      'class_a_limit', lim.class_a_limit,
      'class_a_free_tier', lim.class_a_free_tier,
      'class_b_ops', coalesce(row_usage.class_b_ops, 0),
      'class_b_limit', lim.class_b_limit,
      'class_b_free_tier', lim.class_b_free_tier,
      'r2_documents', (select count(*)::int from public.documents where storage_provider = 'r2' and status <> 'deleted')
        + (select count(*) from app_private.document_originals),
      'supabase_documents', (select count(*)::int from public.documents where storage_provider = 'supabase' and status <> 'deleted')
    ),
    'feature_flags', jsonb_build_object(
      'total', (select count(*)::int from app_private.feature_flags),
      'enabled', (select count(*)::int from app_private.feature_flags where enabled and tripped_at is null),
      'tripped', (select count(*)::int from app_private.feature_flags where tripped_at is not null)
    ),
    'support', jsonb_build_object(
      'open_tickets', (select count(*)::int from public.support_tickets where status in ('open', 'triaged')),
      'in_progress_tickets', (select count(*)::int from public.support_tickets where status = 'in_progress'),
      'pending_ai_feedback', (select count(*)::int from public.ai_message_feedback where rating = 'unhelpful' and review_status = 'pending'),
      'active_announcements', (
        select count(*)::int from public.system_announcements
        where is_active = true
          and starts_at <= clock_timestamp()
          and (ends_at is null or ends_at > clock_timestamp())
      )
    ),
    'recent_audit', coalesce((
      select jsonb_agg(row_to_json(entry) order by entry.created_at desc, entry.id desc)
      from (
        select
          l.id,
          l.actor_id,
          p.username as actor_username,
          l.action,
          l.target_id,
          l.detail,
          l.created_at
        from app_private.admin_audit_log l
        left join public.profiles p on p.id = l.actor_id
        order by l.created_at desc, l.id desc
        limit 20
      ) entry
    ), '[]'::jsonb)
  );
end;
$$;
