-- P2 WP7a: security review of the Phase 2 database (20261130000000 … 20261130600000).
-- Findings, fixes and tests: docs/15-security-findings/G-phase2-db.md, supabase/tests/50_p2_sec_db.test.sql.
--
--   SEC-P2DB-1  report_assist_finish: every output field must carry the hash stored for it (the value the office
--               sees is the value provenance accepts), and the judgement's fixed values are checked against the
--               output values, multi_choice lists included (rule 5 no longer rests on the edge function alone).
--   SEC-P2DB-2  set_report_photo_choices: a draft id is accepted as the source only for photos of that draft's
--               plan for the section, and only while its output is kept (no forged "AI plan" provenance).
--   SEC-P2DB-3  Per-case daily limits hold across users: the limit check takes a per-case lock when the action
--               has per_case_per_day (the per-user lock alone let two users of one case pass together).
--   SEC-P2DB-4  Draft outputs are cleared 14 days after the run on every assist call (crosscheck runs whenever a
--               report workspace opens), not only when someone starts a new draft (D66 retention).
--   SEC-P2DB-5  service_role loses direct INSERT / UPDATE / DELETE / TRUNCATE on the append-only Phase 2 tables
--               (TRUNCATE skips the row guards); it writes through the security-definer RPCs only. model_calls keeps
--               SELECT / INSERT / UPDATE for the pipeline (6.10), not DELETE / TRUNCATE.
--   SEC-P2DB-6  Daily caps per case on append-only office writes: 50 judgements, 200 cross-check acknowledgements.

-- ---------------------------------------------------------------------
-- SEC-P2DB-4: draft output retention
-- ---------------------------------------------------------------------
create or replace function private.purge_report_draft_outputs() returns void
language sql security definer set search_path = '' as $$
    update public.report_drafts d set output = null
     where d.output is not null and d.finished_at < now() - interval '14 days';
$$;
comment on function private.purge_report_draft_outputs() is
    'D66: clears report_drafts.output 14 days after the run finished (hashes and ids stay); called on every assist call';
revoke all on function private.purge_report_draft_outputs() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- SEC-P2DB-3 + 4: limit check (called by report_assist_begin for every action, after the per-user lock)
-- ---------------------------------------------------------------------
-- Lock order: per user (report_assist_begin) -> per case draft (draft only) -> per case and action (here).
create or replace function private.assist_limit_check(p_uid uuid, p_action text, p_case_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_state jsonb;
begin
    perform private.purge_report_draft_outputs();
    if p_case_id is not null
       and exists (select 1 from public.assist_limits l
                    where l.action = p_action and l.role is null and l.per_case_per_day is not null) then
        perform pg_advisory_xact_lock(hashtextextended('report_assist_case:' || p_action || ':' || p_case_id::text, 0));
    end if;
    v_state := private.assist_limit_state(p_uid, p_action, p_case_id);
    if (v_state->>'code') = 'assist_disabled' then
        perform private.assist_refuse('assist_disabled', 'RA503', 'This assist action is switched off');
    elsif (v_state->>'code') = 'rate_limited' then
        perform private.assist_refuse('rate_limited', 'RA429',
            case v_state->'detail'->>'limit'
                when 'per_user_per_minute' then 'Too many requests. Try again shortly'
                when 'per_case_per_day' then 'This case reached its daily limit. It resets at midnight India time'
                else 'Daily limit reached. It resets at midnight India time' end,
            v_state->'detail');
    end if;
    return v_state->'limits';
end $$;
revoke all on function private.assist_limit_check(uuid, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- SEC-P2DB-1: draft finish checks values against hashes and the judgement against values
-- ---------------------------------------------------------------------
-- true when the stored value p_value carries the fixed value p_fixed of a judgement `sets` entry
-- (string / null: same normalised text; list: the same options, any order; '' = empty list)
create or replace function private.judgement_value_matches(p_fixed jsonb, p_value text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare v_list jsonb;
begin
    if p_fixed is null or jsonb_typeof(p_fixed) in ('string', 'null') then
        return private.assist_value_sha256(p_value) = private.assist_value_sha256(p_fixed #>> '{}');
    end if;
    if jsonb_typeof(p_fixed) <> 'array' then
        return false;
    end if;
    if btrim(coalesce(p_value, ''), E' \t\r\n') = '' then
        v_list := '[]'::jsonb;
    else
        begin
            v_list := p_value::jsonb;
        exception when others then
            return false;
        end;
    end if;
    return jsonb_typeof(v_list) = 'array' and v_list @> p_fixed and p_fixed @> v_list;
end $$;
revoke all on function private.judgement_value_matches(jsonb, text) from public, anon, authenticated;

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
-- SEC-P2DB-2: photo choices with a draft id come from that draft's plan
-- ---------------------------------------------------------------------
create or replace function public.set_report_photo_choices(p_case_id uuid, p_section_key text, p_photos jsonb,
                                                           p_draft_id uuid default null)
returns int
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_case public.cases;
    v_d    public.report_drafts;
    v_p    jsonb;
    v_ev   public.evidence;
    v_n    int;
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can choose report photos' using errcode = '42501';
    end if;
    select * into v_case from public.cases c where c.id = p_case_id for update;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'Only the case owner, an orchestrator or an admin can choose report photos' using errcode = '42501';
    end if;
    if not private.report_editable_status(v_case.status) then
        raise exception 'The report is locked in this status, so its photos cannot change' using errcode = '55000';
    end if;
    if v_case.template_id is null then
        raise exception 'This case has no template' using errcode = '22023';
    end if;
    if not exists (select 1 from public.case_template_sections s
                     join public.case_template_section_categories sc on sc.section_id = s.id
                    where s.template_id = v_case.template_id and s.key = p_section_key) then
        raise exception 'Unknown photo section' using errcode = '22023';
    end if;
    if p_draft_id is not null then
        select * into v_d from public.report_drafts d
         where d.id = p_draft_id and d.case_id = p_case_id and d.status = 'done';
        if not found then
            raise exception 'Unknown draft' using errcode = '22023';
        end if;
        if v_d.judgement_id is distinct from private.latest_case_judgement(p_case_id)
           or v_d.output is null or v_d.finished_at < now() - interval '14 days' then
            raise exception 'Draft is out of date' using errcode = '22023';
        end if;
    end if;

    if p_photos is null or jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) > 60 then
        raise exception 'Photos must be a list of at most 60 entries' using errcode = '22023';
    end if;
    for v_p in select * from jsonb_array_elements(p_photos) loop
        if jsonb_typeof(v_p) <> 'object'
           or exists (select 1 from jsonb_object_keys(v_p) k where k not in ('evidence_id', 'position', 'caption'))
           or coalesce(v_p->>'evidence_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'Each photo needs an evidence_id, a position and optionally a caption' using errcode = '22023';
        end if;
        select * into v_ev from public.evidence e where e.id = (v_p->>'evidence_id')::uuid and e.case_id = p_case_id;
        if not found or v_ev.evidence_type <> 'photo' then
            raise exception 'Photo % is not a photo of this case', v_p->>'evidence_id' using errcode = '22023';
        end if;
        if v_ev.withdrawn_at is not null or v_ev.relevance = 'not_relevant' then
            raise exception 'Photo % was withdrawn or marked not relevant', v_p->>'evidence_id' using errcode = '22023';
        end if;
        if jsonb_typeof(v_p->'position') is distinct from 'number' or (v_p->>'position')::numeric < 1
           or (v_p->>'position')::numeric > 1000 or (v_p->>'position')::numeric <> trunc((v_p->>'position')::numeric) then
            raise exception 'Each photo needs a whole-number position of 1 to 1000' using errcode = '22023';
        end if;
        if v_p ? 'caption' and (jsonb_typeof(v_p->'caption') not in ('string', 'null') or char_length(v_p->>'caption') > 300) then
            raise exception 'A caption is text of at most 300 characters' using errcode = '22023';
        end if;
        -- SEC-P2DB-2: with a draft id, only photos the draft planned for this section
        if p_draft_id is not null and not exists (
               select 1 from jsonb_array_elements(case when jsonb_typeof(v_d.output->'photos') = 'array'
                                                       then v_d.output->'photos' else '[]'::jsonb end) dp
                where dp->>'evidence_id' = v_p->>'evidence_id' and dp->>'section_key' = p_section_key) then
            raise exception 'Photo % is not in the draft''s photo plan for this section; save it without the draft',
                v_p->>'evidence_id' using errcode = '22023';
        end if;
    end loop;
    if (select count(*) from jsonb_array_elements(p_photos)) <> (select count(distinct x->>'evidence_id') from jsonb_array_elements(p_photos) x) then
        raise exception 'A photo can appear once' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_array_elements(p_photos)) <> (select count(distinct (x->>'position')::int) from jsonb_array_elements(p_photos) x) then
        raise exception 'Photo positions must be unique within a section' using errcode = '22023';
    end if;

    -- replace the section; a file chosen in another section moves here
    delete from public.report_photo_choices c
     where c.case_id = p_case_id
       and (c.section_key = p_section_key
            or c.evidence_id in (select (x->>'evidence_id')::uuid from jsonb_array_elements(p_photos) x));
    insert into public.report_photo_choices (case_id, section_key, position, evidence_id, caption, draft_id, chosen_by)
    select p_case_id, p_section_key, (x->>'position')::int, (x->>'evidence_id')::uuid,
           nullif(btrim(coalesce(x->>'caption', '')), ''), p_draft_id, v_uid
      from jsonb_array_elements(p_photos) x;
    get diagnostics v_n = row_count;

    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_uid, 'REPORT_PHOTOS_CHOSEN', 'report_photo_choices', p_case_id,
            jsonb_build_object('case_id', p_case_id, 'section_key', p_section_key, 'photos', v_n,
                               'evidence_ids', (select coalesce(jsonb_agg(x->'evidence_id' order by (x->>'position')::int), '[]'::jsonb)
                                                  from jsonb_array_elements(p_photos) x),
                               'draft_id', p_draft_id));
    return v_n;
end $$;
comment on function public.set_report_photo_choices(uuid, text, jsonb, uuid) is
    'D68: replaces the chosen photos of one report section ([] returns it to category placement); with a draft id only '
    'photos of that draft''s plan for the section (SEC-P2DB-2)';
revoke all on function public.set_report_photo_choices(uuid, text, jsonb, uuid) from public, anon;
grant execute on function public.set_report_photo_choices(uuid, text, jsonb, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- SEC-P2DB-5: no direct writes for service_role on the append-only Phase 2 tables
-- ---------------------------------------------------------------------
revoke insert, update, delete, truncate, references, trigger
    on table public.case_judgements, public.crosscheck_acknowledgements, public.name_match_verdicts,
             public.report_drafts, public.report_photo_choices
    from service_role;
revoke delete, truncate, references, trigger on table public.model_calls from service_role;

-- ---------------------------------------------------------------------
-- SEC-P2DB-6: daily caps per case on append-only office writes (checked in the insert guards, so every path counts)
-- ---------------------------------------------------------------------
create or replace function private.case_judgements_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Judgements cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' then
        raise exception 'Judgements cannot be edited; record a new one' using errcode = '42501';
    end if;
    -- record_case_judgement locks the case row, so the count cannot race
    perform pg_advisory_xact_lock(hashtextextended('case_judgements:' || new.case_id::text, 0));
    if (select count(*) from public.case_judgements j
         where j.case_id = new.case_id and j.created_at >= private.assist_day_start()) >= 50 then
        raise exception 'Too many judgements were recorded for this case today. Try again tomorrow' using errcode = '55000';
    end if;
    new.created_at := clock_timestamp();
    return new;
end $$;
revoke all on function private.case_judgements_guard() from public, anon, authenticated;

create or replace function private.crosscheck_rows_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op <> 'INSERT' then
        raise exception '% rows cannot be changed or deleted', tg_table_name using errcode = '42501';
    end if;
    if tg_table_name = 'crosscheck_acknowledgements' then
        perform pg_advisory_xact_lock(hashtextextended('crosscheck_ack:' || new.case_id::text, 0));
        if (select count(*) from public.crosscheck_acknowledgements a
             where a.case_id = new.case_id and a.created_at >= private.assist_day_start()) >= 200 then
            raise exception 'Too many cross-check acknowledgements for this case today. Try again tomorrow' using errcode = '55000';
        end if;
    end if;
    new.created_at := now();
    return new;
end $$;
revoke all on function private.crosscheck_rows_guard() from public, anon, authenticated;

create index if not exists ix_crosscheck_ack_case_created on public.crosscheck_acknowledgements (case_id, created_at);
