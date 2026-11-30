-- P2 WP9 (D71, docs/17 §C5 / "Provenance"): a finished draft pre-fills the EMPTY report boxes, saved as
-- "AI draft · not reviewed"; the office marks them reviewed (or edits them).
--
--   1. private.report_draft_prefill(draft): called by report_assist_finish (private.assist_finish_draft) in the same
--      transaction right after a draft is recorded `done`. Locks the case row (the lock save_case_field_values takes
--      first, so the two serialise), then writes each output field's value into case_field_values ONLY where the
--      case has no value for that field (no row, null / blank, or '[]' for multi_choice) and only when: the case is
--      still on the draft's template, in an editable status, the draft's judgement is still the latest, the field is
--      draft_enabled and not insurer_claim_no (case identity, rule 6), the value is non-empty, <= 20 000 characters
--      and its SHA-256 (D62 normalisation) equals output_hashes[key] (SEC-P2DB-1). A field with any value (office,
--      mail, suggestion, earlier AI) is not touched: the web shows the AI value beside it (D70 Replace / Keep mine).
--      Stored: source 'llm', updated_by = report_drafts.requested_by, source_ref =
--        {"assist": {id: draft_id, action: "draft", model, refs: [evidence ids of that field], edited: false,
--                    reviewed: false, judgement_id}}
--      A write refused by a trigger (e.g. a mirror check) skips that field only. One audit row
--      REPORT_DRAFT_PREFILLED per finished draft with counts only (no keys, no values). The values token
--      (private.report_values_token) covers value / source / updated_at of every row, so it changes with each
--      prefilled row and open workspaces get the usual conflict / RV409 refresh.
--   2. save_case_field_values: the compare-and-set lets an office save win over a pre-fill that landed after the
--      editor loaded the field empty (expected empty, new value non-empty, stored value still an unreviewed,
--      unedited AI pre-fill):
--      the office text is saved as plain office text (no assist entry). Every other mismatch is a conflict as
--      before. Saving any other value over a pre-fill (the editor showed the AI text) keeps the assist entry with
--      edited: true and source 'office' (unchanged D62 rule): editing counts as reviewed.
--   3. public.mark_fields_reviewed(case, keys) -> int: staff, can_manage_case, editable status; sets
--      source_ref.assist.reviewed = true (+ reviewed_by, reviewed_at) on the given fields whose value is still the
--      unedited AI draft value (source llm, action draft, reviewed false, edited false, hash = the draft's hash).
--      Audit REPORT_FIELDS_REVIEWED (keys only). A change of source_ref alone no longer moves updated_at /
--      updated_by (case_field_values_validate), so a review mark does not change the values token or the author.
--   4. public.case_unreviewed_ai_fields(case) -> (field_key, section_key, draft_id): security invoker (RLS on
--      case_field_values), staff only; the gap list "AI draft · not reviewed" (D71). Unreviewed boxes only WARN:
--      no approval / generate guard reads the reviewed flag.
-- No new enum value, no new table.

-- ---------------------------------------------------------------------
-- 0. case_field_values_validate: a source_ref-only change keeps updated_at / updated_by
-- ---------------------------------------------------------------------
create or replace function private.case_field_values_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'UPDATE'
       and (new.case_id, new.field_id, new.value, new.source, new.source_evidence_id, new.confidence)
           is not distinct from (old.case_id, old.field_id, old.value, old.source, old.source_evidence_id, old.confidence) then
        -- provenance marks only (D71 reviewed): the value, its author and its time stay as they were
        new.updated_by := old.updated_by;
        new.updated_at := old.updated_at;
        return new;
    end if;
    if not exists (select 1 from public.cases c join public.case_template_fields f on f.template_id = c.template_id
                    where c.id = new.case_id and f.id = new.field_id) then
        raise exception 'Field does not belong to the case template' using errcode = '23514';
    end if;
    if new.source_evidence_id is not null and not exists (
        select 1 from public.evidence e where e.id = new.source_evidence_id and e.case_id = new.case_id) then
        raise exception 'Source evidence does not belong to the case' using errcode = '23514';
    end if;
    new.updated_by := coalesce((select auth.uid()), new.updated_by);
    new.updated_at := now();
    return new;
end $$;

-- true when a stored value is empty for the D71 pre-fill (no value, blank, or an empty multi_choice list)
create or replace function private.field_value_is_empty(p_value text, p_type public.template_field_type) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(btrim(p_value, E' \t\r\n'), '') = ''
        or (p_type = 'multi_choice' and regexp_replace(p_value, '\s', '', 'g') = '[]');
$$;
revoke all on function private.field_value_is_empty(text, public.template_field_type) from public, anon, authenticated;

-- true when source / source_ref describe an unreviewed, unedited AI draft pre-fill (D71)
create or replace function private.is_unreviewed_draft_value(p_source public.field_value_source, p_ref jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_source = 'llm'
                    and jsonb_typeof(p_ref -> 'assist') = 'object'
                    and p_ref -> 'assist' ->> 'action' = 'draft'
                    and p_ref -> 'assist' -> 'reviewed' = 'false'::jsonb
                    and coalesce(p_ref -> 'assist' -> 'edited', 'false'::jsonb) = 'false'::jsonb, false);
$$;
revoke all on function private.is_unreviewed_draft_value(public.field_value_source, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. Pre-fill (called from private.assist_finish_draft below)
-- ---------------------------------------------------------------------
-- returns {filled, kept, skipped, reason?}; never raises for a field (a refused write skips that field)
create or replace function private.report_draft_prefill(p_draft_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_d       public.report_drafts;
    v_case    public.cases;
    v_f       record;
    v_row     public.case_field_values;
    v_value   text;
    v_assist  jsonb;
    v_filled  int := 0;
    v_kept    int := 0;
    v_skipped int := 0;
    v_reason  text;
    v_result  jsonb;
begin
    select * into v_d from public.report_drafts d where d.id = p_draft_id;
    if not found or v_d.status <> 'done' or v_d.output is null or v_d.output_hashes is null then
        return null;
    end if;
    -- the lock save_case_field_values / mark_fields_reviewed take first: a save in flight finishes before we read
    select * into v_case from public.cases c where c.id = v_d.case_id for update;
    if v_case.template_id is distinct from v_d.template_id then
        v_reason := 'template_changed';
    elsif not private.report_editable_status(v_case.status) then
        v_reason := 'report_locked';
    elsif v_d.judgement_id is distinct from private.latest_case_judgement(v_d.case_id) then
        v_reason := 'judgement_changed';
    end if;

    if v_reason is null then
        for v_f in
            select f.id as field_id, f.key, f.field_type, f.draft_enabled, o ->> 'value' as value,
                   coalesce((select jsonb_agg(distinct r -> 'evidence_id')
                               from jsonb_array_elements(case when jsonb_typeof(o -> 'refs') = 'array' then o -> 'refs' else '[]' end) r
                              where jsonb_typeof(r -> 'evidence_id') = 'string'), '[]'::jsonb) as refs
              from jsonb_array_elements(case when jsonb_typeof(v_d.output -> 'fields') = 'array'
                                             then v_d.output -> 'fields' else '[]' end) o
              join public.case_template_fields f on f.template_id = v_d.template_id and f.key = o ->> 'key'
              join public.case_template_sections s on s.id = f.section_id
             where jsonb_typeof(o -> 'value') = 'string'
             order by s.position, f.position
        loop
            v_value := nullif(btrim(replace(v_f.value, E'\r\n', E'\n'), E' \t\r\n'), '');
            if v_value is null or private.field_value_is_empty(v_value, v_f.field_type) then
                continue;   -- nothing to fill (e.g. a fixed value that is empty)
            end if;
            if not v_f.draft_enabled or v_f.key = 'insurer_claim_no' or char_length(v_value) > 20000
               or private.assist_value_sha256(v_value) is distinct from (v_d.output_hashes ->> v_f.key) then
                v_skipped := v_skipped + 1;
                continue;
            end if;
            v_row := null;
            select * into v_row from public.case_field_values v
             where v.case_id = v_d.case_id and v.field_id = v_f.field_id for update;
            if v_row.id is not null and not private.field_value_is_empty(v_row.value, v_f.field_type) then
                v_kept := v_kept + 1;   -- the box has a value: the AI text is only a suggestion beside it
                continue;
            end if;
            v_assist := jsonb_build_object('id', v_d.id, 'action', 'draft', 'model', v_d.model, 'refs', v_f.refs,
                                           'edited', false, 'reviewed', false, 'judgement_id', v_d.judgement_id);
            begin
                if v_row.id is null then
                    insert into public.case_field_values (case_id, field_id, value, source, source_ref, updated_by)
                    values (v_d.case_id, v_f.field_id, v_value, 'llm', jsonb_build_object('assist', v_assist), v_d.requested_by);
                else
                    update public.case_field_values
                       set value = v_value, source = 'llm', confidence = null, source_evidence_id = null,
                           source_ref = jsonb_build_object('assist', v_assist), updated_by = v_d.requested_by
                     where id = v_row.id;
                end if;
                v_filled := v_filled + 1;
            exception when others then
                v_skipped := v_skipped + 1;   -- e.g. a mirror trigger refused the value: that box stays empty
            end;
        end loop;
    end if;

    v_result := jsonb_build_object('filled', v_filled, 'kept', v_kept, 'skipped', v_skipped)
                || case when v_reason is not null then jsonb_build_object('reason', v_reason) else '{}'::jsonb end;
    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_d.requested_by, 'REPORT_DRAFT_PREFILLED', 'report_drafts', v_d.id,
            jsonb_build_object('case_id', v_d.case_id, 'draft_id', v_d.id) || v_result);
    return v_result;
end $$;
comment on function private.report_draft_prefill(uuid) is
    'D71: writes a done draft''s values into the EMPTY report boxes (source llm, assist.reviewed false); called by '
    'report_assist_finish; audit REPORT_DRAFT_PREFILLED with counts only';
revoke all on function private.report_draft_prefill(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1b. Draft finish (as 20261130800000, SEC-P2DB-1 kept) + the pre-fill after `done`
-- ---------------------------------------------------------------------
-- result.draft: {status: done | failed, output?, output_hashes?, bundle_sha256?, context?, error_code?}
create or replace function private.assist_finish_draft(p_row public.model_calls, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_d        public.report_drafts;
    v_in       jsonb := coalesce(p_result->'draft', '{}'::jsonb);
    v_ok       boolean := (p_result->>'ok')::boolean;
    v_status   text;
    v_hashes   jsonb;
    v_output   jsonb;
    v_fields   jsonb;
    v_code     text;
    v_sets     jsonb;
    v_key      text;
    v_val      jsonb;
    v_got      text;
begin
    if p_row.feature <> 'draft' then
        if p_result ? 'draft' then
            raise exception 'result.draft is not accepted for this call' using errcode = '22023';
        end if;
        return;
    end if;
    if jsonb_typeof(v_in) <> 'object' then
        raise exception 'result.draft must be an object' using errcode = '22023';
    end if;
    select * into v_d from public.report_drafts d where d.model_call_id = p_row.id for update;
    if not found then
        raise exception 'No draft for this call' using errcode = 'P0002';
    end if;
    if v_d.status not in ('queued', 'running') then
        return;   -- released meanwhile (timeout): the usage is still recorded, the draft stays as it is
    end if;

    v_status := coalesce(v_in->>'status', case when v_ok then 'done' else 'failed' end);
    if v_status not in ('done', 'failed') or (v_status = 'done' and not v_ok) then
        raise exception 'result.draft.status must be done (with ok) or failed' using errcode = '22023';
    end if;
    if v_in ? 'bundle_sha256' and jsonb_typeof(v_in->'bundle_sha256') <> 'null'
       and coalesce(v_in->>'bundle_sha256', '') !~ '^[0-9a-f]{64}$' then
        raise exception 'result.draft.bundle_sha256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if v_in ? 'context' and jsonb_typeof(v_in->'context') not in ('object', 'null') then
        raise exception 'result.draft.context must be an object' using errcode = '22023';
    end if;
    if char_length(coalesce(v_in->'context', 'null'::jsonb)::text) > 20000 then
        raise exception 'result.draft.context is too large' using errcode = '22023';
    end if;

    if v_status = 'done' then
        v_output := v_in->'output';
        v_hashes := v_in->'output_hashes';
        if jsonb_typeof(v_output) is distinct from 'object' or jsonb_typeof(v_hashes) is distinct from 'object' then
            raise exception 'A done draft needs output and output_hashes objects' using errcode = '22023';
        end if;
        if char_length(v_output::text) > 2000000 then
            raise exception 'The draft output is too large' using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_each(v_hashes) h
                    where jsonb_typeof(h.value) <> 'string' or (h.value #>> '{}') !~ '^[0-9a-f]{64}$'
                       or not exists (select 1 from public.case_template_fields f
                                       where f.template_id = v_d.template_id and f.key = h.key and f.draft_enabled)) then
            raise exception 'output_hashes must map drafted fields of the template to SHA-256 hashes' using errcode = '22023';
        end if;
        -- SEC-P2DB-1: output.fields is a list of {key, value} with unique keys, each hashed in output_hashes;
        -- the value shown to the office is the value provenance accepts as unedited AI text
        v_fields := coalesce(v_output->'fields', '[]'::jsonb);
        if jsonb_typeof(v_fields) <> 'array' then
            raise exception 'output.fields must be a list' using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_array_elements(v_fields) f
                    where jsonb_typeof(f) <> 'object' or jsonb_typeof(f->'key') is distinct from 'string'
                       or jsonb_typeof(f->'value') not in ('string', 'null')
                       or not (v_hashes ? (f->>'key'))
                       or (v_hashes->>(f->>'key')) <> private.assist_value_sha256(f->>'value'))
           or (select count(*) from jsonb_array_elements(v_fields)) <> (select count(distinct f->>'key') from jsonb_array_elements(v_fields) f) then
            raise exception 'Each output field needs a unique key, a text value and the hash of that value in output_hashes'
                using errcode = '22023';
        end if;
        -- every evidence id the output cites is a file of this case
        if exists (select 1 from (
                       select r->>'evidence_id' as id
                         from jsonb_array_elements(v_fields) f,
                              jsonb_array_elements(case when jsonb_typeof(f->'refs') = 'array' then f->'refs' else '[]' end) r
                       union all
                       select p->>'evidence_id'
                         from jsonb_array_elements(case when jsonb_typeof(v_output->'photos') = 'array' then v_output->'photos' else '[]' end) p) x
                    where x.id is null
                       or x.id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       or not exists (select 1 from public.evidence e where e.id = x.id::uuid and e.case_id = v_d.case_id)) then
            raise exception 'The draft cites a file that is not part of this case' using errcode = '22023';
        end if;
        -- rule 5: a field the outcome fixes may only carry the fixed value (output value, else its hash)
        select o->'sets' into v_sets
          from public.case_judgements j
          join public.case_templates t on t.id = j.template_id
          cross join lateral jsonb_array_elements(t.judgement->'outcomes') o
         where j.id = v_d.judgement_id and o->>'key' = j.outcome_key;
        for v_key, v_val in select k, v from jsonb_each(coalesce(v_sets, '{}'::jsonb)) x(k, v) loop
            select f->>'value' into v_got from jsonb_array_elements(v_fields) f where f->>'key' = v_key limit 1;
            if found then
                if not private.judgement_value_matches(v_val, v_got) then
                    v_code := 'contradicts_judgement';
                end if;
            elsif v_hashes ? v_key then
                if jsonb_typeof(v_val) not in ('string', 'null')
                   or (v_hashes->>v_key) <> private.assist_value_sha256(v_val #>> '{}') then
                    v_code := 'contradicts_judgement';
                end if;
            end if;
        end loop;
        if v_code is not null then
            update public.report_drafts
               set status = 'failed', error_code = v_code, finished_at = now(),
                   provider = left(p_result->>'provider', 60), model = left(p_result->>'model', 120),
                   prompt_version = left(p_result->>'prompt_version', 60),
                   bundle_sha256 = coalesce(v_in->>'bundle_sha256', bundle_sha256),
                   context = coalesce(case when jsonb_typeof(v_in->'context') = 'object' then v_in->'context' end, context)
             where id = v_d.id;
            return;
        end if;
        update public.report_drafts
           set status = 'done', output = v_output, output_hashes = v_hashes, error_code = null, finished_at = now(),
               started_at = coalesce(started_at, now()),
               provider = left(p_result->>'provider', 60), model = left(p_result->>'model', 120),
               prompt_version = left(p_result->>'prompt_version', 60),
               bundle_sha256 = coalesce(v_in->>'bundle_sha256', bundle_sha256),
               context = coalesce(case when jsonb_typeof(v_in->'context') = 'object' then v_in->'context' end, context)
         where id = v_d.id;
        -- D71: same transaction, the empty boxes get the draft's values
        perform private.report_draft_prefill(v_d.id);
        return;
    end if;

    v_code := coalesce(nullif(v_in->>'error_code', ''), nullif(p_result->>'error_code', ''), 'upstream_error');
    if v_code !~ '^[a-z][a-z0-9_]{1,63}$' then
        raise exception 'error_code must be a snake_case code' using errcode = '22023';
    end if;
    update public.report_drafts
       set status = 'failed', error_code = v_code, finished_at = now(),
           provider = left(p_result->>'provider', 60), model = left(p_result->>'model', 120),
           prompt_version = left(p_result->>'prompt_version', 60),
           bundle_sha256 = coalesce(v_in->>'bundle_sha256', bundle_sha256),
           context = coalesce(case when jsonb_typeof(v_in->'context') = 'object' then v_in->'context' end, context)
     where id = v_d.id;
end $$;
revoke all on function private.assist_finish_draft(public.model_calls, jsonb) from public, anon, authenticated;
-- ---------------------------------------------------------------------
-- 2. save_case_field_values: an office save wins over a pre-fill that landed after the editor loaded the box empty
-- ---------------------------------------------------------------------
-- As 20261130200000 (4 arguments; the 3-argument wrapper is unchanged) except v_over_prefill.
-- save_case_field_values (4 arguments)
-- ---------------------------------------------------------------------
-- p_values:   {"<field key>": "<value>" | null, ...}   (null or blank clears the value)
-- p_expected: {"<field key>": "<value as loaded>" | null, ...}  one entry per key of p_values
-- p_assist:   {"<field key>": "<assist id>", ...} or null; entries for keys not in p_values are ignored
-- returns     {"saved": ["key", ...], "conflicts": {"key": {value, source, updated_at, updated_by, updated_by_name}}}
create or replace function public.save_case_field_values(p_case_id uuid, p_values jsonb, p_expected jsonb, p_assist jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_case      public.cases;
    v_key       text;
    v_raw       jsonb;
    v_value     text;
    v_expected  text;
    v_field_id  uuid;
    v_row       public.case_field_values;
    v_saved     text[] := '{}';
    v_conflicts jsonb  := '{}';
    v_prov      jsonb;
    v_assist    jsonb;
    v_source    public.field_value_source;
    v_ref       jsonb;
    v_over_prefill boolean;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can edit reports' using errcode = '42501';
    end if;
    if p_values is null or jsonb_typeof(p_values) <> 'object'
       or p_expected is null or jsonb_typeof(p_expected) <> 'object' then
        raise exception 'Values and expected values must be JSON objects' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_object_keys(p_values)) > 300 then
        raise exception 'Too many fields in one save' using errcode = '22023';
    end if;
    if p_assist is not null and jsonb_typeof(p_assist) <> 'null' then
        if jsonb_typeof(p_assist) <> 'object' or (select count(*) from jsonb_object_keys(p_assist)) > 300 then
            raise exception 'Assist references must be a JSON object of field key → id' using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_each(p_assist) a
                    where jsonb_typeof(a.value) <> 'string'
                       or (a.value #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
            raise exception 'Unknown assist reference' using errcode = '22023';
        end if;
    else
        p_assist := null;
    end if;

    -- One save per case at a time: the compare-and-set below cannot interleave with another save.
    select * into v_case from public.cases c where c.id = p_case_id for update;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'Only the case owner, an orchestrator or an admin can edit this report' using errcode = '42501';
    end if;
    if not private.report_editable_status(v_case.status) then
        raise exception '%', case v_case.status
            when 'orchestrator_review' then 'The report is waiting for approval or approved, so its values are locked'
            when 'submitted' then 'The report has been sent. Reopen the case to change it'
            when 'closed' then 'The case is closed'
            else 'The case is cancelled' end
            using errcode = '55000';
    end if;
    if v_case.template_id is null then
        raise exception 'This case has no template' using errcode = '22023';
    end if;

    for v_key, v_raw in select * from jsonb_each(p_values) loop
        select f.id into v_field_id from public.case_template_fields f
         where f.template_id = v_case.template_id and f.key = v_key;
        if v_field_id is null then
            raise exception 'Unknown field: %', left(v_key, 80) using errcode = '22023';
        end if;
        if jsonb_typeof(v_raw) not in ('string', 'null') then
            raise exception 'Value of % must be text', v_key using errcode = '22023';
        end if;
        if not (p_expected ? v_key) or jsonb_typeof(p_expected -> v_key) not in ('string', 'null') then
            raise exception 'Expected value of % is missing', v_key using errcode = '22023';
        end if;
        v_value    := nullif(btrim(replace(v_raw #>> '{}', E'\r\n', E'\n'), E' \t\r\n'), '');
        v_expected := p_expected ->> v_key;
        if char_length(v_value) > 20000 then
            raise exception 'Value of % is too long', v_key using errcode = '22023';
        end if;

        -- provenance first: an unusable id refuses the whole save
        v_prov := null;
        if p_assist is not null and p_assist ? v_key then
            v_prov := private.assist_provenance(p_case_id, v_key, (p_assist ->> v_key)::uuid);
        end if;

        v_row := null;
        select * into v_row from public.case_field_values v
         where v.case_id = p_case_id and v.field_id = v_field_id for update;

        -- compare-and-set: the stored value must still be the value the editor loaded, except (D71) when the editor
        -- loaded the box empty and only an unreviewed, unedited AI pre-fill landed since: the office text wins
        v_over_prefill := btrim(replace(coalesce(v_expected, ''), E'\r\n', E'\n'), E' \t\r\n') = ''
                          and v_value is not null and v_row.id is not null
                          and private.is_unreviewed_draft_value(v_row.source, v_row.source_ref);
        if btrim(replace(coalesce(v_row.value, ''), E'\r\n', E'\n'), E' \t\r\n')
           is distinct from btrim(replace(coalesce(v_expected, ''), E'\r\n', E'\n'), E' \t\r\n')
           and not v_over_prefill then
            v_conflicts := v_conflicts || jsonb_build_object(v_key, jsonb_build_object(
                'value', v_row.value,
                'source', v_row.source,
                'updated_at', v_row.updated_at,
                'updated_by', v_row.updated_by,
                'updated_by_name', (select p.full_name from public.profiles p where p.id = v_row.updated_by)));
            continue;
        end if;
        if coalesce(v_row.value, '') = coalesce(v_value, '') then
            continue;   -- nothing changes
        end if;

        v_source := 'office';
        v_ref    := null;
        if v_prov is not null then
            v_assist := jsonb_build_object(
                'id', v_prov->'id', 'action', v_prov->'action', 'model', v_prov->'model',
                'refs', coalesce(v_prov->'refs', '[]'::jsonb),
                'edited', encode(extensions.digest(coalesce(v_value, ''), 'sha256'), 'hex') is distinct from (v_prov->>'sha256'));
            if jsonb_typeof(v_prov->'judgement_id') = 'string' then
                v_assist := v_assist || jsonb_build_object('judgement_id', v_prov->'judgement_id');
            end if;
            if not (v_assist->>'edited')::boolean then
                v_source := 'llm';
            end if;
            v_ref := jsonb_build_object('assist', v_assist);
        elsif v_over_prefill then
            v_ref := null;   -- typed into a box the editor showed empty: the office's own text, not an edit of AI text
        elsif v_row.id is not null and jsonb_typeof(v_row.source_ref -> 'assist') = 'object' then
            -- a plain save after accepting AI text keeps where it came from, marked edited
            v_ref := jsonb_build_object('assist', (v_row.source_ref -> 'assist') || '{"edited": true}'::jsonb);
        end if;

        if v_row.id is null then
            insert into public.case_field_values (case_id, field_id, value, source, source_ref)
            values (p_case_id, v_field_id, v_value, v_source, v_ref);
        else
            update public.case_field_values
               set value = v_value, source = v_source, confidence = null, source_evidence_id = null, source_ref = v_ref
             where id = v_row.id;
        end if;
        v_saved := v_saved || v_key;
    end loop;

    return jsonb_build_object('saved', to_jsonb(v_saved), 'conflicts', v_conflicts);
end $$;

comment on function public.save_case_field_values(uuid, jsonb, jsonb, jsonb) is
    'The only way staff write report values: D44/D45 scope, editable statuses, compare-and-set per field; '
    'p_assist {field key: format / draft id} records AI provenance (D62)';

revoke all on function public.save_case_field_values(uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_case_field_values(uuid, jsonb, jsonb, jsonb) to authenticated;


-- ---------------------------------------------------------------------
-- 3. mark_fields_reviewed
-- ---------------------------------------------------------------------
-- p_field_keys: 1-300 field keys of the case template. Returns the number of fields marked; a key whose value is not
-- (or no longer) an unreviewed, unedited AI draft value is left as it is (already reviewed, edited, office text).
create or replace function public.mark_fields_reviewed(p_case_id uuid, p_field_keys text[]) returns int
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_case public.cases;
    v_keys text[];
    v_done text[];
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can review report values' using errcode = '42501';
    end if;
    if p_field_keys is null or cardinality(p_field_keys) = 0 or cardinality(p_field_keys) > 300 then
        raise exception 'Give 1 to 300 field keys' using errcode = '22023';
    end if;
    select * into v_case from public.cases c where c.id = p_case_id for update;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'Only the case owner, an orchestrator or an admin can review this report' using errcode = '42501';
    end if;
    if not private.report_editable_status(v_case.status) then
        raise exception 'The report values are locked in this status' using errcode = '55000';
    end if;
    if v_case.template_id is null then
        raise exception 'This case has no template' using errcode = '22023';
    end if;
    select array_agg(distinct k) into v_keys from unnest(p_field_keys) k;
    if exists (select 1 from unnest(v_keys) k
                where k is null or not exists (select 1 from public.case_template_fields f
                                                where f.template_id = v_case.template_id and f.key = k)) then
        raise exception 'Unknown field' using errcode = '22023';
    end if;

    with t as (
        select v.id, f.key
          from public.case_field_values v
          join public.case_template_fields f on f.id = v.field_id and f.template_id = v_case.template_id
         where v.case_id = p_case_id and f.key = any (v_keys)
           and private.is_unreviewed_draft_value(v.source, v.source_ref)
           and coalesce(v.source_ref -> 'assist' ->> 'id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           and exists (select 1 from public.report_drafts d
                        where d.id = (v.source_ref -> 'assist' ->> 'id')::uuid and d.case_id = p_case_id
                          and d.output_hashes ->> f.key = private.assist_value_sha256(v.value))
           for update of v
    ), u as (
        update public.case_field_values v
           set source_ref = jsonb_set(v.source_ref, '{assist}', (v.source_ref -> 'assist')
                   || jsonb_build_object('reviewed', true, 'reviewed_by', v_uid, 'reviewed_at', now()))
          from t
         where v.id = t.id
        returning t.key
    )
    select coalesce(array_agg(u.key order by u.key), '{}') into v_done from u;

    if cardinality(v_done) > 0 then
        insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
        values (v_uid, 'REPORT_FIELDS_REVIEWED', 'case_field_values', p_case_id,
                jsonb_build_object('case_id', p_case_id, 'field_keys', to_jsonb(v_done), 'count', cardinality(v_done)));
    end if;
    return cardinality(v_done);
end $$;
comment on function public.mark_fields_reviewed(uuid, text[]) is
    'D71: marks AI draft pre-fills as reviewed (source_ref.assist.reviewed true, reviewed_by, reviewed_at) where the '
    'value is still the unedited draft value; staff, can_manage_case, editable status; audit REPORT_FIELDS_REVIEWED';
revoke all on function public.mark_fields_reviewed(uuid, text[]) from public, anon;
grant execute on function public.mark_fields_reviewed(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Gap list: unreviewed AI boxes of a case (RLS applies: staff in scope only)
-- ---------------------------------------------------------------------
create or replace function public.case_unreviewed_ai_fields(p_case_id uuid)
returns table (field_key text, section_key text, draft_id uuid)
language sql stable security invoker set search_path = '' as $$
    select f.key, s.key, (v.source_ref -> 'assist' ->> 'id')::uuid
      from public.case_field_values v
      join public.case_template_fields f on f.id = v.field_id
      join public.case_template_sections s on s.id = f.section_id
     where v.case_id = p_case_id and public.is_staff()
       -- same test as private.is_unreviewed_draft_value (inlined: private helpers are closed to authenticated)
       and v.source = 'llm' and jsonb_typeof(v.source_ref -> 'assist') = 'object'
       and v.source_ref -> 'assist' ->> 'action' = 'draft'
       and v.source_ref -> 'assist' -> 'reviewed' = 'false'::jsonb
       and coalesce(v.source_ref -> 'assist' -> 'edited', 'false'::jsonb) = 'false'::jsonb
       and coalesce(v.source_ref -> 'assist' ->> 'id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     order by s.position, f.position;
$$;
comment on function public.case_unreviewed_ai_fields(uuid) is
    'D71 gap list: fields still holding an unreviewed, unedited AI draft pre-fill ("AI draft · not reviewed"); '
    'security invoker (RLS on case_field_values), staff only; advisory, nothing blocks on it';
revoke all on function public.case_unreviewed_ai_fields(uuid) from public, anon;
grant execute on function public.case_unreviewed_ai_fields(uuid) to authenticated;
