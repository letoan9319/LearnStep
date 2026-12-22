-- Restrict notifications to incoming messages only (study groups, class sections,
-- lecturer class announcements, and direct messages), include clear sender/source
-- provenance and ~120-char previews, group consecutive notifications per thread/group
-- with an unread counter, and remove legacy non-message notifications.

-- 1. Add provenance and grouping columns to public.notifications
alter table public.notifications
  add column if not exists unread_count integer not null default 1,
  add column if not exists sender_name text,
  add column if not exists source_name text,
  add column if not exists source_type text;

alter table public.notifications
  drop constraint if exists notifications_unread_count_check,
  add constraint notifications_unread_count_check check (unread_count >= 1),
  drop constraint if exists notifications_source_type_check,
  add constraint notifications_source_type_check check (
    source_type is null or source_type in ('group', 'class_section', 'class_announcement', 'direct')
  );

-- 2. Remove non-message triggers (document processing and AI chat lifecycle)
drop trigger if exists notify_document_status on public.documents;
drop trigger if exists notify_chat_status on public.jobs;
drop trigger if exists notify_chat_interrupted on public.messages;

drop function if exists app_private.notify_document_status();
drop function if exists app_private.notify_chat_status();
drop function if exists app_private.notify_chat_interrupted();

-- 3. Shared preview formatter (~120 chars, handles images and stickers)
create or replace function app_private.format_message_preview(
  p_content text,
  p_has_image boolean,
  p_sticker text
) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_clean text := btrim(regexp_replace(coalesce(p_content, ''), '\s+', ' ', 'g'));
  v_preview text;
begin
  if p_sticker is not null then
    return '[Sticker]';
  end if;
  if length(v_clean) > 120 then
    v_preview := left(v_clean, 119) || '…';
  else
    v_preview := v_clean;
  end if;
  if coalesce(p_has_image, false) then
    if v_preview = '' then
      return '[Hình ảnh]';
    end if;
    return left('[Hình ảnh] ' || v_preview, 140);
  end if;
  return v_preview;
end;
$$;
revoke all on function app_private.format_message_preview(text, boolean, text) from public, anon, authenticated;

-- 4. Grouped group/class-section/announcement message notifications with provenance
create or replace function app_private.notify_group_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_group_name text;
  v_group_kind text;
  v_section_code text;
  v_username text;
  v_sender text;
  v_is_announcement boolean;
  v_raw_content text;
  v_source_name text;
  v_source_type text;
  v_title text;
  v_body text;
begin
  select g.name, g.kind
    into v_group_name, v_group_kind
  from public.study_groups g
  where g.id = new.group_id;

  select cs.code
    into v_section_code
  from public.course_sections cs
  where cs.group_id = new.group_id
  limit 1;

  select nullif(btrim(p.username), '')
    into v_username
  from public.profiles p
  where p.id = new.user_id;

  v_sender := case when v_username is not null then '@' || v_username else 'Bạn học' end;
  v_source_name := coalesce(nullif(btrim(v_group_name), ''), 'Nhóm học tập');
  v_is_announcement := coalesce(new.content, '') like '[Thông báo lớp]%';

  if v_is_announcement then
    v_source_type := 'class_announcement';
    v_raw_content := btrim(regexp_replace(new.content, '^\[Thông báo lớp\]\s*', ''));
    v_title := left('Thông báo lớp ' || coalesce(nullif(btrim(v_section_code), ''), v_source_name) || ' · ' || v_sender, 120);
  elsif v_group_kind = 'class_section' or v_section_code is not null then
    v_source_type := 'class_section';
    v_raw_content := new.content;
    v_title := left(v_source_name || ' · ' || v_sender, 120);
  else
    v_source_type := 'group';
    v_raw_content := new.content;
    v_title := left(v_source_name || ' · ' || v_sender, 120);
  end if;

  v_body := left(app_private.format_message_preview(v_raw_content, new.image_data is not null, new.sticker_id), 300);

  insert into public.notifications(
    user_id, kind, title, body, group_id, sender_name, source_name, source_type, unread_count, created_at, read_at, event_key
  )
  select
    m.user_id,
    'group_message',
    v_title,
    v_body,
    new.group_id,
    v_sender,
    v_source_name,
    v_source_type,
    1,
    clock_timestamp(),
    null,
    'group_thread:' || new.group_id::text
  from public.study_group_members m
  where m.group_id = new.group_id and m.user_id <> new.user_id
  on conflict (user_id, event_key) do update set
    title = excluded.title,
    body = excluded.body,
    group_id = excluded.group_id,
    sender_name = excluded.sender_name,
    source_name = excluded.source_name,
    source_type = excluded.source_type,
    unread_count = case
      when public.notifications.read_at is null then public.notifications.unread_count + 1
      else 1
    end,
    created_at = excluded.created_at,
    read_at = null;

  return new;
end;
$$;
revoke all on function app_private.notify_group_message() from public, anon, authenticated;

-- 5. Grouped direct message notifications with sender provenance
create or replace function app_private.notify_direct_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  v_username text;
  v_sender text;
  v_title text;
  v_body text;
begin
  select case when t.user_low = new.sender_id then t.user_high else t.user_low end
    into recipient
  from public.direct_threads t
  where t.id = new.thread_id;

  if recipient is null or recipient = new.sender_id then
    return new;
  end if;

  select nullif(btrim(p.username), '')
    into v_username
  from public.profiles p
  where p.id = new.sender_id;

  v_sender := case when v_username is not null then '@' || v_username else 'Bạn học' end;
  v_title := left(v_sender || ' nhắn riêng cho bạn', 120);
  v_body := left(app_private.format_message_preview(new.content, new.image_data is not null, new.sticker_id), 300);

  insert into public.notifications(
    user_id, kind, title, body, direct_thread_id, sender_name, source_name, source_type, unread_count, created_at, read_at, event_key
  )
  values (
    recipient,
    'direct_message',
    v_title,
    v_body,
    new.thread_id,
    v_sender,
    v_sender,
    'direct',
    1,
    clock_timestamp(),
    null,
    'dm_thread:' || new.thread_id::text
  )
  on conflict (user_id, event_key) do update set
    title = excluded.title,
    body = excluded.body,
    direct_thread_id = excluded.direct_thread_id,
    sender_name = excluded.sender_name,
    source_name = excluded.source_name,
    source_type = excluded.source_type,
    unread_count = case
      when public.notifications.read_at is null then public.notifications.unread_count + 1
      else 1
    end,
    created_at = excluded.created_at,
    read_at = null;

  return new;
end;
$$;
revoke all on function app_private.notify_direct_message() from public, anon, authenticated;

-- 6. Remove non-message notifications from section RPCs; deduplicate class announcement notifications
create or replace function public.app_add_section_members(
  p_section uuid,
  p_usernames text[],
  p_class_role text default 'student'
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_my_role text;
  v_can_manage boolean;
  v_effective_role text := coalesce(p_class_role, 'student');
  v_raw text;
  v_username text;
  v_target_id uuid;
  v_added text[] := '{}'::text[];
  v_already text[] := '{}'::text[];
  v_not_found text[] := '{}'::text[];
  v_count integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null or p_usernames is null or cardinality(p_usernames) not between 1 and 50 then
    raise exception 'INVALID_INPUT';
  end if;
  if v_effective_role not in ('student', 'secretary', 'vice_monitor', 'class_monitor') then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  v_can_manage := v_section.lecturer_id = actor or app_private.is_admin(actor);
  select class_role into v_my_role
  from public.section_enrollments where section_id = p_section and user_id = actor;

  if not v_can_manage and coalesce(v_my_role, 'student') not in ('class_monitor', 'vice_monitor') then
    raise exception 'FORBIDDEN';
  end if;
  if not v_can_manage then
    v_effective_role := 'student';
  end if;

  select count(*)::int into v_count
  from public.section_enrollments where section_id = p_section;

  foreach v_raw in array p_usernames loop
    v_username := btrim(coalesce(v_raw, ''));
    if v_username = '' then continue; end if;

    select p.id into v_target_id
    from public.profiles p
    where lower(p.username) = lower(v_username)
    limit 1;

    if v_target_id is null then
      v_not_found := array_append(v_not_found, v_username);
      continue;
    end if;

    if exists (
      select 1 from public.section_enrollments
      where section_id = p_section and user_id = v_target_id
    ) then
      insert into public.study_group_members(group_id, user_id)
      values (v_section.group_id, v_target_id)
      on conflict (group_id, user_id) do nothing;
      v_already := array_append(v_already, v_username);
      continue;
    end if;

    if v_count >= 200 then
      raise exception 'SECTION_FULL';
    end if;

    insert into public.section_enrollments(section_id, user_id, class_role, added_by)
    values (p_section, v_target_id, v_effective_role, actor);

    insert into public.study_group_members(group_id, user_id)
    values (v_section.group_id, v_target_id)
    on conflict (group_id, user_id) do nothing;

    v_count := v_count + 1;
    v_added := array_append(v_added, v_username);
  end loop;

  return jsonb_build_object(
    'added', v_added,
    'already_enrolled', v_already,
    'not_found', v_not_found,
    'section', app_private.section_json(p_section)
  );
end;
$$;
revoke all on function public.app_add_section_members(uuid, text[], text) from public, anon, authenticated;
grant execute on function public.app_add_section_members(uuid, text[], text) to authenticated;

create or replace function public.app_post_section_announcement(
  p_section uuid,
  p_title text,
  p_content text,
  p_key uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_my_role text;
  v_title text := btrim(coalesce(p_title, ''));
  v_content text := btrim(coalesce(p_content, ''));
  v_full text;
  v_msg public.study_group_messages;
  v_pinned_count integer;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null or p_key is null
     or length(v_title) not between 2 and 100
     or length(v_content) not between 2 and 1800 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  select class_role into v_my_role
  from public.section_enrollments where section_id = p_section and user_id = actor;

  if v_section.lecturer_id <> actor
     and not app_private.is_admin(actor)
     and coalesce(v_my_role, 'student') not in ('class_monitor', 'vice_monitor') then
    raise exception 'FORBIDDEN';
  end if;

  -- Ensure actor and all enrolled class members are in the linked group before inserting,
  -- so the notify_group_message trigger notifies everyone once without duplicates.
  insert into public.study_group_members(group_id, user_id)
  values (v_section.group_id, actor)
  on conflict (group_id, user_id) do nothing;

  insert into public.study_group_members(group_id, user_id)
  select v_section.group_id, se.user_id
  from public.section_enrollments se
  where se.section_id = p_section
  on conflict (group_id, user_id) do nothing;

  v_full := left('[Thông báo lớp] ' || v_title || E'\n\n' || v_content, 2000);

  select * into v_msg from public.study_group_messages where user_id = actor and key = p_key;
  if found then
    return app_private.group_message_json(v_msg.id);
  end if;

  insert into public.study_group_messages(group_id, user_id, content, key)
  values (v_section.group_id, actor, v_full, p_key)
  returning * into v_msg;

  select count(*)::int into v_pinned_count
  from public.study_group_messages
  where group_id = v_section.group_id and pinned_at is not null and deleted_at is null;
  if v_pinned_count < 5 then
    update public.study_group_messages
    set pinned_at = clock_timestamp(), pinned_by = actor
    where id = v_msg.id;
  end if;

  return app_private.group_message_json(v_msg.id);
end;
$$;
revoke all on function public.app_post_section_announcement(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.app_post_section_announcement(uuid, text, text, uuid) to authenticated;

create or replace function public.app_attach_section_document(
  p_section uuid,
  p_document_id uuid,
  p_week_number integer default null,
  p_tags text[] default '{}'::text[],
  p_note text default '',
  p_pinned boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_doc public.documents;
  v_note text := btrim(coalesce(p_note, ''));
  v_tags text[] := app_private.normalize_section_tags(p_tags);
  v_link_id uuid;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null or p_document_id is null
     or (p_week_number is not null and p_week_number not between 1 and 20)
     or length(v_note) > 2000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_doc from public.documents
  where id = p_document_id and status <> 'deleted' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_doc.user_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  insert into public.section_documents(
    section_id, document_id, week_number, tags, note, pinned, uploaded_by
  )
  values (
    p_section, p_document_id, p_week_number, v_tags, v_note, coalesce(p_pinned, false), actor
  )
  on conflict (section_id, document_id) do update set
    week_number = excluded.week_number,
    tags = excluded.tags,
    note = excluded.note,
    pinned = excluded.pinned,
    updated_at = clock_timestamp()
  returning id into v_link_id;

  return (
    select jsonb_build_object(
      'id', sd.id,
      'section_id', sd.section_id,
      'section_code', v_section.code,
      'section_title', v_section.title,
      'section_semester', v_section.semester,
      'lecturer_id', v_section.lecturer_id,
      'lecturer_username', coalesce(lp.username, 'Giảng viên'),
      'document_id', sd.document_id,
      'name', v_doc.name,
      'subject', v_doc.subject,
      'file_type', v_doc.file_type,
      'size_bytes', v_doc.size_bytes,
      'status', v_doc.status,
      'page_count', null,
      'error', v_doc.error,
      'week_number', sd.week_number,
      'tags', sd.tags,
      'note', sd.note,
      'pinned', sd.pinned,
      'sort_order', sd.sort_order,
      'uploaded_by', sd.uploaded_by,
      'created_at', sd.created_at,
      'updated_at', sd.updated_at,
      'can_edit', true
    )
    from public.section_documents sd
    left join public.profiles lp on lp.id = v_section.lecturer_id
    where sd.id = v_link_id
  );
end;
$$;
revoke all on function public.app_attach_section_document(uuid, uuid, integer, text[], text, boolean) from public, anon, authenticated;
grant execute on function public.app_attach_section_document(uuid, uuid, integer, text[], text, boolean) to authenticated;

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

  return to_jsonb(v_row);
end;
$$;
revoke all on function public.app_create_section_assignment(uuid, text, text, integer, timestamptz, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.app_create_section_assignment(uuid, text, text, integer, timestamptz, text, jsonb, integer) to authenticated;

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

  return to_jsonb(v_sub);
end;
$$;
revoke all on function public.app_grade_assignment_submission(uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.app_grade_assignment_submission(uuid, numeric, text) to authenticated;

-- 7. Delete legacy non-message notifications and consolidate existing message rows
delete from public.notifications
where kind not in ('group_message', 'direct_message')
   or event_key like 'section_add:%'
   or event_key like 'section_doc:%'
   or event_key like 'section_assignment:%'
   or event_key like 'assignment_graded:%'
   or (kind = 'group_message' and group_id is null)
   or (kind = 'direct_message' and direct_thread_id is null);

-- Consolidate legacy per-message group notifications into one grouped row per (user_id, group_id)
with grouped_legacy as (
  select
    n.user_id,
    n.group_id,
    greatest(1, count(*) filter (where n.read_at is null))::integer as unread_cnt,
    bool_or(n.read_at is null) as has_unread,
    max(n.created_at) as latest_at,
    max(n.read_at) as latest_read_at
  from public.notifications n
  where n.kind = 'group_message'
    and n.group_id is not null
    and n.event_key not like 'group_thread:%'
  group by n.user_id, n.group_id
),
enriched as (
  select
    gl.user_id,
    gl.group_id,
    gl.unread_cnt,
    gl.has_unread,
    gl.latest_at,
    gl.latest_read_at,
    coalesce(nullif(btrim(g.name), ''), 'Nhóm học tập') as src_name,
    g.kind as grp_kind,
    cs.code as sec_code,
    lm.content as msg_content,
    (lm.image_data is not null) as msg_has_image,
    lm.sticker_id as msg_sticker,
    case when nullif(btrim(lp.username), '') is not null then '@' || btrim(lp.username) else 'Bạn học' end as sender_disp
  from grouped_legacy gl
  left join public.study_groups g on g.id = gl.group_id
  left join public.course_sections cs on cs.group_id = gl.group_id
  left join lateral (
    select m.user_id, m.content, m.image_data, m.sticker_id
    from public.study_group_messages m
    where m.group_id = gl.group_id and m.user_id <> gl.user_id and m.deleted_at is null
    order by m.created_at desc, m.id desc
    limit 1
  ) lm on true
  left join public.profiles lp on lp.id = lm.user_id
)
insert into public.notifications(
  user_id, kind, title, body, group_id, sender_name, source_name, source_type, unread_count, created_at, read_at, event_key
)
select
  e.user_id,
  'group_message',
  case
    when coalesce(e.msg_content, '') like '[Thông báo lớp]%' then
      left('Thông báo lớp ' || coalesce(nullif(btrim(e.sec_code), ''), e.src_name) || ' · ' || e.sender_disp, 120)
    else
      left(e.src_name || ' · ' || e.sender_disp, 120)
  end,
  case
    when e.msg_content is not null or e.msg_has_image or e.msg_sticker is not null then
      left(
        app_private.format_message_preview(
          case
            when coalesce(e.msg_content, '') like '[Thông báo lớp]%'
              then btrim(regexp_replace(e.msg_content, '^\[Thông báo lớp\]\s*', ''))
            else e.msg_content
          end,
          e.msg_has_image,
          e.msg_sticker
        ),
        300
      )
    else 'Có tin nhắn mới trong ' || e.src_name
  end,
  e.group_id,
  e.sender_disp,
  e.src_name,
  case
    when coalesce(e.msg_content, '') like '[Thông báo lớp]%' then 'class_announcement'
    when e.grp_kind = 'class_section' or e.sec_code is not null then 'class_section'
    else 'group'
  end,
  case when e.has_unread then e.unread_cnt else 1 end,
  e.latest_at,
  case when e.has_unread then null else e.latest_read_at end,
  'group_thread:' || e.group_id::text
from enriched e
on conflict (user_id, event_key) do update set
  unread_count = case
    when excluded.read_at is null and public.notifications.read_at is null
      then public.notifications.unread_count + excluded.unread_count
    when excluded.read_at is null
      then excluded.unread_count
    else public.notifications.unread_count
  end,
  read_at = case
    when excluded.read_at is null or public.notifications.read_at is null then null
    else greatest(public.notifications.read_at, excluded.read_at)
  end,
  created_at = greatest(public.notifications.created_at, excluded.created_at);

delete from public.notifications
where kind = 'group_message'
  and event_key not like 'group_thread:%';

-- Consolidate legacy per-message direct notifications into one grouped row per (user_id, direct_thread_id)
with dm_legacy as (
  select
    n.user_id,
    n.direct_thread_id,
    greatest(1, count(*) filter (where n.read_at is null))::integer as unread_cnt,
    bool_or(n.read_at is null) as has_unread,
    max(n.created_at) as latest_at,
    max(n.read_at) as latest_read_at
  from public.notifications n
  where n.kind = 'direct_message'
    and n.direct_thread_id is not null
    and n.event_key not like 'dm_thread:%'
  group by n.user_id, n.direct_thread_id
),
dm_enriched as (
  select
    dl.user_id,
    dl.direct_thread_id,
    dl.unread_cnt,
    dl.has_unread,
    dl.latest_at,
    dl.latest_read_at,
    lm.content as msg_content,
    (lm.image_data is not null) as msg_has_image,
    lm.sticker_id as msg_sticker,
    case
      when nullif(btrim(peer_p.username), '') is not null then '@' || btrim(peer_p.username)
      else 'Bạn học'
    end as sender_disp
  from dm_legacy dl
  left join public.direct_threads dt on dt.id = dl.direct_thread_id
  left join public.profiles peer_p on peer_p.id = case
    when dt.user_low = dl.user_id then dt.user_high
    else dt.user_low
  end
  left join lateral (
    select m.content, m.image_data, m.sticker_id
    from public.direct_messages m
    where m.thread_id = dl.direct_thread_id and m.sender_id <> dl.user_id and m.deleted_at is null
    order by m.created_at desc, m.id desc
    limit 1
  ) lm on true
)
insert into public.notifications(
  user_id, kind, title, body, direct_thread_id, sender_name, source_name, source_type, unread_count, created_at, read_at, event_key
)
select
  d.user_id,
  'direct_message',
  left(d.sender_disp || ' nhắn riêng cho bạn', 120),
  case
    when d.msg_content is not null or d.msg_has_image or d.msg_sticker is not null then
      left(app_private.format_message_preview(d.msg_content, d.msg_has_image, d.msg_sticker), 300)
    else 'Bạn có tin nhắn riêng mới từ ' || d.sender_disp
  end,
  d.direct_thread_id,
  d.sender_disp,
  d.sender_disp,
  'direct',
  case when d.has_unread then d.unread_cnt else 1 end,
  d.latest_at,
  case when d.has_unread then null else d.latest_read_at end,
  'dm_thread:' || d.direct_thread_id::text
from dm_enriched d
on conflict (user_id, event_key) do update set
  unread_count = case
    when excluded.read_at is null and public.notifications.read_at is null
      then public.notifications.unread_count + excluded.unread_count
    when excluded.read_at is null
      then excluded.unread_count
    else public.notifications.unread_count
  end,
  read_at = case
    when excluded.read_at is null or public.notifications.read_at is null then null
    else greatest(public.notifications.read_at, excluded.read_at)
  end,
  created_at = greatest(public.notifications.created_at, excluded.created_at);

delete from public.notifications
where kind = 'direct_message'
  and event_key not like 'dm_thread:%';

-- 8. Enforce message-only kinds at the table constraint level
alter table public.notifications
  drop constraint if exists notifications_kind_check,
  add constraint notifications_kind_check check (
    kind in ('group_message', 'direct_message')
  );
