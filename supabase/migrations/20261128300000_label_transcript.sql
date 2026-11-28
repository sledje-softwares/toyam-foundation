-- =====================================================================
-- D56 (2026-11-28): transcripts of written statements, staff-only.
--
--   1. public.evidence_labels.transcript: when the labeller sees a written / handwritten statement, letter,
--      declaration or other substantial prose, the escalation model (Sonnet, at high resolution) returns
--      the text verbatim in its original language. Stored like `description`: on the first row of the
--      LLM answer (record_llm_labels), at most 8000 characters. Only `llm` rows may carry one (guard).
--      Rows stay immutable (the guard still allows only deactivation).
--   2. record_llm_labels() stores `transcript` from the answer (and from the superseded first answer).
--      Otherwise unchanged (copied from 20261119300000).
--   3. Field operators never read the transcript (rule 4: OCR-like text is staff-only). Column privileges
--      cannot tell staff from field users (both are the `authenticated` role), so field users lose direct
--      SELECT on evidence_labels (p_labels_read is now staff-only, D44 scope unchanged) and read their
--      files' active labels through public.v_field_evidence_labels instead: category code / name, source
--      and description only (no transcript, confidence, model or pipeline version). The view is security
--      invoker over `evidence` (the caller's RLS decides which files: p_evidence_field_r) and gets the
--      label rows from private.file_active_labels(), a definer helper in the non-exposed `private`
--      schema. Field users can still insert operator tags (p_labels_field_w, plain insert).
--   4. v_case_checklist counted label matches through evidence_labels under the caller's RLS; it now uses
--      private.evidence_has_active_label() so the field checklist and complete_field_task (invoker,
--      called by the operator) keep counting labelled files. Same columns, same result.
-- Pinned by supabase/tests/36_label_transcript.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Column + guard
-- ---------------------------------------------------------------------
alter table public.evidence_labels
    add column transcript text check (char_length(transcript) <= 8000);
comment on column public.evidence_labels.transcript is
    'D56: verbatim transcript of a written statement / letter / declaration by the escalation model (LLM rows only, '
    'first row of the answer). Staff-only: field users read labels through v_field_evidence_labels, which omits it.';

create or replace function private.evidence_labels_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        new.created_at := now();
        if new.transcript is not null and new.source <> 'llm' then
            raise exception 'Only labeller answers carry a transcript' using errcode = '42501';
        end if;
        if coalesce(current_setting('app.filename_rule', true), '') = 'on' and new.source = 'filename_rule' then
            new.created_by := null;
            return new;
        end if;
        new.created_by := coalesce((select auth.uid()), new.created_by);
        if public.is_field() and new.source <> 'operator' then
            raise exception 'Field users can only add operator tags' using errcode = '42501';
        end if;
        if public.is_staff() and new.source not in ('human', 'operator') then
            raise exception 'Staff labels are recorded as human labels' using errcode = '42501';
        end if;
        return new;
    end if;
    -- updates: only deactivation
    if (to_jsonb(new) - 'is_active') is distinct from (to_jsonb(old) - 'is_active') or new.is_active then
        raise exception 'Labels can only be deactivated' using errcode = '42501';
    end if;
    return new;
end $$;

-- ---------------------------------------------------------------------
-- 2. Writer
-- ---------------------------------------------------------------------
-- p_result / p_superseded: {pipeline_version, model, labels: [{code, confidence}], fields: [{key, confidence}],
--                           needs_detail, detail_reason, description, transcript}
-- Returns {labels, superseded, field_matches, held_for_review}.
create or replace function public.record_llm_labels(p_evidence_id uuid, p_result jsonb, p_superseded jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_template uuid;
    v_version  text := nullif(btrim(p_result->>'pipeline_version'), '');
    v_model    text := nullif(btrim(p_result->>'model'), '');
    v_human    boolean;
    v_bad      text;
    v_labels   int;
    v_old      int := 0;
    v_fields   int;
begin
    select c.template_id into v_template
      from public.evidence e join public.cases c on c.id = e.case_id
     where e.id = p_evidence_id;
    if not found then
        raise exception 'Evidence not found' using errcode = 'P0002';
    end if;
    if v_version is null or v_model is null then
        raise exception 'pipeline_version and model are required' using errcode = '22023';
    end if;
    if jsonb_typeof(p_result->'labels') is distinct from 'array' or jsonb_array_length(p_result->'labels') = 0 then
        raise exception 'At least one label is required' using errcode = '22023';
    end if;
    if p_superseded is not null and (nullif(btrim(p_superseded->>'pipeline_version'), '') is null
                                     or nullif(btrim(p_superseded->>'model'), '') is null
                                     or jsonb_typeof(p_superseded->'labels') is distinct from 'array') then
        raise exception 'superseded needs pipeline_version, model and labels' using errcode = '22023';
    end if;

    select string_agg(distinct x->>'code', ', ') into v_bad
      from jsonb_array_elements(p_result->'labels' || coalesce(p_superseded->'labels', '[]'::jsonb)) x
     where not exists (select 1 from public.evidence_categories c where c.code = x->>'code' and c.is_active);
    if v_bad is not null then
        raise exception 'Unknown category: %', v_bad using errcode = '22023';
    end if;
    select string_agg(distinct x->>'key', ', ') into v_bad
      from jsonb_array_elements(coalesce(p_result->'fields', '[]'::jsonb)) x
     where not exists (select 1 from public.case_template_fields f where f.template_id = v_template and f.key = x->>'key');
    if v_bad is not null then
        raise exception 'Unknown field for the case template: %', v_bad using errcode = '22023';
    end if;

    -- one writer per file at a time
    perform pg_advisory_xact_lock(hashtextextended('record_llm_labels:' || p_evidence_id::text, 0));

    v_human := exists (select 1 from public.evidence_labels l
                        where l.evidence_id = p_evidence_id and l.is_active and l.source = 'human');

    update public.evidence_labels l set is_active = false
     where l.evidence_id = p_evidence_id and l.is_active and l.source = 'llm';

    if p_superseded is not null then
        insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, is_active,
                                            needs_detail, detail_reason, description, transcript, model)
        select p_evidence_id, c.id, least(greatest(coalesce((x.l->>'confidence')::real, 0), 0), 1), 'llm',
               p_superseded->>'pipeline_version', false,
               coalesce((p_superseded->>'needs_detail')::boolean, true),
               left(nullif(btrim(p_superseded->>'detail_reason'), ''), 300),
               case when x.o = 1 then left(nullif(btrim(p_superseded->>'description'), ''), 1000) end,
               case when x.o = 1 then left(nullif(btrim(p_superseded->>'transcript'), ''), 8000) end,
               left(p_superseded->>'model', 100)
          from jsonb_array_elements(p_superseded->'labels') with ordinality as x(l, o)
          join public.evidence_categories c on c.code = x.l->>'code';
        get diagnostics v_old = row_count;
    end if;

    -- first occurrence of a code wins (the parser already removes duplicates)
    insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, is_active,
                                        needs_detail, detail_reason, description, transcript, model)
    select p_evidence_id, d.category_id, d.confidence, 'llm', v_version, not v_human,
           coalesce((p_result->>'needs_detail')::boolean, true),
           left(nullif(btrim(p_result->>'detail_reason'), ''), 300),
           case when d.rn = 1 then left(nullif(btrim(p_result->>'description'), ''), 1000) end,
           case when d.rn = 1 then left(nullif(btrim(p_result->>'transcript'), ''), 8000) end,
           left(v_model, 100)
      from (select distinct on (c.id) c.id as category_id, x.o as rn,
                   least(greatest(coalesce((x.l->>'confidence')::real, 0), 0), 1) as confidence
              from jsonb_array_elements(p_result->'labels') with ordinality as x(l, o)
              join public.evidence_categories c on c.code = x.l->>'code'
             order by c.id, x.o) d
     order by d.rn;
    get diagnostics v_labels = row_count;

    -- LLM field matches mirror the current answer (the table has no is_active; readers take every row).
    -- Only rows written by earlier LLM answers of this file are replaced (their model is on its llm labels);
    -- matches from other sources (e.g. a category -> field map, model 'category_map') are left alone and
    -- never duplicated.
    delete from public.evidence_field_matches m
     where m.evidence_id = p_evidence_id
       and (m.model = left(v_model, 100)
            or m.model in (select l.model from public.evidence_labels l
                            where l.evidence_id = p_evidence_id and l.source = 'llm' and l.model is not null));
    insert into public.evidence_field_matches (evidence_id, field_id, score, model, pipeline_version)
    select distinct on (f.id) p_evidence_id, f.id, least(greatest(coalesce((x->>'confidence')::real, 0), 0), 1),
           left(v_model, 100), v_version
      from jsonb_array_elements(coalesce(p_result->'fields', '[]'::jsonb)) x
      join public.case_template_fields f on f.template_id = v_template and f.key = x->>'key'
     order by f.id, (x->>'confidence')::real desc nulls last
    on conflict (evidence_id, field_id, pipeline_version) do nothing;
    get diagnostics v_fields = row_count;

    return jsonb_build_object('labels', v_labels, 'superseded', v_old, 'field_matches', v_fields, 'held_for_review', v_human);
end $$;

comment on function public.record_llm_labels(uuid, jsonb, jsonb) is
    'Pipeline worker (service role): store one LLM label answer for a file atomically; earlier LLM labels deactivated, '
    'field matches replaced, inactive when a human label exists (D34, D35, D37); transcript on the first row (D56)';

revoke all on function public.record_llm_labels(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_llm_labels(uuid, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 3. Field users read labels through a view without the transcript
-- ---------------------------------------------------------------------
-- staff only now (D44 scope as in 20261128100000); field users use v_field_evidence_labels
alter policy p_labels_read on public.evidence_labels
    using ((select private.sees_all_cases())
           or ((select private.current_user_role()) = 'office' and private.can_manage_evidence(evidence_id)));

-- Active labels of one file, without transcript / confidence / model. Definer so it can read the rows the
-- field user no longer selects directly; it is only reachable through v_field_evidence_labels, whose
-- `evidence` rows are already filtered by the caller's RLS (`private` is not exposed by the API).
create or replace function private.file_active_labels(p_evidence_id uuid)
returns table (label_id uuid, category_id uuid, category_code text, category_name text,
               source public.label_source, description text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
    select l.id, l.category_id, c.code, c.name, l.source, l.description, l.created_at
      from public.evidence_labels l
      join public.evidence_categories c on c.id = l.category_id
     where l.evidence_id = p_evidence_id and l.is_active
     order by l.created_at, l.id;
$$;

create or replace view public.v_field_evidence_labels with (security_invoker = true) as
select e.id as evidence_id, e.case_id, l.label_id, l.category_id, l.category_code, l.category_name,
       l.source, l.description, l.created_at
  from public.evidence e
 cross join lateral private.file_active_labels(e.id) l
 where (select public.is_field());

comment on view public.v_field_evidence_labels is
    'D56: active labels of the files a field user can see (RLS on evidence), with category and LLM description; '
    'never the transcript, confidence, model or OCR (rule 4). Empty for staff, who read evidence_labels.';

-- ---------------------------------------------------------------------
-- 4. Checklist counts without the field user's direct label access
-- ---------------------------------------------------------------------
create or replace function private.evidence_has_active_label(p_evidence_id uuid, p_category_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.evidence_labels l
                    where l.evidence_id = p_evidence_id and l.is_active and l.category_id = p_category_id);
$$;

create or replace view public.v_case_checklist with (security_invoker = true) as
select i.id as checklist_item_id, t.case_id, i.task_id, i.position, i.description, i.category_id,
       i.is_mandatory, i.status,
       (select count(*) from public.evidence e
         where e.case_id = t.case_id and e.withdrawn_at is null and e.relevance <> 'not_relevant'
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- ---------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------
revoke all on function private.file_active_labels(uuid), private.evidence_has_active_label(uuid, uuid) from public, anon;
grant execute on function private.file_active_labels(uuid), private.evidence_has_active_label(uuid, uuid) to authenticated, service_role;
revoke all on public.v_field_evidence_labels from anon, public;
grant select on public.v_field_evidence_labels to authenticated, service_role;
