-- P2 WP1 (docs/17 "Provenance", D62): accepted AI text is saved with its provenance.
--
-- save_case_field_values(p_case_id, p_values, p_expected, p_assist) where p_assist = {"<field key>": "<id>"}
-- and the id is a model_calls id of a `format` call (draft ids are added in 20261130500000_report_drafts):
--   * format id: same user, case and field, ok, finished, < 24 h old; else 22023 'Unknown assist reference'.
--   * saved value equal to the model output (SHA-256 of the value after this function's normalisation:
--     CRLF -> LF, spaces / tabs / CR / LF trimmed at both ends, empty = '') -> source 'llm',
--     source_ref {"assist": {id, action, model, edited: false, refs}}; different -> source 'office' with
--     source_ref.assist.edited = true. refs are copied from the stored row, never from the browser.
--   * a later save of the field without an assist id keeps the `assist` entry with edited = true.
--   No new enum value (field_value_source already has llm).
--
-- The 3-argument function is dropped and the 4-argument one created; a 3-argument wrapper with the same name
-- is then created again so existing callers (web, tests, SQL with three positional arguments) keep working.
-- The 4-argument function therefore has NO default for p_assist: with a default, a 3-argument call would be
-- ambiguous between the two. Named calls through PostgREST pick the right one by their argument names.

drop function public.save_case_field_values(uuid, jsonb, jsonb);

-- ---------------------------------------------------------------------
-- Provenance of one assist id for one field (format ids; draft ids from …500000). Raises 22023 when the id
-- is not usable. Returns {id, action, model, judgement_id, refs, sha256}.
-- ---------------------------------------------------------------------
create or replace function private.assist_provenance(p_case_id uuid, p_field_key text, p_ref uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_call public.model_calls;
begin
    select * into v_call from public.model_calls m
     where m.id = p_ref and m.feature = 'format' and m.case_id = p_case_id
       and m.user_id = (select auth.uid()) and m.field_key = p_field_key
       and m.ok and m.finished_at is not null and m.output_sha256 is not null
       and m.created_at > now() - interval '24 hours';
    if not found then
        raise exception 'Unknown assist reference' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_call.id, 'action', 'format', 'model', v_call.model, 'judgement_id', null,
                              'refs', v_call.evidence_refs, 'sha256', v_call.output_sha256);
end $$;
revoke all on function private.assist_provenance(uuid, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- save_case_field_values (4 arguments)
-- ---------------------------------------------------------------------
-- p_values:   {"<field key>": "<value>" | null, ...}   (null or blank clears the value)
-- p_expected: {"<field key>": "<value as loaded>" | null, ...}  one entry per key of p_values
-- p_assist:   {"<field key>": "<assist id>", ...} or null; entries for keys not in p_values are ignored
-- returns     {"saved": ["key", ...], "conflicts": {"key": {value, source, updated_at, updated_by, updated_by_name}}}
create function public.save_case_field_values(p_case_id uuid, p_values jsonb, p_expected jsonb, p_assist jsonb)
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

        -- compare-and-set: the stored value must still be the value the editor loaded
        if btrim(replace(coalesce(v_row.value, ''), E'\r\n', E'\n'), E' \t\r\n')
           is distinct from btrim(replace(coalesce(v_expected, ''), E'\r\n', E'\n'), E' \t\r\n') then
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

-- 3-argument callers: same behaviour as before (no assist ids)
create function public.save_case_field_values(p_case_id uuid, p_values jsonb, p_expected jsonb)
returns jsonb
language sql security invoker set search_path = '' as $$
    select public.save_case_field_values(p_case_id, p_values, p_expected, null::jsonb);
$$;
comment on function public.save_case_field_values(uuid, jsonb, jsonb) is
    'Compatibility wrapper: save_case_field_values(p_case_id, p_values, p_expected, null)';
revoke all on function public.save_case_field_values(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_case_field_values(uuid, jsonb, jsonb) to authenticated;
