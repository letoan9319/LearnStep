-- Upgrade app_fetch_direct_chat_context with full-document search, status/image metadata, and recent image continuity.

drop function if exists public.app_fetch_direct_chat_context(uuid, uuid[]);

create function public.app_fetch_direct_chat_context(
  p_conversation uuid,
  p_documents uuid[] default '{}'::uuid[],
  p_query text default null,
  p_subject text default null,
  p_exclude_message uuid default null,
  p_include_recent_image boolean default true
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  v_docs uuid[] := coalesce(p_documents, '{}'::uuid[]);
  v_subject text := case
    when p_subject in ('calculus', 'linear-algebra', 'physics') then p_subject
    else null
  end;
  v_history jsonb := '[]'::jsonb;
  v_recent_image jsonb := null;
  v_chunks jsonb := '[]'::jsonb;
  v_min_recent_seq bigint := null;
  v_last_user text := '';
  v_search_text text := '';
  v_tokens text[] := '{}'::text[];
  v_tsq tsquery := null;
begin
  if u is null then raise exception 'UNAUTHORIZED'; end if;
  if not exists (
    select 1 from public.conversations
    where id = p_conversation and user_id = u and (temporary_until is null or temporary_until > now())
  ) then
    raise exception 'NOT_FOUND';
  end if;

  if cardinality(v_docs) > 5 then
    raise exception 'INVALID_DOCUMENTS';
  end if;
  if cardinality(v_docs) > 0 and (
    select count(*) from public.documents
    where id = any(v_docs) and app_private.can_read_document(id)
  ) <> cardinality(v_docs) then
    raise exception 'INVALID_DOCUMENTS';
  end if;

  with recent_msgs as (
    select m.id, m.role, m.content, m.sequence, m.status
    from public.messages m
    where m.conversation_id = p_conversation
      and m.user_id = u
      and m.status in ('completed', 'stopped', 'interrupted')
      and (length(btrim(coalesce(m.content, ''))) > 0 or m.status in ('stopped', 'interrupted'))
      and (p_exclude_message is null or m.id <> p_exclude_message)
    order by m.sequence desc
    limit 14
  )
  select
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', h.id,
        'role', h.role,
        'content', h.content,
        'sequence', h.sequence,
        'status', h.status,
        'has_image', exists(
          select 1 from public.chat_message_images img
          where img.message_id = h.id and img.user_id = u
        )
      )
      order by h.sequence asc
    ), '[]'::jsonb),
    min(h.sequence)
  into v_history, v_min_recent_seq
  from recent_msgs h;

  if coalesce(p_include_recent_image, true) and v_min_recent_seq is not null then
    select jsonb_build_object(
      'message_id', m.id,
      'sequence', m.sequence,
      'mime', img.image_mime,
      'base64', encode(img.image_data, 'base64')
    )
    into v_recent_image
    from public.chat_message_images img
    join public.messages m on m.id = img.message_id
    where m.conversation_id = p_conversation
      and m.user_id = u
      and img.user_id = u
      and (p_exclude_message is null or m.id <> p_exclude_message)
      and m.sequence >= v_min_recent_seq
    order by m.sequence desc
    limit 1;
  end if;

  v_search_text := coalesce(btrim(p_query), '');
  if length(v_search_text) < 40 then
    select coalesce(left(btrim(m.content), 300), '')
    into v_last_user
    from public.messages m
    where m.conversation_id = p_conversation
      and m.user_id = u
      and m.role = 'user'
      and m.status = 'completed'
      and (p_exclude_message is null or m.id <> p_exclude_message)
      and length(btrim(coalesce(m.content, ''))) > 0
    order by m.sequence desc
    limit 1;
    if v_last_user <> '' then
      v_search_text := btrim(v_search_text || ' ' || v_last_user);
    end if;
  end if;

  if v_search_text <> '' then
    select coalesce(array_agg(tok), '{}'::text[])
    into v_tokens
    from (
      select distinct lower(m[1]) as tok
      from regexp_matches(lower(left(v_search_text, 400)), '[[:alnum:]]{2,}', 'g') as m
      where lower(m[1]) not in (
        'là', 'của', 'và', 'các', 'một', 'cho', 'với', 'khi', 'thì', 'này',
        'đó', 'gì', 'sao', 'tại', 'câu', 'bài', 'hãy', 'mình', 'tôi', 'em',
        'bạn', 'như', 'vào', 'được', 'trong', 'theo', 'nếu', 'hay', 'hoặc',
        'làm', 'giúp', 'hộ', 'xem', 'tiếp', 'lại', 'đúng', 'chưa', 'không'
      )
      limit 8
    ) t;

    begin
      v_tsq := websearch_to_tsquery('simple', left(v_search_text, 400));
    exception when others then
      v_tsq := null;
    end;
  end if;

  if cardinality(v_docs) > 0 then
    if v_tsq is not null or cardinality(v_tokens) > 0 then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'document_id', c.document_id,
          'document_name', c.document_name,
          'content', c.content,
          'page', c.page,
          'section', c.section,
          'paragraph', c.paragraph
        )
        order by c.score desc, c.ordinal asc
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
          dc.ordinal,
          (
            case
              when v_tsq is not null
                then coalesce(ts_rank_cd(to_tsvector('simple', coalesce(dc.section, '') || ' ' || dc.content), v_tsq), 0) * 4
              else 0
            end
            + (
              select count(*)
              from unnest(v_tokens) tok
              where position(tok in lower(coalesce(dc.section, '') || ' ' || dc.content)) > 0
            )
          ) as score
        from public.document_chunks dc
        join public.documents d on d.id = dc.document_id and dc.index_version = d.index_version
        where d.id = any(v_docs)
          and d.status = 'ready'
          and app_private.can_read_document(d.id)
      ) c
      where c.score > 0
      limit 24;
    end if;

    if v_chunks = '[]'::jsonb then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'document_id', c.document_id,
          'document_name', c.document_name,
          'content', c.content,
          'page', c.page,
          'section', c.section,
          'paragraph', c.paragraph
        )
        order by c.rn, c.document_id, c.ordinal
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
          dc.ordinal,
          row_number() over (partition by dc.document_id order by dc.ordinal asc) as rn
        from public.document_chunks dc
        join public.documents d on d.id = dc.document_id and dc.index_version = d.index_version
        where d.id = any(v_docs)
          and d.status = 'ready'
          and app_private.can_read_document(d.id)
      ) c
      where c.rn <= 12
      limit 24;
    end if;
  elsif v_tsq is not null or cardinality(v_tokens) > 0 then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'document_id', c.document_id,
        'document_name', c.document_name,
        'content', c.content,
        'page', c.page,
        'section', c.section,
        'paragraph', c.paragraph
      )
      order by c.score desc, c.ordinal asc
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
        dc.ordinal,
        (
          case
            when v_tsq is not null
              then coalesce(ts_rank_cd(to_tsvector('simple', coalesce(dc.section, '') || ' ' || dc.content), v_tsq), 0) * 4
            else 0
          end
          + (
            select count(*)
            from unnest(v_tokens) tok
            where position(tok in lower(coalesce(dc.section, '') || ' ' || dc.content)) > 0
          )
        ) as score
      from public.knowledge_documents k
      join public.documents d on d.id = k.document_id
      join public.document_chunks dc on dc.document_id = d.id and dc.index_version = d.index_version
      where d.status = 'ready'
        and (v_subject is null or d.subject = v_subject)
    ) c
    where c.score > 0
    limit 12;
  end if;

  return jsonb_build_object(
    'history', v_history,
    'chunks', v_chunks,
    'recent_image', v_recent_image
  );
end;
$$;

revoke all on function public.app_fetch_direct_chat_context(uuid, uuid[], text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.app_fetch_direct_chat_context(uuid, uuid[], text, text, uuid, boolean) to authenticated;
