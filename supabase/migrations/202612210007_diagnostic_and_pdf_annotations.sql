-- Wave 2 Behavioral Upgrades (B3 Course Diagnostic + B2 Page-Anchored PDF Annotations)
-- Strict RLS, original-document access checks, and anonymized class page confusion heatmap.

-- 1. B3: Complete diagnostic placement exam and unlock passed chapters
create or replace function public.app_complete_course_diagnostic(
  p_subject text,
  p_passed_lessons text[],
  p_score integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_lesson text;
  v_count integer := 0;
  v_pattern text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_subject is null or p_subject not in ('calculus', 'linear-algebra', 'physics')
     or p_score is null or p_score not between 0 and 100
     or coalesce(cardinality(p_passed_lessons), 0) > 24 then
    raise exception 'INVALID_INPUT';
  end if;

  v_pattern := '^' || p_subject || '\.c[1-8]\.l[1-3]$';

  if p_passed_lessons is not null and cardinality(p_passed_lessons) > 0 then
    foreach v_lesson in array p_passed_lessons loop
      if v_lesson is null or v_lesson !~ v_pattern then
        raise exception 'INVALID_INPUT';
      end if;

      insert into public.course_progress(user_id, lesson_id, best_score, attempts, passed_at, last_attempt_at)
      values (actor, v_lesson, greatest(70, p_score), 1, now(), now())
      on conflict (user_id, lesson_id) do update set
        best_score = greatest(public.course_progress.best_score, excluded.best_score),
        attempts = least(public.course_progress.attempts + 1, 1000000),
        passed_at = coalesce(public.course_progress.passed_at, excluded.passed_at),
        last_attempt_at = excluded.last_attempt_at;
      v_count := v_count + 1;
    end loop;
  end if;

  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, app_private.study_today(), clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  return jsonb_build_object(
    'subject', p_subject,
    'unlocked_count', v_count,
    'score', p_score
  );
end;
$$;

revoke all on function public.app_complete_course_diagnostic(text, text[], integer) from public, anon, authenticated;
grant execute on function public.app_complete_course_diagnostic(text, text[], integer) to authenticated;

-- 2. B2: Page-anchored collaborative document annotations
create table if not exists public.document_annotations (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  page_number integer not null check (page_number between 1 and 5000),
  quote text not null default '' check (length(quote) <= 300),
  content text not null check (length(btrim(content)) between 1 and 1500),
  kind text not null default 'question' check (kind in ('question', 'note', 'confused')),
  parent_id uuid references public.document_annotations(id) on delete cascade,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists document_annotations_doc_page_idx
  on public.document_annotations (document_id, page_number, created_at desc);

create index if not exists document_annotations_parent_idx
  on public.document_annotations (parent_id);

alter table public.document_annotations enable row level security;
revoke all on public.document_annotations from public, anon, authenticated;
grant select on public.document_annotations to authenticated;

drop policy if exists document_annotations_read on public.document_annotations;
create policy document_annotations_read
  on public.document_annotations
  for select
  to authenticated
  using (app_private.can_read_original(document_id));

create or replace function public.app_list_document_annotations(
  p_document_id uuid,
  p_page integer default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_doc app_private.document_index;
  v_root_id uuid;
  v_can_moderate boolean := false;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_document_id is null then raise exception 'INVALID_INPUT'; end if;
  if p_page is not null and p_page not between 1 and 5000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_doc from app_private.document_index where id = p_document_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_root_id := v_doc.original_id;

  if not app_private.can_read_original(v_root_id) then
    raise exception 'NOT_FOUND';
  end if;

  v_can_moderate := (
    v_doc.user_id = actor
    or app_private.is_admin(actor)
    or exists (
      select 1
      from public.section_documents sd
      join public.course_sections cs on cs.id = sd.section_id
      where sd.document_id = v_root_id and cs.lecturer_id = actor
    )
  );

  return jsonb_build_object(
    'can_moderate', v_can_moderate,
    'page_counts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'page_number', pc.page_number,
        'total', pc.total,
        'confused', pc.confused,
        'unresolved', pc.unresolved
      ) order by pc.page_number asc)
      from (
        select
          a.page_number,
          count(*)::integer as total,
          count(*) filter (where a.kind = 'confused')::integer as confused,
          count(*) filter (where not a.resolved)::integer as unresolved
        from public.document_annotations a
        where a.document_id = v_root_id and a.parent_id is null
        group by a.page_number
      ) pc
    ), '[]'::jsonb),
    'annotations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id,
        'document_id', a.document_id,
        'user_id', a.user_id,
        'username', coalesce(p.username, 'Người học'),
        'page_number', a.page_number,
        'quote', a.quote,
        'content', a.content,
        'kind', a.kind,
        'parent_id', a.parent_id,
        'resolved', a.resolved,
        'created_at', a.created_at,
        'can_resolve', (a.user_id = actor or v_can_moderate),
        'can_delete', (a.user_id = actor or v_can_moderate)
      ) order by a.page_number asc, a.created_at asc)
      from public.document_annotations a
      left join public.profiles p on p.id = a.user_id
      where a.document_id = v_root_id
        and (p_page is null or a.page_number = p_page)
      limit 300
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.app_list_document_annotations(uuid, integer) from public, anon, authenticated;
grant execute on function public.app_list_document_annotations(uuid, integer) to authenticated;

create or replace function public.app_create_document_annotation(
  p_document_id uuid,
  p_page_number integer,
  p_content text,
  p_quote text default '',
  p_kind text default 'question',
  p_parent_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_doc app_private.document_index;
  v_root_id uuid;
  v_parent public.document_annotations;
  v_page integer := p_page_number;
  v_content text := btrim(coalesce(p_content, ''));
  v_quote text := btrim(coalesce(p_quote, ''));
  v_kind text := coalesce(p_kind, 'question');
  v_row public.document_annotations;
  v_username text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_document_id is null
     or v_kind not in ('question', 'note', 'confused')
     or length(v_content) not between 1 and 1500
     or length(v_quote) > 300 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_doc from app_private.document_index where id = p_document_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_root_id := v_doc.original_id;

  if not app_private.can_read_original(v_root_id) then
    raise exception 'NOT_FOUND';
  end if;

  if p_parent_id is not null then
    select * into v_parent
    from public.document_annotations
    where id = p_parent_id and document_id = v_root_id and parent_id is null;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_page := v_parent.page_number;
    v_quote := '';
  else
    if v_page is null or v_page not between 1 and 5000 then
      raise exception 'INVALID_INPUT';
    end if;
  end if;

  insert into public.document_annotations(document_id, user_id, page_number, quote, content, kind, parent_id)
  values (v_root_id, actor, v_page, v_quote, v_content, v_kind, p_parent_id)
  returning * into v_row;

  insert into public.study_activity_days(user_id, study_date, first_completed_at)
  values (actor, app_private.study_today(), clock_timestamp())
  on conflict (user_id, study_date) do nothing;

  select coalesce(username, 'Người học') into v_username from public.profiles where id = actor;

  return jsonb_build_object(
    'id', v_row.id,
    'document_id', v_row.document_id,
    'user_id', v_row.user_id,
    'username', coalesce(v_username, 'Người học'),
    'page_number', v_row.page_number,
    'quote', v_row.quote,
    'content', v_row.content,
    'kind', v_row.kind,
    'parent_id', v_row.parent_id,
    'resolved', v_row.resolved,
    'created_at', v_row.created_at,
    'can_resolve', true,
    'can_delete', true
  );
end;
$$;

revoke all on function public.app_create_document_annotation(uuid, integer, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.app_create_document_annotation(uuid, integer, text, text, text, uuid) to authenticated;

create or replace function public.app_toggle_annotation_resolved(
  p_annotation_id uuid,
  p_resolved boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_row public.document_annotations;
  v_doc app_private.document_index;
  v_can_moderate boolean := false;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_annotation_id is null or p_resolved is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_row from public.document_annotations where id = p_annotation_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_doc from app_private.document_index where id = v_row.document_id;
  v_can_moderate := (
    coalesce(v_doc.user_id, actor) = actor and found
    or app_private.is_admin(actor)
    or exists (
      select 1
      from public.section_documents sd
      join public.course_sections cs on cs.id = sd.section_id
      where sd.document_id = v_row.document_id and cs.lecturer_id = actor
    )
  );

  if v_row.user_id <> actor and not v_can_moderate then
    raise exception 'FORBIDDEN';
  end if;

  update public.document_annotations
  set resolved = p_resolved
  where id = p_annotation_id;

  return jsonb_build_object('id', p_annotation_id, 'resolved', p_resolved);
end;
$$;

revoke all on function public.app_toggle_annotation_resolved(uuid, boolean) from public, anon, authenticated;
grant execute on function public.app_toggle_annotation_resolved(uuid, boolean) to authenticated;

create or replace function public.app_delete_document_annotation(p_annotation_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_row public.document_annotations;
  v_doc app_private.document_index;
  v_can_moderate boolean := false;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_annotation_id is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_row from public.document_annotations where id = p_annotation_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_doc from app_private.document_index where id = v_row.document_id;
  v_can_moderate := (
    coalesce(v_doc.user_id, actor) = actor and found
    or app_private.is_admin(actor)
    or exists (
      select 1
      from public.section_documents sd
      join public.course_sections cs on cs.id = sd.section_id
      where sd.document_id = v_row.document_id and cs.lecturer_id = actor
    )
  );

  if v_row.user_id <> actor and not v_can_moderate then
    raise exception 'FORBIDDEN';
  end if;

  delete from public.document_annotations where id = p_annotation_id;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke all on function public.app_delete_document_annotation(uuid) from public, anon, authenticated;
grant execute on function public.app_delete_document_annotation(uuid) to authenticated;

-- 3. Extend anonymized lecturer class insights with Page Confusion Heatmap (hot_document_pages)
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
  v_hot_pages jsonb;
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'document_id', hp.document_id,
    'document_name', hp.document_name,
    'page_number', hp.page_number,
    'total_count', hp.total_count,
    'confused_count', hp.confused_count,
    'unresolved_count', hp.unresolved_count
  ) order by hp.confused_count desc, hp.unresolved_count desc, hp.total_count desc), '[]'::jsonb)
  into v_hot_pages
  from (
    select
      a.document_id,
      coalesce(d.name, 'Tài liệu học phần') as document_name,
      a.page_number,
      count(*)::integer as total_count,
      count(*) filter (where a.kind = 'confused')::integer as confused_count,
      count(*) filter (where not a.resolved)::integer as unresolved_count
    from public.section_documents sd
    join public.document_annotations a on a.document_id = sd.document_id
    left join app_private.document_index d on d.id = a.document_id
    where sd.section_id = p_section
      and a.parent_id is null
      and a.user_id <> v_section.lecturer_id
    group by a.document_id, d.name, a.page_number
    order by confused_count desc, unresolved_count desc, total_count desc
    limit 8
  ) hp;

  return jsonb_build_object(
    'section_id', p_section,
    'enrolled_students', coalesce(v_enrolled_students, 0),
    'active_students_7d', coalesce(v_active_7d, 0),
    'total_assignments', coalesce(v_total_assignments, 0),
    'avg_completion_rate', coalesce(v_avg_completion, 0),
    'avg_score', v_avg_score,
    'assignments', v_assignments,
    'top_missed_questions', v_missed,
    'hot_document_pages', v_hot_pages
  );
end;
$$;

revoke all on function public.app_section_class_insights(uuid) from public, anon, authenticated;
grant execute on function public.app_section_class_insights(uuid) to authenticated;
