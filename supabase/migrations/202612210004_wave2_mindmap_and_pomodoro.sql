-- Wave 2: Studio interactive mind maps ('mindmap' kind) and Pomodoro focus sessions.

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.studio_items'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%flashcards%'
  loop
    execute format('alter table public.studio_items drop constraint %I', c.conname);
  end loop;
end;
$$;

alter table public.studio_items
  add constraint studio_items_kind_check
    check (kind in ('video', 'flashcards', 'quiz', 'mindmap'));

create or replace function public.app_create_studio_item(
  p_conversation uuid,
  p_kind text,
  p_title text,
  p_topic text,
  p_subject text,
  p_payload jsonb,
  p_source_count integer,
  p_key uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_title text;
  v_topic text;
  item public.studio_items;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or p_kind is null or p_kind not in ('flashcards', 'quiz', 'mindmap') then
    raise exception 'INVALID_INPUT';
  end if;
  v_title := btrim(coalesce(p_title, ''));
  v_topic := btrim(coalesce(p_topic, ''));
  if length(v_title) not between 1 and 180 or length(v_topic) not between 1 and 500 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_subject is not null and p_subject not in ('calculus', 'linear-algebra', 'physics') then
    raise exception 'INVALID_SUBJECT';
  end if;
  if p_payload is null or p_source_count is null or p_source_count < 0 then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(u::text, 0));

  select * into item from public.studio_items where user_id = u and request_key = p_key;
  if found then
    if item.kind <> p_kind
      or item.title <> v_title
      or item.topic <> v_topic
      or item.conversation_id is distinct from p_conversation
    then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return to_jsonb(item);
  end if;

  if p_conversation is not null and not exists (
    select 1 from public.conversations
    where id = p_conversation and user_id = u and temporary_until is null
  ) then
    raise exception 'NOT_FOUND';
  end if;

  if (select count(*) from public.studio_items where user_id = u) >= 200 then
    raise exception 'STUDIO_LIMIT';
  end if;

  insert into public.studio_items (
    user_id, conversation_id, kind, title, topic, subject, status, payload, source_count, request_key
  )
  values (
    u, p_conversation, p_kind, v_title, v_topic, p_subject, 'ready', p_payload, p_source_count, p_key
  )
  returning * into item;

  return to_jsonb(item);
end;
$$;

revoke all on function public.app_create_studio_item(uuid, text, text, text, text, jsonb, integer, uuid) from public, anon, authenticated;
grant execute on function public.app_create_studio_item(uuid, text, text, text, text, jsonb, integer, uuid) to authenticated;

create or replace function public.app_update_studio_item(
  p_id uuid,
  p_payload jsonb,
  p_title text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_title text;
  item public.studio_items;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_payload is null then
    raise exception 'INVALID_INPUT';
  end if;
  if p_title is not null then
    v_title := btrim(p_title);
    if length(v_title) not between 1 and 180 then
      raise exception 'INVALID_INPUT';
    end if;
  end if;

  update public.studio_items
  set
    payload = p_payload,
    title = coalesce(v_title, title),
    updated_at = now()
  where id = p_id
    and user_id = u
    and kind in ('flashcards', 'quiz', 'mindmap')
  returning * into item;

  if not found then
    raise exception 'NOT_FOUND';
  end if;

  return to_jsonb(item);
end;
$$;

revoke all on function public.app_update_studio_item(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.app_update_studio_item(uuid, jsonb, text) to authenticated;

create table if not exists public.study_focus_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id uuid references public.learning_plans(id) on delete set null,
  subject text,
  topic text,
  minutes smallint not null check (minutes between 1 and 180),
  completed_at timestamptz not null default now()
);

create index if not exists study_focus_sessions_user_completed_idx
  on public.study_focus_sessions (user_id, completed_at desc);

alter table public.study_focus_sessions enable row level security;

revoke all on public.study_focus_sessions from public, anon, authenticated;
grant select on public.study_focus_sessions to authenticated;

drop policy if exists study_focus_sessions_read_own on public.study_focus_sessions;
create policy study_focus_sessions_read_own
  on public.study_focus_sessions
  for select
  to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.app_record_focus_session(
  p_plan uuid default null,
  p_subject text default null,
  p_topic text default null,
  p_minutes integer default 25
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_plan uuid := null;
  v_subject text := nullif(btrim(coalesce(p_subject, '')), '');
  v_topic text := nullif(btrim(coalesce(p_topic, '')), '');
  v_id uuid;
  v_completed timestamptz;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if v_user is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 180 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_subject is not null and length(v_subject) > 80 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_topic is not null and length(v_topic) > 180 then
    raise exception 'INVALID_INPUT';
  end if;

  if p_plan is not null and exists (
    select 1 from public.learning_plans
    where id = p_plan and user_id = v_user
  ) then
    v_plan := p_plan;
  end if;

  insert into public.study_focus_sessions (user_id, plan_id, subject, topic, minutes)
  values (v_user, v_plan, v_subject, v_topic, p_minutes::smallint)
  returning id, completed_at into v_id, v_completed;

  insert into public.study_activity_days (user_id, study_date, first_completed_at)
  values (v_user, v_today, clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'id', v_id,
    'minutes', p_minutes,
    'completed_at', v_completed
  );
end;
$$;

revoke all on function public.app_record_focus_session(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.app_record_focus_session(uuid, text, text, integer) to authenticated;

create or replace function public.app_focus_summary()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_day_start timestamptz := ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_week_start timestamptz := (((now() at time zone 'Asia/Ho_Chi_Minh')::date - 6)::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_today_minutes integer;
  v_week_minutes integer;
  v_sessions_count integer;
  v_recent jsonb;
begin
  if v_user is null then raise exception 'UNAUTHENTICATED'; end if;

  select coalesce(sum(minutes), 0)::integer
    into v_today_minutes
    from public.study_focus_sessions
    where user_id = v_user
      and completed_at >= v_day_start
      and (completed_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today;

  select coalesce(sum(minutes), 0)::integer, count(*)::integer
    into v_week_minutes, v_sessions_count
    from public.study_focus_sessions
    where user_id = v_user
      and completed_at >= v_week_start;

  select coalesce(jsonb_agg(row_json order by row_json->>'completed_at' desc), '[]'::jsonb)
    into v_recent
    from (
      select jsonb_build_object(
        'id', s.id,
        'plan_id', s.plan_id,
        'subject', s.subject,
        'topic', s.topic,
        'minutes', s.minutes,
        'completed_at', s.completed_at
      ) as row_json
      from public.study_focus_sessions s
      where s.user_id = v_user
      order by s.completed_at desc
      limit 10
    ) latest;

  return jsonb_build_object(
    'today_minutes', v_today_minutes,
    'week_minutes', v_week_minutes,
    'sessions_count', v_sessions_count,
    'recent', v_recent
  );
end;
$$;

revoke all on function public.app_focus_summary() from public, anon, authenticated;
grant execute on function public.app_focus_summary() to authenticated;
