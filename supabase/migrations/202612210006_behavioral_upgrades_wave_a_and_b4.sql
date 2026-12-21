-- Wave 1 Behavioral Upgrades (Mục A1-A5 + B4 Exam Countdown Planner)
-- Strict RLS, owner checks, and backwards-compatible RPC upgrades.

-- 1. A2 + A4 schema additions on study_cards & course_quiz_sessions
alter table public.study_cards
  add column if not exists high_confidence_lapses integer not null default 0 check (high_confidence_lapses >= 0),
  add column if not exists occlusion jsonb check (
    occlusion is null or (jsonb_typeof(occlusion) = 'object' and octet_length(occlusion::text) <= 8000)
  );

grant update(front, back, occlusion) on public.study_cards to authenticated;

alter table public.course_quiz_sessions
  add column if not exists confidences text[];

-- Update app_record_practice (exact 4-arg signature) to accept optional confidence per item.
create or replace function public.app_record_practice(p_id uuid, p_plan uuid, p_scope text, p_items jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  total integer;
  right_count integer;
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

  total := jsonb_array_length(p_items);
  select count(*) into right_count from jsonb_array_elements(p_items) item
    where jsonb_typeof(item->'answer') = 'number' and (item->>'answer')::integer = (item->>'correct')::integer;

  insert into public.practice_attempts(id, user_id, plan_id, scope, total, correct, items)
  values (p_id, actor, p_plan, btrim(p_scope), total, right_count, p_items)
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

revoke all on function public.app_record_practice(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.app_record_practice(uuid, uuid, text, jsonb) to authenticated;

-- Upgrade app_submit_course_quiz_session to accept optional confidence array.
drop function if exists public.app_submit_course_quiz_session(uuid, integer[]);
create or replace function public.app_submit_course_quiz_session(
  p_session uuid,
  p_answers integer[],
  p_confidences text[] default null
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

  for idx in 0 .. v_total - 1 loop
    item := v_session.questions -> idx;
    right_answer := (item->>'correct')::integer;
    chosen_answer := p_answers[idx + 1];
    chosen_conf := case when p_confidences is not null then p_confidences[idx + 1] else null end;
    is_correct := coalesce(chosen_answer = right_answer, false);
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
      confidences = p_confidences,
      score = v_score,
      passed = (v_score >= 70),
      submitted_at = now()
  where id = v_session.id;

  insert into public.course_progress(user_id, lesson_id, best_score, attempts, passed_at, last_attempt_at)
  values (actor, v_session.lesson_id, v_score, 1, case when v_score >= 70 then now() end, now())
  on conflict (user_id, lesson_id) do update set
    best_score = greatest(public.course_progress.best_score, excluded.best_score),
    attempts = least(public.course_progress.attempts + 1, 1000000),
    passed_at = coalesce(public.course_progress.passed_at, excluded.passed_at),
    last_attempt_at = excluded.last_attempt_at;

  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, app_private.study_today(), clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'session_id', v_session.id,
    'score', v_score,
    'correct_count', v_correct_count,
    'total', v_total,
    'passed', v_score >= 70,
    'results', v_results
  );
end;
$$;

revoke all on function public.app_submit_course_quiz_session(uuid, integer[], text[]) from public, anon, authenticated;
grant execute on function public.app_submit_course_quiz_session(uuid, integer[], text[]) to authenticated;

-- Update app_add_cards (exact 2-arg signature) to validate and store optional internal occlusion payloads.
create or replace function public.app_add_cards(p_plan uuid, p_cards jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  added integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_plan is null or p_cards is null or jsonb_typeof(p_cards) <> 'array'
    or jsonb_array_length(p_cards) not between 1 and 50
    or exists (
      select 1 from jsonb_array_elements(p_cards) item
      where jsonb_typeof(item) <> 'object'
        or (item->>'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or jsonb_typeof(item->'front') is distinct from 'string'
        or jsonb_typeof(item->'back') is distinct from 'string'
        or length(btrim(item->>'front')) not between 1 and 500
        or length(btrim(item->>'back')) not between 1 and 1000
        or (
          item ? 'occlusion'
          and jsonb_typeof(item->'occlusion') <> 'null'
          and (
            jsonb_typeof(item->'occlusion') <> 'object'
            or octet_length((item->'occlusion')::text) > 8000
            or coalesce((item->'occlusion')->>'imageUrl', '') !~ '^/api/documents/[0-9a-fA-F-]{36}/(figures/[0-9a-fA-F-]{36}|file)$'
            or jsonb_typeof((item->'occlusion')->'masks') is distinct from 'array'
            or jsonb_array_length((item->'occlusion')->'masks') not between 1 and 12
          )
        )
    ) then
    raise exception 'INVALID_INPUT';
  end if;
  perform 1 from public.learning_plans where id = p_plan and user_id = actor and mode = 'self' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if (select count(*) from public.study_cards where plan_id = p_plan) + jsonb_array_length(p_cards) > 500
    or (select count(*) from public.study_cards where user_id = actor) + jsonb_array_length(p_cards) > 5000 then
    raise exception 'CARD_LIMIT';
  end if;
  insert into public.study_cards(id, user_id, plan_id, front, back, occlusion)
  select
    (item->>'id')::uuid,
    actor,
    p_plan,
    btrim(item->>'front'),
    btrim(item->>'back'),
    case when jsonb_typeof(item->'occlusion') = 'object' then item->'occlusion' else null end
  from jsonb_array_elements(p_cards) item
  on conflict (id) do nothing;
  get diagnostics added = row_count;
  return added;
end;
$$;

revoke all on function public.app_add_cards(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.app_add_cards(uuid, jsonb) to authenticated;

-- Upgrade app_review_card to track high-confidence lapses and slightly increase difficulty on hypercorrection events.
drop function if exists public.app_review_card(uuid, text);
create or replace function public.app_review_card(
  p_card uuid,
  p_grade text,
  p_confident boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := app_private.study_today();
  card public.study_cards;
  elapsed double precision := 0.0;
  s_prev double precision;
  d_prev double precision;
  retrievability double precision;
  gain double precision;
  next_d real;
  next_s real;
  interval_days integer;
  next_box smallint;
  next_due date;
  v_high_conf_lapse boolean := coalesce(p_confident, false) and p_grade = 'again';
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_grade is null or p_grade not in ('again', 'hard', 'good') then raise exception 'INVALID_INPUT'; end if;
  select * into card from public.study_cards where id = p_card and user_id = actor for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  d_prev := coalesce(card.difficulty, 5.0)::double precision;
  elapsed := case
    when card.last_reviewed_at is null then 0.0
    else greatest(0.0, extract(epoch from (clock_timestamp() - card.last_reviewed_at)) / 86400.0)
  end;

  if card.reviews = 0 or coalesce(card.stability, 0.0) <= 0.0 then
    if p_grade = 'again' then
      next_d := least(10.0, greatest(1.0, d_prev + 1.2))::real;
      next_s := 0.5;
      interval_days := 0;
    elsif p_grade = 'hard' then
      next_d := least(10.0, greatest(1.0, d_prev + 0.5))::real;
      next_s := 1.2;
      interval_days := 1;
    else
      next_d := least(10.0, greatest(1.0, d_prev - 0.15))::real;
      next_s := 3.0;
      interval_days := 3;
    end if;
  else
    s_prev := greatest(card.stability::double precision, 0.5);
    retrievability := power((1.0 + elapsed / (9.0 * s_prev))::double precision, (-1.0)::double precision);
    if p_grade = 'again' then
      next_d := least(10.0, greatest(1.0, d_prev + 1.1))::real;
      next_s := greatest(0.5, round((s_prev * 0.35)::numeric, 2)::real);
      interval_days := 0;
    elsif p_grade = 'hard' then
      next_d := least(10.0, greatest(1.0, d_prev + 0.45))::real;
      next_s := greatest(1.0, least(365.0, round((s_prev * (1.15 + 0.15 * (1.0 - retrievability)))::numeric, 2)::real));
      interval_days := greatest(1, least(365, round(next_s::numeric)::integer));
    else
      next_d := least(10.0, greatest(1.0, d_prev - 0.25))::real;
      gain := 1.0 + (11.0 - next_d::double precision) * 0.18
        * power(s_prev::double precision, (-0.18)::double precision)
        * (exp((0.8 * (1.0 - retrievability))::double precision) - 0.55);
      next_s := greatest(
        greatest(1.0, s_prev + 1.0)::real,
        least(365.0, round((s_prev * greatest(1.35, gain))::numeric, 2)::real)
      );
      interval_days := greatest(1, least(365, round(next_s::numeric)::integer));
    end if;
  end if;

  if v_high_conf_lapse then
    next_d := least(10.0, next_d + 0.3)::real;
  end if;

  next_d := round(next_d::numeric, 2)::real;
  next_s := round(next_s::numeric, 2)::real;
  next_box := case
    when interval_days = 0 then 1
    when next_s < 3.0 then 1
    when next_s < 7.0 then 2
    when next_s < 16.0 then 3
    when next_s < 35.0 then 4
    else 5
  end;
  next_due := today + interval_days;

  update public.study_cards set
    box = next_box,
    due_on = next_due,
    difficulty = next_d,
    stability = next_s,
    last_interval_days = interval_days,
    reviews = reviews + 1,
    lapses = lapses + case when p_grade = 'again' and card.box > 0 then 1 else 0 end,
    high_confidence_lapses = high_confidence_lapses + case when v_high_conf_lapse then 1 else 0 end,
    last_reviewed_at = clock_timestamp()
  where id = p_card;

  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, today, clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'id', p_card,
    'box', next_box,
    'due_on', next_due,
    'difficulty', next_d,
    'stability', next_s,
    'last_interval_days', interval_days,
    'high_confidence_lapses', card.high_confidence_lapses + case when v_high_conf_lapse then 1 else 0 end
  );
end;
$$;

revoke all on function public.app_review_card(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.app_review_card(uuid, text, boolean) to authenticated;

-- Upgrade app_learning_insights to include confidence calibration & high-confidence errors.
create or replace function public.app_learning_insights()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := app_private.study_today();
  v_calibration jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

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
    'low_conf_right', count(*) filter (where conf = 'low' and is_right)::integer
  ) into v_calibration
  from rated;

  return jsonb_build_object(
    'today', today,
    'calibration', coalesce(v_calibration, jsonb_build_object(
      'total_rated', 0, 'high_conf_total', 0, 'high_conf_right', 0, 'high_conf_wrong', 0, 'low_conf_right', 0
    )),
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
          case when (q.item->>'confidence') in ('low', 'medium', 'high') then (q.item->>'confidence') else null end as confidence,
          pa.created_at
        from public.practice_attempts pa
        join public.learning_plans lp on lp.id = pa.plan_id and lp.user_id = actor
        cross join lateral jsonb_array_elements(pa.items) with ordinality as q(item, ordinal)
        where pa.user_id = actor
          and (
            jsonb_typeof(q.item->'answer') is distinct from 'number'
            or (q.item->>'answer')::integer is distinct from (q.item->>'correct')::integer
          )
        order by (case when (q.item->>'confidence') = 'high' then 0 else 1 end), pa.created_at desc, q.ordinal asc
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
          case when cs.confidences is not null and cs.confidences[q.ordinal::integer] in ('low', 'medium', 'high')
            then cs.confidences[q.ordinal::integer] else null end as confidence,
          cs.submitted_at as created_at
        from public.course_quiz_sessions cs
        cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
        where cs.user_id = actor
          and cs.submitted_at is not null
          and cs.answers[q.ordinal::integer] is distinct from (q.item->>'correct')::integer
        order by (case when cs.confidences is not null and cs.confidences[q.ordinal::integer] = 'high' then 0 else 1 end), cs.submitted_at desc, q.ordinal asc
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

revoke all on function public.app_learning_insights() from public, anon, authenticated;
grant execute on function public.app_learning_insights() to authenticated;

-- List extracted figures from documents accessible to the current user (for Image Occlusion flashcards).
create or replace function public.app_list_document_figures(p_document_ids uuid[])
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_document_ids is null or cardinality(p_document_ids) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(fig_row)
    from (
      select jsonb_build_object(
        'id', f.id,
        'document_id', f.document_id,
        'document_name', d.name,
        'page', (f.page + d.page_offset),
        'caption', coalesce(f.caption, ''),
        'url', '/api/documents/' || f.document_id::text || '/figures/' || f.id::text
      ) as fig_row
      from public.document_figures f
      join app_private.document_index d on d.id = f.document_id
      where (f.document_id = any(p_document_ids) or d.original_id = any(p_document_ids))
        and d.status = 'ready'
        and f.index_version = d.index_version
        and app_private.can_read_original(d.original_id)
      order by d.name asc, (f.page + d.page_offset) asc, f.ordinal asc
      limit 40
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.app_list_document_figures(uuid[]) from public, anon, authenticated;
grant execute on function public.app_list_document_figures(uuid[]) to authenticated;

-- 2. A3: Streak Freeze & 24h Recovery
create table if not exists public.study_streak_freezes (
  user_id uuid not null references auth.users(id) on delete cascade,
  freeze_date date not null,
  kind text not null default 'freeze' check (kind in ('freeze', 'recovery')),
  created_at timestamptz not null default now(),
  primary key (user_id, freeze_date)
);

alter table public.study_streak_freezes enable row level security;
revoke all on public.study_streak_freezes from public, anon, authenticated;
grant select on public.study_streak_freezes to authenticated;

drop policy if exists study_streak_freezes_read_own on public.study_streak_freezes;
create policy study_streak_freezes_read_own
  on public.study_streak_freezes
  for select
  to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.app_get_streak() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  today date := (statement_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_total_days integer;
  v_today_completed boolean;
  v_freezes_used integer;
  v_freezes_available integer;
  v_yesterday_active boolean;
  v_two_days_ago_active boolean;
  v_recoverable_date date := null;
  v_can_recover boolean := false;
  v_recent_recovery boolean := false;
  result jsonb;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;

  select count(*)::integer into v_total_days
  from public.study_activity_days where user_id = u and study_date <= today;

  select exists(
    select 1 from public.study_activity_days where user_id = u and study_date = today
  ) into v_today_completed;

  select count(*)::integer into v_freezes_used
  from public.study_streak_freezes where user_id = u and kind = 'freeze';

  v_freezes_available := greatest(0, least(2, floor(v_total_days / 7.0)::integer - v_freezes_used));

  select exists(
    select 1 from public.study_activity_days where user_id = u and study_date = today - 1
    union all
    select 1 from public.study_streak_freezes where user_id = u and freeze_date = today - 1
  ) into v_yesterday_active;

  select exists(
    select 1 from public.study_activity_days where user_id = u and study_date = today - 2
    union all
    select 1 from public.study_streak_freezes where user_id = u and freeze_date = today - 2
  ) into v_two_days_ago_active;

  if not v_yesterday_active and v_two_days_ago_active then
    v_recoverable_date := today - 1;
    select exists(
      select 1 from public.study_streak_freezes
      where user_id = u and kind = 'recovery' and freeze_date >= today - 14
    ) into v_recent_recovery;
    v_can_recover := v_today_completed and not v_recent_recovery;
  end if;

  with real_days as materialized (
    select study_date from public.study_activity_days where user_id = u and study_date <= today
  ), frozen_days as materialized (
    select freeze_date from public.study_streak_freezes where user_id = u and freeze_date <= today
  ), all_days as materialized (
    select study_date as d from real_days
    union
    select freeze_date as d from frozen_days
  ), numbered as (
    select d, d - (row_number() over(order by d))::integer as island from all_days
  ), runs as (
    select max(d) as last_date, count(*)::integer as length from numbered group by island
  )
  select jsonb_build_object(
    'current', coalesce((select length from runs where last_date >= today - 1 order by last_date desc limit 1), 0),
    'longest', coalesce((select max(length) from runs), 0),
    'total_days', v_total_days,
    'today_completed', v_today_completed,
    'last_study_date', (select max(study_date) from real_days),
    'today', today,
    'timezone', 'Asia/Ho_Chi_Minh',
    'freezes_available', v_freezes_available,
    'recoverable_date', v_recoverable_date,
    'can_recover_today', v_can_recover,
    'week', (select jsonb_agg(jsonb_build_object(
      'date', today - offset_days,
      'completed', exists(select 1 from real_days where study_date = today - offset_days),
      'frozen', exists(select 1 from frozen_days where freeze_date = today - offset_days)
    ) order by offset_days desc) from generate_series(0, 6) as offsets(offset_days))
  ) into result;

  return result;
end;
$$;

revoke all on function public.app_get_streak() from public, anon, authenticated;
grant execute on function public.app_get_streak() to authenticated;

create or replace function public.app_apply_streak_freeze() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_status jsonb;
  v_recoverable text;
  v_available integer;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  v_status := public.app_get_streak();
  v_recoverable := v_status->>'recoverable_date';
  v_available := coalesce((v_status->>'freezes_available')::integer, 0);
  if v_recoverable is null or v_available < 1 then
    raise exception 'FREEZE_UNAVAILABLE';
  end if;

  insert into public.study_streak_freezes(user_id, freeze_date, kind)
  values (u, v_recoverable::date, 'freeze')
  on conflict (user_id, freeze_date) do nothing;

  return public.app_get_streak();
end;
$$;

revoke all on function public.app_apply_streak_freeze() from public, anon, authenticated;
grant execute on function public.app_apply_streak_freeze() to authenticated;

create or replace function public.app_recover_streak() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_status jsonb;
  v_recoverable text;
  v_can_recover boolean;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  v_status := public.app_get_streak();
  v_recoverable := v_status->>'recoverable_date';
  v_can_recover := coalesce((v_status->>'can_recover_today')::boolean, false);
  if v_recoverable is null or not v_can_recover then
    raise exception 'RECOVERY_UNAVAILABLE';
  end if;

  insert into public.study_streak_freezes(user_id, freeze_date, kind)
  values (u, v_recoverable::date, 'recovery')
  on conflict (user_id, freeze_date) do nothing;

  return public.app_get_streak();
end;
$$;

revoke all on function public.app_recover_streak() from public, anon, authenticated;
grant execute on function public.app_recover_streak() to authenticated;

-- 3. B4: Exam Countdown Study Planner
create table if not exists public.study_exam_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject text not null check (subject in ('calculus', 'linear-algebra', 'physics', 'general')),
  title text not null check (length(btrim(title)) between 2 and 120),
  exam_date date not null,
  daily_minutes smallint not null default 25 check (daily_minutes between 10 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists study_exam_targets_user_date_idx
  on public.study_exam_targets (user_id, exam_date asc);

alter table public.study_exam_targets enable row level security;
revoke all on public.study_exam_targets from public, anon, authenticated;
grant select on public.study_exam_targets to authenticated;

drop policy if exists study_exam_targets_read_own on public.study_exam_targets;
create policy study_exam_targets_read_own
  on public.study_exam_targets
  for select
  to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.app_list_exam_targets()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id,
      'subject', t.subject,
      'title', t.title,
      'exam_date', t.exam_date,
      'daily_minutes', t.daily_minutes,
      'created_at', t.created_at,
      'updated_at', t.updated_at
    ) order by t.exam_date asc, t.created_at desc)
    from (
      select * from public.study_exam_targets
      where user_id = u
      order by exam_date asc, created_at desc
      limit 12
    ) t
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.app_list_exam_targets() from public, anon, authenticated;
grant execute on function public.app_list_exam_targets() to authenticated;

create or replace function public.app_upsert_exam_target(
  p_id uuid default null,
  p_subject text default 'calculus',
  p_title text default '',
  p_exam_date date default null,
  p_daily_minutes integer default 25
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_row public.study_exam_targets;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_subject is null or p_subject not in ('calculus', 'linear-algebra', 'physics', 'general')
     or length(v_title) not between 2 and 120
     or p_exam_date is null
     or p_daily_minutes is null or p_daily_minutes not between 10 and 180 then
    raise exception 'INVALID_INPUT';
  end if;

  if p_id is not null then
    update public.study_exam_targets
    set
      subject = p_subject,
      title = v_title,
      exam_date = p_exam_date,
      daily_minutes = p_daily_minutes::smallint,
      updated_at = now()
    where id = p_id and user_id = u
    returning * into v_row;
    if not found then raise exception 'NOT_FOUND'; end if;
  else
    if (select count(*) from public.study_exam_targets where user_id = u) >= 10 then
      raise exception 'EXAM_LIMIT';
    end if;
    insert into public.study_exam_targets(user_id, subject, title, exam_date, daily_minutes)
    values (u, p_subject, v_title, p_exam_date, p_daily_minutes::smallint)
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'subject', v_row.subject,
    'title', v_row.title,
    'exam_date', v_row.exam_date,
    'daily_minutes', v_row.daily_minutes,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke all on function public.app_upsert_exam_target(uuid, text, text, date, integer) from public, anon, authenticated;
grant execute on function public.app_upsert_exam_target(uuid, text, text, date, integer) to authenticated;

create or replace function public.app_delete_exam_target(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_id is null then raise exception 'INVALID_INPUT'; end if;
  delete from public.study_exam_targets where id = p_id and user_id = u;
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke all on function public.app_delete_exam_target(uuid) from public, anon, authenticated;
grant execute on function public.app_delete_exam_target(uuid) to authenticated;
