-- Expand learning_plans.content JSONB size ceiling from 24 KB to 96 KB
-- to support up to 24 notes x 1200 chars and a 2000-char Vietnamese UTF-8 summary.
do $$
declare
  v_constraint text;
begin
  for v_constraint in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.learning_plans'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%octet_length%'
      and pg_get_constraintdef(c.oid) ilike '%content%'
  loop
    execute format('alter table public.learning_plans drop constraint %I', v_constraint);
  end loop;
end $$;

alter table public.learning_plans
  drop constraint if exists learning_plans_content_size_check;

alter table public.learning_plans
  add constraint learning_plans_content_size_check
  check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 96000);
