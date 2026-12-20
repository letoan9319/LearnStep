-- Wave 3: Course section assignments & deadlines, anonymized lecturer class insights,
-- and shared flashcard decks / summaries in study groups with 1-click plan cloning.

-- 1. Tables & RLS
create table if not exists public.section_assignments (
  id uuid primary key default gen_random_uuid(),
  section_id uuid not null references public.course_sections(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(btrim(title)) between 2 and 160),
  description text not null default '' check (length(description) <= 3000),
  week_number smallint check (week_number is null or week_number between 1 and 20),
  due_at timestamptz,
  assignment_type text not null default 'text' check (assignment_type in ('text', 'quiz')),
  quiz_items jsonb not null default '[]'::jsonb,
  max_score smallint not null default 100 check (max_score between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists section_assignments_section_created_idx
  on public.section_assignments (section_id, created_at desc);

alter table public.section_assignments enable row level security;
revoke all on public.section_assignments from public, anon, authenticated;
grant select on public.section_assignments to authenticated;

drop policy if exists section_assignments_read on public.section_assignments;
create policy section_assignments_read
  on public.section_assignments
  for select
  to authenticated
  using (
    app_private.is_admin((select auth.uid()))
    or exists (
      select 1 from public.course_sections s
      where s.id = section_assignments.section_id
        and s.lecturer_id = (select auth.uid())
    )
    or exists (
      select 1 from public.section_enrollments e
      where e.section_id = section_assignments.section_id
        and e.user_id = (select auth.uid())
    )
  );

create table if not exists public.section_assignment_submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.section_assignments(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  answer_text text not null default '' check (length(answer_text) <= 5000),
  quiz_answers jsonb not null default '[]'::jsonb,
  score numeric(5,2) check (score is null or score between 0 and 100),
  correct_count smallint,
  total_questions smallint,
  feedback text not null default '' check (length(feedback) <= 1000),
  submitted_at timestamptz not null default now(),
  graded_at timestamptz,
  graded_by uuid references auth.users(id) on delete set null,
  unique (assignment_id, user_id)
);

create index if not exists section_assignment_submissions_assign_idx
  on public.section_assignment_submissions (assignment_id, submitted_at desc);
create index if not exists section_assignment_submissions_user_idx
  on public.section_assignment_submissions (user_id, submitted_at desc);

alter table public.section_assignment_submissions enable row level security;
revoke all on public.section_assignment_submissions from public, anon, authenticated;
grant select on public.section_assignment_submissions to authenticated;

drop policy if exists section_assignment_submissions_read on public.section_assignment_submissions;
create policy section_assignment_submissions_read
  on public.section_assignment_submissions
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or app_private.is_admin((select auth.uid()))
    or exists (
      select 1
      from public.section_assignments a
      join public.course_sections s on s.id = a.section_id
      where a.id = section_assignment_submissions.assignment_id
        and s.lecturer_id = (select auth.uid())
    )
  );

create table if not exists public.group_shared_resources (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.study_groups(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('flashcards', 'summary')),
  title text not null check (length(btrim(title)) between 2 and 160),
  subject text not null check (subject in ('calculus', 'linear-algebra', 'physics', 'general')),
  topic text not null default '' check (length(topic) <= 160),
  payload jsonb not null default '{}'::jsonb check (octet_length(payload::text) <= 96000),
  clone_count integer not null default 0 check (clone_count >= 0),
  created_at timestamptz not null default now()
);

create index if not exists group_shared_resources_group_created_idx
  on public.group_shared_resources (group_id, created_at desc);

alter table public.group_shared_resources enable row level security;
revoke all on public.group_shared_resources from public, anon, authenticated;
grant select on public.group_shared_resources to authenticated;

drop policy if exists group_shared_resources_read on public.group_shared_resources;
create policy group_shared_resources_read
  on public.group_shared_resources
  for select
  to authenticated
  using (
    app_private.is_admin((select auth.uid()))
    or exists (
      select 1 from public.study_group_members m
      where m.group_id = group_shared_resources.group_id
        and m.user_id = (select auth.uid())
    )
  );

-- 2. Section Assignments RPCs
create or replace function public.app_list_section_assignments(p_section uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_my_role text;
  v_is_admin boolean;
  v_is_lecturer boolean;
  v_is_staff boolean;
  v_enrolled_count integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_section from public.course_sections where id = p_section;
  if not found then raise exception 'NOT_FOUND'; end if;

  v_is_admin := app_private.is_admin(actor);
  v_is_lecturer := v_section.lecturer_id = actor;
  select e.class_role into v_my_role
  from public.section_enrollments e
  where e.section_id = p_section and e.user_id = actor;

  if not v_is_admin and not v_is_lecturer and v_my_role is null then
    raise exception 'FORBIDDEN';
  end if;

  v_is_staff := v_is_admin or v_is_lecturer or coalesce(v_my_role, '') in ('class_monitor', 'vice_monitor');

  select count(*)::integer into v_enrolled_count
  from public.section_enrollments e
  where e.section_id = p_section and e.user_id <> v_section.lecturer_id;

  return coalesce((
    select jsonb_agg(item order by coalesce(a_due, a_created) desc, a_created desc)
    from (
      select
        a.due_at as a_due,
        a.created_at as a_created,
        jsonb_build_object(
          'id', a.id,
          'section_id', a.section_id,
          'created_by', a.created_by,
          'title', a.title,
          'description', a.description,
          'week_number', a.week_number,
          'due_at', a.due_at,
          'assignment_type', a.assignment_type,
          'max_score', a.max_score,
          'created_at', a.created_at,
          'updated_at', a.updated_at,
          'can_manage', (v_is_admin or v_is_lecturer),
          'can_delete', (v_is_admin or v_is_lecturer or (v_is_staff and a.created_by = actor)),
          'submission_count', (
            select count(*)::integer from public.section_assignment_submissions s where s.assignment_id = a.id
          ),
          'enrolled_count', v_enrolled_count,
          'my_submission', (
            select jsonb_build_object(
              'id', s.id,
              'answer_text', s.answer_text,
              'quiz_answers', s.quiz_answers,
              'score', s.score,
              'correct_count', s.correct_count,
              'total_questions', s.total_questions,
              'feedback', s.feedback,
              'submitted_at', s.submitted_at,
              'graded_at', s.graded_at
            )
            from public.section_assignment_submissions s
            where s.assignment_id = a.id and s.user_id = actor
          ),
          'quiz_items', case
            when a.assignment_type <> 'quiz' then '[]'::jsonb
            when v_is_staff or exists (
              select 1 from public.section_assignment_submissions s
              where s.assignment_id = a.id and s.user_id = actor
            ) then a.quiz_items
            else coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'question', q->'question',
                  'options', q->'options'
                ) order by ord
              )
              from jsonb_array_elements(a.quiz_items) with ordinality as t(q, ord)
            ), '[]'::jsonb)
          end
        ) as item
      from public.section_assignments a
      where a.section_id = p_section
    ) sub
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.app_list_section_assignments(uuid) from public, anon, authenticated;
grant execute on function public.app_list_section_assignments(uuid) to authenticated;

create or replace function public.app_create_section_assignment(
  p_section uuid,
  p_title text,
  p_description text default '',
  p_week_number integer default null,
  p_due_at timestamptz default null,
  p_assignment_type text default 'text',
  p_quiz_items jsonb default '[]'::jsonb,
  p_max_score integer default 100
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_my_role text;
  v_title text := btrim(coalesce(p_title, ''));
  v_desc text := btrim(coalesce(p_description, ''));
  v_type text := coalesce(p_assignment_type, 'text');
  v_quiz jsonb := coalesce(p_quiz_items, '[]'::jsonb);
  v_row public.section_assignments;
  v_q jsonb;
  v_correct integer;
  v_opts_len integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_section from public.course_sections where id = p_section;
  if not found then raise exception 'NOT_FOUND'; end if;

  select e.class_role into v_my_role
  from public.section_enrollments e
  where e.section_id = p_section and e.user_id = actor;

  if not (
    v_section.lecturer_id = actor
    or app_private.is_admin(actor)
    or coalesce(v_my_role, '') in ('class_monitor', 'vice_monitor')
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if length(v_title) not between 2 and 160
     or length(v_desc) > 3000
     or v_type not in ('text', 'quiz')
     or p_max_score is null
     or p_max_score not between 1 and 100
     or (p_week_number is not null and p_week_number not between 1 and 20) then
    raise exception 'INVALID_INPUT';
  end if;

  if v_type = 'quiz' then
    if jsonb_typeof(v_quiz) <> 'array' or jsonb_array_length(v_quiz) not between 1 and 20 then
      raise exception 'INVALID_INPUT';
    end if;
    for v_q in select value from jsonb_array_elements(v_quiz) loop
      if jsonb_typeof(v_q) <> 'object'
         or jsonb_typeof(v_q->'question') is distinct from 'string'
         or length(btrim(v_q->>'question')) not between 1 and 600
         or jsonb_typeof(v_q->'options') is distinct from 'array'
         or jsonb_typeof(v_q->'correct') is distinct from 'number' then
        raise exception 'INVALID_INPUT';
      end if;
      v_opts_len := jsonb_array_length(v_q->'options');
      v_correct := (v_q->>'correct')::integer;
      if v_opts_len not between 2 and 5 or v_correct < 0 or v_correct >= v_opts_len then
        raise exception 'INVALID_INPUT';
      end if;
    end loop;
  else
    v_quiz := '[]'::jsonb;
  end if;

  insert into public.section_assignments (
    section_id, created_by, title, description, week_number, due_at, assignment_type, quiz_items, max_score
  )
  values (
    p_section, actor, v_title, v_desc, p_week_number::smallint, p_due_at, v_type, v_quiz, p_max_score::smallint
  )
  returning * into v_row;

  insert into public.notifications (user_id, kind, title, body, group_id, event_key)
  select
    e.user_id,
    'group_message',
    left('Bài tập mới · ' || v_section.code, 120),
    left(v_title || case when p_due_at is not null then ' (Hạn: ' || to_char(p_due_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') || ')' else '' end, 300),
    v_section.group_id,
    'section_assignment:' || v_row.id::text || ':' || e.user_id::text
  from public.section_enrollments e
  where e.section_id = p_section
    and e.user_id <> actor
  on conflict (user_id, event_key) do nothing;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.app_create_section_assignment(uuid, text, text, integer, timestamptz, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.app_create_section_assignment(uuid, text, text, integer, timestamptz, text, jsonb, integer) to authenticated;

create or replace function public.app_delete_section_assignment(p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_assign public.section_assignments;
  v_section public.course_sections;
  v_my_role text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_assignment is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_assign from public.section_assignments where id = p_assignment;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_section from public.course_sections where id = v_assign.section_id;
  select e.class_role into v_my_role
  from public.section_enrollments e
  where e.section_id = v_assign.section_id and e.user_id = actor;

  if not (
    v_section.lecturer_id = actor
    or app_private.is_admin(actor)
    or (v_assign.created_by = actor and coalesce(v_my_role, '') in ('class_monitor', 'vice_monitor'))
  ) then
    raise exception 'FORBIDDEN';
  end if;

  delete from public.section_assignments where id = p_assignment;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke all on function public.app_delete_section_assignment(uuid) from public, anon, authenticated;
grant execute on function public.app_delete_section_assignment(uuid) to authenticated;

create or replace function public.app_submit_section_assignment(
  p_assignment uuid,
  p_answer_text text default '',
  p_quiz_answers jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_assign public.section_assignments;
  v_section public.course_sections;
  v_answer text := btrim(coalesce(p_answer_text, ''));
  v_q_answers jsonb := coalesce(p_quiz_answers, '[]'::jsonb);
  v_total integer := 0;
  v_correct integer := 0;
  v_score numeric(5,2) := null;
  v_graded_at timestamptz := null;
  v_i integer;
  v_user_ans integer;
  v_right_ans integer;
  v_sub public.section_assignment_submissions;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_assignment is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_assign from public.section_assignments where id = p_assignment;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_section from public.course_sections where id = v_assign.section_id;
  if not (
    v_section.lecturer_id = actor
    or app_private.is_admin(actor)
    or exists (
      select 1 from public.section_enrollments e
      where e.section_id = v_assign.section_id and e.user_id = actor
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_assign.assignment_type = 'quiz' then
    v_total := jsonb_array_length(v_assign.quiz_items);
    if jsonb_typeof(v_q_answers) <> 'array' or jsonb_array_length(v_q_answers) <> v_total then
      raise exception 'INVALID_INPUT';
    end if;
    for v_i in 0..(v_total - 1) loop
      v_right_ans := ((v_assign.quiz_items->v_i)->>'correct')::integer;
      if jsonb_typeof(v_q_answers->v_i) = 'number' then
        v_user_ans := (v_q_answers->>v_i)::integer;
        if v_user_ans = v_right_ans then
          v_correct := v_correct + 1;
        end if;
      end if;
    end loop;
    v_score := round((v_correct::numeric / greatest(v_total, 1)) * v_assign.max_score, 2);
    v_graded_at := clock_timestamp();
    v_answer := '';
  else
    if length(v_answer) not between 1 and 5000 then
      raise exception 'INVALID_INPUT';
    end if;
    v_q_answers := '[]'::jsonb;
  end if;

  insert into public.section_assignment_submissions (
    assignment_id, user_id, answer_text, quiz_answers, score, correct_count, total_questions, submitted_at, graded_at
  )
  values (
    p_assignment, actor, v_answer, v_q_answers, v_score,
    case when v_assign.assignment_type = 'quiz' then v_correct::smallint else null end,
    case when v_assign.assignment_type = 'quiz' then v_total::smallint else null end,
    clock_timestamp(), v_graded_at
  )
  on conflict (assignment_id, user_id) do update set
    answer_text = excluded.answer_text,
    quiz_answers = excluded.quiz_answers,
    score = case when v_assign.assignment_type = 'quiz' then excluded.score else section_assignment_submissions.score end,
    correct_count = excluded.correct_count,
    total_questions = excluded.total_questions,
    submitted_at = excluded.submitted_at,
    graded_at = case when v_assign.assignment_type = 'quiz' then excluded.graded_at else section_assignment_submissions.graded_at end
  returning * into v_sub;

  insert into public.study_activity_days (user_id, study_date, first_completed_at)
  values (actor, v_today, clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'submission', to_jsonb(v_sub),
    'quiz_items', v_assign.quiz_items
  );
end;
$$;

revoke all on function public.app_submit_section_assignment(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_submit_section_assignment(uuid, text, jsonb) to authenticated;

create or replace function public.app_list_assignment_submissions(p_assignment uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_assign public.section_assignments;
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_assignment is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_assign from public.section_assignments where id = p_assignment;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_section from public.course_sections where id = v_assign.section_id;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'assignment_id', s.assignment_id,
        'user_id', s.user_id,
        'username', coalesce(p.username, 'Người học'),
        'answer_text', s.answer_text,
        'quiz_answers', s.quiz_answers,
        'score', s.score,
        'correct_count', s.correct_count,
        'total_questions', s.total_questions,
        'feedback', s.feedback,
        'submitted_at', s.submitted_at,
        'graded_at', s.graded_at,
        'is_late', (v_assign.due_at is not null and s.submitted_at > v_assign.due_at)
      ) order by s.submitted_at desc
    )
    from public.section_assignment_submissions s
    left join public.profiles p on p.id = s.user_id
    where s.assignment_id = p_assignment
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.app_list_assignment_submissions(uuid) from public, anon, authenticated;
grant execute on function public.app_list_assignment_submissions(uuid) to authenticated;

create or replace function public.app_grade_assignment_submission(
  p_submission uuid,
  p_score numeric,
  p_feedback text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_sub public.section_assignment_submissions;
  v_assign public.section_assignments;
  v_section public.course_sections;
  v_feedback text := btrim(coalesce(p_feedback, ''));
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_submission is null or p_score is null or length(v_feedback) > 1000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_sub from public.section_assignment_submissions where id = p_submission;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_assign from public.section_assignments where id = v_sub.assignment_id;
  select * into v_section from public.course_sections where id = v_assign.section_id;

  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  if p_score < 0 or p_score > v_assign.max_score then
    raise exception 'INVALID_INPUT';
  end if;

  update public.section_assignment_submissions
  set
    score = round(p_score, 2),
    feedback = v_feedback,
    graded_at = clock_timestamp(),
    graded_by = actor
  where id = p_submission
  returning * into v_sub;

  insert into public.notifications (user_id, kind, title, body, group_id, event_key)
  values (
    v_sub.user_id,
    'group_message',
    left('Đã chấm điểm · ' || v_assign.title, 120),
    left('Điểm của bạn: ' || v_sub.score::text || '/' || v_assign.max_score::text || case when v_feedback <> '' then ' · ' || v_feedback else '' end, 300),
    v_section.group_id,
    'assignment_graded:' || v_sub.id::text || ':' || extract(epoch from clock_timestamp())::bigint::text
  )
  on conflict (user_id, event_key) do nothing;

  return to_jsonb(v_sub);
end;
$$;

revoke all on function public.app_grade_assignment_submission(uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.app_grade_assignment_submission(uuid, numeric, text) to authenticated;

-- 3. Strictly anonymized lecturer class insights
create or replace function public.app_section_class_insights(p_section uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_enrolled_students integer;
  v_active_7d integer;
  v_total_assignments integer;
  v_avg_completion numeric;
  v_avg_score numeric;
  v_assignments jsonb;
  v_missed jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_section from public.course_sections where id = p_section;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  select count(*)::integer into v_enrolled_students
  from public.section_enrollments e
  where e.section_id = p_section and e.user_id <> v_section.lecturer_id;

  select count(distinct e.user_id)::integer into v_active_7d
  from public.section_enrollments e
  join public.study_activity_days d on d.user_id = e.user_id
  where e.section_id = p_section
    and e.user_id <> v_section.lecturer_id
    and d.study_date >= (v_today - 6);

  select
    count(*)::integer,
    round(coalesce(avg(
      case when v_enrolled_students > 0 then (sub_cnt::numeric / v_enrolled_students) * 100 else 0 end
    ), 0), 1),
    round(avg(a_avg_score), 1),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', a_id,
        'title', a_title,
        'week_number', a_week,
        'due_at', a_due,
        'assignment_type', a_type,
        'max_score', a_max,
        'submitted_count', sub_cnt,
        'late_count', late_cnt,
        'completion_rate', round(case when v_enrolled_students > 0 then (sub_cnt::numeric / v_enrolled_students) * 100 else 0 end, 1),
        'avg_score', round(a_avg_score, 1)
      ) order by coalesce(a_due, a_created) desc
    ), '[]'::jsonb)
  into v_total_assignments, v_avg_completion, v_avg_score, v_assignments
  from (
    select
      a.id as a_id,
      a.title as a_title,
      a.week_number as a_week,
      a.due_at as a_due,
      a.created_at as a_created,
      a.assignment_type as a_type,
      a.max_score as a_max,
      count(s.id)::integer as sub_cnt,
      count(s.id) filter (where a.due_at is not null and s.submitted_at > a.due_at)::integer as late_cnt,
      avg(s.score) as a_avg_score
    from public.section_assignments a
    left join public.section_assignment_submissions s
      on s.assignment_id = a.id and s.user_id <> v_section.lecturer_id
    where a.section_id = p_section
    group by a.id
  ) agg;

  select coalesce(jsonb_agg(m_row order by wrong_cnt desc, miss_rate desc), '[]'::jsonb)
  into v_missed
  from (
    select
      wrong_cnt,
      miss_rate,
      jsonb_build_object(
        'assignment_id', a_id,
        'assignment_title', a_title,
        'question', q_text,
        'wrong_count', wrong_cnt,
        'total_attempts', total_cnt,
        'miss_rate', miss_rate
      ) as m_row
    from (
      select
        a.id as a_id,
        a.title as a_title,
        left(q.item->>'question', 240) as q_text,
        count(*) filter (
          where jsonb_typeof(s.quiz_answers->(q.ord::int - 1)) = 'number'
            and (s.quiz_answers->>(q.ord::int - 1))::integer <> (q.item->>'correct')::integer
        )::integer as wrong_cnt,
        count(*)::integer as total_cnt,
        round(
          (count(*) filter (
            where jsonb_typeof(s.quiz_answers->(q.ord::int - 1)) = 'number'
              and (s.quiz_answers->>(q.ord::int - 1))::integer <> (q.item->>'correct')::integer
          )::numeric / greatest(count(*), 1)) * 100,
          1
        ) as miss_rate
      from public.section_assignments a
      join public.section_assignment_submissions s on s.assignment_id = a.id
      cross join lateral jsonb_array_elements(a.quiz_items) with ordinality as q(item, ord)
      where a.section_id = p_section
        and a.assignment_type = 'quiz'
        and s.user_id <> v_section.lecturer_id
        and jsonb_typeof(s.quiz_answers) = 'array'
        and jsonb_array_length(s.quiz_answers) >= q.ord::int
      group by a.id, a.title, q.ord, q.item
      having count(*) filter (
        where jsonb_typeof(s.quiz_answers->(q.ord::int - 1)) = 'number'
          and (s.quiz_answers->>(q.ord::int - 1))::integer <> (q.item->>'correct')::integer
      ) > 0
    ) q_stats
    order by wrong_cnt desc, miss_rate desc
    limit 5
  ) top_q;

  return jsonb_build_object(
    'section_id', p_section,
    'enrolled_students', coalesce(v_enrolled_students, 0),
    'active_students_7d', coalesce(v_active_7d, 0),
    'total_assignments', coalesce(v_total_assignments, 0),
    'avg_completion_rate', coalesce(v_avg_completion, 0),
    'avg_score', v_avg_score,
    'assignments', v_assignments,
    'top_missed_questions', v_missed
  );
end;
$$;

revoke all on function public.app_section_class_insights(uuid) from public, anon, authenticated;
grant execute on function public.app_section_class_insights(uuid) to authenticated;

-- 4. Group Shared Resources (Flashcard Decks & Summaries) with 1-click clone
create or replace function public.app_list_group_resources(p_group uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_group public.study_groups;
  v_is_admin boolean;
  v_is_owner boolean;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_group is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_group from public.study_groups where id = p_group;
  if not found then raise exception 'NOT_FOUND'; end if;

  v_is_admin := app_private.is_admin(actor);
  v_is_owner := v_group.owner_id = actor;

  if not v_is_admin and not exists (
    select 1 from public.study_group_members m
    where m.group_id = p_group and m.user_id = actor
  ) then
    raise exception 'FORBIDDEN';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'group_id', r.group_id,
        'sender_id', r.sender_id,
        'sender_username', coalesce(p.username, 'Người học'),
        'kind', r.kind,
        'title', r.title,
        'subject', r.subject,
        'topic', r.topic,
        'payload', r.payload,
        'clone_count', r.clone_count,
        'card_count', case when jsonb_typeof(r.payload->'cards') = 'array' then jsonb_array_length(r.payload->'cards') else 0 end,
        'note_count', case when jsonb_typeof(r.payload->'notes') = 'array' then jsonb_array_length(r.payload->'notes') else 0 end,
        'can_delete', (r.sender_id = actor or v_is_owner or v_is_admin),
        'created_at', r.created_at
      ) order by r.created_at desc
    )
    from (
      select * from public.group_shared_resources
      where group_id = p_group
      order by created_at desc
      limit 40
    ) r
    left join public.profiles p on p.id = r.sender_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.app_list_group_resources(uuid) from public, anon, authenticated;
grant execute on function public.app_list_group_resources(uuid) to authenticated;

create or replace function public.app_share_group_resource(
  p_group uuid,
  p_kind text,
  p_title text,
  p_subject text,
  p_topic text default '',
  p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_group public.study_groups;
  v_section public.course_sections;
  v_my_role text;
  v_title text := btrim(coalesce(p_title, ''));
  v_topic text := left(btrim(coalesce(p_topic, '')), 160);
  v_row public.group_shared_resources;
  v_username text;
  v_cards jsonb;
  v_summary text;
  v_notes jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_group is null or p_kind is null or p_kind not in ('flashcards', 'summary') then
    raise exception 'INVALID_INPUT';
  end if;
  if length(v_title) not between 2 and 160
     or p_subject is null
     or p_subject not in ('calculus', 'linear-algebra', 'physics', 'general')
     or p_payload is null
     or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 96000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_group from public.study_groups where id = p_group;
  if not found then raise exception 'NOT_FOUND'; end if;

  if not exists (
    select 1 from public.study_group_members m
    where m.group_id = p_group and m.user_id = actor
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_group.kind = 'class_section' then
    select * into v_section from public.course_sections where group_id = p_group;
    if found and v_section.only_staff_can_post then
      select e.class_role into v_my_role
      from public.section_enrollments e
      where e.section_id = v_section.id and e.user_id = actor;
      if not (
        v_section.lecturer_id = actor
        or app_private.is_admin(actor)
        or coalesce(v_my_role, '') in ('class_monitor', 'vice_monitor', 'secretary')
      ) then
        raise exception 'STAFF_ONLY_CHAT';
      end if;
    end if;
  end if;

  if p_kind = 'flashcards' then
    v_cards := p_payload->'cards';
    if jsonb_typeof(v_cards) <> 'array' or jsonb_array_length(v_cards) not between 1 and 50 then
      raise exception 'INVALID_INPUT';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_cards) item
      where jsonb_typeof(item) <> 'object'
        or length(btrim(coalesce(item->>'front', ''))) not between 1 and 500
        or length(btrim(coalesce(item->>'back', ''))) not between 1 and 1000
    ) then
      raise exception 'INVALID_INPUT';
    end if;
  else
    v_summary := btrim(coalesce(p_payload->>'summary', ''));
    v_notes := coalesce(p_payload->'notes', '[]'::jsonb);
    if v_summary = '' and (jsonb_typeof(v_notes) <> 'array' or jsonb_array_length(v_notes) = 0) then
      raise exception 'INVALID_INPUT';
    end if;
  end if;

  insert into public.group_shared_resources (group_id, sender_id, kind, title, subject, topic, payload)
  values (p_group, actor, p_kind, v_title, p_subject, v_topic, p_payload)
  returning * into v_row;

  select username into v_username from public.profiles where id = actor;

  return jsonb_build_object(
    'id', v_row.id,
    'group_id', v_row.group_id,
    'sender_id', v_row.sender_id,
    'sender_username', coalesce(v_username, 'Người học'),
    'kind', v_row.kind,
    'title', v_row.title,
    'subject', v_row.subject,
    'topic', v_row.topic,
    'payload', v_row.payload,
    'clone_count', v_row.clone_count,
    'card_count', case when jsonb_typeof(v_row.payload->'cards') = 'array' then jsonb_array_length(v_row.payload->'cards') else 0 end,
    'note_count', case when jsonb_typeof(v_row.payload->'notes') = 'array' then jsonb_array_length(v_row.payload->'notes') else 0 end,
    'can_delete', true,
    'created_at', v_row.created_at
  );
end;
$$;

revoke all on function public.app_share_group_resource(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_share_group_resource(uuid, text, text, text, text, jsonb) to authenticated;

create or replace function public.app_delete_group_resource(p_resource uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_res public.group_shared_resources;
  v_group public.study_groups;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_resource is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_res from public.group_shared_resources where id = p_resource;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_group from public.study_groups where id = v_res.group_id;

  if not (
    v_res.sender_id = actor
    or v_group.owner_id = actor
    or app_private.is_admin(actor)
    or exists (
      select 1 from public.course_sections s
      where s.group_id = v_res.group_id and s.lecturer_id = actor
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  delete from public.group_shared_resources where id = p_resource;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke all on function public.app_delete_group_resource(uuid) from public, anon, authenticated;
grant execute on function public.app_delete_group_resource(uuid) to authenticated;

create or replace function public.app_clone_group_resource(p_resource uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_res public.group_shared_resources;
  v_plan_id uuid := gen_random_uuid();
  v_subject text;
  v_topic text;
  v_summary text;
  v_notes jsonb := '[]'::jsonb;
  v_content jsonb;
  v_cards_added integer := 0;
  v_new_clones integer;
  v_existing_cards integer;
  v_room integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_resource is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_res from public.group_shared_resources where id = p_resource for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if not app_private.is_admin(actor) and not exists (
    select 1 from public.study_group_members m
    where m.group_id = v_res.group_id and m.user_id = actor
  ) then
    raise exception 'FORBIDDEN';
  end if;

  v_subject := case when v_res.subject = 'general' then 'calculus' else v_res.subject end;
  v_topic := case v_subject
    when 'linear-algebra' then 'Chương 1: Ma trận'
    when 'physics' then 'Chương 1: Động học chất điểm'
    else 'Chương 1: Hàm số và giới hạn'
  end;

  v_summary := left(coalesce(v_res.payload->>'summary', ''), 2000);
  if jsonb_typeof(v_res.payload->'notes') = 'array' then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'text', left(btrim(n_text), 1200),
        'source', null,
        'chunk', null
      )
    ), '[]'::jsonb)
    into v_notes
    from (
      select case
        when jsonb_typeof(elem) = 'string' then elem #>> '{}'
        when jsonb_typeof(elem) = 'object' then coalesce(elem->>'text', '')
        else ''
      end as n_text
      from jsonb_array_elements(v_res.payload->'notes') elem
      limit 24
    ) raw_notes
    where btrim(n_text) <> '';
  end if;

  v_content := jsonb_build_object(
    'subject', v_subject,
    'topic', v_topic,
    'goal', left('Ôn tập từ tài nguyên chia sẻ: ' || v_res.title, 400),
    'baseline', '',
    'schedule', '20 phút mỗi ngày',
    'documents', '[]'::jsonb,
    'notes', v_notes,
    'summary', v_summary,
    'cards', '[]'::jsonb,
    'attempts', '[]'::jsonb,
    'review', '',
    'assessment', ''
  );

  insert into public.learning_plans (id, user_id, mode, content, revision)
  values (v_plan_id, actor, 'self', v_content, 0);

  if v_res.kind = 'flashcards' and jsonb_typeof(v_res.payload->'cards') = 'array' then
    select count(*)::integer into v_existing_cards
    from public.study_cards where user_id = actor;
    v_room := greatest(0, least(50, 5000 - v_existing_cards));
    if v_room > 0 then
      insert into public.study_cards (id, user_id, plan_id, front, back)
      select
        gen_random_uuid(),
        actor,
        v_plan_id,
        left(btrim(card->>'front'), 500),
        left(btrim(card->>'back'), 1000)
      from (
        select item as card
        from jsonb_array_elements(v_res.payload->'cards') item
        where jsonb_typeof(item) = 'object'
          and length(btrim(coalesce(item->>'front', ''))) between 1 and 500
          and length(btrim(coalesce(item->>'back', ''))) between 1 and 1000
        limit v_room
      ) valid_cards;
      get diagnostics v_cards_added = row_count;
    end if;
  end if;

  update public.group_shared_resources
  set clone_count = clone_count + 1
  where id = p_resource
  returning clone_count into v_new_clones;

  return jsonb_build_object(
    'plan_id', v_plan_id,
    'cards_added', v_cards_added,
    'clone_count', v_new_clones
  );
end;
$$;

revoke all on function public.app_clone_group_resource(uuid) from public, anon, authenticated;
grant execute on function public.app_clone_group_resource(uuid) to authenticated;
