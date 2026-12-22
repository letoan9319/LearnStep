-- Security hardening migration:
-- 1. Enable RLS on app_private.chat_request_log.
-- 2. Revoke direct table SELECT on public.section_assignments (prevents quiz answer leaks)
--    and public.document_annotations (reads go through RPCs).
-- 3. Lock quiz assignments against post-submission score overwriting.
-- 4. Expose service_role-only app_check_r2_storage_capacity for course video uploads.
-- 5. Close course quiz quota TOCTOU race and restrict app_create_course_quiz_session to service_role.
-- 6. Prevent direct PostgREST p_skip_quota bypass and add anti-abuse caps on structured chat jobs.
-- 7. Harden join code generation (CSPRNG), join-code brute-force rate limit, annotation limits,
--    annotation moderation check, and learning plan clone cap.

-- 1. RLS on internal quota log table
alter table app_private.chat_request_log enable row level security;
revoke all on app_private.chat_request_log from public, anon, authenticated;

-- 2. Revoke direct SELECT on tables with sensitive columns or RPC-only access
revoke all on public.section_assignments from public, anon, authenticated;
drop policy if exists section_assignments_read on public.section_assignments;

revoke all on public.document_annotations from public, anon, authenticated;
drop policy if exists document_annotations_read on public.document_annotations;

-- 3. Lock quiz assignments against resubmitting after seeing correct answers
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

  perform pg_advisory_xact_lock(hashtextextended('assign_sub:' || p_assignment::text || ':' || actor::text, 0));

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
    if exists (
      select 1 from public.section_assignment_submissions
      where assignment_id = p_assignment and user_id = actor
    ) then
      raise exception 'ALREADY_SUBMITTED';
    end if;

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
    score = section_assignment_submissions.score,
    correct_count = excluded.correct_count,
    total_questions = excluded.total_questions,
    submitted_at = excluded.submitted_at,
    graded_at = section_assignment_submissions.graded_at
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

-- 4. Service-role R2 storage capacity check for course video uploads
create or replace function public.app_check_r2_storage_capacity(p_additional_bytes bigint)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_additional_bytes is null or p_additional_bytes not between 1 and 209715200 then
    raise exception 'INVALID_FILE';
  end if;
  perform app_private.check_r2_storage_capacity(p_additional_bytes);
end;
$$;

revoke all on function public.app_check_r2_storage_capacity(bigint) from public, anon, authenticated;
grant execute on function public.app_check_r2_storage_capacity(bigint) to service_role;

-- 5. Close course quiz quota TOCTOU race and restrict session creation to service_role
create or replace function public.app_prepare_course_quiz(p_lesson text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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

  -- Reserve quota atomically before upstream LLM generation begins.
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

  return jsonb_build_object(
    'lesson_body', coalesce(v_body, ''),
    'chunks', v_chunks
  );
end;
$$;

revoke all on function public.app_prepare_course_quiz(text) from public, anon, authenticated;
grant execute on function public.app_prepare_course_quiz(text) to authenticated;

drop function if exists public.app_create_course_quiz_session(text, jsonb);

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

  insert into public.course_quiz_sessions(user_id, lesson_id, questions)
  values (p_user_id, p_lesson, p_questions)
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

revoke all on function public.app_create_course_quiz_session(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.app_create_course_quiz_session(uuid, text, jsonb) to service_role;

-- 6. Prevent direct PostgREST p_skip_quota bypass and add anti-abuse ceilings on skipped-quota jobs
create or replace function app_private.is_structured_prompt_text(p_question text)
returns boolean
language sql immutable set search_path = '' as $$
  with q as (select btrim(coalesce(p_question, '')) as txt)
  select
    (txt ~* '^(soạn|tạo)\s+[0-9]+\s+thẻ(\s+ghi\s+nhớ)?' and txt ~* '(^|\n)\s*(hỏi|mặt trước)\s*:' and txt ~* '(^|\n)\s*(đáp|mặt sau)\s*:')
    or (txt ~* '^(soạn|tạo)\s+[0-9]+\s+câu(\s+hỏi)?\s+trắc\s+nghiệm' and (txt ~* '(^|\n)\s*đáp án(\s+đúng)?\s*:' or (txt ~ '(^|\n)\s*A\.\s+' and txt ~ '(^|\n)\s*B\.\s+')))
    or (txt ~* '^(soạn|tạo)\s+[0-9]+\s+ghi\s+chú' and txt ~* '(^|\n)\s*ghi\s+chú\s+1\s*:' and txt ~* '(^|\n)\s*nội\s+dung\s*:')
    or (txt ~* '^chuốt\s+ghi\s+chú' and txt ~* '(^|\n)\s*kết\s+quả\s*:')
    or (txt ~* '^tổng\s+hợp\s+tóm\s+tắt' and txt ~* '(^|\n)\s*tóm\s+tắt\s*:')
    or (txt ~* '^phân\s+tích\s+lỗi\s+sai' and txt ~* '(^|\n)\s*mẫu\s+lỗi\s+1\s*:' and txt ~* '(^|\n)\s*nhầm\s+lẫn\s*:')
    or (txt ~* '^sơ\s+đồ\s+tư\s+duy' and txt ~* '(^|\n)\s*nhánh\s+1\s*:')
    or (txt ~* '^đánh\s+giá\s+giảng\s+lại' and txt ~* '(^|\n)\s*điểm\s+rõ\s+ràng\s*:')
  from q;
$$;

revoke all on function app_private.is_structured_prompt_text(text) from public, anon, authenticated;

create or replace function public.app_begin_direct_chat(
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
  skip_q boolean := false;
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

  -- Never allow image turns to skip quota; only structured study prompts or short no-doc Tier-0 replies may skip normal chat quota.
  skip_q := coalesce(p_skip_quota, false)
    and not has_img
    and (
      app_private.is_structured_prompt_text(p_question)
      or (cardinality(p_documents) = 0 and length(trim(p_question)) <= 160)
    );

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

  if not app_private.is_admin(u) then
    if not skip_q then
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
    else
      -- Hard anti-abuse ceiling for skipped-quota tool/Tier-0 requests.
      if (
        select count(*) from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at >= ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
      ) >= 200 then
        raise exception 'RATE_LIMIT_DAILY';
      end if;
      if (
        select count(*) from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at > now() - interval '5 hours'
      ) >= 100 then
        raise exception 'RATE_LIMIT_5H';
      end if;
      if exists (
        select 1 from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at > now() - interval '2 seconds'
      ) then
        raise exception 'RATE_LIMIT_BURST';
      end if;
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
  skip_q boolean := false;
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

  skip_q := coalesce(p_skip_quota, false) and app_private.is_structured_prompt_text(p_question);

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

  if not app_private.is_admin(u) then
    if not skip_q then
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
    else
      if (
        select count(*) from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at >= ((now() at time zone 'Asia/Ho_Chi_Minh')::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
      ) >= 200 then
        raise exception 'RATE_LIMIT_DAILY';
      end if;
      if (
        select count(*) from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at > now() - interval '5 hours'
      ) >= 100 then
        raise exception 'RATE_LIMIT_5H';
      end if;
      if exists(
        select 1 from public.jobs
        where user_id = u and kind = 'chat'
          and coalesce((payload->>'skip_quota')::boolean, false)
          and created_at > now() - interval '2 seconds'
      ) then
        raise exception 'RATE_LIMIT_BURST';
      end if;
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

revoke all on function
  public.app_begin_direct_chat(uuid, text, uuid[], uuid, text, text, boolean, text, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text, boolean)
  from public, anon, authenticated;

grant execute on function
  public.app_begin_direct_chat(uuid, text, uuid[], uuid, text, text, boolean, text, text, text, boolean),
  public.app_send_message(uuid, text, uuid[], uuid, text, text, boolean)
  to authenticated;

-- 7. CSPRNG join codes, join-code brute-force throttling, annotation rate/count caps, and clone plan cap
create or replace function app_private.generate_join_code()
returns text
language plpgsql set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea;
  v_code text;
  idx integer;
  tries integer := 0;
begin
  loop
    -- gen_random_uuid() draws from the OS CSPRNG; take 8 random payload bytes (excluding version/variant nibbles).
    bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := '';
    for idx in 0 .. 7 loop
      v_code := v_code || substr(alphabet, 1 + (get_byte(bytes, idx) % length(alphabet)), 1);
    end loop;
    exit when not exists (select 1 from public.course_sections cs where cs.join_code = v_code);
    tries := tries + 1;
    if tries >= 20 then
      raise exception 'INVALID_INPUT';
    end if;
  end loop;
  return v_code;
end;
$$;

revoke all on function app_private.generate_join_code() from public, anon, authenticated;

create table if not exists app_private.section_join_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists section_join_attempts_user_time_idx
  on app_private.section_join_attempts (user_id, created_at desc);

alter table app_private.section_join_attempts enable row level security;
revoke all on app_private.section_join_attempts from public, anon, authenticated;

create or replace function public.app_join_course_section(p_join_code text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_join_code, '')));
  v_section public.course_sections;
begin
  if actor is null then raise exception 'UNAUTHORIZED'; end if;

  perform pg_advisory_xact_lock(hashtextextended('section_join:' || actor::text, 0));
  delete from app_private.section_join_attempts
  where user_id = actor and created_at < clock_timestamp() - interval '10 minutes';

  if (
    select count(*) from app_private.section_join_attempts
    where user_id = actor and created_at >= clock_timestamp() - interval '10 minutes'
  ) >= 10 then
    raise exception 'RATE_LIMIT';
  end if;

  insert into app_private.section_join_attempts(user_id) values (actor);

  if length(v_code) not between 6 and 16 then
    return jsonb_build_object('error', 'INVALID_JOIN_CODE');
  end if;

  select * into v_section from public.course_sections where join_code = v_code for update;
  if not found then
    return jsonb_build_object('error', 'INVALID_JOIN_CODE');
  end if;
  if not v_section.join_code_enabled then
    return jsonb_build_object('error', 'JOIN_CODE_DISABLED');
  end if;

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

revoke all on function public.app_join_course_section(text) from public, anon, authenticated;
grant execute on function public.app_join_course_section(text) to authenticated;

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

  perform pg_advisory_xact_lock(hashtextextended('doc_annot:' || actor::text, 0));

  if not app_private.is_admin(actor) then
    if (
      select count(*) from public.document_annotations
      where user_id = actor and created_at > now() - interval '10 minutes'
    ) >= 20 then
      raise exception 'RATE_LIMIT';
    end if;
  end if;

  select * into v_doc from app_private.document_index where id = p_document_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_root_id := v_doc.original_id;

  if not app_private.can_read_original(v_root_id) then
    raise exception 'NOT_FOUND';
  end if;

  if (
    select count(*) from public.document_annotations
    where document_id = v_root_id and user_id = actor
  ) >= 500 then
    raise exception 'RATE_LIMIT';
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
    (found and v_doc.user_id = actor)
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
    (found and v_doc.user_id = actor)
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

revoke all on function
  public.app_create_document_annotation(uuid, integer, text, text, text, uuid),
  public.app_toggle_annotation_resolved(uuid, boolean),
  public.app_delete_document_annotation(uuid)
  from public, anon, authenticated;

grant execute on function
  public.app_create_document_annotation(uuid, integer, text, text, text, uuid),
  public.app_toggle_annotation_resolved(uuid, boolean),
  public.app_delete_document_annotation(uuid)
  to authenticated;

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

  perform pg_advisory_xact_lock(hashtextextended('clone_res:' || actor::text, 0));

  if (select count(*) from public.learning_plans where user_id = actor) >= 50 then
    raise exception 'RATE_LIMIT';
  end if;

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
