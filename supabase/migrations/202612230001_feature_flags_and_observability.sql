-- Feature flags control plane, telemetry rollups/events, cross-tier tracing,
-- and auto kill-switch protection (server/provider errors only).

-- 1. Extend admin audit log actions and worker heartbeat metrics snapshot.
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
      'reset_feature_flag'
    ));

alter table public.worker_heartbeats
  add column if not exists metrics jsonb not null default '{}'::jsonb;

-- 2. Feature flags table (control plane kept strictly inside app_private).
create table if not exists app_private.feature_flags (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z0-9]+(\.[a-z0-9_]+)+$' and length(key) <= 80),
  name text not null check (length(btrim(name)) between 1 and 120),
  description text not null default '' check (length(description) <= 500),
  category text not null check (category in ('ops_kill_switch', 'release', 'permission', 'experiment')),
  enabled boolean not null default true,
  rollout_percentage smallint not null default 100 check (rollout_percentage between 0 and 100),
  allowed_roles text[] not null default array[]::text[]
    check (allowed_roles <@ array['admin', 'content_manager', 'lecturer']::text[]),
  allow_user_ids uuid[] not null default array[]::uuid[],
  deny_user_ids uuid[] not null default array[]::uuid[],
  owner text not null default 'platform' check (length(btrim(owner)) between 1 and 60),
  expires_at timestamptz null,
  auto_kill_enabled boolean not null default false,
  auto_kill_threshold numeric(4,3) not null default 0.500
    check (auto_kill_threshold > 0 and auto_kill_threshold <= 1),
  auto_kill_min_samples integer not null default 5
    check (auto_kill_min_samples between 3 and 10000),
  auto_kill_window_minutes smallint not null default 5
    check (auto_kill_window_minutes between 1 and 60),
  tripped_at timestamptz null,
  tripped_reason text null check (tripped_reason is null or length(tripped_reason) <= 500),
  version integer not null default 1,
  last_evaluated_at timestamptz null,
  updated_by uuid null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

alter table app_private.feature_flags enable row level security;
revoke all on app_private.feature_flags from public, anon, authenticated;

insert into app_private.feature_flags (
  key, name, description, category, enabled, rollout_percentage, owner,
  auto_kill_enabled, auto_kill_threshold, auto_kill_min_samples, auto_kill_window_minutes
)
values
  (
    'ops.direct_deploy_chat',
    'Direct Deploy Chat',
    'Cho phep web API goi truc tiep Deploy.com khi worker cuc bo offline hoac xu ly anh/prompt cau truc.',
    'ops_kill_switch', true, 100, 'ai-platform',
    true, 0.500, 5, 5
  ),
  (
    'ops.chat_web_search',
    'Chat Web Search',
    'Cho phep worker truy van SearXNG va Wikipedia trong che do tim kiem web.',
    'ops_kill_switch', true, 100, 'ai-platform',
    true, 0.600, 5, 5
  ),
  (
    'ops.question_image_ocr',
    'Question Image OCR',
    'Cho phep gui anh de bai va chay OCR/Vision tren worker hoac direct deploy.',
    'ops_kill_switch', true, 100, 'ai-platform',
    true, 0.500, 5, 5
  ),
  (
    'ops.studio_video',
    'Studio Video Pipeline',
    'Cho phep xep hang doi tao video bai giang Studio tren worker GPU.',
    'ops_kill_switch', true, 100, 'studio',
    true, 0.600, 3, 15
  ),
  (
    'ops.r2_uploads',
    'Cloudflare R2 Uploads',
    'Cho phep cap signed upload URL moi len Cloudflare R2 truoc khi cham tran han muc.',
    'ops_kill_switch', true, 100, 'infra',
    true, 0.500, 5, 5
  ),
  (
    'ops.course_ai_exam',
    'Course AI Exam Generator',
    'Cho phep sinh de kiem tra 20 cau bang AI tren lo trinh hoc.',
    'ops_kill_switch', true, 100, 'course',
    true, 0.500, 5, 10
  ),
  (
    'feature.study_studio',
    'Study Studio',
    'Bat/tat khong gian Studio (flashcards, quiz, mindmap va video).',
    'release', true, 100, 'studio',
    false, 0.500, 5, 5
  ),
  (
    'feature.document_annotations',
    'Document Annotations',
    'Bat/tat ghi chu va thao luan truc tiep tren trang PDF.',
    'release', true, 100, 'documents',
    false, 0.500, 5, 5
  ),
  (
    'feature.course_diagnostic',
    'Course Diagnostic Test',
    'Bat/tat bai kiem tra chan doan dau vao mon hoc.',
    'release', true, 100, 'course',
    false, 0.500, 5, 5
  ),
  (
    'feature.learning_insights',
    'Learning Insights & Focus',
    'Bat/tat bang phan tich nang luc, FSRS va phien tap trung Pomodoro.',
    'release', true, 100, 'study-tools',
    false, 0.500, 5, 5
  ),
  (
    'feature.course_sections',
    'Course Sections & Assignments',
    'Bat/tat hoc phan giang vien, ma tham gia lop va bai tap.',
    'permission', true, 100, 'classroom',
    false, 0.500, 5, 5
  ),
  (
    'feature.study_groups',
    'Study Groups',
    'Bat/tat nhom hoc tap cong dong va chia se tai nguyen nhom.',
    'release', true, 100, 'community',
    false, 0.500, 5, 5
  ),
  (
    'feature.direct_messages',
    'Direct Messages',
    'Bat/tat nhan tin truc tiep 1-1 giua nguoi hoc.',
    'release', true, 100, 'community',
    false, 0.500, 5, 5
  )
on conflict (key) do nothing;

-- 3. Telemetry rollups (1-minute buckets) and trace/error events.
create table if not exists app_private.telemetry_rollups (
  bucket_start timestamptz not null,
  source text not null check (source in ('web_api', 'worker', 'ai_provider', 'feature_flag')),
  metric_key text not null check (length(metric_key) between 1 and 120),
  flag_key text not null default '' check (length(flag_key) <= 80),
  total_count integer not null default 0 check (total_count >= 0),
  error_count integer not null default 0 check (error_count >= 0),
  client_error_count integer not null default 0 check (client_error_count >= 0),
  duration_sum_ms bigint not null default 0 check (duration_sum_ms >= 0),
  duration_max_ms integer not null default 0 check (duration_max_ms >= 0),
  duration_p95_ms integer not null default 0 check (duration_p95_ms >= 0),
  meta jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (bucket_start, source, metric_key, flag_key)
);

create index if not exists telemetry_rollups_bucket_source_idx
  on app_private.telemetry_rollups(bucket_start desc, source);
create index if not exists telemetry_rollups_flag_bucket_idx
  on app_private.telemetry_rollups(flag_key, bucket_start desc)
  where flag_key <> '';

alter table app_private.telemetry_rollups enable row level security;
revoke all on app_private.telemetry_rollups from public, anon, authenticated;

create table if not exists app_private.telemetry_events (
  id bigint generated always as identity primary key,
  trace_id text not null default '' check (length(trace_id) <= 64),
  span_id text not null default '' check (length(span_id) <= 32),
  parent_span_id text not null default '' check (length(parent_span_id) <= 32),
  source text not null check (source in ('web_api', 'worker', 'ai_provider', 'feature_flag', 'system')),
  severity text not null check (severity in ('info', 'warn', 'error', 'critical')),
  event_name text not null check (length(event_name) between 1 and 120),
  flag_key text null check (flag_key is null or length(flag_key) <= 80),
  route_or_job text null check (route_or_job is null or length(route_or_job) <= 160),
  status_code smallint null,
  duration_ms integer null check (duration_ms is null or duration_ms >= 0),
  user_id uuid null,
  error_type text null check (error_type is null or length(error_type) <= 120),
  message text not null default '' check (length(message) <= 500),
  attributes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists telemetry_events_created_idx
  on app_private.telemetry_events(created_at desc, id desc);
create index if not exists telemetry_events_trace_idx
  on app_private.telemetry_events(trace_id, created_at desc)
  where trace_id <> '';
create index if not exists telemetry_events_flag_idx
  on app_private.telemetry_events(flag_key, created_at desc)
  where flag_key is not null;

alter table app_private.telemetry_events enable row level security;
revoke all on app_private.telemetry_events from public, anon, authenticated;

-- 4. Internal deterministic SHA-256 rollout bucketing & flag evaluation helpers.
create or replace function app_private.flag_rollout_bucket(p_flag_key text, p_user_id uuid)
returns integer
language sql immutable set search_path = '' as $$
  select (
    (
      (pg_catalog.get_byte(h, 0)::bigint * 16777216)
      + (pg_catalog.get_byte(h, 1)::bigint * 65536)
      + (pg_catalog.get_byte(h, 2)::bigint * 256)
      + pg_catalog.get_byte(h, 3)::bigint
    ) % 100
  )::integer
  from (
    select pg_catalog.sha256(
      pg_catalog.convert_to(coalesce(p_flag_key, '') || ':' || coalesce(p_user_id::text, ''), 'UTF8')
    ) as h
  ) s;
$$;

create or replace function app_private.evaluate_flag_row(
  p_flag app_private.feature_flags,
  p_user_id uuid,
  p_roles text[]
)
returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if p_flag.tripped_at is not null then
    return jsonb_build_object('enabled', false, 'reason', 'AUTO_KILL_SWITCH');
  end if;
  if not p_flag.enabled then
    return jsonb_build_object('enabled', false, 'reason', 'DISABLED');
  end if;
  if p_user_id is not null and p_user_id = any(p_flag.deny_user_ids) then
    return jsonb_build_object('enabled', false, 'reason', 'DENY_LIST');
  end if;
  if p_user_id is not null and p_user_id = any(p_flag.allow_user_ids) then
    return jsonb_build_object('enabled', true, 'reason', 'ALLOW_LIST');
  end if;
  if coalesce(array_length(p_flag.allowed_roles, 1), 0) > 0
     and not (coalesce(p_roles, array[]::text[]) && p_flag.allowed_roles) then
    return jsonb_build_object('enabled', false, 'reason', 'ROLE_MISMATCH');
  end if;
  if p_flag.rollout_percentage >= 100 then
    return jsonb_build_object('enabled', true, 'reason', 'DEFAULT_ON');
  end if;
  if p_flag.rollout_percentage <= 0 then
    return jsonb_build_object('enabled', false, 'reason', 'ROLLOUT_0');
  end if;
  if app_private.flag_rollout_bucket(p_flag.key, p_user_id) < p_flag.rollout_percentage then
    return jsonb_build_object('enabled', true, 'reason', 'ROLLOUT_INCLUDED');
  end if;
  return jsonb_build_object('enabled', false, 'reason', 'ROLLOUT_EXCLUDED');
end;
$$;

revoke all on function
  app_private.flag_rollout_bucket(text, uuid),
  app_private.evaluate_flag_row(app_private.feature_flags, uuid, text[])
  from public, anon, authenticated;

-- 5. User-scoped feature flag evaluation (does not expose targeting lists).
create or replace function public.app_get_my_feature_flags()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_roles text[];
  v_flags jsonb := '{}'::jsonb;
  v_reasons jsonb := '{}'::jsonb;
  v_version integer := 0;
  v_row app_private.feature_flags;
  v_eval jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  select coalesce(array_agg(r.role order by r.role), array[]::text[])
  into v_roles
  from public.user_roles r
  where r.user_id = actor;

  for v_row in
    select * from app_private.feature_flags order by key asc
  loop
    v_eval := app_private.evaluate_flag_row(v_row, actor, v_roles);
    v_flags := v_flags || jsonb_build_object(v_row.key, (v_eval->>'enabled')::boolean);
    v_reasons := v_reasons || jsonb_build_object(v_row.key, v_eval->>'reason');
    if v_row.version > v_version then
      v_version := v_row.version;
    end if;
  end loop;

  return jsonb_build_object(
    'flags', v_flags,
    'reasons', v_reasons,
    'version', v_version
  );
end;
$$;

revoke all on function public.app_get_my_feature_flags() from public, anon, authenticated;
grant execute on function public.app_get_my_feature_flags() to authenticated;

-- 6. Service-role rule sync for Next.js and Python Worker L1 caches.
create or replace function public.app_list_feature_flag_rules()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'key', f.key,
        'name', f.name,
        'description', f.description,
        'category', f.category,
        'enabled', f.enabled,
        'rollout_percentage', f.rollout_percentage,
        'allowed_roles', f.allowed_roles,
        'allow_user_ids', f.allow_user_ids,
        'deny_user_ids', f.deny_user_ids,
        'owner', f.owner,
        'expires_at', f.expires_at,
        'auto_kill_enabled', f.auto_kill_enabled,
        'auto_kill_threshold', f.auto_kill_threshold,
        'auto_kill_min_samples', f.auto_kill_min_samples,
        'auto_kill_window_minutes', f.auto_kill_window_minutes,
        'tripped_at', f.tripped_at,
        'tripped_reason', f.tripped_reason,
        'version', f.version,
        'last_evaluated_at', f.last_evaluated_at,
        'updated_by', f.updated_by,
        'created_at', f.created_at,
        'updated_at', f.updated_at
      )
      order by f.key asc
    )
    from app_private.feature_flags f
  ), '[]'::jsonb);
$$;

revoke all on function public.app_list_feature_flag_rules() from public, anon, authenticated;
grant execute on function public.app_list_feature_flag_rules() to service_role;

-- 7. Admin RPCs for listing and updating feature flags.
create or replace function public.app_admin_list_feature_flags()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_since timestamptz := now() - interval '24 hours';
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'key', f.key,
        'name', f.name,
        'description', f.description,
        'category', f.category,
        'enabled', f.enabled,
        'rollout_percentage', f.rollout_percentage,
        'allowed_roles', f.allowed_roles,
        'allow_user_ids', f.allow_user_ids,
        'deny_user_ids', f.deny_user_ids,
        'owner', f.owner,
        'expires_at', f.expires_at,
        'auto_kill_enabled', f.auto_kill_enabled,
        'auto_kill_threshold', f.auto_kill_threshold,
        'auto_kill_min_samples', f.auto_kill_min_samples,
        'auto_kill_window_minutes', f.auto_kill_window_minutes,
        'tripped_at', f.tripped_at,
        'tripped_reason', f.tripped_reason,
        'version', f.version,
        'last_evaluated_at', f.last_evaluated_at,
        'updated_by', f.updated_by,
        'created_at', f.created_at,
        'updated_at', f.updated_at,
        'eval_count_24h', coalesce(m.eval_count_24h, 0),
        'request_count_24h', coalesce(m.request_count_24h, 0),
        'server_error_count_24h', coalesce(m.server_error_count_24h, 0),
        'client_error_count_24h', coalesce(m.client_error_count_24h, 0),
        'error_rate_24h', case
          when coalesce(m.request_count_24h, 0) > 0
            then round(coalesce(m.server_error_count_24h, 0)::numeric / m.request_count_24h::numeric, 4)
          else 0
        end,
        'is_stale', (
          (f.expires_at is not null and f.expires_at <= now())
          or (
            f.category = 'release'
            and f.created_at < now() - interval '30 days'
            and (f.last_evaluated_at is null or f.last_evaluated_at < now() - interval '14 days')
          )
        )
      )
      order by f.category asc, f.key asc
    )
    from app_private.feature_flags f
    left join (
      select
        r.flag_key,
        coalesce(sum(r.total_count) filter (where r.source = 'feature_flag'), 0)::bigint as eval_count_24h,
        coalesce(sum(r.total_count) filter (where r.source in ('web_api', 'worker', 'ai_provider')), 0)::bigint as request_count_24h,
        coalesce(sum(r.error_count) filter (where r.source in ('web_api', 'worker', 'ai_provider')), 0)::bigint as server_error_count_24h,
        coalesce(sum(r.client_error_count) filter (where r.source in ('web_api', 'worker', 'ai_provider')), 0)::bigint as client_error_count_24h
      from app_private.telemetry_rollups r
      where r.flag_key <> '' and r.bucket_start >= v_since
      group by r.flag_key
    ) m on m.flag_key = f.key
  ), '[]'::jsonb);
end;
$$;

create or replace function public.app_admin_update_feature_flag(
  p_key text,
  p_enabled boolean default null,
  p_rollout_percentage integer default null,
  p_allowed_roles text[] default null,
  p_allow_user_ids uuid[] default null,
  p_deny_user_ids uuid[] default null,
  p_auto_kill_enabled boolean default null,
  p_auto_kill_threshold numeric default null,
  p_auto_kill_min_samples integer default null,
  p_auto_kill_window_minutes integer default null,
  p_expires_at timestamptz default null,
  p_clear_expires_at boolean default false,
  p_reset_trip boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_key text := btrim(coalesce(p_key, ''));
  v_before app_private.feature_flags;
  v_after app_private.feature_flags;
  v_action text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('feature_flag:' || v_key, 0));
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if v_key = '' or length(v_key) > 80 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_rollout_percentage is not null and p_rollout_percentage not between 0 and 100 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_allowed_roles is not null and (
    coalesce(array_length(p_allowed_roles, 1), 0) > 10
    or not (p_allowed_roles <@ array['admin', 'content_manager', 'lecturer']::text[])
  ) then
    raise exception 'INVALID_INPUT';
  end if;
  if p_allow_user_ids is not null and coalesce(array_length(p_allow_user_ids, 1), 0) > 200 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_deny_user_ids is not null and coalesce(array_length(p_deny_user_ids, 1), 0) > 200 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_auto_kill_threshold is not null and (p_auto_kill_threshold <= 0 or p_auto_kill_threshold > 1) then
    raise exception 'INVALID_INPUT';
  end if;
  if p_auto_kill_min_samples is not null and p_auto_kill_min_samples not between 3 and 10000 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_auto_kill_window_minutes is not null and p_auto_kill_window_minutes not between 1 and 60 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_before from app_private.feature_flags where key = v_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  update app_private.feature_flags
  set
    enabled = coalesce(p_enabled, enabled),
    rollout_percentage = coalesce(p_rollout_percentage, rollout_percentage)::smallint,
    allowed_roles = case when p_allowed_roles is not null then p_allowed_roles else allowed_roles end,
    allow_user_ids = case when p_allow_user_ids is not null then p_allow_user_ids else allow_user_ids end,
    deny_user_ids = case when p_deny_user_ids is not null then p_deny_user_ids else deny_user_ids end,
    auto_kill_enabled = coalesce(p_auto_kill_enabled, auto_kill_enabled),
    auto_kill_threshold = coalesce(p_auto_kill_threshold, auto_kill_threshold),
    auto_kill_min_samples = coalesce(p_auto_kill_min_samples, auto_kill_min_samples),
    auto_kill_window_minutes = coalesce(p_auto_kill_window_minutes, auto_kill_window_minutes)::smallint,
    expires_at = case
      when coalesce(p_clear_expires_at, false) then null
      when p_expires_at is not null then p_expires_at
      else expires_at
    end,
    tripped_at = case when coalesce(p_reset_trip, false) then null else tripped_at end,
    tripped_reason = case when coalesce(p_reset_trip, false) then null else tripped_reason end,
    version = version + 1,
    updated_by = actor,
    updated_at = clock_timestamp()
  where id = v_before.id
  returning * into v_after;

  v_action := case
    when coalesce(p_reset_trip, false) and v_before.tripped_at is not null then 'reset_feature_flag'
    else 'update_feature_flag'
  end;

  insert into app_private.admin_audit_log(actor_id, action, target_id, detail)
  values (
    actor,
    v_action,
    v_after.id,
    jsonb_build_object(
      'flag_key', v_after.key,
      'before', jsonb_build_object(
        'enabled', v_before.enabled,
        'rollout_percentage', v_before.rollout_percentage,
        'allowed_roles', v_before.allowed_roles,
        'tripped_at', v_before.tripped_at,
        'auto_kill_enabled', v_before.auto_kill_enabled,
        'auto_kill_threshold', v_before.auto_kill_threshold,
        'auto_kill_min_samples', v_before.auto_kill_min_samples,
        'auto_kill_window_minutes', v_before.auto_kill_window_minutes,
        'expires_at', v_before.expires_at,
        'version', v_before.version
      ),
      'after', jsonb_build_object(
        'enabled', v_after.enabled,
        'rollout_percentage', v_after.rollout_percentage,
        'allowed_roles', v_after.allowed_roles,
        'tripped_at', v_after.tripped_at,
        'auto_kill_enabled', v_after.auto_kill_enabled,
        'auto_kill_threshold', v_after.auto_kill_threshold,
        'auto_kill_min_samples', v_after.auto_kill_min_samples,
        'auto_kill_window_minutes', v_after.auto_kill_window_minutes,
        'expires_at', v_after.expires_at,
        'version', v_after.version
      )
    )
  );

  return jsonb_build_object(
    'id', v_after.id,
    'key', v_after.key,
    'name', v_after.name,
    'description', v_after.description,
    'category', v_after.category,
    'enabled', v_after.enabled,
    'rollout_percentage', v_after.rollout_percentage,
    'allowed_roles', v_after.allowed_roles,
    'allow_user_ids', v_after.allow_user_ids,
    'deny_user_ids', v_after.deny_user_ids,
    'owner', v_after.owner,
    'expires_at', v_after.expires_at,
    'auto_kill_enabled', v_after.auto_kill_enabled,
    'auto_kill_threshold', v_after.auto_kill_threshold,
    'auto_kill_min_samples', v_after.auto_kill_min_samples,
    'auto_kill_window_minutes', v_after.auto_kill_window_minutes,
    'tripped_at', v_after.tripped_at,
    'tripped_reason', v_after.tripped_reason,
    'version', v_after.version,
    'last_evaluated_at', v_after.last_evaluated_at,
    'updated_by', v_after.updated_by,
    'created_at', v_after.created_at,
    'updated_at', v_after.updated_at
  );
end;
$$;

revoke all on function
  public.app_admin_list_feature_flags(),
  public.app_admin_update_feature_flag(text, boolean, integer, text[], uuid[], uuid[], boolean, numeric, integer, integer, timestamptz, boolean, boolean)
  from public, anon, authenticated;

grant execute on function
  public.app_admin_list_feature_flags(),
  public.app_admin_update_feature_flag(text, boolean, integer, text[], uuid[], uuid[], boolean, numeric, integer, integer, timestamptz, boolean, boolean)
  to authenticated;

-- 8. Service-role telemetry ingestion + auto kill-switch detector + TTL pruning.
create or replace function public.app_ingest_telemetry_batch(
  p_rollups jsonb default '[]'::jsonb,
  p_events jsonb default '[]'::jsonb,
  p_prune boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rollups jsonb := coalesce(p_rollups, '[]'::jsonb);
  v_events jsonb := coalesce(p_events, '[]'::jsonb);
  v_item jsonb;
  v_bucket timestamptz;
  v_source text;
  v_metric_key text;
  v_flag_key text;
  v_total_count integer;
  v_error_count integer;
  v_client_error_count integer;
  v_duration_sum bigint;
  v_duration_max integer;
  v_duration_p95 integer;
  v_meta jsonb;
  v_rollups_count integer := 0;
  v_events_count integer := 0;
  v_touched_flags text[] := array[]::text[];
  v_error_flags text[] := array[]::text[];
  v_tripped_flags text[] := array[]::text[];
  v_flag app_private.feature_flags;
  v_window_total bigint;
  v_window_errors bigint;
  v_reason text;
  v_user_id_text text;
  v_user_id uuid;
begin
  if jsonb_typeof(v_rollups) <> 'array' or jsonb_typeof(v_events) <> 'array' then
    raise exception 'INVALID_INPUT';
  end if;
  if jsonb_array_length(v_rollups) > 200 or jsonb_array_length(v_events) > 100 then
    raise exception 'INVALID_INPUT';
  end if;

  for v_item in select value from jsonb_array_elements(v_rollups)
  loop
    v_bucket := date_trunc('minute', coalesce(nullif(btrim(v_item->>'bucket_start'), '')::timestamptz, now()));
    v_source := btrim(coalesce(v_item->>'source', ''));
    v_metric_key := left(btrim(coalesce(v_item->>'metric_key', '')), 120);
    v_flag_key := left(btrim(coalesce(v_item->>'flag_key', '')), 80);
    v_total_count := greatest(0, coalesce((v_item->>'total_count')::integer, 0));
    v_error_count := greatest(0, coalesce((v_item->>'error_count')::integer, 0));
    v_client_error_count := greatest(0, coalesce((v_item->>'client_error_count')::integer, 0));
    v_duration_sum := greatest(0, coalesce((v_item->>'duration_sum_ms')::bigint, 0));
    v_duration_max := greatest(0, coalesce((v_item->>'duration_max_ms')::integer, 0));
    v_duration_p95 := greatest(0, coalesce((v_item->>'duration_p95_ms')::integer, 0));
    v_meta := case when jsonb_typeof(v_item->'meta') = 'object' then v_item->'meta' else '{}'::jsonb end;

    if v_source not in ('web_api', 'worker', 'ai_provider', 'feature_flag') or v_metric_key = '' then
      raise exception 'INVALID_INPUT';
    end if;

    insert into app_private.telemetry_rollups (
      bucket_start, source, metric_key, flag_key,
      total_count, error_count, client_error_count,
      duration_sum_ms, duration_max_ms, duration_p95_ms,
      meta, updated_at
    )
    values (
      v_bucket, v_source, v_metric_key, v_flag_key,
      v_total_count, v_error_count, v_client_error_count,
      v_duration_sum, v_duration_max, v_duration_p95,
      v_meta, clock_timestamp()
    )
    on conflict (bucket_start, source, metric_key, flag_key) do update set
      total_count = app_private.telemetry_rollups.total_count + excluded.total_count,
      error_count = app_private.telemetry_rollups.error_count + excluded.error_count,
      client_error_count = app_private.telemetry_rollups.client_error_count + excluded.client_error_count,
      duration_sum_ms = app_private.telemetry_rollups.duration_sum_ms + excluded.duration_sum_ms,
      duration_max_ms = greatest(app_private.telemetry_rollups.duration_max_ms, excluded.duration_max_ms),
      duration_p95_ms = greatest(app_private.telemetry_rollups.duration_p95_ms, excluded.duration_p95_ms),
      meta = app_private.telemetry_rollups.meta || excluded.meta,
      updated_at = clock_timestamp();

    v_rollups_count := v_rollups_count + 1;

    if v_flag_key <> '' then
      if not (v_flag_key = any(v_touched_flags)) then
        v_touched_flags := array_append(v_touched_flags, v_flag_key);
      end if;
      if v_error_count > 0
         and v_source in ('web_api', 'worker', 'ai_provider')
         and not (v_flag_key = any(v_error_flags)) then
        v_error_flags := array_append(v_error_flags, v_flag_key);
      end if;
    end if;
  end loop;

  if coalesce(array_length(v_touched_flags, 1), 0) > 0 then
    update app_private.feature_flags
    set last_evaluated_at = clock_timestamp()
    where key = any(v_touched_flags);
  end if;

  for v_item in select value from jsonb_array_elements(v_events)
  loop
    v_source := btrim(coalesce(v_item->>'source', ''));
    if v_source not in ('web_api', 'worker', 'ai_provider', 'feature_flag', 'system') then
      raise exception 'INVALID_INPUT';
    end if;
    if btrim(coalesce(v_item->>'severity', '')) not in ('info', 'warn', 'error', 'critical') then
      raise exception 'INVALID_INPUT';
    end if;
    if btrim(coalesce(v_item->>'event_name', '')) = '' then
      raise exception 'INVALID_INPUT';
    end if;

    v_user_id_text := nullif(btrim(coalesce(v_item->>'user_id', '')), '');
    v_user_id := case
      when v_user_id_text is not null
        and v_user_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then v_user_id_text::uuid
      else null
    end;

    insert into app_private.telemetry_events (
      trace_id, span_id, parent_span_id,
      source, severity, event_name,
      flag_key, route_or_job, status_code, duration_ms,
      user_id, error_type, message, attributes, created_at
    )
    values (
      left(btrim(coalesce(v_item->>'trace_id', '')), 64),
      left(btrim(coalesce(v_item->>'span_id', '')), 32),
      left(btrim(coalesce(v_item->>'parent_span_id', '')), 32),
      v_source,
      btrim(v_item->>'severity'),
      left(btrim(v_item->>'event_name'), 120),
      nullif(left(btrim(coalesce(v_item->>'flag_key', '')), 80), ''),
      nullif(left(btrim(coalesce(v_item->>'route_or_job', '')), 160), ''),
      case when (v_item->>'status_code') is not null then (v_item->>'status_code')::smallint else null end,
      case when (v_item->>'duration_ms') is not null then greatest(0, (v_item->>'duration_ms')::integer) else null end,
      v_user_id,
      nullif(left(btrim(coalesce(v_item->>'error_type', '')), 120), ''),
      left(coalesce(v_item->>'message', ''), 500),
      case when jsonb_typeof(v_item->'attributes') = 'object' then v_item->'attributes' else '{}'::jsonb end,
      coalesce(nullif(btrim(v_item->>'created_at'), '')::timestamptz, clock_timestamp())
    );
    v_events_count := v_events_count + 1;
  end loop;

  -- Evaluate auto kill-switch only for flags that recorded server/provider errors.
  -- Client 4xx errors (client_error_count) are never counted against thresholds.
  foreach v_flag_key in array v_error_flags
  loop
    perform pg_advisory_xact_lock(hashtextextended('feature_flag:' || v_flag_key, 0));
    select * into v_flag
    from app_private.feature_flags
    where key = v_flag_key
    for update;

    if found and v_flag.auto_kill_enabled and v_flag.enabled and v_flag.tripped_at is null then
      select
        coalesce(sum(greatest(0, r.total_count - r.client_error_count)), 0)::bigint,
        coalesce(sum(r.error_count), 0)::bigint
      into v_window_total, v_window_errors
      from app_private.telemetry_rollups r
      where r.flag_key = v_flag_key
        and r.source in ('web_api', 'worker', 'ai_provider')
        and r.bucket_start >= date_trunc('minute', now() - make_interval(mins => v_flag.auto_kill_window_minutes));

      if v_window_total >= v_flag.auto_kill_min_samples
         and (v_window_errors::numeric / v_window_total::numeric) >= v_flag.auto_kill_threshold then
        v_reason := format(
          'Auto kill-switch: %s/%s server errors (%s%%) in %sm window',
          v_window_errors,
          v_window_total,
          round((v_window_errors::numeric / v_window_total::numeric) * 100, 1),
          v_flag.auto_kill_window_minutes
        );

        update app_private.feature_flags
        set
          tripped_at = clock_timestamp(),
          tripped_reason = v_reason,
          version = version + 1,
          updated_at = clock_timestamp()
        where id = v_flag.id;

        insert into app_private.admin_audit_log(actor_id, action, target_id, detail)
        values (
          '00000000-0000-0000-0000-000000000000'::uuid,
          'trip_feature_flag',
          v_flag.id,
          jsonb_build_object(
            'flag_key', v_flag.key,
            'source', 'auto_kill_switch',
            'errors', v_window_errors,
            'total', v_window_total,
            'threshold', v_flag.auto_kill_threshold,
            'window_minutes', v_flag.auto_kill_window_minutes
          )
        );

        insert into app_private.telemetry_events (
          source, severity, event_name, flag_key, message, attributes
        )
        values (
          'feature_flag',
          'critical',
          'feature_flag.auto_kill_tripped',
          v_flag.key,
          v_reason,
          jsonb_build_object(
            'errors', v_window_errors,
            'total', v_window_total,
            'threshold', v_flag.auto_kill_threshold,
            'window_minutes', v_flag.auto_kill_window_minutes
          )
        );

        v_tripped_flags := array_append(v_tripped_flags, v_flag.key);
      end if;
    end if;
  end loop;

  if coalesce(p_prune, false) then
    delete from app_private.telemetry_events where created_at < now() - interval '7 days';
    delete from app_private.telemetry_rollups where bucket_start < now() - interval '14 days';
  end if;

  return jsonb_build_object(
    'rollups_upserted', v_rollups_count,
    'events_inserted', v_events_count,
    'tripped_flags', to_jsonb(v_tripped_flags)
  );
end;
$$;

revoke all on function public.app_ingest_telemetry_batch(jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.app_ingest_telemetry_batch(jsonb, jsonb, boolean) to service_role;

-- 9. Service-role W3C traceparent attachment onto queued PGMQ jobs.
create or replace function public.app_attach_job_trace(p_job_id uuid, p_traceparent text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_tp text := btrim(coalesce(p_traceparent, ''));
begin
  if p_job_id is null or v_tp !~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$' then
    raise exception 'INVALID_INPUT';
  end if;

  update public.jobs
  set payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('traceparent', v_tp)
  where id = p_job_id;

  return found;
end;
$$;

revoke all on function public.app_attach_job_trace(uuid, text) from public, anon, authenticated;
grant execute on function public.app_attach_job_trace(uuid, text) to service_role;

-- 10. Admin observability overview & trace lookup RPCs.
create or replace function public.app_admin_observability_overview(p_hours integer default 24)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_hours integer := coalesce(p_hours, 24);
  v_since timestamptz;
  v_worker_health jsonb;
  v_queue_health jsonb;
  v_api_summary jsonb;
  v_provider_summary jsonb;
  v_flag_summary jsonb;
  v_recent_events jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;
  if v_hours not between 1 and 168 then
    raise exception 'INVALID_INPUT';
  end if;

  v_since := now() - make_interval(hours => v_hours);

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', w.id,
      'ai_provider', w.ai_provider,
      'chat_fallback_enabled', w.chat_fallback_enabled,
      'last_seen', w.last_seen,
      'online', w.last_seen > now() - interval '60 seconds',
      'metrics', coalesce(w.metrics, '{}'::jsonb)
    )
    order by w.last_seen desc, w.id asc
  ), '[]'::jsonb)
  into v_worker_health
  from public.worker_heartbeats w;

  select jsonb_build_object(
    'queued', (select count(*)::int from public.jobs where status = 'queued'),
    'running', (select count(*)::int from public.jobs where status = 'running'),
    'completed_window', (select count(*)::int from public.jobs where status = 'completed' and created_at >= v_since),
    'failed_window', (select count(*)::int from public.jobs where status = 'failed' and created_at >= v_since),
    'by_kind', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'kind', k.kind,
          'queued', k.queued,
          'running', k.running,
          'completed', k.completed,
          'failed', k.failed,
          'avg_processing_ms', k.avg_processing_ms
        )
        order by k.kind asc
      )
      from (
        select
          j.kind,
          count(*) filter (where j.status = 'queued')::int as queued,
          count(*) filter (where j.status = 'running')::int as running,
          count(*) filter (where j.status = 'completed' and j.created_at >= v_since)::int as completed,
          count(*) filter (where j.status = 'failed' and j.created_at >= v_since)::int as failed,
          coalesce(round(avg(extract(epoch from (j.finished_at - j.started_at)) * 1000)
            filter (where j.started_at is not null and j.finished_at is not null and j.created_at >= v_since))::int, 0) as avg_processing_ms
        from public.jobs j
        group by j.kind
      ) k
    ), '[]'::jsonb)
  )
  into v_queue_health;

  select jsonb_build_object(
    'total_requests', coalesce(s.total_requests, 0),
    'server_errors', coalesce(s.server_errors, 0),
    'client_errors', coalesce(s.client_errors, 0),
    'error_rate', case
      when coalesce(s.total_requests, 0) > 0
        then round(coalesce(s.server_errors, 0)::numeric / s.total_requests::numeric, 4)
      else 0
    end,
    'avg_duration_ms', case
      when coalesce(s.total_requests, 0) > 0
        then round(coalesce(s.duration_sum_ms, 0)::numeric / s.total_requests::numeric)::int
      else 0
    end,
    'max_duration_ms', coalesce(s.max_duration_ms, 0),
    'p95_duration_ms', coalesce(s.p95_duration_ms, 0),
    'top_routes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'metric_key', rt.metric_key,
          'total_count', rt.total_count,
          'error_count', rt.error_count,
          'client_error_count', rt.client_error_count,
          'avg_duration_ms', case
            when rt.total_count > 0 then round(rt.duration_sum_ms::numeric / rt.total_count::numeric)::int
            else 0
          end,
          'max_duration_ms', rt.max_duration_ms,
          'p95_duration_ms', rt.p95_duration_ms
        )
        order by rt.total_count desc, rt.metric_key asc
      )
      from (
        select
          r.metric_key,
          sum(r.total_count)::bigint as total_count,
          sum(r.error_count)::bigint as error_count,
          sum(r.client_error_count)::bigint as client_error_count,
          sum(r.duration_sum_ms)::bigint as duration_sum_ms,
          max(r.duration_max_ms)::int as max_duration_ms,
          max(r.duration_p95_ms)::int as p95_duration_ms
        from app_private.telemetry_rollups r
        where r.source = 'web_api' and r.bucket_start >= v_since
        group by r.metric_key
        order by sum(r.total_count) desc
        limit 20
      ) rt
    ), '[]'::jsonb)
  )
  into v_api_summary
  from (
    select
      sum(total_count)::bigint as total_requests,
      sum(error_count)::bigint as server_errors,
      sum(client_error_count)::bigint as client_errors,
      sum(duration_sum_ms)::bigint as duration_sum_ms,
      max(duration_max_ms)::int as max_duration_ms,
      max(duration_p95_ms)::int as p95_duration_ms
    from app_private.telemetry_rollups
    where source = 'web_api' and bucket_start >= v_since
  ) s;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'metric_key', p.metric_key,
        'total_count', p.total_count,
        'error_count', p.error_count,
        'error_rate', case
          when p.total_count > 0 then round(p.error_count::numeric / p.total_count::numeric, 4)
          else 0
        end,
        'avg_duration_ms', case
          when p.total_count > 0 then round(p.duration_sum_ms::numeric / p.total_count::numeric)::int
          else 0
        end,
        'max_duration_ms', p.max_duration_ms,
        'p95_duration_ms', p.p95_duration_ms
      )
      order by p.total_count desc, p.metric_key asc
    )
    from (
      select
        r.metric_key,
        sum(r.total_count)::bigint as total_count,
        sum(r.error_count)::bigint as error_count,
        sum(r.duration_sum_ms)::bigint as duration_sum_ms,
        max(r.duration_max_ms)::int as max_duration_ms,
        max(r.duration_p95_ms)::int as p95_duration_ms
      from app_private.telemetry_rollups r
      where r.source = 'ai_provider' and r.bucket_start >= v_since
      group by r.metric_key
    ) p
  ), '[]'::jsonb)
  into v_provider_summary;

  select jsonb_build_object(
    'total', (select count(*)::int from app_private.feature_flags),
    'enabled', (select count(*)::int from app_private.feature_flags where enabled and tripped_at is null),
    'disabled', (select count(*)::int from app_private.feature_flags where not enabled),
    'tripped', (select count(*)::int from app_private.feature_flags where tripped_at is not null),
    'stale', (
      select count(*)::int from app_private.feature_flags f
      where (f.expires_at is not null and f.expires_at <= now())
         or (
           f.category = 'release'
           and f.created_at < now() - interval '30 days'
           and (f.last_evaluated_at is null or f.last_evaluated_at < now() - interval '14 days')
         )
    ),
    'evaluations_window', coalesce((
      select sum(r.total_count)::bigint
      from app_private.telemetry_rollups r
      where r.source = 'feature_flag' and r.bucket_start >= v_since
    ), 0)
  )
  into v_flag_summary;

  select coalesce((
    select jsonb_agg(row_to_json(ev) order by ev.created_at desc, ev.id desc)
    from (
      select
        e.id,
        e.trace_id,
        e.span_id,
        e.parent_span_id,
        e.source,
        e.severity,
        e.event_name,
        e.flag_key,
        e.route_or_job,
        e.status_code,
        e.duration_ms,
        e.user_id,
        e.error_type,
        e.message,
        e.attributes,
        e.created_at
      from app_private.telemetry_events e
      where e.created_at >= v_since
      order by e.created_at desc, e.id desc
      limit 50
    ) ev
  ), '[]'::jsonb)
  into v_recent_events;

  return jsonb_build_object(
    'window_hours', v_hours,
    'worker_health', v_worker_health,
    'queue_health', v_queue_health,
    'api_summary', v_api_summary,
    'provider_summary', v_provider_summary,
    'flag_summary', v_flag_summary,
    'recent_events', v_recent_events
  );
end;
$$;

create or replace function public.app_admin_trace_lookup(p_trace_id text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_trace_id text := btrim(coalesce(p_trace_id, ''));
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role = 'admin' for share;
  if not found then raise exception 'FORBIDDEN'; end if;
  if length(v_trace_id) not between 8 and 64 then
    raise exception 'INVALID_INPUT';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(ev) order by ev.created_at asc, ev.id asc)
    from (
      select
        e.id,
        e.trace_id,
        e.span_id,
        e.parent_span_id,
        e.source,
        e.severity,
        e.event_name,
        e.flag_key,
        e.route_or_job,
        e.status_code,
        e.duration_ms,
        e.user_id,
        e.error_type,
        e.message,
        e.attributes,
        e.created_at
      from app_private.telemetry_events e
      where e.trace_id = v_trace_id
      order by e.created_at asc, e.id asc
      limit 100
    ) ev
  ), '[]'::jsonb);
end;
$$;

revoke all on function
  public.app_admin_observability_overview(integer),
  public.app_admin_trace_lookup(text)
  from public, anon, authenticated;

grant execute on function
  public.app_admin_observability_overview(integer),
  public.app_admin_trace_lookup(text)
  to authenticated;

-- 11. Extend app_admin_overview() while preserving all existing keys.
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
