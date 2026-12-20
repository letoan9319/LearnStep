-- Wave 1: Chat-only AI quota, FSRS spaced repetition on study_cards,
-- and app_learning_insights() for Mastery Heatmap & Mistake Notebook.

-- 1. Skip chat_request_log entries for non-chat structured tool jobs.
create or replace function app_private.log_chat_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce((new.payload->>'skip_quota')::boolean, false) then
    return new;
  end if;
  insert into app_private.chat_request_log (job_id, user_id, created_at)
  values (new.id, new.user_id, new.created_at)
  on conflict (job_id) do nothing;
  return new;
end $$;

-- 2. app_begin_direct_chat: add p_skip_quota (default false) for verified structured prompts.
drop function if exists public.app_begin_direct_chat(uuid, text, uuid[], uuid, text, text, boolean, text, text, text);

create function public.app_begin_direct_chat(
  p_conversation uuid,
  p_question text,
  p_documents uuid[],
  p_key uuid,
  p_mode text default 'library',
  p_subject text default null,
  p_has_image boolean default false,
  p_image_base64 text default null,
  p_image_mime text default null,
  p_image_name text default null,
  p_skip_quota boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  j public.jobs;
  user_msg uuid;
  assistant_msg uuid;
  versions jsonb;
  owners jsonb;
  has_img boolean := coalesce(p_has_image, false) or p_image_base64 is not null;
  skip_q boolean := coalesce(p_skip_quota, false);
  v_image_bytes bytea := null;
  v_doc_attachments jsonb := '[]'::jsonb;
  v_attachments jsonb := '[]'::jsonb;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_mode is null or p_mode not in ('documents', 'search', 'research', 'library') then
    raise exception 'INVALID_QUESTION';
  end if;
  if p_subject is not null and p_subject not in ('calculus', 'linear-algebra', 'physics') then
    raise exception 'INVALID_SUBJECT';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text, 0));
  if not exists (
    select 1 from public.conversations
    where id = p_conversation and user_id = u and (temporary_until is null or temporary_until > now())
  ) then
    raise exception 'NOT_FOUND';
  end if;

  select * into j from public.jobs where user_id = u and kind = 'chat' and request_key = p_key;
  if found then
    if j.payload->>'conversation_id' <> p_conversation::text
      or j.payload->>'question' <> p_question
      or j.payload->'document_ids' <> to_jsonb(p_documents)
      or coalesce(j.payload->>'mode', 'documents') <> p_mode
      or (j.payload->>'subject') is distinct from p_subject
      or coalesce((j.payload->>'has_image')::boolean, false) is distinct from has_img
    then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return to_jsonb(j) || jsonb_build_object('already_exists', true);
  end if;

  if p_key is null or p_question is null or p_documents is null
    or length(trim(p_question)) not between 1 and 2000
    or cardinality(p_documents) > 5
    or (p_mode = 'documents' and cardinality(p_documents) = 0)
    or (p_mode = 'library' and cardinality(p_documents) <> 0)
  then
    raise exception 'INVALID_QUESTION';
  end if;

  if p_image_base64 is not null then
    if p_image_mime is null or p_image_mime not in ('image/png', 'image/jpeg', 'image/webp') then
      raise exception 'INVALID_FILE';
    end if;
    begin
      v_image_bytes := decode(p_image_base64, 'base64');
    exception when others then
      raise exception 'INVALID_FILE';
    end;
    if v_image_bytes is null or octet_length(v_image_bytes) not between 12 and 3145728 then
      raise exception 'INVALID_FILE';
    end if;
  end if;

  perform id from public.documents where id = any(p_documents) order by id for share;
  if (
    select count(*) from public.documents
    where id = any(p_documents) and app_private.can_read_document(id)
  ) <> cardinality(p_documents) then
    raise exception 'INVALID_DOCUMENTS';
  end if;
  if p_subject is not null and exists (
    select 1 from public.documents d
    where d.id = any(p_documents) and d.subject <> p_subject
      and not (d.user_id = u and d.file_type in ('pdf', 'png', 'jpg', 'jpeg', 'webp') and d.name like 'Ảnh câu hỏi - %')
  ) then
    raise exception 'DOCUMENT_SUBJECT_MISMATCH';
  end if;

  if exists (
    select 1 from public.jobs where user_id = u and kind = 'chat' and status in ('queued', 'running')
  ) then
    raise exception 'CHAT_BUSY';
  end if;

  if not skip_q and not app_private.is_admin(u) then
    if (
      select count(*) from app_private.chat_request_log
      where user_id = u
        and created_at >= ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
    ) >= 100 then
      raise exception 'RATE_LIMIT_DAILY';
    end if;
    if (
      select count(*) from app_private.chat_request_log
      where user_id = u and created_at > now() - interval '5 hours'
    ) >= 50 then
      raise exception 'RATE_LIMIT_5H';
    end if;
    if exists (
      select 1 from app_private.chat_request_log
      where user_id = u and created_at > now() - interval '5 seconds'
    ) then
      raise exception 'RATE_LIMIT_BURST';
    end if;
  end if;

  select
    coalesce(jsonb_object_agg(id::text, index_version), '{}'::jsonb),
    coalesce(jsonb_object_agg(id::text, user_id::text), '{}'::jsonb)
    into versions, owners
    from public.documents where id = any(p_documents);

  if cardinality(p_documents) > 0 then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'kind', 'document',
          'id', d.id,
          'name', d.name,
          'file_type', d.file_type
        )
        order by array_position(p_documents, d.id)
      ),
      '[]'::jsonb
    )
      into v_doc_attachments
      from public.documents d
      where d.id = any(p_documents);
  end if;

  v_attachments := v_doc_attachments;
  if v_image_bytes is not null then
    v_attachments := jsonb_build_array(
      jsonb_build_object(
        'kind', 'image',
        'name', coalesce(nullif(left(btrim(p_image_name), 120), ''), 'Ảnh đính kèm'),
        'mime', p_image_mime,
        'size_bytes', octet_length(v_image_bytes)
      )
    ) || v_doc_attachments;
  end if;

  insert into public.messages(conversation_id, user_id, role, content, status, subject, attachments)
    values (p_conversation, u, 'user', trim(p_question), 'completed', p_subject, v_attachments)
    returning id into user_msg;

  if v_image_bytes is not null then
    insert into public.chat_message_images(message_id, user_id, image_mime, image_data)
      values (user_msg, u, p_image_mime, v_image_bytes);
  end if;

  insert into public.messages(conversation_id, user_id, role, status, subject, generation_provider)
    values (p_conversation, u, 'assistant', 'generating', p_subject, 'deploy')
    returning id into assistant_msg;

  insert into public.jobs(user_id, kind, status, started_at, message_id, request_key, payload)
    values (
      u, 'chat', 'running', now(), assistant_msg, p_key,
      jsonb_build_object(
        'conversation_id', p_conversation,
        'question', p_question,
        'user_message_id', user_msg,
        'document_ids', p_documents,
        'versions', versions,
        'owners', owners,
        'mode', p_mode,
        'subject', p_subject,
        'has_image', has_img,
        'direct_serverless', true,
        'skip_quota', skip_q,
        'temporary', exists(select 1 from public.conversations where id = p_conversation and temporary_until is not null)
      )
    )
    returning * into j;

  update public.conversations set title = left(trim(p_question), 80)
    where id = p_conversation and title = 'Phiên học mới';
  update public.conversations set temporary_until = now() + interval '1 hour'
    where id = p_conversation and temporary_until is not null;

  return to_jsonb(j) || jsonb_build_object('already_exists', false, 'user_message_id', user_msg);
end;
$$;

-- 3. app_send_message: keep 6-arg overload for normal chat, add 7-arg with p_skip_quota (no default to avoid overload ambiguity).
create or replace function public.app_send_message(
  p_conversation uuid,
  p_question text,
  p_documents uuid[],
  p_key uuid,
  p_mode text,
  p_subject text,
  p_skip_quota boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  j public.jobs;
  user_msg uuid;
  assistant_msg uuid;
  versions jsonb;
  owners jsonb;
  skip_q boolean := coalesce(p_skip_quota, false);
  v_doc_attachments jsonb := '[]'::jsonb;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if p_mode is null or p_mode not in ('documents', 'search', 'research', 'library') then
    raise exception 'INVALID_QUESTION';
  end if;
  if p_subject is not null and p_subject not in ('calculus', 'linear-algebra', 'physics') then
    raise exception 'INVALID_SUBJECT';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text, 0));
  if not exists(
    select 1 from public.conversations
    where id = p_conversation and user_id = u and (temporary_until is null or temporary_until > now())
  ) then
    raise exception 'NOT_FOUND';
  end if;
  select * into j from public.jobs where user_id = u and kind = 'chat' and request_key = p_key;
  if found then
    if j.payload->>'conversation_id' <> p_conversation::text
      or j.payload->>'question' <> p_question
      or j.payload->'document_ids' <> to_jsonb(p_documents)
      or coalesce(j.payload->>'mode', 'documents') <> p_mode
      or (j.payload->>'subject') is distinct from p_subject
    then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return to_jsonb(j);
  end if;
  perform public.app_require_online();
  if p_key is null or p_question is null or p_documents is null
    or length(trim(p_question)) not between 1 and 2000
    or cardinality(p_documents) > 5
    or (p_mode = 'documents' and cardinality(p_documents) = 0)
    or (p_mode = 'library' and cardinality(p_documents) <> 0)
  then
    raise exception 'INVALID_QUESTION';
  end if;
  perform id from public.documents where id = any(p_documents) order by id for share;
  if (select count(*) from public.documents where id = any(p_documents) and app_private.can_read_document(id)) <> cardinality(p_documents) then
    raise exception 'INVALID_DOCUMENTS';
  end if;
  if p_subject is not null and exists(
    select 1 from public.documents d
    where d.id = any(p_documents) and d.subject <> p_subject
      and not (d.user_id = u and d.file_type in ('pdf', 'png', 'jpg', 'jpeg', 'webp') and d.name like 'Ảnh câu hỏi - %')
  ) then
    raise exception 'DOCUMENT_SUBJECT_MISMATCH';
  end if;
  if exists(select 1 from public.jobs where user_id = u and kind = 'chat' and status in ('queued', 'running')) then
    raise exception 'CHAT_BUSY';
  end if;

  if not skip_q and not app_private.is_admin(u) then
    if (
      select count(*) from app_private.chat_request_log
      where user_id = u
        and created_at >= ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
    ) >= 100 then
      raise exception 'RATE_LIMIT_DAILY';
    end if;
    if (
      select count(*) from app_private.chat_request_log
      where user_id = u and created_at > now() - interval '5 hours'
    ) >= 50 then
      raise exception 'RATE_LIMIT_5H';
    end if;
    if exists(
      select 1 from app_private.chat_request_log
      where user_id = u and created_at > now() - interval '5 seconds'
    ) then
      raise exception 'RATE_LIMIT_BURST';
    end if;
  end if;

  select jsonb_object_agg(id::text, index_version), jsonb_object_agg(id::text, user_id::text)
    into versions, owners from public.documents where id = any(p_documents);

  if cardinality(p_documents) > 0 then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'kind', 'document',
          'id', d.id,
          'name', d.name,
          'file_type', d.file_type
        )
        order by array_position(p_documents, d.id)
      ),
      '[]'::jsonb
    )
      into v_doc_attachments
      from public.documents d
      where d.id = any(p_documents);
  end if;

  insert into public.messages(conversation_id, user_id, role, content, status, subject, attachments)
    values (p_conversation, u, 'user', trim(p_question), 'completed', p_subject, v_doc_attachments)
    returning id into user_msg;
  insert into public.messages(conversation_id, user_id, role, subject)
    values (p_conversation, u, 'assistant', p_subject)
    returning id into assistant_msg;
  insert into public.jobs(user_id, kind, message_id, request_key, payload)
    values (
      u, 'chat', assistant_msg, p_key,
      jsonb_build_object(
        'conversation_id', p_conversation,
        'question', p_question,
        'user_message_id', user_msg,
        'document_ids', p_documents,
        'versions', versions,
        'owners', owners,
        'mode', p_mode,
        'subject', p_subject,
        'skip_quota', skip_q,
        'temporary', exists(select 1 from public.conversations where id = p_conversation and temporary_until is not null)
      )
    )
    returning * into j;
  update public.conversations set title = left(trim(p_question), 80)
    where id = p_conversation and title = 'Phiên học mới';
  update public.conversations set temporary_until = now() + interval '1 hour'
    where id = p_conversation and temporary_until is not null;
  perform pgmq.send('study_jobs', jsonb_build_object('job_id', j.id));
  return to_jsonb(j);
end $$;

create or replace function public.app_send_message(
  p_conversation uuid,
  p_question text,
  p_documents uuid[],
  p_key uuid,
  p_mode text,
  p_subject text
) returns jsonb
language sql security definer set search_path = '' as $$
  select public.app_send_message(p_conversation, p_question, p_documents, p_key, p_mode, p_subject, false);
$$;

-- 4. Exempt Studio video jobs from chat quota while keeping VIDEO_BUSY lock (max 1 active video).
create or replace function public.app_enqueue_studio_video(
  p_conversation uuid,
  p_title text,
  p_topic text,
  p_subject text,
  p_document_ids uuid[],
  p_quality text,
  p_voice text,
  p_key uuid,
  p_theme text default 'dark'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_title text;
  v_topic text;
  v_quality text;
  v_voice text;
  v_theme text;
  v_docs uuid[];
  v_item_id uuid;
  j public.jobs;
  item public.studio_items;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  v_title := btrim(coalesce(p_title, ''));
  v_topic := btrim(coalesce(p_topic, ''));
  if p_key is null or length(v_title) not between 1 and 180 or length(v_topic) not between 1 and 500 then
    raise exception 'INVALID_INPUT';
  end if;
  if p_subject is not null and p_subject not in ('calculus', 'linear-algebra', 'physics') then
    raise exception 'INVALID_SUBJECT';
  end if;
  v_quality := nullif(btrim(coalesce(p_quality, '')), '');
  if v_quality is not null and v_quality not in ('l', 'm', 'h') then
    raise exception 'INVALID_INPUT';
  end if;
  v_voice := nullif(btrim(coalesce(p_voice, '')), '');
  if v_voice is not null and length(v_voice) > 64 then
    raise exception 'INVALID_INPUT';
  end if;
  v_theme := coalesce(nullif(lower(btrim(coalesce(p_theme, ''))), ''), 'dark');
  if v_theme not in ('dark', 'light') then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(u::text, 0));

  select * into item from public.studio_items where user_id = u and request_key = p_key;
  if found then
    if item.kind <> 'video'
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

  perform public.app_require_online();

  select coalesce(array_agg(distinct d), '{}'::uuid[])
    into v_docs
    from unnest(coalesce(p_document_ids, '{}'::uuid[])) as d;

  if cardinality(v_docs) > 5 then
    raise exception 'INVALID_DOCUMENTS';
  end if;
  if cardinality(v_docs) > 0 then
    perform id from public.documents where id = any(v_docs) order by id for share;
    if (
      select count(*)
      from public.documents
      where id = any(v_docs)
        and status = 'ready'
        and app_private.can_read_document(id)
    ) <> cardinality(v_docs) then
      raise exception 'INVALID_DOCUMENTS';
    end if;
  end if;

  if exists (
    select 1 from public.jobs
    where user_id = u and kind = 'video' and status in ('queued', 'running')
  ) then
    raise exception 'VIDEO_BUSY';
  end if;

  perform app_private.check_r2_storage_capacity(20000000);

  if (select count(*) from public.studio_items where user_id = u) >= 200 then
    raise exception 'STUDIO_LIMIT';
  end if;

  v_item_id := gen_random_uuid();

  insert into public.jobs (user_id, kind, request_key, payload)
  values (
    u,
    'video',
    p_key,
    jsonb_build_object(
      'studio_item_id', v_item_id,
      'conversation_id', p_conversation,
      'topic', v_topic,
      'subject', p_subject,
      'document_ids', to_jsonb(v_docs),
      'quality', coalesce(v_quality, 'm'),
      'voice', v_voice,
      'theme', v_theme
    )
  )
  returning * into j;

  insert into public.studio_items (
    id, user_id, conversation_id, kind, title, topic, subject,
    status, progress_message, payload, source_count, job_id, request_key
  )
  values (
    v_item_id, u, p_conversation, 'video', v_title, v_topic, p_subject,
    'queued', 'Đang xếp hàng tạo video...',
    jsonb_build_object('quality', coalesce(v_quality, 'm'), 'voice', v_voice, 'theme', v_theme),
    cardinality(v_docs), j.id, p_key
  )
  returning * into item;

  perform pgmq.send('study_jobs', jsonb_build_object('job_id', j.id));
  return to_jsonb(item);
end;
$$;

-- 5. Exempt CoursePath 20-question exam generation from chat quota.
create or replace function public.app_prepare_course_quiz(p_lesson text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_subject text;
  v_body text := '';
  v_chunks jsonb := '[]'::jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_lesson is null or p_lesson !~ '^(calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?$' then
    raise exception 'INVALID_INPUT';
  end if;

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

  return jsonb_build_object(
    'lesson_body', coalesce(v_body, ''),
    'chunks', v_chunks
  );
end;
$$;

create or replace function public.app_create_course_quiz_session(p_lesson text, p_questions jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_session public.course_quiz_sessions;
  v_public_questions jsonb;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;
  if p_lesson is null or p_lesson !~ '^(calculus|linear-algebra|physics)\.c[1-9][0-9]?\.l[1-9][0-9]?$'
    or not app_private.valid_course_exam_questions(p_questions) then
    raise exception 'INVALID_INPUT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));

  insert into public.course_quiz_sessions(user_id, lesson_id, questions)
  values (actor, p_lesson, p_questions)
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
    'questions', v_public_questions
  );
end;
$$;

-- 6. Upgrade study_cards to FSRS (DSR memory model) with backward-compatible box mapping.
alter table public.study_cards
  add column if not exists difficulty real not null default 5.0 check (difficulty between 1.0 and 10.0),
  add column if not exists stability real not null default 0.0 check (stability >= 0.0),
  add column if not exists last_interval_days integer not null default 0 check (last_interval_days >= 0);

update public.study_cards
set
  stability = case box
    when 1 then 1.0
    when 2 then 3.0
    when 3 then 7.0
    when 4 then 16.0
    when 5 then 35.0
    else 0.0
  end,
  difficulty = case box
    when 1 then 5.8
    when 2 then 5.2
    when 3 then 4.7
    when 4 then 4.2
    when 5 then 3.8
    else 5.0
  end,
  last_interval_days = case box
    when 1 then 1
    when 2 then 3
    when 3 then 7
    when 4 then 16
    when 5 then 35
    else 0
  end
where reviews > 0 and stability = 0;

create or replace function public.app_review_card(p_card uuid, p_grade text)
returns jsonb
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
    'last_interval_days', interval_days
  );
end;
$$;

-- 7. Learning insights RPC for Mastery Heatmap, Mistake Notebook, and 7-day FSRS forecast.
create or replace function public.app_learning_insights()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := app_private.study_today();
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  return jsonb_build_object(
    'today', today,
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
          pa.created_at
        from public.practice_attempts pa
        join public.learning_plans lp on lp.id = pa.plan_id and lp.user_id = actor
        cross join lateral jsonb_array_elements(pa.items) with ordinality as q(item, ordinal)
        where pa.user_id = actor
          and (
            jsonb_typeof(q.item->'answer') is distinct from 'number'
            or (q.item->>'answer')::integer is distinct from (q.item->>'correct')::integer
          )
        order by pa.created_at desc, q.ordinal asc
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
          cs.submitted_at as created_at
        from public.course_quiz_sessions cs
        cross join lateral jsonb_array_elements(cs.questions) with ordinality as q(item, ordinal)
        where cs.user_id = actor
          and cs.submitted_at is not null
          and cs.answers[q.ordinal::integer] is distinct from (q.item->>'correct')::integer
        order by cs.submitted_at desc, q.ordinal asc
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
          round(sc.difficulty::numeric, 1) as difficulty,
          round(sc.stability::numeric, 1) as stability,
          sc.due_on
        from public.study_cards sc
        join public.learning_plans lp on lp.id = sc.plan_id and lp.user_id = actor
        where sc.user_id = actor
          and (sc.lapses >= 2 or sc.difficulty >= 7.0)
        order by sc.lapses desc, sc.difficulty desc, sc.due_on asc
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

revoke all on function
  app_private.log_chat_request(),
  public.app_begin_direct_chat(uuid, text, uuid[], uuid, text, text, boolean, text, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text),
  public.app_enqueue_studio_video(uuid, text, text, text, uuid[], text, text, uuid, text),
  public.app_prepare_course_quiz(text),
  public.app_create_course_quiz_session(text, jsonb),
  public.app_review_card(uuid, text),
  public.app_learning_insights()
  from public, anon, authenticated;

grant execute on function
  public.app_begin_direct_chat(uuid, text, uuid[], uuid, text, text, boolean, text, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text),
  public.app_enqueue_studio_video(uuid, text, text, text, uuid[], text, text, uuid, text),
  public.app_prepare_course_quiz(text),
  public.app_create_course_quiz_session(text, jsonb),
  public.app_review_card(uuid, text),
  public.app_learning_insights()
  to authenticated;
