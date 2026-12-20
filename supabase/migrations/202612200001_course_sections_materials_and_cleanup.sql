-- Course sections, class enrollments with context roles, weekly tagged section
-- documents with direct lecturer upload, and durable orphan storage cleanup.

-- 1. Durable orphan storage deletion queue
create table app_private.pending_storage_deletions (
  id bigint generated always as identity primary key,
  storage_path text not null,
  storage_provider text not null check (storage_provider in ('r2', 'supabase')),
  created_at timestamptz not null default now(),
  unique (storage_provider, storage_path)
);

alter table app_private.pending_storage_deletions enable row level security;
revoke all on app_private.pending_storage_deletions from public, anon, authenticated;

create function public.app_ack_storage_deletions(p_objects jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  deleted_count integer := 0;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if not (
    app_private.can_manage_knowledge(actor)
    or exists (
      select 1 from public.course_sections where lecturer_id = actor
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;
  if p_objects is null or jsonb_typeof(p_objects) <> 'array' then
    return 0;
  end if;

  with targets as (
    select
      btrim(item->>'storage_path') as storage_path,
      item->>'storage_provider' as storage_provider
    from jsonb_array_elements(p_objects) item
    where jsonb_typeof(item) = 'object'
      and jsonb_typeof(item->'storage_path') = 'string'
      and btrim(item->>'storage_path') <> ''
      and (item->>'storage_provider') in ('r2', 'supabase')
    limit 200
  ), removed as (
    delete from app_private.pending_storage_deletions p
    using targets t
    where p.storage_path = t.storage_path
      and p.storage_provider = t.storage_provider
    returning p.id
  )
  select count(*)::int into deleted_count from removed;

  return deleted_count;
end;
$$;

-- 2. Allow 'general' subject on documents & study_groups, add study_groups.kind,
--    and raise document upload cap for staff roles (admin/lecturer/content_manager).
do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.documents'::regclass
      and c.contype = 'c'
      and a.attname = 'subject'
  loop
    execute format('alter table public.documents drop constraint %I', r.conname);
  end loop;
  for r in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.study_groups'::regclass
      and c.contype = 'c'
      and a.attname = 'subject'
  loop
    execute format('alter table public.study_groups drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.documents
  add constraint documents_subject_check
    check (subject in ('calculus', 'linear-algebra', 'physics', 'general'));

alter table public.study_groups
  add column if not exists kind text not null default 'community'
    check (kind in ('community', 'class_section')),
  add constraint study_groups_subject_check
    check (subject in ('calculus', 'linear-algebra', 'physics', 'general'));

create or replace function public.app_upload_intent(
  p_name text,
  p_size bigint,
  p_subject text,
  p_key uuid,
  p_provider text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  d public.documents;
  ext text;
  new_id uuid := gen_random_uuid();
  is_image boolean;
  provider text := coalesce(p_provider, 'supabase');
  doc_limit integer;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if provider not in ('supabase', 'r2') then raise exception 'INVALID_FILE'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text, 0));
  select * into d from public.documents where user_id = u and upload_key = p_key;
  if found then
    if d.name <> p_name or d.size_bytes <> p_size or d.subject <> p_subject then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return to_jsonb(d);
  end if;
  ext := lower(substring(p_name from '\.([^.]+)$'));
  is_image := ext in ('png', 'jpg', 'jpeg', 'webp');
  if p_key is null or p_name is null or length(trim(p_name)) = 0 or p_size is null or ext is null
     or ext not in ('pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp')
     or length(p_name) > 180
     or p_size not between 1 and 20971520
     or (is_image and (p_name not like 'Ảnh câu hỏi - %' or p_size > 3145728)) then
    raise exception 'INVALID_FILE';
  end if;
  if is_image then
    perform public.app_require_online();
  end if;
  if p_subject is null or p_subject not in ('calculus', 'linear-algebra', 'physics', 'general') then
    raise exception 'INVALID_SUBJECT';
  end if;

  doc_limit := case
    when exists (
      select 1 from public.user_roles
      where user_id = u and role in ('admin', 'lecturer', 'content_manager')
    ) then 200
    else 20
  end;

  if (select count(*) from public.documents where user_id = u and status <> 'deleted') >= doc_limit then
    raise exception 'DOCUMENT_LIMIT';
  end if;

  if provider = 'r2' then
    perform app_private.check_r2_storage_capacity(p_size);
    perform app_private.consume_storage_op('class_a', 1);
  end if;

  insert into public.documents(
    id, user_id, name, subject, file_type, size_bytes, storage_path, storage_provider, upload_key
  )
  values (
    new_id, u, p_name, p_subject, ext, p_size, u::text || '/' || new_id::text || '.' || ext, provider, p_key
  )
  returning * into d;
  return to_jsonb(d);
end;
$$;

-- 3. Course sections, enrollments, and weekly tagged section documents
create table public.course_sections (
  id uuid primary key default gen_random_uuid(),
  code text not null check (length(btrim(code)) between 2 and 32),
  title text not null check (length(btrim(title)) between 3 and 120),
  subject text not null check (subject in ('calculus', 'linear-algebra', 'physics', 'general')),
  semester text not null default '' check (length(btrim(semester)) <= 40),
  description text not null default '' check (length(description) <= 500),
  lecturer_id uuid not null references auth.users(id) on delete cascade,
  group_id uuid not null unique references public.study_groups(id) on delete cascade,
  join_code text not null unique check (length(join_code) between 6 and 16),
  join_code_enabled boolean not null default true,
  only_staff_can_post boolean not null default false,
  create_key uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (lecturer_id, create_key)
);

create index course_sections_lecturer_idx
  on public.course_sections(lecturer_id, created_at desc);
create index course_sections_subject_idx
  on public.course_sections(subject, created_at desc);

create table public.section_enrollments (
  section_id uuid not null references public.course_sections(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  class_role text not null default 'student'
    check (class_role in ('lecturer', 'class_monitor', 'vice_monitor', 'secretary', 'student')),
  added_by uuid references auth.users(id) on delete set null,
  enrolled_at timestamptz not null default clock_timestamp(),
  primary key (section_id, user_id)
);

create index section_enrollments_user_idx
  on public.section_enrollments(user_id, section_id);

create table public.section_documents (
  id uuid primary key default gen_random_uuid(),
  section_id uuid not null references public.course_sections(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  week_number smallint check (week_number is null or week_number between 1 and 20),
  tags text[] not null default '{}'::text[] check (cardinality(tags) <= 8),
  note text not null default '' check (length(note) <= 2000),
  pinned boolean not null default false,
  sort_order integer not null default 0,
  uploaded_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (section_id, document_id)
);

create index section_documents_section_idx
  on public.section_documents(section_id, pinned desc, week_number asc nulls first, sort_order asc, created_at desc);
create index section_documents_doc_idx
  on public.section_documents(document_id, section_id);

alter table public.course_sections enable row level security;
alter table public.section_enrollments enable row level security;
alter table public.section_documents enable row level security;
revoke all on public.course_sections, public.section_enrollments, public.section_documents
  from public, anon, authenticated;

-- 4. Private helpers for join codes, tag normalization, and section access
create function app_private.generate_join_code()
returns text
language plpgsql set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code text;
  idx integer;
  tries integer := 0;
begin
  loop
    code := '';
    for idx in 1 .. 8 loop
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::integer, 1);
    end loop;
    exit when not exists (select 1 from public.course_sections where join_code = code);
    tries := tries + 1;
    if tries >= 20 then
      raise exception 'INVALID_INPUT';
    end if;
  end loop;
  return code;
end;
$$;

create function app_private.normalize_section_tags(p_tags text[])
returns text[]
language sql immutable set search_path = '' as $$
  select coalesce((
    select array_agg(tag order by first_pos)
    from (
      select btrim(raw_tag) as tag, min(pos) as first_pos
      from unnest(coalesce(p_tags, '{}'::text[])) with ordinality as t(raw_tag, pos)
      where raw_tag is not null and length(btrim(raw_tag)) between 1 and 32
      group by btrim(raw_tag)
      order by min(pos)
      limit 8
    ) cleaned
  ), '{}'::text[]);
$$;

create function app_private.can_read_section_document(p_doc_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    (
      app_private.is_admin(auth.uid())
      and exists (select 1 from public.section_documents sd where sd.document_id = p_doc_id)
    )
    or exists (
      select 1
      from public.section_documents sd
      join public.section_enrollments se on se.section_id = sd.section_id
      where sd.document_id = p_doc_id and se.user_id = auth.uid()
    )
  );
$$;

revoke all on function
  app_private.generate_join_code(),
  app_private.normalize_section_tags(text[]),
  app_private.can_read_section_document(uuid)
  from public, anon, authenticated;

-- 5. Update document read helpers & delete RPC for section docs + orphan cleanup
create or replace function app_private.can_read_document(p_id uuid, p_version integer default null)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.documents d
    where d.id = p_id
      and d.status = 'ready'
      and (p_version is null or d.index_version = p_version)
      and (
        d.user_id = auth.uid()
        or exists (select 1 from public.knowledge_documents k where k.document_id = d.id)
        or app_private.can_read_section_document(d.id)
      )
  );
$$;

create or replace function app_private.can_read_file(p_path text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    exists (
      select 1 from public.documents d
      where d.storage_path = p_path
        and not app_private.is_indexed_part(d.id)
        and (
          (d.status = 'ready' and (
            d.user_id = auth.uid()
            or exists (select 1 from public.knowledge_documents k where k.document_id = d.id)
          ))
          or (d.status in ('ready', 'queued', 'processing') and app_private.can_read_section_document(d.id))
        )
    )
    or exists (
      select 1 from public.document_figures f
      join app_private.document_index d on d.id = f.document_id
      where f.storage_path = p_path
        and f.index_version = d.index_version
        and d.status = 'ready'
        and app_private.can_read_original(d.original_id)
    )
  );
$$;

create or replace function public.app_document_file(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d app_private.document_index;
  allowed boolean;
begin
  if auth.uid() is null then raise exception 'UNAUTHORIZED'; end if;
  select * into d from app_private.document_index where id = p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  allowed := app_private.can_read_original(d.original_id)
    or (d.status in ('ready', 'queued', 'processing') and app_private.can_read_section_document(d.original_id));
  if not allowed then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object(
    'name', d.name,
    'file_type', d.file_type,
    'storage_path', d.storage_path,
    'storage_provider', d.storage_provider,
    'page_count', d.page_count
  );
end;
$$;

create or replace function public.app_get_document(p_id uuid, p_chunk uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d app_private.document_index;
  snippet jsonb;
  admin boolean := app_private.is_admin(auth.uid());
  is_knowledge boolean;
  is_section boolean;
begin
  if auth.uid() is null then raise exception 'UNAUTHORIZED'; end if;
  select root.* into d
  from app_private.document_index part
  join app_private.document_index root on root.id = part.original_id
  where part.id = p_id
    and root.status not in ('deleted', 'deleting')
    and (
      root.user_id = auth.uid()
      or app_private.can_read_original(root.id)
      or (root.status in ('ready', 'queued', 'processing') and app_private.can_read_section_document(root.id))
    );
  if not found then raise exception 'NOT_FOUND'; end if;

  if (p_chunk is not null or admin) and d.status = 'ready' then
    select jsonb_build_object('page', c.page + i.page_offset, 'section', c.section, 'paragraph', c.paragraph)
      || case when admin then jsonb_build_object('id', c.id, 'content', c.content) else '{}'::jsonb end
    into snippet
    from app_private.document_index i
    join public.document_chunks c on c.document_id = i.id
    where i.original_id = d.id
      and c.user_id = i.user_id
      and c.index_version = i.index_version
      and i.status = 'ready'
      and (p_chunk is null or c.id = p_chunk)
    order by i.page_offset, c.ordinal
    limit 1;
  end if;

  is_knowledge := exists (select 1 from public.knowledge_documents where document_id = d.id);
  is_section := exists (select 1 from public.section_documents where document_id = d.id);

  return jsonb_build_object(
    'id', d.id,
    'name', d.name,
    'subject', d.subject,
    'file_type', d.file_type,
    'size_bytes', d.size_bytes,
    'status', d.status,
    'created_at', d.created_at,
    'error', d.error,
    'page_count', d.page_count,
    'scope', case
      when is_knowledge then 'knowledge'
      when is_section and d.user_id <> auth.uid() then 'course'
      when is_section then 'course'
      else 'personal'
    end,
    'description', coalesce((select description from public.knowledge_documents where document_id = d.id), ''),
    'can_view_ocr', admin,
    'excerpt', snippet,
    'requested_chunk_available', p_chunk is null or snippet is not null
  );
end;
$$;

create or replace function public.app_manage_delete_document(p_document_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_root_id uuid;
  v_member_ids uuid[];
  v_root app_private.document_index;
  v_is_published boolean;
  v_is_admin boolean;
  v_is_cm boolean;
  v_storage_objects jsonb := '[]'::jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role in ('admin', 'content_manager', 'lecturer') for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if p_document_id is null then
    raise exception 'INVALID_INPUT';
  end if;

  v_root_id := coalesce(
    (select original_id from app_private.document_parts where document_id = p_document_id),
    p_document_id
  );

  select array_agg(id order by id)
  into v_member_ids
  from public.documents
  where id = v_root_id
     or id in (select document_id from app_private.document_parts where original_id = v_root_id);

  if v_member_ids is null or cardinality(v_member_ids) = 0 then
    return jsonb_build_object('deleted', false, 'storage_objects', '[]'::jsonb);
  end if;

  perform id from public.documents where id = any(v_member_ids) order by id for update;

  select * into v_root
  from app_private.document_index
  where id = v_root_id;
  if not found or v_root.status = 'deleted' then
    return jsonb_build_object('deleted', false, 'storage_objects', '[]'::jsonb);
  end if;

  v_is_published := exists (
    select 1 from public.knowledge_documents k where k.document_id = any(v_member_ids)
  );
  v_is_admin := app_private.is_admin(actor);
  v_is_cm := app_private.has_role(actor, 'content_manager');

  if not (
    v_is_admin
    or v_root.user_id = actor
    or (
      v_is_cm
      and (
        v_is_published
        or exists (select 1 from public.user_roles ur where ur.user_id = v_root.user_id)
        or exists (select 1 from app_private.knowledge_document_audit a where a.document_id = v_root_id)
      )
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'storage_path', obj.storage_path,
        'storage_provider', obj.storage_provider
      )
    ),
    '[]'::jsonb
  )
  into v_storage_objects
  from (
    select distinct s.storage_path, s.storage_provider
    from (
      select o.storage_path, 'r2'::text as storage_provider
      from app_private.document_originals o
      where o.id = v_root_id
      union all
      select d.storage_path, d.storage_provider
      from public.documents d
      where d.id = any(v_member_ids)
      union all
      select f.storage_path, f.storage_provider
      from public.document_figures f
      where f.document_id = any(v_member_ids)
    ) s
    where s.storage_path is not null and btrim(s.storage_path) <> ''
  ) obj;

  insert into app_private.pending_storage_deletions(storage_path, storage_provider)
  select
    btrim(item->>'storage_path'),
    item->>'storage_provider'
  from jsonb_array_elements(v_storage_objects) item
  where (item->>'storage_provider') in ('r2', 'supabase')
    and btrim(coalesce(item->>'storage_path', '')) <> ''
  on conflict (storage_provider, storage_path) do nothing;

  delete from public.section_documents where document_id = any(v_member_ids);
  delete from public.knowledge_documents where document_id = any(v_member_ids);
  delete from app_private.document_parts where original_id = v_root_id;
  delete from app_private.document_originals where id = v_root_id;
  delete from public.document_figures where document_id = any(v_member_ids);
  delete from public.document_chunks where document_id = any(v_member_ids);

  update public.jobs
  set status = 'failed',
      error = 'DOCUMENT_DELETED',
      finished_at = now(),
      lease_token = null
  where document_id = any(v_member_ids)
    and kind in ('ingest', 'delete')
    and status in ('queued', 'running');

  update public.documents
  set status = 'deleted',
      error = null
  where id = any(v_member_ids);

  insert into app_private.knowledge_document_audit(actor_id, document_id, action)
  values (actor, v_root_id, 'delete');

  insert into app_private.admin_audit_log(actor_id, action, target_id, detail)
  values (
    actor,
    'delete_document',
    v_root_id,
    jsonb_build_object(
      'name', v_root.name,
      'subject', v_root.subject,
      'was_published', v_is_published,
      'owner_id', v_root.user_id
    )
  );

  return jsonb_build_object(
    'deleted', true,
    'name', v_root.name,
    'storage_objects', v_storage_objects
  );
end;
$$;

-- 6. Update group RPCs to integrate class sections and context roles
create or replace function app_private.group_json(p_group uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id,
    'owner_id', g.owner_id,
    'subject', g.subject,
    'name', g.name,
    'description', g.description,
    'created_at', g.created_at,
    'kind', g.kind,
    'member_count', (select count(*)::int from public.study_group_members m where m.group_id = g.id),
    'joined', exists (select 1 from public.study_group_members m where m.group_id = g.id and m.user_id = auth.uid()),
    'section_id', cs.id,
    'course_code', cs.code,
    'semester', cs.semester,
    'join_code', case
      when cs.id is not null and (cs.lecturer_id = auth.uid() or app_private.is_admin(auth.uid()))
        then cs.join_code
      else null
    end,
    'join_code_enabled', cs.join_code_enabled,
    'only_staff_can_post', coalesce(cs.only_staff_can_post, false),
    'my_class_role', case
      when cs.id is null then null
      else (
        select se.class_role from public.section_enrollments se
        where se.section_id = cs.id and se.user_id = auth.uid()
      )
    end,
    'lecturer_id', cs.lecturer_id,
    'lecturer_username', lp.username,
    'document_count', case
      when cs.id is null then 0
      else (select count(*)::int from public.section_documents sd where sd.section_id = cs.id)
    end
  )
  from public.study_groups g
  left join public.course_sections cs on cs.group_id = g.id
  left join public.profiles lp on lp.id = cs.lecturer_id
  where g.id = p_group;
$$;

create or replace function app_private.group_message_json(p_message uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id,
    'group_id', m.group_id,
    'user_id', m.user_id,
    'username', coalesce(p.username, 'Bạn học'),
    'content', case when m.deleted_at is not null then '' else m.content end,
    'created_at', m.created_at,
    'has_image', m.image_data is not null and m.deleted_at is null,
    'sticker_id', case when m.deleted_at is not null then null else m.sticker_id end,
    'avatar_id', p.avatar_id,
    'is_lecturer', exists (
      select 1 from public.user_roles ur
      where ur.user_id = m.user_id and ur.role = 'lecturer'
    ),
    'class_role', se.class_role,
    'edited_at', m.edited_at,
    'deleted_at', m.deleted_at,
    'pinned_at', case when m.deleted_at is not null then null else m.pinned_at end,
    'pinned_by', case when m.deleted_at is not null then null else m.pinned_by end,
    'pinned_by_username', case when m.deleted_at is null and m.pinned_by is not null then coalesce(pb.username, 'Bạn học') else null end,
    'reply_to_id', m.reply_to_id,
    'reply_to', case when r.id is not null then jsonb_build_object(
      'id', r.id,
      'user_id', r.user_id,
      'username', coalesce(rp.username, 'Bạn học'),
      'content', case when r.deleted_at is not null then '' else left(r.content, 160) end,
      'has_image', r.image_data is not null and r.deleted_at is null,
      'sticker_id', case when r.deleted_at is not null then null else r.sticker_id end,
      'deleted_at', r.deleted_at
    ) else null end
  )
  from public.study_group_messages m
  left join public.profiles p on p.id = m.user_id
  left join public.profiles pb on pb.id = m.pinned_by
  left join public.course_sections cs on cs.group_id = m.group_id
  left join public.section_enrollments se on se.section_id = cs.id and se.user_id = m.user_id
  left join public.study_group_messages r on r.id = m.reply_to_id and r.group_id = m.group_id
  left join public.profiles rp on rp.id = r.user_id
  where m.id = p_message;
$$;

create or replace function public.app_group_members(p_group uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section_id uuid;
  v_lecturer_id uuid;
  v_is_admin boolean;
  v_my_role text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if not app_private.is_group_member(p_group) and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  v_is_admin := app_private.is_admin(actor);
  select cs.id, cs.lecturer_id into v_section_id, v_lecturer_id
  from public.course_sections cs where cs.group_id = p_group;

  if v_section_id is not null then
    select se.class_role into v_my_role
    from public.section_enrollments se
    where se.section_id = v_section_id and se.user_id = actor;
  end if;

  return (
    select jsonb_build_object(
      'can_edit', g.owner_id = actor or v_is_admin,
      'can_manage_section', v_section_id is not null and (v_lecturer_id = actor or v_is_admin),
      'can_add_members', v_section_id is not null and (
        v_lecturer_id = actor or v_is_admin or v_my_role in ('class_monitor', 'vice_monitor')
      ),
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.user_id,
          'username', coalesce(p.username, 'Bạn học'),
          'is_owner', m.user_id = g.owner_id,
          'is_lecturer', exists (
            select 1 from public.user_roles ur
            where ur.user_id = m.user_id and ur.role = 'lecturer'
          ),
          'class_role', se.class_role,
          'avatar_id', p.avatar_id
        ) order by
          case se.class_role
            when 'lecturer' then 0
            when 'class_monitor' then 1
            when 'vice_monitor' then 2
            when 'secretary' then 3
            when 'student' then 4
            else 5
          end,
          (m.user_id = g.owner_id) desc,
          m.joined_at,
          m.user_id
        )
        from public.study_group_members m
        left join public.profiles p on p.id = m.user_id
        left join public.section_enrollments se on se.section_id = v_section_id and se.user_id = m.user_id
        where m.group_id = g.id
      ), '[]'::jsonb)
    )
    from public.study_groups g where g.id = p_group
  );
end;
$$;

create or replace function public.app_list_groups(p_subject text default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_is_admin boolean;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_subject is not null and p_subject not in ('calculus', 'linear-algebra', 'physics', 'general') then
    raise exception 'INVALID_SUBJECT';
  end if;
  v_is_admin := app_private.is_admin(actor);

  return coalesce((
    select jsonb_agg(app_private.group_json(g.id) order by g.joined desc, g.created_at desc, g.id)
    from (
      select
        candidate.id,
        candidate.created_at,
        exists (
          select 1 from public.study_group_members m
          where m.group_id = candidate.id and m.user_id = actor
        ) as joined
      from public.study_groups candidate
      where (p_subject is null or candidate.subject = p_subject)
        and (
          candidate.kind = 'community'
          or v_is_admin
          or exists (
            select 1
            from public.course_sections cs
            join public.section_enrollments se on se.section_id = cs.id
            where cs.group_id = candidate.id and se.user_id = actor
          )
        )
      order by joined desc, candidate.created_at desc, candidate.id
      limit 120
    ) g
  ), '[]'::jsonb);
end;
$$;

create or replace function public.app_join_group(p_group uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_kind text;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('community:' || u::text, 0));
  select kind into v_kind from public.study_groups where id = p_group for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_kind = 'class_section' then raise exception 'FORBIDDEN'; end if;
  if exists (select 1 from public.study_group_members where group_id = p_group and user_id = u) then
    return app_private.group_json(p_group);
  end if;
  if (select count(*) from public.study_group_members where user_id = u) >= 20 then
    raise exception 'GROUP_LIMIT';
  end if;
  if (select count(*) from public.study_group_members where group_id = p_group) >= 50 then
    raise exception 'GROUP_FULL';
  end if;
  insert into public.study_group_members(group_id, user_id) values (p_group, u);
  return app_private.group_json(p_group);
end;
$$;

create or replace function public.app_leave_group(p_group uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_owner uuid;
  v_kind text;
  v_section_id uuid;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('community:' || u::text, 0));
  select owner_id, kind into v_owner, v_kind from public.study_groups where id = p_group for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_owner = u then raise exception 'GROUP_OWNER'; end if;
  if v_kind = 'class_section' then
    select id into v_section_id from public.course_sections where group_id = p_group;
    if v_section_id is not null then
      delete from public.section_enrollments where section_id = v_section_id and user_id = u;
    end if;
  end if;
  delete from public.study_group_members where group_id = p_group and user_id = u;
end;
$$;

create or replace function public.app_remove_group_member(p_group uuid, p_member uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  v_owner uuid;
  v_kind text;
  v_section_id uuid;
  v_lecturer_id uuid;
begin
  if viewer is null then raise exception 'UNAUTHORIZED'; end if;
  if p_member is null then raise exception 'INVALID_GROUP'; end if;
  select owner_id, kind into v_owner, v_kind from public.study_groups where id = p_group for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_kind = 'class_section' then
    select id, lecturer_id into v_section_id, v_lecturer_id
    from public.course_sections where group_id = p_group;
  end if;

  if not (
    v_owner = viewer
    or app_private.is_admin(viewer)
    or (v_lecturer_id is not null and v_lecturer_id = viewer)
  ) then
    raise exception 'FORBIDDEN';
  end if;
  if p_member = v_owner or (v_lecturer_id is not null and p_member = v_lecturer_id) then
    raise exception 'GROUP_OWNER';
  end if;

  if v_section_id is not null then
    delete from public.section_enrollments where section_id = v_section_id and user_id = p_member;
  end if;
  delete from public.study_group_members where group_id = p_group and user_id = p_member;
  return app_private.group_json(p_group);
end;
$$;

create or replace function app_private.post_group_message(
  p_group uuid,
  p_content text,
  p_key uuid,
  p_sticker text,
  p_reply_to uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  m public.study_group_messages;
  chosen_content text := btrim(p_content);
  v_section_id uuid;
  v_staff_only boolean := false;
  v_class_role text;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or chosen_content is null or
      (p_sticker is null and length(chosen_content) not between 1 and 2000) or
      (p_sticker is not null and (chosen_content <> '' or not app_private.is_valid_sticker_id(p_sticker))) then
    raise exception 'INVALID_GROUP';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('community:' || u::text, 0));
  perform 1 from public.study_groups where id = p_group for update;
  if not found or not app_private.is_group_member(p_group) then raise exception 'NOT_FOUND'; end if;

  select id, only_staff_can_post into v_section_id, v_staff_only
  from public.course_sections where group_id = p_group;
  if v_section_id is not null and v_staff_only and not app_private.is_admin(u) then
    select class_role into v_class_role
    from public.section_enrollments where section_id = v_section_id and user_id = u;
    if coalesce(v_class_role, 'student') not in ('lecturer', 'class_monitor', 'vice_monitor', 'secretary') then
      raise exception 'STAFF_ONLY_CHAT';
    end if;
  end if;

  if p_reply_to is not null and not exists (
    select 1 from public.study_group_messages where id = p_reply_to and group_id = p_group
  ) then
    raise exception 'INVALID_GROUP';
  end if;
  select * into m from public.study_group_messages where user_id = u and key = p_key;
  if found then
    if m.group_id is distinct from p_group
       or m.content is distinct from chosen_content
       or m.image_data is not null
       or m.sticker_id is distinct from p_sticker
       or m.reply_to_id is distinct from p_reply_to then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return app_private.group_message_json(m.id);
  end if;
  if (select count(*) from public.study_group_messages where user_id = u and created_at > clock_timestamp() - interval '1 minute') >= 30 then
    raise exception 'RATE_LIMIT';
  end if;
  insert into public.study_group_messages(group_id, user_id, content, key, sticker_id, reply_to_id)
  values (p_group, u, chosen_content, p_key, p_sticker, p_reply_to)
  returning * into m;
  return app_private.group_message_json(m.id);
end;
$$;

create or replace function public.app_post_group_image_message(
  p_group uuid,
  p_content text,
  p_key uuid,
  p_image text,
  p_mime text,
  p_reply_to uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  m public.study_group_messages;
  chosen_content text := btrim(p_content);
  image_bytes bytea;
  v_section_id uuid;
  v_staff_only boolean := false;
  v_class_role text;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or chosen_content is null or length(chosen_content) > 2000 then
    raise exception 'INVALID_GROUP';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('community:' || u::text, 0));
  perform 1 from public.study_groups where id = p_group for update;
  if not found or not app_private.is_group_member(p_group) then raise exception 'NOT_FOUND'; end if;

  select id, only_staff_can_post into v_section_id, v_staff_only
  from public.course_sections where group_id = p_group;
  if v_section_id is not null and v_staff_only and not app_private.is_admin(u) then
    select class_role into v_class_role
    from public.section_enrollments where section_id = v_section_id and user_id = u;
    if coalesce(v_class_role, 'student') not in ('lecturer', 'class_monitor', 'vice_monitor', 'secretary') then
      raise exception 'STAFF_ONLY_CHAT';
    end if;
  end if;

  if p_reply_to is not null and not exists (
    select 1 from public.study_group_messages where id = p_reply_to and group_id = p_group
  ) then
    raise exception 'INVALID_GROUP';
  end if;
  if p_image is null or p_mime is null or length(p_image) > 699052
     or p_image !~ '^[A-Za-z0-9+/]+={0,2}$' or length(p_image) % 4 <> 0 then
    raise exception 'INVALID_GROUP_IMAGE';
  end if;
  begin
    image_bytes := decode(p_image, 'base64');
  exception when invalid_parameter_value or invalid_text_representation then
    raise exception 'INVALID_GROUP_IMAGE';
  end;
  if octet_length(image_bytes) not between 12 and 524288 or not (
      (p_mime = 'image/png' and substring(image_bytes from 1 for 8) = decode('89504e470d0a1a0a', 'hex'))
      or (p_mime = 'image/jpeg' and substring(image_bytes from 1 for 3) = decode('ffd8ff', 'hex'))
      or (p_mime = 'image/webp' and substring(image_bytes from 1 for 4) = decode('52494646', 'hex')
          and substring(image_bytes from 9 for 4) = decode('57454250', 'hex'))
  ) then
    raise exception 'INVALID_GROUP_IMAGE';
  end if;
  select * into m from public.study_group_messages where user_id = u and key = p_key;
  if found then
    if m.group_id is distinct from p_group
       or m.content is distinct from chosen_content
       or m.image_data is distinct from image_bytes
       or m.image_mime is distinct from p_mime
       or m.reply_to_id is distinct from p_reply_to then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return app_private.group_message_json(m.id);
  end if;
  if (select count(*) from public.study_group_messages where user_id = u and created_at > clock_timestamp() - interval '1 minute') >= 30 then
    raise exception 'RATE_LIMIT';
  end if;
  insert into public.study_group_messages(group_id, user_id, content, key, image_data, image_mime, reply_to_id)
  values (p_group, u, chosen_content, p_key, image_bytes, p_mime, p_reply_to)
  returning * into m;
  return app_private.group_message_json(m.id);
end;
$$;

create or replace function public.app_delete_group_message(p_group uuid, p_message uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  g_owner uuid;
  m public.study_group_messages;
  v_section_id uuid;
  v_lecturer_id uuid;
  v_my_role text;
  v_can_moderate boolean := false;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  select owner_id into g_owner from public.study_groups where id = p_group for update;
  if not found or (not app_private.is_group_member(p_group) and not app_private.is_admin(u)) then
    raise exception 'NOT_FOUND';
  end if;
  select * into m from public.study_group_messages where id = p_message and group_id = p_group for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  select id, lecturer_id into v_section_id, v_lecturer_id
  from public.course_sections where group_id = p_group;

  if v_section_id is not null then
    select class_role into v_my_role
    from public.section_enrollments where section_id = v_section_id and user_id = u;
    if v_my_role in ('class_monitor', 'vice_monitor')
       and m.user_id <> g_owner
       and m.user_id <> v_lecturer_id
       and not app_private.is_admin(m.user_id) then
      v_can_moderate := true;
    end if;
  end if;

  if m.user_id <> u
     and g_owner <> u
     and not app_private.is_admin(u)
     and not v_can_moderate then
    raise exception 'FORBIDDEN';
  end if;

  if m.deleted_at is null then
    update public.study_group_messages
    set content = '',
        image_data = null,
        image_mime = null,
        sticker_id = null,
        pinned_at = null,
        pinned_by = null,
        deleted_at = clock_timestamp(),
        deleted_by = u
    where id = p_message;
    delete from app_private.study_group_reactions where message_id = p_message;
  end if;
  return app_private.group_message_json(p_message) || jsonb_build_object('reactions', '[]'::jsonb);
end;
$$;

-- 7. Course section & section document RPCs
create function app_private.section_json(p_section uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', cs.id,
    'code', cs.code,
    'title', cs.title,
    'subject', cs.subject,
    'semester', cs.semester,
    'description', cs.description,
    'lecturer_id', cs.lecturer_id,
    'lecturer_username', coalesce(lp.username, 'Giảng viên'),
    'group_id', cs.group_id,
    'join_code', case
      when cs.lecturer_id = auth.uid() or app_private.is_admin(auth.uid())
        then cs.join_code
      else null
    end,
    'join_code_enabled', cs.join_code_enabled,
    'only_staff_can_post', cs.only_staff_can_post,
    'member_count', (select count(*)::int from public.section_enrollments se where se.section_id = cs.id),
    'document_count', (select count(*)::int from public.section_documents sd where sd.section_id = cs.id),
    'my_class_role', (
      select se.class_role from public.section_enrollments se
      where se.section_id = cs.id and se.user_id = auth.uid()
    ),
    'can_manage', cs.lecturer_id = auth.uid() or app_private.is_admin(auth.uid()),
    'created_at', cs.created_at,
    'updated_at', cs.updated_at
  )
  from public.course_sections cs
  left join public.profiles lp on lp.id = cs.lecturer_id
  where cs.id = p_section;
$$;
revoke all on function app_private.section_json(uuid) from public, anon, authenticated;

create function public.app_list_course_sections()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_is_admin boolean;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  v_is_admin := app_private.is_admin(actor);

  return coalesce((
    select jsonb_agg(app_private.section_json(cs.id) order by cs.created_at desc, cs.id)
    from public.course_sections cs
    where v_is_admin
       or cs.lecturer_id = actor
       or exists (
         select 1 from public.section_enrollments se
         where se.section_id = cs.id and se.user_id = actor
       )
  ), '[]'::jsonb);
end;
$$;

create function public.app_create_course_section(
  p_code text,
  p_title text,
  p_subject text,
  p_semester text,
  p_description text,
  p_key uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_title text := btrim(coalesce(p_title, ''));
  v_semester text := btrim(coalesce(p_semester, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_existing public.course_sections;
  v_group_name text;
  v_group_id uuid;
  v_section_id uuid;
  v_join_code text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.user_roles
    where user_id = actor and role in ('admin', 'lecturer') for share;
  if not found then raise exception 'FORBIDDEN'; end if;

  if p_key is null
     or length(v_code) not between 2 and 32
     or length(v_title) not between 3 and 120
     or length(v_semester) > 40
     or length(v_description) > 500
     or p_subject is null
     or p_subject not in ('calculus', 'linear-algebra', 'physics', 'general') then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('section:' || actor::text, 0));
  select * into v_existing
  from public.course_sections
  where lecturer_id = actor and create_key = p_key;
  if found then
    if v_existing.code <> v_code or v_existing.title <> v_title or v_existing.subject <> p_subject then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return app_private.section_json(v_existing.id);
  end if;

  v_group_name := left(v_code || ' - ' || v_title, 80);
  v_join_code := app_private.generate_join_code();

  insert into public.study_groups(owner_id, subject, name, description, create_key, kind)
  values (actor, p_subject, v_group_name, v_description, p_key, 'class_section')
  returning id into v_group_id;

  insert into public.study_group_members(group_id, user_id)
  values (v_group_id, actor)
  on conflict (group_id, user_id) do nothing;

  insert into public.course_sections(
    code, title, subject, semester, description,
    lecturer_id, group_id, join_code, create_key
  )
  values (
    v_code, v_title, p_subject, v_semester, v_description,
    actor, v_group_id, v_join_code, p_key
  )
  returning id into v_section_id;

  insert into public.section_enrollments(section_id, user_id, class_role, added_by)
  values (v_section_id, actor, 'lecturer', actor);

  return app_private.section_json(v_section_id);
end;
$$;

create function public.app_update_course_section(
  p_section uuid,
  p_code text,
  p_title text,
  p_subject text,
  p_semester text,
  p_description text,
  p_join_code_enabled boolean,
  p_only_staff_can_post boolean,
  p_regenerate_code boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_title text := btrim(coalesce(p_title, ''));
  v_semester text := btrim(coalesce(p_semester, ''));
  v_description text := btrim(coalesce(p_description, ''));
  v_join_code text;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null
     or length(v_code) not between 2 and 32
     or length(v_title) not between 3 and 120
     or length(v_semester) > 40
     or length(v_description) > 500
     or p_subject is null
     or p_subject not in ('calculus', 'linear-algebra', 'physics', 'general')
     or p_join_code_enabled is null
     or p_only_staff_can_post is null then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  v_join_code := case
    when coalesce(p_regenerate_code, false) then app_private.generate_join_code()
    else v_section.join_code
  end;

  update public.course_sections
  set code = v_code,
      title = v_title,
      subject = p_subject,
      semester = v_semester,
      description = v_description,
      join_code = v_join_code,
      join_code_enabled = p_join_code_enabled,
      only_staff_can_post = p_only_staff_can_post,
      updated_at = clock_timestamp()
  where id = p_section;

  update public.study_groups
  set name = left(v_code || ' - ' || v_title, 80),
      subject = p_subject,
      description = v_description
  where id = v_section.group_id;

  return app_private.section_json(p_section);
end;
$$;

create function public.app_delete_course_section(p_section uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  select * into v_section from public.course_sections where id = p_section for update;
  if not found then return false; end if;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;
  delete from public.notifications where group_id = v_section.group_id and kind = 'group_message';
  delete from public.study_groups where id = v_section.group_id;
  return true;
end;
$$;

create function public.app_join_course_section(p_join_code text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_join_code, '')));
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if length(v_code) not between 6 and 16 then
    raise exception 'INVALID_JOIN_CODE';
  end if;

  select * into v_section from public.course_sections where join_code = v_code for update;
  if not found then raise exception 'INVALID_JOIN_CODE'; end if;
  if not v_section.join_code_enabled then raise exception 'JOIN_CODE_DISABLED'; end if;

  if exists (
    select 1 from public.section_enrollments
    where section_id = v_section.id and user_id = actor
  ) then
    insert into public.study_group_members(group_id, user_id)
    values (v_section.group_id, actor)
    on conflict (group_id, user_id) do nothing;
    return app_private.section_json(v_section.id);
  end if;

  if (select count(*) from public.section_enrollments where section_id = v_section.id) >= 200 then
    raise exception 'SECTION_FULL';
  end if;

  insert into public.section_enrollments(section_id, user_id, class_role, added_by)
  values (v_section.id, actor, 'student', actor)
  on conflict (section_id, user_id) do nothing;

  insert into public.study_group_members(group_id, user_id)
  values (v_section.group_id, actor)
  on conflict (group_id, user_id) do nothing;

  return app_private.section_json(v_section.id);
end;
$$;

create function public.app_add_section_members(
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
  -- Monitors may only enroll students; assigning officer roles stays with lecturer/admin.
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

    insert into public.notifications(user_id, kind, title, body, group_id, event_key)
    values (
      v_target_id,
      'group_message',
      left('Đã thêm vào lớp ' || v_section.code, 120),
      left('Bạn đã được thêm vào nhóm lớp học phần ' || v_section.title || '.', 300),
      v_section.group_id,
      'section_add:' || v_section.id::text || ':' || v_target_id::text
    )
    on conflict (user_id, event_key) do nothing;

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

create function public.app_set_section_member_role(
  p_section uuid,
  p_member_id uuid,
  p_class_role text
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null or p_member_id is null
     or p_class_role not in ('student', 'secretary', 'vice_monitor', 'class_monitor') then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;
  if p_member_id = v_section.lecturer_id then
    raise exception 'GROUP_OWNER';
  end if;

  update public.section_enrollments
  set class_role = p_class_role
  where section_id = p_section and user_id = p_member_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  return jsonb_build_object('user_id', p_member_id, 'class_role', p_class_role);
end;
$$;

create function public.app_remove_section_member(
  p_section uuid,
  p_member_id uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section is null or p_member_id is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_section from public.course_sections where id = p_section for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_section.lecturer_id <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;
  if p_member_id = v_section.lecturer_id then
    raise exception 'GROUP_OWNER';
  end if;

  delete from public.section_enrollments where section_id = p_section and user_id = p_member_id;
  delete from public.study_group_members where group_id = v_section.group_id and user_id = p_member_id;
  return app_private.section_json(p_section);
end;
$$;

create function public.app_post_section_announcement(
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

  insert into public.study_group_members(group_id, user_id)
  values (v_section.group_id, actor)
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

  insert into public.notifications(user_id, kind, title, body, group_id, event_key)
  select
    se.user_id,
    'group_message',
    left('Thông báo lớp ' || v_section.code || ': ' || v_title, 120),
    left(v_content, 300),
    v_section.group_id,
    'section_ann:' || v_msg.id::text
  from public.section_enrollments se
  where se.section_id = p_section and se.user_id <> actor
  on conflict (user_id, event_key) do nothing;

  return app_private.group_message_json(v_msg.id);
end;
$$;

create function public.app_list_section_documents(p_section uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_is_admin boolean;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  v_is_admin := app_private.is_admin(actor);

  if p_section is not null and not v_is_admin and not exists (
    select 1 from public.section_enrollments
    where section_id = p_section and user_id = actor
  ) and not exists (
    select 1 from public.course_sections
    where id = p_section and lecturer_id = actor
  ) then
    raise exception 'FORBIDDEN';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(item) order by item.pinned desc, item.week_number asc nulls first, item.sort_order asc, item.created_at desc, item.id)
    from (
      select
        sd.id,
        sd.section_id,
        cs.code as section_code,
        cs.title as section_title,
        cs.semester as section_semester,
        cs.lecturer_id,
        coalesce(lp.username, 'Giảng viên') as lecturer_username,
        sd.document_id,
        d.name,
        d.subject,
        d.file_type,
        d.size_bytes,
        d.status,
        d.page_count,
        d.error,
        sd.week_number,
        sd.tags,
        sd.note,
        sd.pinned,
        sd.sort_order,
        sd.uploaded_by,
        sd.created_at,
        sd.updated_at,
        (cs.lecturer_id = actor or v_is_admin or sd.uploaded_by = actor) as can_edit
      from public.section_documents sd
      join public.course_sections cs on cs.id = sd.section_id
      join app_private.document_index d on d.id = sd.document_id and d.id = d.original_id
      left join public.profiles lp on lp.id = cs.lecturer_id
      where d.status <> 'deleted'
        and (p_section is null or sd.section_id = p_section)
        and (
          v_is_admin
          or cs.lecturer_id = actor
          or exists (
            select 1 from public.section_enrollments se
            where se.section_id = sd.section_id and se.user_id = actor
          )
        )
    ) item
  ), '[]'::jsonb);
end;
$$;

create function public.app_attach_section_document(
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

  insert into public.notifications(user_id, kind, title, body, group_id, event_key)
  select
    se.user_id,
    'group_message',
    left('Tài liệu mới - ' || v_section.code, 120),
    left(v_doc.name || case when p_week_number is not null then ' (Tuần ' || p_week_number::text || ')' else '' end, 300),
    v_section.group_id,
    'section_doc:' || v_link_id::text
  from public.section_enrollments se
  where se.section_id = p_section and se.user_id <> actor
  on conflict (user_id, event_key) do nothing;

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

create function public.app_update_section_document(
  p_section_doc_id uuid,
  p_name text,
  p_week_number integer default null,
  p_tags text[] default '{}'::text[],
  p_note text default '',
  p_pinned boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_link public.section_documents;
  v_section public.course_sections;
  v_name text := btrim(coalesce(p_name, ''));
  v_note text := btrim(coalesce(p_note, ''));
  v_tags text[] := app_private.normalize_section_tags(p_tags);
  v_root_id uuid;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section_doc_id is null
     or length(v_name) not between 1 and 180
     or v_name like 'Ảnh câu hỏi - %'
     or (p_week_number is not null and p_week_number not between 1 and 20)
     or length(v_note) > 2000 then
    raise exception 'INVALID_INPUT';
  end if;

  select * into v_link from public.section_documents where id = p_section_doc_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  select * into v_section from public.course_sections where id = v_link.section_id;
  if v_section.lecturer_id <> actor and v_link.uploaded_by <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  v_root_id := coalesce(
    (select original_id from app_private.document_parts where document_id = v_link.document_id),
    v_link.document_id
  );

  if exists (select 1 from app_private.document_originals where id = v_root_id) then
    update app_private.document_originals set name = v_name where id = v_root_id;
  else
    update public.documents set name = v_name where id = v_root_id;
  end if;

  update public.section_documents
  set week_number = p_week_number,
      tags = v_tags,
      note = v_note,
      pinned = coalesce(p_pinned, false),
      updated_at = clock_timestamp()
  where id = p_section_doc_id;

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
      'name', d.name,
      'subject', d.subject,
      'file_type', d.file_type,
      'size_bytes', d.size_bytes,
      'status', d.status,
      'page_count', d.page_count,
      'error', d.error,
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
    join app_private.document_index d on d.id = sd.document_id and d.id = d.original_id
    left join public.profiles lp on lp.id = v_section.lecturer_id
    where sd.id = p_section_doc_id
  );
end;
$$;

create function public.app_remove_section_document(
  p_section_doc_id uuid,
  p_delete_file boolean default false
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_link public.section_documents;
  v_section public.course_sections;
  v_doc_id uuid;
  v_root_id uuid;
  v_member_ids uuid[];
  v_storage_objects jsonb := '[]'::jsonb;
  v_other_refs boolean;
  v_file_deleted boolean := false;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_section_doc_id is null then raise exception 'INVALID_INPUT'; end if;

  select * into v_link from public.section_documents where id = p_section_doc_id for update;
  if not found then
    return jsonb_build_object('removed', false, 'file_deleted', false, 'storage_objects', '[]'::jsonb);
  end if;

  select * into v_section from public.course_sections where id = v_link.section_id;
  if v_section.lecturer_id <> actor and v_link.uploaded_by <> actor and not app_private.is_admin(actor) then
    raise exception 'FORBIDDEN';
  end if;

  v_doc_id := v_link.document_id;
  delete from public.section_documents where id = p_section_doc_id;

  if coalesce(p_delete_file, false) then
    v_other_refs := exists (select 1 from public.section_documents where document_id = v_doc_id)
      or exists (select 1 from public.knowledge_documents where document_id = v_doc_id);
    if not v_other_refs then
      v_root_id := coalesce(
        (select original_id from app_private.document_parts where document_id = v_doc_id),
        v_doc_id
      );
      select array_agg(id order by id) into v_member_ids
      from public.documents
      where id = v_root_id
         or id in (select document_id from app_private.document_parts where original_id = v_root_id);

      if v_member_ids is not null and cardinality(v_member_ids) > 0 then
        perform id from public.documents where id = any(v_member_ids) order by id for update;

        select coalesce(
          jsonb_agg(jsonb_build_object('storage_path', obj.storage_path, 'storage_provider', obj.storage_provider)),
          '[]'::jsonb
        ) into v_storage_objects
        from (
          select distinct s.storage_path, s.storage_provider
          from (
            select o.storage_path, 'r2'::text as storage_provider
            from app_private.document_originals o where o.id = v_root_id
            union all
            select d.storage_path, d.storage_provider
            from public.documents d where d.id = any(v_member_ids)
            union all
            select f.storage_path, f.storage_provider
            from public.document_figures f where f.document_id = any(v_member_ids)
          ) s
          where s.storage_path is not null and btrim(s.storage_path) <> ''
        ) obj;

        insert into app_private.pending_storage_deletions(storage_path, storage_provider)
        select btrim(item->>'storage_path'), item->>'storage_provider'
        from jsonb_array_elements(v_storage_objects) item
        where (item->>'storage_provider') in ('r2', 'supabase')
          and btrim(coalesce(item->>'storage_path', '')) <> ''
        on conflict (storage_provider, storage_path) do nothing;

        delete from app_private.document_parts where original_id = v_root_id;
        delete from app_private.document_originals where id = v_root_id;
        delete from public.document_figures where document_id = any(v_member_ids);
        delete from public.document_chunks where document_id = any(v_member_ids);
        update public.jobs
        set status = 'failed', error = 'DOCUMENT_DELETED', finished_at = now(), lease_token = null
        where document_id = any(v_member_ids) and kind in ('ingest', 'delete') and status in ('queued', 'running');
        update public.documents set status = 'deleted', error = null where id = any(v_member_ids);
        v_file_deleted := true;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'removed', true,
    'file_deleted', v_file_deleted,
    'storage_objects', v_storage_objects
  );
end;
$$;

revoke all on function
  public.app_ack_storage_deletions(jsonb),
  public.app_list_course_sections(),
  public.app_create_course_section(text, text, text, text, text, uuid),
  public.app_update_course_section(uuid, text, text, text, text, text, boolean, boolean, boolean),
  public.app_delete_course_section(uuid),
  public.app_join_course_section(text),
  public.app_add_section_members(uuid, text[], text),
  public.app_set_section_member_role(uuid, uuid, text),
  public.app_remove_section_member(uuid, uuid),
  public.app_post_section_announcement(uuid, text, text, uuid),
  public.app_list_section_documents(uuid),
  public.app_attach_section_document(uuid, uuid, integer, text[], text, boolean),
  public.app_update_section_document(uuid, text, integer, text[], text, boolean),
  public.app_remove_section_document(uuid, boolean)
  from public, anon, authenticated;

grant execute on function
  public.app_ack_storage_deletions(jsonb),
  public.app_list_course_sections(),
  public.app_create_course_section(text, text, text, text, text, uuid),
  public.app_update_course_section(uuid, text, text, text, text, text, boolean, boolean, boolean),
  public.app_delete_course_section(uuid),
  public.app_join_course_section(text),
  public.app_add_section_members(uuid, text[], text),
  public.app_set_section_member_role(uuid, uuid, text),
  public.app_remove_section_member(uuid, uuid),
  public.app_post_section_announcement(uuid, text, text, uuid),
  public.app_list_section_documents(uuid),
  public.app_attach_section_document(uuid, uuid, integer, text[], text, boolean),
  public.app_update_section_document(uuid, text, integer, text[], text, boolean),
  public.app_remove_section_document(uuid, boolean)
  to authenticated;
