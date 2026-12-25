-- Fixed server-side course exam timer (25m), learning data consent & terms tracking,
-- 2-level confidence consent gating, 2x2 metacognitive calibration insights,
-- adaptive retake focus, and 1-click FSRS remediation card saving.

-- 1. Seed feature flag for learning personalization.
insert into app_private.feature_flags (
  key, name, description, category, enabled, rollout_percentage, owner,
  auto_kill_enabled, auto_kill_threshold, auto_kill_min_samples, auto_kill_window_minutes
)
values (
  'feature.learning_personalization',
  'Learning Personalization & 2x2 Calibration',
  'Bat/tat tinh nang chon do tu tin 2 moc, bang dieu khoan chap thuan du lieu hoc tap va ca nhan hoa tien trinh.',
  'release', true, 100, 'learning',
  false, 0.500, 5, 5
)
on conflict (key) do nothing;

-- 2. User learning data consent table (Privacy-by-Design, strict owner RLS).
create table if not exists public.user_learning_consents (
  user_id uuid primary key references auth.users(id) on delete cascade,
  consent_version text not null default '2026-12-v1'
    check (length(btrim(consent_version)) between 3 and 32),
  personalization_enabled boolean not null default false,
  accepted_at timestamptz null,
  revoked_at timestamptz null,
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.user_learning_consents enable row level security;
revoke all on public.user_learning_consents from public, anon, authenticated;
grant select on public.user_learning_consents to authenticated;

drop policy if exists user_learning_consents_select_own on public.user_learning_consents;
create policy user_learning_consents_select_own
  on public.user_learning_consents
  for select
  to authenticated
  using (user_id = auth.uid());

-- Helper to check whether a user explicitly opted into learning personalization.
create or replace function app_private.has_learning_consent(p_user_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.user_learning_consents
    where user_id = p_user_id
      and personalization_enabled = true
  );
$$;
revoke all on function app_private.has_learning_consent(uuid) from public, anon, authenticated;

-- User RPCs for reading/updating consent and erasing stored confidence signals.
create or replace function public.app_get_learning_consent()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_row public.user_learning_consents;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  select * into v_row
  from public.user_learning_consents
  where user_id = actor;

  if not found then
    return jsonb_build_object(
      'decided', false,
      'consent_version', '2026-12-v1',
      'personalization_enabled', false,
      'accepted_at', null,
      'revoked_at', null,
      'updated_at', null
    );
  end if;

  return jsonb_build_object(
    'decided', true,
    'consent_version', v_row.consent_version,
    'personalization_enabled', v_row.personalization_enabled,
    'accepted_at', v_row.accepted_at,
    'revoked_at', v_row.revoked_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.app_set_learning_consent(
  p_enabled boolean,
  p_version text default '2026-12-v1'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_version text := btrim(coalesce(nullif(p_version, ''), '2026-12-v1'));
  v_now timestamptz := clock_timestamp();
  v_row public.user_learning_consents;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_enabled is null or length(v_version) not between 3 and 32 then
    raise exception 'INVALID_INPUT';
  end if;

  insert into public.user_learning_consents (
    user_id,
    consent_version,
    personalization_enabled,
    accepted_at,
    revoked_at,
    updated_at
  )
  values (
    actor,
    v_version,
    p_enabled,
    case when p_enabled then v_now else null end,
    case when p_enabled then null else v_now end,
    v_now
  )
  on conflict (user_id) do update
    set consent_version = excluded.consent_version,
        personalization_enabled = excluded.personalization_enabled,
        accepted_at = case
          when excluded.personalization_enabled then v_now
          else public.user_learning_consents.accepted_at
        end,
        revoked_at = case
          when excluded.personalization_enabled then null
          else v_now
        end,
        updated_at = v_now
  returning * into v_row;

  return jsonb_build_object(
    'decided', true,
    'consent_version', v_row.consent_version,
    'personalization_enabled', v_row.personalization_enabled,
    'accepted_at', v_row.accepted_at,
    'revoked_at', v_row.revoked_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.app_clear_learning_confidence_data()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_course_rows integer := 0;
  v_practice_rows integer := 0;
  v_card_rows integer := 0;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  update public.course_quiz_sessions
  set confidences = null
  where user_id = actor
    and confidences is not null;
  get diagnostics v_course_rows = row_count;

  update public.practice_attempts pa
  set items = coalesce((
    select jsonb_agg(item - 'confidence' order by ordinal)
    from jsonb_array_elements(pa.items) with ordinality as elem(item, ordinal)
  ), '[]'::jsonb)
  where pa.user_id = actor
    and exists (
      select 1
      from jsonb_array_elements(pa.items) as elem(item)
      where item ? 'confidence'
    );
  get diagnostics v_practice_rows = row_count;

  update public.study_cards
  set high_confidence_lapses = 0
  where user_id = actor
    and high_confidence_lapses > 0;
  get diagnostics v_card_rows = row_count;

  return jsonb_build_object(
    'cleared_course_sessions', v_course_rows,
    'cleared_practice_attempts', v_practice_rows,
    'cleared_cards', v_card_rows
  );
end;
$$;

revoke all on function
  public.app_get_learning_consent(),
  public.app_set_learning_consent(boolean, text),
  public.app_clear_learning_confidence_data()
  from public, anon, authenticated;

grant execute on function
  public.app_get_learning_consent(),
  public.app_set_learning_consent(boolean, text),
  public.app_clear_learning_confidence_data()
  to authenticated;

-- 3. Fixed server-side timer columns on public.course_quiz_sessions (25m = 1500s).
alter table public.course_quiz_sessions
  add column if not exists time_limit_seconds integer not null default 1500
    check (time_limit_seconds between 300 and 7200),
  add column if not exists expires_at timestamptz null,
  add column if not exists duration_seconds integer null
    check (duration_seconds is null or duration_seconds between 0 and 86400),
  add column if not exists timed_out boolean not null default false;

update public.course_quiz_sessions
set expires_at = created_at + make_interval(secs => time_limit_seconds)
where expires_at is null;

-- Update app_prepare_course_quiz to also return opt-in personalization focus for retake exams.
create or replace function public.app_prepare_course_quiz(p_lesson text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_subject text;
  v_body text := '';
  v_chunks jsonb := '[]'::jsonb;
  v_focus jsonb := null;
  v_weak_stems jsonb := '[]'::jsonb;
  v_high_conf_wrong_count integer := 0;
  v_last_score integer := null;
  v_weakest_diff text := null;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_lesson is null or p_lesson !~ '^(calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?$' then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));

  if not app_private.is_admin(actor) then
    if (
      select count(*) from app_private.chat_request_log
      where user_id = actor
        and created_at >= ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
    ) >= 100 then
      raise exception 'RATE_LIMIT_DAILY';
    end if;
    if (
      select count(*) from app_private.chat_request_log
      where user_id = actor and created_at > now() - interval '5 hours'
    ) >= 50 then
      raise exception 'RATE_LIMIT_5H';
    end if;
    if exists (
      select 1 from app_private.chat_request_log
      where user_id = actor and created_at > now() - interval '5 seconds'
    ) then
      raise exception 'RATE_LIMIT_BURST';
    end if;
  end if;

  insert into app_private.chat_request_log(job_id, user_id, created_at)
  values (gen_random_uuid(), actor, clock_timestamp())
  on conflict (job_id) do nothing;

  v_subject := split_part(p_lesson, '.', 1);

  select coalesce(body, '') into v_body
  from public.course_lessons
  where lesson_id = p_lesson and status = 'published';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', sub.id,
      'document_id', sub.document_id,
      'document_name', sub.document_name,
      'content', sub.content,
      'page', sub.page,
      'section', sub.section,
      'paragraph', sub.paragraph
    ) order by sub.ordinal
  ), '[]'::jsonb)
  into v_chunks
  from (
    select
      dc.id,
      dc.document_id,
      d.name as document_name,
      dc.content,
      dc.page,
      dc.section,
      dc.paragraph,
      dc.ordinal
    from public.knowledge_documents k
    join public.documents d on d.id = k.document_id
    join public.document_chunks dc on dc.document_id = d.id and dc.index_version = d.index_version
    where d.subject = v_subject and d.status = 'ready'
    order by k.published_at desc, dc.ordinal asc
    limit 6
  ) sub;

  -- Only build personalization retake focus if learner opted in.
  if app_private.has_learning_consent(actor) then
    select cs.score into v_last_score
    from public.course_quiz_sessions cs
    where cs.user_id = actor and cs.lesson_id = p_lesson and cs.submitted_at is not null
    order by cs.submitted_at desc
    limit 1;

    with recent_sessions as (
      select cs.id, cs.questions, cs.answers, cs.confidences, cs.submitted_at
      from public.course_quiz_sessions cs
      where cs.user_id = actor and cs.lesson_id = p_lesson and cs.submitted_at is not null
      order by cs.submitted_at desc
      limit 3
    ),
    graded as (
      select
        left(regexp_replace(coalesce(q.item->>'question', ''), '\s+', ' ', 'g'), 100) as stem,
        coalesce(q.item->>'difficulty', 'easy') as difficulty,
        coalesce(rs.answers[q.ordinal::integer] = (q.item->>'correct')::integer, false) as is_right,
        case when rs.confidences is not null then rs.confidences[q.ordinal::integer] else null end as conf,
        rs.submitted_at
      from recent_sessions rs
      cross join lateral jsonb_array_elements(rs.questions) with ordinality as q(item, ordinal)
    )
    select
      coalesce((
        select jsonb_agg(s.stem)
        from (
          select distinct stem,
            min(case when not is_right and conf = 'high' then 0 when not is_right then 1 else 2 end) as prio
          from graded
          where (not is_right) or (is_right and conf = 'low')
          group by stem
          order by prio asc, stem asc
          limit 6
        ) s
      ), '[]'::jsonb),
      count(*) filter (where not is_right and conf = 'high')::integer,
      (
        select g2.difficulty
        from graded g2
        group by g2.difficulty
        having count(*) >= 2
        order by (count(*) filter (where g2.is_right))::numeric / count(*)::numeric asc
        limit 1
      )
    into v_weak_stems, v_high_conf_wrong_count, v_weakest_diff
    from graded;

    if v_last_score is not null then
      v_focus := jsonb_build_object(
        'last_score', v_last_score,
        'high_conf_wrong_count', v_high_conf_wrong_count,
        'weakest_difficulty', v_weakest_diff,
        'weak_stems', v_weak_stems
      );
    end if;
  end if;

  return jsonb_build_object(
    'lesson_body', coalesce(v_body, ''),
    'chunks', v_chunks,
    'personalization_focus', v_focus
  );
end;
$$;

revoke all on function public.app_prepare_course_quiz(text) from public, anon, authenticated;
grant execute on function public.app_prepare_course_quiz(text) to authenticated;

-- Update service_role-only app_create_course_quiz_session (exact 3-arg signature) with 25-minute fixed timer.
create or replace function public.app_create_course_quiz_session(
  p_user_id uuid,
  p_lesson text,
  p_questions jsonb
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_session public.course_quiz_sessions;
  v_public_questions jsonb;
  v_now timestamptz := clock_timestamp();
  v_limit_seconds integer := 1500;
begin
  if p_user_id is null
    or p_lesson is null
    or p_lesson !~ '^(calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?$'
    or not app_private.valid_course_exam_questions(p_questions) then
    raise exception 'INVALID_INPUT';
  end if;

  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'NOT_FOUND';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  insert into public.course_quiz_sessions(
    user_id, lesson_id, questions, time_limit_seconds, expires_at
  )
  values (
    p_user_id,
    p_lesson,
    p_questions,
    v_limit_seconds,
    v_now + make_interval(secs => v_limit_seconds)
  )
  returning * into v_session;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'question', item->'question',
      'options', item->'options',
      'difficulty', item->'difficulty'
    ) order by ordinal
  ), '[]'::jsonb)
  into v_public_questions
  from jsonb_array_elements(v_session.questions) with ordinality as q(item, ordinal);

  return jsonb_build_object(
    'session_id', v_session.id,
    'lesson_id', v_session.lesson_id,
    'created_at', v_session.created_at,
    'time_limit_seconds', v_session.time_limit_seconds,
    'expires_at', v_session.expires_at,
    'server_now', clock_timestamp(),
    'questions', v_public_questions
  );
end;
$$;

revoke all on function public.app_create_course_quiz_session(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_create_course_quiz_session(uuid, text, jsonb) to service_role;

-- Update app_get_active_course_quiz to expose fixed server timer metadata.
create or replace function public.app_get_active_course_quiz(p_lesson text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_session public.course_quiz_sessions;
  v_public_questions jsonb;
  v_expires_at timestamptz;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_lesson is null or p_lesson !~ '^(calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?$' then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_session
  from public.course_quiz_sessions
  where user_id = actor and lesson_id = p_lesson and submitted_at is null
  order by created_at desc
  limit 1;
  if not found then return null; end if;

  v_expires_at := coalesce(
    v_session.expires_at,
    v_session.created_at + make_interval(secs => coalesce(v_session.time_limit_seconds, 1500))
  );

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'question', item->'question',
      'options', item->'options',
      'difficulty', item->'difficulty'
    ) order by ordinal
  ), '[]'::jsonb)
  into v_public_questions
  from jsonb_array_elements(v_session.questions) with ordinality as q(item, ordinal);

  return jsonb_build_object(
    'session_id', v_session.id,
    'lesson_id', v_session.lesson_id,
    'created_at', v_session.created_at,
    'time_limit_seconds', coalesce(v_session.time_limit_seconds, 1500),
    'expires_at', v_expires_at,
    'server_now', clock_timestamp(),
    'questions', v_public_questions
  );
end;
$$;

revoke all on function public.app_get_active_course_quiz(text) from public, anon, authenticated;
grant execute on function public.app_get_active_course_quiz(text) to authenticated;

-- Upgrade app_submit_course_quiz_session:
-- - Accepts null entries in p_answers (for auto-submit on timeout; null grades as false).
-- - Records server duration_seconds & timed_out.
-- - Strictly respects user_learning_consents before storing confidences.
drop function if exists public.app_submit_course_quiz_session(uuid, integer[], text[]);
create or replace function public.app_submit_course_quiz_session(
  p_session uuid,
  p_answers integer[],
  p_confidences text[] default null,
  p_timed_out boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_session public.course_quiz_sessions;
  v_total integer;
  v_correct_count integer := 0;
  v_score integer;
  v_results jsonb := '[]'::jsonb;
  item jsonb;
  idx integer;
  right_answer integer;
  chosen_answer integer;
  chosen_conf text;
  is_correct boolean;
  v_has_consent boolean;
  v_stored_confidences text[] := null;
  v_now timestamptz := clock_timestamp();
  v_limit_seconds integer;
  v_expires_at timestamptz;
  v_duration_seconds integer;
  v_timed_out boolean;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_session is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_session
  from public.course_quiz_sessions
  where id = p_session and user_id = actor
  for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_session.submitted_at is not null then raise exception 'ALREADY_SUBMITTED'; end if;

  v_total := jsonb_array_length(v_session.questions);
  if p_answers is null or coalesce(array_length(p_answers, 1), 0) <> v_total then
    raise exception 'INVALID_INPUT';
  end if;
  if exists (
    select 1 from unnest(p_answers) as a
    where a is not null and (a < 0 or a > 3)
  ) then
    raise exception 'INVALID_INPUT';
  end if;

  if p_confidences is not null then
    if coalesce(array_length(p_confidences, 1), 0) <> v_total then
      raise exception 'INVALID_INPUT';
    end if;
    if exists (
      select 1 from unnest(p_confidences) as c
      where c is not null and c not in ('low', 'medium', 'high')
    ) then
      raise exception 'INVALID_INPUT';
    end if;
  end if;

  v_has_consent := app_private.has_learning_consent(actor);
  if v_has_consent and p_confidences is not null then
    v_stored_confidences := p_confidences;
  end if;

  v_limit_seconds := coalesce(v_session.time_limit_seconds, 1500);
  v_expires_at := coalesce(
    v_session.expires_at,
    v_session.created_at + make_interval(secs => v_limit_seconds)
  );
  v_duration_seconds := least(
    v_limit_seconds,
    greatest(0, floor(extract(epoch from (v_now - v_session.created_at)))::integer)
  );
  v_timed_out := coalesce(p_timed_out, false) or (v_now >= v_expires_at);

  for idx in 0 .. v_total - 1 loop
    item := v_session.questions -> idx;
    right_answer := (item->>'correct')::integer;
    chosen_answer := p_answers[idx + 1];
    chosen_conf := case when v_stored_confidences is not null then v_stored_confidences[idx + 1] else null end;
    is_correct := (chosen_answer is not null and chosen_answer = right_answer);
    if is_correct then v_correct_count := v_correct_count + 1; end if;
    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'correct', is_correct,
      'answer', right_answer,
      'explanation', coalesce(item->>'explanation', ''),
      'difficulty', item->>'difficulty',
      'confidence', chosen_conf
    ));
  end loop;

  v_score := round(100.0 * v_correct_count / v_total);

  update public.course_quiz_sessions
  set answers = p_answers,
      confidences = v_stored_confidences,
      score = v_score,
      passed = (v_score >= 70),
      duration_seconds = v_duration_seconds,
      timed_out = v_timed_out,
      submitted_at = v_now
  where id = v_session.id;

  insert into public.course_progress(user_id, lesson_id, best_score, attempts, passed_at, last_attempt_at)
  values (actor, v_session.lesson_id, v_score, 1, case when v_score >= 70 then v_now end, v_now)
  on conflict (user_id, lesson_id) do update set
    best_score = greatest(public.course_progress.best_score, excluded.best_score),
    attempts = least(public.course_progress.attempts + 1, 1000000),
    passed_at = coalesce(public.course_progress.passed_at, excluded.passed_at),
    last_attempt_at = excluded.last_attempt_at;

  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, app_private.study_today(), v_now)
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'session_id', v_session.id,
    'score', v_score,
    'correct_count', v_correct_count,
    'total', v_total,
    'passed', v_score >= 70,
    'duration_seconds', v_duration_seconds,
    'time_limit_seconds', v_limit_seconds,
    'timed_out', v_timed_out,
    'results', v_results
  );
end;
$$;

revoke all on function public.app_submit_course_quiz_session(uuid, integer[], text[], boolean) from public, anon, authenticated;
grant execute on function public.app_submit_course_quiz_session(uuid, integer[], text[], boolean) to authenticated;

-- Enforce learning consent on app_record_practice (strip confidence keys if not opted in).
create or replace function public.app_record_practice(p_id uuid, p_plan uuid, p_scope text, p_items jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  total integer;
  right_count integer;
  v_items jsonb;
  saved public.practice_attempts;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null or p_scope is null or length(btrim(p_scope)) not between 1 and 200
    or p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 20
    or octet_length(p_items::text) > 80000
  then
    raise exception 'INVALID_INPUT';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) item
    where jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item->'question') is distinct from 'string'
      or length(btrim(item->>'question')) not between 1 and 600
      or jsonb_typeof(item->'options') is distinct from 'array'
      or jsonb_array_length(item->'options') not between 2 and 5
      or exists (
        select 1 from jsonb_array_elements(item->'options') opt
        where jsonb_typeof(opt) <> 'string' or length(btrim(opt #>> '{}')) not between 1 and 300
      )
      or (item->>'correct') !~ '^[0-9]$'
      or (item->>'correct')::integer >= jsonb_array_length(item->'options')
      or (item ? 'explanation' and (jsonb_typeof(item->'explanation') <> 'string' or length(item->>'explanation') > 1000))
      or (item ? 'confidence' and jsonb_typeof(item->'confidence') <> 'null'
        and (jsonb_typeof(item->'confidence') <> 'string' or (item->>'confidence') not in ('low', 'medium', 'high')))
      or not (item ? 'answer')
      or (jsonb_typeof(item->'answer') <> 'null'
        and ((item->>'answer') !~ '^[0-9]$' or (item->>'answer')::integer >= jsonb_array_length(item->'options')))
  ) then
    raise exception 'INVALID_INPUT';
  end if;
  perform 1 from public.learning_plans where id = p_plan and user_id = actor and mode = 'self' for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if app_private.has_learning_consent(actor) then
    v_items := p_items;
  else
    select coalesce(jsonb_agg(item - 'confidence' order by ordinal), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(p_items) with ordinality as elem(item, ordinal);
  end if;

  total := jsonb_array_length(v_items);
  select count(*) into right_count from jsonb_array_elements(v_items) item
    where jsonb_typeof(item->'answer') = 'number' and (item->>'answer')::integer = (item->>'correct')::integer;

  insert into public.practice_attempts(id, user_id, plan_id, scope, total, correct, items)
  values (p_id, actor, p_plan, btrim(p_scope), total, right_count, v_items)
  on conflict (id) do nothing;
  select * into saved from public.practice_attempts where id = p_id and user_id = actor;
  if not found then raise exception 'IDEMPOTENCY_CONFLICT'; end if;

  delete from public.practice_attempts where plan_id = p_plan and id in (
    select id from public.practice_attempts where plan_id = p_plan order by created_at desc, id offset 50
  );
  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, app_private.study_today(), clock_timestamp())
  on conflict (user_id, study_date) do nothing;
  return jsonb_build_object('id', saved.id, 'plan_id', saved.plan_id, 'scope', saved.scope, 'total', saved.total,
    'correct', saved.correct, 'items', saved.items, 'created_at', saved.created_at);
end;
$$;

revoke all on function public.app_record_practice(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_record_practice(uuid, uuid, text, jsonb) to authenticated;

-- 4. One-click save remediation FSRS cards directly from Course Path exams.
create or replace function public.app_save_course_remediation_cards(
  p_subject text,
  p_topic text,
  p_cards jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_subject text := lower(btrim(coalesce(p_subject, '')));
  v_topic text := left(btrim(coalesce(nullif(p_topic, ''), 'Ôn củng cố lộ trình')), 120);
  v_plan_id uuid;
  v_added integer := 0;
  v_today text := to_char(app_private.study_today(), 'YYYY-MM-DD');
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if v_subject not in ('calculus', 'linear-algebra', 'physics') then
    raise exception 'INVALID_SUBJECT';
  end if;
  if p_cards is null or jsonb_typeof(p_cards) <> 'array'
    or jsonb_array_length(p_cards) not between 1 and 20
    or exists (
      select 1 from jsonb_array_elements(p_cards) item
      where jsonb_typeof(item) <> 'object'
        or (item->>'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or jsonb_typeof(item->'front') is distinct from 'string'
        or jsonb_typeof(item->'back') is distinct from 'string'
        or length(btrim(item->>'front')) not between 1 and 500
        or length(btrim(item->>'back')) not between 1 and 1000
    ) then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('remediation_cards:' || actor::text, 0));

  -- Reuse latest self-study plan for this subject, or create a lightweight consolidation plan.
  select lp.id into v_plan_id
  from public.learning_plans lp
  where lp.user_id = actor
    and lp.mode = 'self'
    and lp.content->>'subject' = v_subject
  order by lp.created_at desc, lp.id desc
  limit 1
  for update;

  if v_plan_id is null then
    v_plan_id := gen_random_uuid();
    insert into public.learning_plans (id, user_id, mode, content, revision)
    values (
      v_plan_id,
      actor,
      'self',
      jsonb_build_object(
        'topic', v_topic,
        'subject', v_subject,
        'goal', 'Củng cố các câu hay nhầm và kiến thức còn mơ hồ từ bài kiểm tra tiến trình.',
        'pace', 'steady',
        'documents', '[]'::jsonb,
        'notes', '[]'::jsonb,
        'attempts', '[]'::jsonb,
        'steps', '[]'::jsonb,
        'updatedAt', v_today
      ),
      1
    );
  end if;

  if (select count(*) from public.study_cards where plan_id = v_plan_id) + jsonb_array_length(p_cards) > 500
    or (select count(*) from public.study_cards where user_id = actor) + jsonb_array_length(p_cards) > 5000 then
    raise exception 'CARD_LIMIT';
  end if;

  insert into public.study_cards(id, user_id, plan_id, front, back, high_confidence_lapses)
  select
    (item->>'id')::uuid,
    actor,
    v_plan_id,
    btrim(item->>'front'),
    btrim(item->>'back'),
    case when coalesce((item->>'misconception')::boolean, false) then 1 else 0 end
  from jsonb_array_elements(p_cards) item
  on conflict (id) do nothing;
  get diagnostics v_added = row_count;

  return jsonb_build_object(
    'plan_id', v_plan_id,
    'added', v_added
  );
end;
$$;

revoke all on function public.app_save_course_remediation_cards(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_save_course_remediation_cards(text, text, jsonb) to authenticated;

-- 5. Upgrade app_learning_insights() with consent status, full 2x2 calibration,
--    fragile (low-confidence correct) items, difficulty accuracy, and exam pacing stats.
create or replace function public.app_learning_insights()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := app_private.study_today();
  v_consent jsonb;
  v_has_consent boolean;
  v_calibration jsonb;
  v_fragile jsonb := '[]'::jsonb;
  v_difficulty_stats jsonb;
  v_timing_stats jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  v_consent := public.app_get_learning_consent();
  v_has_consent := coalesce((v_consent->>'personalization_enabled')::boolean, false);

  if v_has_consent then
    with rated as (
      select
        q.item->>'confidence' as conf,
        (jsonb_typeof(q.item->'answer') = 'number' and (q.item->>'answer')::integer = (q.item->>'correct')::integer) as is_right
      from public.practice_attempts pa
      cross join lateral jsonb_array_elements(pa.items) as q(item)
      where pa.user_id = actor
        and (q.item->>'confidence') in ('low', 'medium', 'high')
      union all
      select
        cs.confidences[q.ordinal::integer] as conf,
        coalesce(cs.answers[q.ordinal::integer] = (q.item->>'correct')::integer, false) as is_right
      from public.course_quiz_sessions cs
      cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
      where cs.user_id = actor
        and cs.submitted_at is not null
        and cs.confidences is not null
        and cs.confidences[q.ordinal::integer] in ('low', 'medium', 'high')
    )
    select jsonb_build_object(
      'total_rated', count(*)::integer,
      'high_conf_total', count(*) filter (where conf = 'high')::integer,
      'high_conf_right', count(*) filter (where conf = 'high' and is_right)::integer,
      'high_conf_wrong', count(*) filter (where conf = 'high' and not is_right)::integer,
      'low_conf_total', count(*) filter (where conf = 'low')::integer,
      'low_conf_right', count(*) filter (where conf = 'low' and is_right)::integer,
      'low_conf_wrong', count(*) filter (where conf = 'low' and not is_right)::integer
    ) into v_calibration
    from rated;

    select coalesce(jsonb_agg(row_to_json(fi)), '[]'::jsonb)
    into v_fragile
    from (
      select *
      from (
        select
          cs.id::text || ':' || q.ordinal::text as id,
          'course'::text as source,
          split_part(cs.lesson_id, '.', 1) as subject,
          null::text as scope,
          cs.lesson_id,
          q.item->>'question' as question,
          q.item->'options' as options,
          (q.item->>'correct')::integer as correct,
          cs.answers[q.ordinal::integer] as answer,
          coalesce(q.item->>'explanation', '') as explanation,
          q.item->>'difficulty' as difficulty,
          'low'::text as confidence,
          cs.submitted_at as created_at
        from public.course_quiz_sessions cs
        cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
        where cs.user_id = actor
          and cs.submitted_at is not null
          and cs.confidences is not null
          and cs.confidences[q.ordinal::integer] = 'low'
          and cs.answers[q.ordinal::integer] = (q.item->>'correct')::integer
        union all
        select
          pa.id::text || ':' || q.ordinal::text as id,
          'practice'::text as source,
          coalesce(lp.content->>'subject', 'calculus') as subject,
          pa.scope,
          null::text as lesson_id,
          q.item->>'question' as question,
          q.item->'options' as options,
          (q.item->>'correct')::integer as correct,
          (q.item->>'answer')::integer as answer,
          coalesce(q.item->>'explanation', '') as explanation,
          null::text as difficulty,
          'low'::text as confidence,
          pa.created_at
        from public.practice_attempts pa
        join public.learning_plans lp on lp.id = pa.plan_id and lp.user_id = actor
        cross join lateral jsonb_array_elements(pa.items) with ordinality as q(item, ordinal)
        where pa.user_id = actor
          and (q.item->>'confidence') = 'low'
          and jsonb_typeof(q.item->'answer') = 'number'
          and (q.item->>'answer')::integer = (q.item->>'correct')::integer
      ) combined
      order by combined.created_at desc
      limit 20
    ) fi;
  else
    v_calibration := jsonb_build_object(
      'total_rated', 0,
      'high_conf_total', 0,
      'high_conf_right', 0,
      'high_conf_wrong', 0,
      'low_conf_total', 0,
      'low_conf_right', 0,
      'low_conf_wrong', 0
    );
  end if;

  with graded_course as (
    select
      coalesce(q.item->>'difficulty', 'easy') as difficulty,
      coalesce(cs.answers[q.ordinal::integer] = (q.item->>'correct')::integer, false) as is_right
    from public.course_quiz_sessions cs
    cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
    where cs.user_id = actor
      and cs.submitted_at is not null
  )
  select jsonb_build_object(
    'easy', jsonb_build_object(
      'total', count(*) filter (where difficulty = 'easy')::integer,
      'correct', count(*) filter (where difficulty = 'easy' and is_right)::integer
    ),
    'medium', jsonb_build_object(
      'total', count(*) filter (where difficulty = 'medium')::integer,
      'correct', count(*) filter (where difficulty = 'medium' and is_right)::integer
    ),
    'hard', jsonb_build_object(
      'total', count(*) filter (where difficulty = 'hard')::integer,
      'correct', count(*) filter (where difficulty = 'hard' and is_right)::integer
    )
  )
  into v_difficulty_stats
  from graded_course;

  select jsonb_build_object(
    'completed_exams', count(*)::integer,
    'timed_out_exams', count(*) filter (where timed_out)::integer,
    'avg_duration_seconds', coalesce(round(avg(duration_seconds) filter (where duration_seconds is not null))::integer, 0),
    'time_limit_seconds', 1500
  )
  into v_timing_stats
  from public.course_quiz_sessions
  where user_id = actor
    and submitted_at is not null;

  return jsonb_build_object(
    'today', today,
    'consent', v_consent,
    'calibration', coalesce(v_calibration, jsonb_build_object(
      'total_rated', 0, 'high_conf_total', 0, 'high_conf_right', 0, 'high_conf_wrong', 0,
      'low_conf_total', 0, 'low_conf_right', 0, 'low_conf_wrong', 0
    )),
    'difficulty_stats', v_difficulty_stats,
    'timing_stats', v_timing_stats,
    'fragile_items', v_fragile,
    'progress', coalesce((
      select jsonb_agg(jsonb_build_object(
        'lesson_id', cp.lesson_id,
        'best_score', cp.best_score,
        'attempts', cp.attempts,
        'passed_at', cp.passed_at
      ) order by cp.lesson_id)
      from public.course_progress cp
      where cp.user_id = actor
    ), '[]'::jsonb),
    'practice_mistakes', coalesce((
      select jsonb_agg(row_to_json(pm))
      from (
        select
          pa.id::text || ':' || q.ordinal::text as id,
          'practice'::text as source,
          coalesce(lp.content->>'subject', 'calculus') as subject,
          pa.scope,
          pa.plan_id,
          q.item->>'question' as question,
          q.item->'options' as options,
          (q.item->>'correct')::integer as correct,
          case when jsonb_typeof(q.item->'answer') = 'number' then (q.item->>'answer')::integer else null end as answer,
          coalesce(q.item->>'explanation', '') as explanation,
          case when v_has_consent and (q.item->>'confidence') in ('low', 'medium', 'high')
            then (q.item->>'confidence') else null end as confidence,
          pa.created_at
        from public.practice_attempts pa
        join public.learning_plans lp on lp.id = pa.plan_id and lp.user_id = actor
        cross join lateral jsonb_array_elements(pa.items) with ordinality as q(item, ordinal)
        where pa.user_id = actor
          and (
            jsonb_typeof(q.item->'answer') is distinct from 'number'
            or (q.item->>'answer')::integer is distinct from (q.item->>'correct')::integer
          )
        order by (case when v_has_consent and (q.item->>'confidence') = 'high' then 0 else 1 end), pa.created_at desc, q.ordinal asc
        limit 30
      ) pm
    ), '[]'::jsonb),
    'course_mistakes', coalesce((
      select jsonb_agg(row_to_json(cm))
      from (
        select
          cs.id::text || ':' || q.ordinal::text as id,
          'course'::text as source,
          split_part(cs.lesson_id, '.', 1) as subject,
          cs.lesson_id,
          q.item->>'question' as question,
          q.item->'options' as options,
          (q.item->>'correct')::integer as correct,
          cs.answers[q.ordinal::integer] as answer,
          coalesce(q.item->>'explanation', '') as explanation,
          q.item->>'difficulty' as difficulty,
          case when v_has_consent and cs.confidences is not null and cs.confidences[q.ordinal::integer] in ('low', 'medium', 'high')
            then cs.confidences[q.ordinal::integer] else null end as confidence,
          cs.submitted_at as created_at
        from public.course_quiz_sessions cs
        cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
        where cs.user_id = actor
          and cs.submitted_at is not null
          and cs.answers[q.ordinal::integer] is distinct from (q.item->>'correct')::integer
        order by (case when v_has_consent and cs.confidences is not null and cs.confidences[q.ordinal::integer] = 'high' then 0 else 1 end), cs.submitted_at desc, q.ordinal asc
        limit 30
      ) cm
    ), '[]'::jsonb),
    'weak_cards', coalesce((
      select jsonb_agg(row_to_json(wc))
      from (
        select
          sc.id,
          sc.plan_id,
          coalesce(lp.content->>'topic', '') as topic,
          coalesce(lp.content->>'subject', 'calculus') as subject,
          sc.front,
          sc.back,
          sc.lapses,
          sc.high_confidence_lapses,
          round(sc.difficulty::numeric, 1) as difficulty,
          round(sc.stability::numeric, 1) as stability,
          sc.due_on
        from public.study_cards sc
        join public.learning_plans lp on lp.id = sc.plan_id and lp.user_id = actor
        where sc.user_id = actor
          and (sc.lapses >= 2 or sc.difficulty >= 7.0 or sc.high_confidence_lapses >= 1)
        order by sc.high_confidence_lapses desc, sc.lapses desc, sc.difficulty desc, sc.due_on asc
        limit 25
      ) wc
    ), '[]'::jsonb),
    'card_forecast_7d', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', (today + g.offset_days),
        'due', (
          select count(*)::integer
          from public.study_cards sc
          where sc.user_id = actor
            and (
              (g.offset_days = 0 and sc.due_on <= today)
              or (g.offset_days > 0 and sc.due_on = today + g.offset_days)
            )
        )
      ) order by g.offset_days)
      from generate_series(0, 6) as g(offset_days)
    ), '[]'::jsonb),
    'card_totals', (
      select jsonb_build_object(
        'total', count(*)::integer,
        'due', count(*) filter (where due_on <= today)::integer,
        'learned', count(*) filter (where box >= 3)::integer,
        'avg_stability', coalesce(round(avg(stability) filter (where reviews > 0)::numeric, 1), 0)
      )
      from public.study_cards
      where user_id = actor
    )
  );
end;
$$;
