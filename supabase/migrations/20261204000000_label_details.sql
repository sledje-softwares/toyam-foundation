-- =====================================================================
-- D78 (user decision 2026-12-04): important details read from a file by the labeller.
--
-- The AI labelling pass also returns the details it can read on a photo or scan: vehicle registration /
-- chassis / engine numbers, odometer, date-time / place / GPS stamps printed on photos, document numbers /
-- dates / amounts, handwritten notes (verbatim, original script) and personal ID numbers (Aadhaar, PAN, DL,
-- phone; chosen knowingly by the user, amends CLAUDE.md rule 7 for this column). Who sees them: the same
-- people who see the description and transcript (staff in scope through evidence_labels; field operators for
-- their files through v_field_evidence_labels).
--
--   1. public.evidence_labels.details jsonb: null, or an array of 1..20 objects
--      {"kind": text, "value": text, "label": text|null}; kinds below; value 1..200 characters (handwritten_note
--      1..1000); label 1..60 characters or null (required for `other`); no other keys; whole value at most
--      16000 bytes as text. Checked by private.label_details_valid() (immutable). Only on LLM rows (guard);
--      rows stay immutable (the guard still allows only deactivation, which covers `details`).
--   2. record_llm_labels() stores `details` from the answer (and from the superseded first answer) on the first
--      row, beside the description / transcript. Bad input never fails the label write, the same way an
--      orphan translation or an over-long transcript does not: private.clean_label_details() keeps the valid
--      items in order and drops the rest (see its comment); nothing valid left (or absent / null / [] / not an
--      array) -> null.
--   3. private.file_active_labels() and public.v_field_evidence_labels gain `details` (last column); return
--      type changes, so both are dropped and recreated and the grants re-applied (as 20261202000000).
-- Guard and writer copied from 20261202000000 with the details additions only.
-- Pinned by supabase/tests/58_label_details.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Shape check, cleaner, column, guard
-- ---------------------------------------------------------------------
create function private.label_details_valid(p jsonb)
returns boolean
language sql immutable set search_path = '' as $$
    select case
        when p is null then true
        when jsonb_typeof(p) <> 'array' then false
        when jsonb_array_length(p) not between 1 and 20 then false
        when octet_length(p::text) > 16000 then false
        else not exists (
            select 1 from jsonb_array_elements(p) d
             where case when jsonb_typeof(d) <> 'object' then true else not coalesce(
                   (d - array['kind', 'value', 'label']) = '{}'::jsonb
               and jsonb_typeof(d->'kind') = 'string'
               and (d->>'kind') in ('registration_no', 'chassis_no', 'engine_no', 'odometer_km', 'stamp_datetime',
                                    'stamp_place', 'stamp_gps', 'document_no', 'document_date', 'amount', 'aadhaar_no',
                                    'pan_no', 'dl_no', 'phone_no', 'handwritten_note', 'other')
               and jsonb_typeof(d->'value') = 'string'
               and char_length(btrim(d->>'value')) >= 1
               and char_length(d->>'value') <= case when d->>'kind' = 'handwritten_note' then 1000 else 200 end
               and coalesce(jsonb_typeof(d->'label'), 'null') in ('null', 'string')
               and (coalesce(jsonb_typeof(d->'label'), 'null') = 'null'
                    or char_length(btrim(d->>'label')) between 1 and 60)
               and (d->>'kind' <> 'other' or coalesce(char_length(btrim(d->>'label')), 0) >= 1),
               false) end)
    end;
$$;
comment on function private.label_details_valid(jsonb) is
    'D78: shape check of evidence_labels.details (null, or 1..20 {kind, value, label} objects, value <= 200 chars '
    '(handwritten_note <= 1000), label <= 60 chars and required for other, <= 16000 bytes)';

-- Lenient normaliser used by record_llm_labels: a model answer with a bad detail must not lose its labels.
-- Not an array -> null. Per item, in order: must be an object; kind trimmed + lower-cased and one of the 16
-- kinds; value a string or number, trimmed, non-empty, and within its length limit (an over-long value is
-- DROPPED, not cut: a cut number is a wrong number); label a string or number, trimmed, cut to 60 characters,
-- empty -> null; `other` without a label is dropped; other keys are ignored. At most the first 20 valid items,
-- and an item that would take the array over 16000 bytes is dropped. Nothing left -> null.
create function private.clean_label_details(p jsonb)
returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    v_out   jsonb := '[]'::jsonb;
    v_d     jsonb;
    v_kind  text;
    v_value text;
    v_label text;
    v_next  jsonb;
begin
    if p is null or jsonb_typeof(p) <> 'array' then
        return null;
    end if;
    for v_d in select x from jsonb_array_elements(p) x loop
        exit when jsonb_array_length(v_out) >= 20;
        continue when jsonb_typeof(v_d) <> 'object';
        continue when coalesce(jsonb_typeof(v_d->'kind'), 'null') <> 'string';
        v_kind := lower(btrim(v_d->>'kind'));
        continue when v_kind not in ('registration_no', 'chassis_no', 'engine_no', 'odometer_km', 'stamp_datetime',
                                     'stamp_place', 'stamp_gps', 'document_no', 'document_date', 'amount', 'aadhaar_no',
                                     'pan_no', 'dl_no', 'phone_no', 'handwritten_note', 'other');
        continue when coalesce(jsonb_typeof(v_d->'value'), 'null') not in ('string', 'number');
        v_value := btrim(v_d->>'value');
        continue when v_value = ''
                   or char_length(v_value) > case when v_kind = 'handwritten_note' then 1000 else 200 end;
        v_label := case when coalesce(jsonb_typeof(v_d->'label'), 'null') in ('string', 'number')
                        then left(nullif(btrim(v_d->>'label'), ''), 60) end;
        continue when v_kind = 'other' and v_label is null;
        v_next := v_out || jsonb_build_array(jsonb_build_object('kind', v_kind, 'value', v_value, 'label', v_label));
        continue when octet_length(v_next::text) > 16000;
        v_out := v_next;
    end loop;
    return case when jsonb_array_length(v_out) = 0 then null else v_out end;
end $$;
comment on function private.clean_label_details(jsonb) is
    'D78: keeps the valid details of a model answer (in order, max 20, <= 16000 bytes), drops the rest; null when none';

-- a check constraint runs its function with the inserting user's rights (field / staff label inserts)
revoke all on function private.label_details_valid(jsonb) from public, anon;
grant execute on function private.label_details_valid(jsonb) to authenticated, service_role;
revoke all on function private.clean_label_details(jsonb) from public, anon, authenticated;
grant execute on function private.clean_label_details(jsonb) to service_role;

alter table public.evidence_labels
    add column details jsonb
        constraint evidence_labels_details_shape check (details is null or private.label_details_valid(details));
comment on column public.evidence_labels.details is
    'D78: details read from the file by the labeller, [{kind, value, label}] (registration / chassis / engine no., '
    'odometer, photo stamps, document no. / date / amount, handwritten notes, ID numbers incl. Aadhaar / PAN / DL / '
    'phone). First row of an LLM answer only; same readers as the description.';

create or replace function private.evidence_labels_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        new.created_at := now();
        if new.transcript is not null and new.source <> 'llm' then
            raise exception 'Only labeller answers carry a transcript' using errcode = '42501';
        end if;
        if new.transcript_en is not null and (new.source <> 'llm' or new.transcript is null) then
            raise exception 'A translation needs a labeller transcript on the same row' using errcode = '42501';
        end if;
        if new.details is not null and new.source <> 'llm' then
            raise exception 'Only labeller answers carry details' using errcode = '42501';
        end if;
        if new.source = 'operator'
           and (new.description is not null or new.model is not null or coalesce(new.confidence, 1) <> 1) then
            raise exception 'An operator tag carries a category only (no description, model or confidence)'
                using errcode = '42501';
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
--                           needs_detail, detail_reason, description, transcript, transcript_en,
--                           details: [{kind, value, label}]}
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
                                            needs_detail, detail_reason, description, transcript, transcript_en,
                                            details, model)
        select p_evidence_id, c.id, least(greatest(coalesce((x.l->>'confidence')::real, 0), 0), 1), 'llm',
               p_superseded->>'pipeline_version', false,
               coalesce((p_superseded->>'needs_detail')::boolean, true),
               left(nullif(btrim(p_superseded->>'detail_reason'), ''), 300),
               case when x.o = 1 then left(nullif(btrim(p_superseded->>'description'), ''), 1000) end,
               case when x.o = 1 then left(nullif(btrim(p_superseded->>'transcript'), ''), 8000) end,
               -- a translation only travels with a transcript (guard)
               case when x.o = 1 and nullif(btrim(p_superseded->>'transcript'), '') is not null
                    then left(nullif(btrim(p_superseded->>'transcript_en'), ''), 12000) end,
               case when x.o = 1 then private.clean_label_details(p_superseded->'details') end,
               left(p_superseded->>'model', 100)
          from jsonb_array_elements(p_superseded->'labels') with ordinality as x(l, o)
          join public.evidence_categories c on c.code = x.l->>'code';
        get diagnostics v_old = row_count;
    end if;

    -- first occurrence of a code wins (the parser already removes duplicates)
    insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, is_active,
                                        needs_detail, detail_reason, description, transcript, transcript_en,
                                        details, model)
    select p_evidence_id, d.category_id, d.confidence, 'llm', v_version, not v_human,
           coalesce((p_result->>'needs_detail')::boolean, true),
           left(nullif(btrim(p_result->>'detail_reason'), ''), 300),
           case when d.rn = 1 then left(nullif(btrim(p_result->>'description'), ''), 1000) end,
           case when d.rn = 1 then left(nullif(btrim(p_result->>'transcript'), ''), 8000) end,
           case when d.rn = 1 and nullif(btrim(p_result->>'transcript'), '') is not null
                then left(nullif(btrim(p_result->>'transcript_en'), ''), 12000) end,
           case when d.rn = 1 then private.clean_label_details(p_result->'details') end,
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
    'field matches replaced, inactive when a human label exists (D34, D35, D37); transcript (D56), its English '
    'translation (D75) and the details read from the file (D78, invalid items dropped) on the first row';

revoke all on function public.record_llm_labels(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_llm_labels(uuid, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 3. Field view gains the details
-- ---------------------------------------------------------------------
drop view public.v_field_evidence_labels;
drop function private.file_active_labels(uuid);

-- Active labels of one file, without confidence / model / version. Definer so it can read the rows the field
-- user does not select directly; only reachable through v_field_evidence_labels, whose `evidence` rows are
-- already filtered by the caller's RLS (`private` is not exposed by the API).
create function private.file_active_labels(p_evidence_id uuid)
returns table (label_id uuid, category_id uuid, category_code text, category_name text,
               source public.label_source, description text, created_at timestamptz, transcript text,
               transcript_en text, details jsonb)
language sql stable security definer set search_path = '' as $$
    select l.id, l.category_id, c.code, c.name, l.source, l.description, l.created_at, l.transcript, l.transcript_en,
           l.details
      from public.evidence_labels l
      join public.evidence_categories c on c.id = l.category_id
     where l.evidence_id = p_evidence_id and l.is_active
     order by l.created_at, l.id;
$$;

create view public.v_field_evidence_labels with (security_invoker = true) as
select e.id as evidence_id, e.case_id, l.label_id, l.category_id, l.category_code, l.category_name,
       l.source, l.description, l.created_at, l.transcript, l.transcript_en, l.details
  from public.evidence e
 cross join lateral private.file_active_labels(e.id) l
 where (select public.is_field());

comment on view public.v_field_evidence_labels is
    'D56 (amended 2026-11-28), D75, D78: active labels of the files a field user can see (RLS on evidence), with '
    'category, LLM description, transcript, its English translation and the details read from the file; never '
    'confidence, model, version or OCR (rule 4). Empty for staff, who read evidence_labels.';

revoke all on function private.file_active_labels(uuid) from public, anon;
grant execute on function private.file_active_labels(uuid) to authenticated, service_role;
revoke all on public.v_field_evidence_labels from anon, public;
grant select on public.v_field_evidence_labels to authenticated, service_role;
