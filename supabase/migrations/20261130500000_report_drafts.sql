-- P2 WP1 (docs/17 §C3-C5, "Provenance", D68): judgement-driven whole-report drafts.
--
--   1. public.report_drafts: one row per draft run (queued -> running -> done | failed). Output is stored
--      (staff-only, D44 scope) and cleared 14 days after the run finished; hashes, evidence ids (model_calls)
--      and the row stay. At most one queued / running draft per case (partial unique index). No direct writes;
--      a guard trigger fixes identity columns, allows only forward status changes and set-once output.
--   2. report_assist_begin() gains `draft`: template with `judgement`, editable status, p_judgement_id = the
--      latest judgement, stale rows released (queued > 2 min, running > 10 min -> failed `timeout`), one running
--      per case, limits from assist_limits (user per IST day / minute, case per IST day), budget; inserts model_calls + report_drafts
--      (queued); purges outputs of rows finished > 14 days ago; returns {assist_id, draft_id, limits}.
--   3. report_draft_mark_running(draft) and the draft branch of report_assist_finish(): service role only.
--      Finish re-checks the output (field keys drafted, hashes, evidence ids of this case) and the judgement:
--      a hash for a field the outcome fixes (`sets`) that differs from the fixed value fails the draft
--      with error_code contradicts_judgement (rule 5).
--   4. save_case_field_values accepts draft ids (private.assist_provenance): same case, done, output not purged,
--      < 14 days, hash for the key, and the draft's judgement is the case's latest (else 'Draft is out of date').

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.report_drafts (
    id                uuid primary key default gen_random_uuid(),
    case_id           uuid not null references public.cases(id),
    judgement_id      uuid not null references public.case_judgements(id),
    template_id       uuid not null references public.case_templates(id),
    model_call_id     uuid not null unique references public.model_calls(id),
    status            text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
    requested_by      uuid not null references public.profiles(id),
    provider          text check (provider is null or char_length(provider) between 1 and 60),
    model             text check (model is null or char_length(model) between 1 and 120),
    prompt_version    text check (prompt_version is null or char_length(prompt_version) between 1 and 60),
    bundle_sha256     text check (bundle_sha256 is null or bundle_sha256 ~ '^[0-9a-f]{64}$'),
    base_values_token text,
    context           jsonb check (context is null or jsonb_typeof(context) = 'object'),
    output            jsonb check (output is null or jsonb_typeof(output) = 'object'),
    output_hashes     jsonb check (output_hashes is null or jsonb_typeof(output_hashes) = 'object'),
    error_code        text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
    created_at        timestamptz not null default now(),
    started_at        timestamptz,
    finished_at       timestamptz,
    output_purged_at  timestamptz,
    check (output is null or status = 'done'),
    check (status <> 'done' or output_hashes is not null),
    check ((status in ('done', 'failed')) = (finished_at is not null))
);
create unique index uq_report_drafts_active on public.report_drafts (case_id) where status in ('queued', 'running');
create index ix_report_drafts_case on public.report_drafts (case_id, created_at desc);
create index ix_report_drafts_purge on public.report_drafts (finished_at) where output is not null;

comment on table public.report_drafts is
    'D68: whole-report AI drafts (status, output, per-field hashes); output cleared after 14 days; staff only, D44 scope';
comment on column public.report_drafts.output is
    '{fields: [{key, value, kind, refs: [{handle, evidence_id, label}], supported, note?}], photos: [{handle, evidence_id, '
    'section_key, position, caption}], gaps, dropped, context}; null once purged (output_purged_at)';
comment on column public.report_drafts.output_hashes is
    '{field key: SHA-256 hex of the normalised value} (CRLF -> LF, trimmed; empty = sha256 of ''''); kept after the purge';

create or replace function private.report_drafts_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Drafts cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
        if new.status <> 'queued' or new.output is not null or new.output_hashes is not null then
            raise exception 'A draft starts queued and empty' using errcode = '22023';
        end if;
        new.created_at := now();
        new.started_at := null; new.finished_at := null; new.output_purged_at := null;
        return new;
    end if;
    if (new.id, new.case_id, new.judgement_id, new.template_id, new.model_call_id, new.requested_by, new.created_at,
        new.base_values_token)
       is distinct from (old.id, old.case_id, old.judgement_id, old.template_id, old.model_call_id, old.requested_by,
                         old.created_at, old.base_values_token) then
        raise exception 'Draft identity columns cannot change' using errcode = '42501';
    end if;
    if old.status in ('done', 'failed') then
        -- finished: only the output purge (once)
        if new.status is distinct from old.status or new.output_hashes is distinct from old.output_hashes
           or new.error_code is distinct from old.error_code or new.finished_at is distinct from old.finished_at
           or (new.provider, new.model, new.prompt_version, new.bundle_sha256, new.context, new.started_at)
              is distinct from (old.provider, old.model, old.prompt_version, old.bundle_sha256, old.context, old.started_at)
           or (new.output is not null and new.output is distinct from old.output)
           or (old.output_purged_at is not null and new.output_purged_at is distinct from old.output_purged_at) then
            raise exception 'A finished draft cannot change' using errcode = '55000';
        end if;
        if new.output is null and old.output is not null then
            new.output_purged_at := coalesce(new.output_purged_at, now());
        end if;
        return new;
    end if;
    if not ((old.status = 'queued' and new.status in ('queued', 'running', 'done', 'failed'))
            or (old.status = 'running' and new.status in ('running', 'done', 'failed'))) then
        raise exception 'Draft status cannot go from % to %', old.status, new.status using errcode = '55000';
    end if;
    if new.output_purged_at is not null then
        raise exception 'Only a finished draft can be purged' using errcode = '55000';
    end if;
    return new;
end $$;
create trigger trg_report_drafts_guard before insert or update or delete on public.report_drafts
    for each row execute function private.report_drafts_guard();
revoke all on function private.report_drafts_guard() from public, anon, authenticated;

alter table public.report_drafts enable row level security;
create policy p_report_drafts_staff_r on public.report_drafts for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));
comment on policy p_report_drafts_staff_r on public.report_drafts is
    'Staff on cases they may manage (same scope as private.can_manage_case, D44); field users nothing (rule 4)';
revoke all on table public.report_drafts from anon, public, authenticated;
grant select on table public.report_drafts to authenticated;
grant select on table public.report_drafts to service_role;

-- ---------------------------------------------------------------------
-- 2. report_assist_begin with the draft branch
-- ---------------------------------------------------------------------
-- As in 20261130100000 plus `draft`: returns {assist_id, draft_id, limits}. The draft limits (per user per IST day,
-- per minute, per case per IST day) come from assist_limits like every action.
create or replace function public.report_assist_begin(p_case_id uuid, p_action text, p_field_key text default null,
                                                      p_judgement_id uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := (select auth.uid());
    v_case   public.cases;
    v_tpl    public.case_templates;
    v_field  public.case_template_fields;
    v_id     uuid;
    v_draft  uuid;
    v_latest uuid;
    v_names  boolean;
    v_limits jsonb;
begin
    if v_uid is null or not public.is_staff() then
        perform private.assist_refuse('forbidden', '42501', 'Only office staff can use text assist');
    end if;
    if p_action is null or p_action not in ('format', 'crosscheck', 'name_match', 'draft') then
        perform private.assist_refuse('bad_request', '22023', 'Unknown assist action');
    end if;
    if p_case_id is null then
        perform private.assist_refuse('bad_request', '22023', 'A case is required');
    end if;
    select * into v_case from public.cases c where c.id = p_case_id;
    if not found or not private.can_manage_case(p_case_id) then
        perform private.assist_refuse('not_found', 'P0002', 'Case not found');
    end if;

    -- one user's requests are counted one at a time (limits hold under concurrent calls)
    perform pg_advisory_xact_lock(hashtextextended('report_assist:' || v_uid::text, 0));

    if p_action = 'format' and p_field_key is not null then
        select * into v_field from public.case_template_fields f
         where f.template_id = v_case.template_id and f.key = p_field_key;
        if not found then
            perform private.assist_refuse('not_found', 'P0002', 'Field not found');
        end if;
        if v_field.assist_mode <> 'format' or v_field.field_type <> 'long_text' then
            perform private.assist_refuse('not_formattable', '42501', 'This field has no Format action');
        end if;
        if not private.report_editable_status(v_case.status) then
            perform private.assist_refuse('report_locked', '55000', 'The report values are locked in this status');
        end if;
    end if;

    if p_action <> 'draft' then
        v_limits := private.assist_limit_check(v_uid, p_action, p_case_id);
        if p_action = 'crosscheck' then
            -- the rules always run; the name check only while name_match is within its limits and the budget
            v_names := private.assist_budget_check(false)
                       and coalesce((private.assist_limit_state(v_uid, 'name_match', p_case_id) ->> 'ok')::boolean, false);
        else
            perform private.assist_budget_check(true);
        end if;
        insert into public.model_calls (feature, case_id, user_id, field_key)
        values (p_action, p_case_id, v_uid, case when p_action = 'format' then p_field_key end) returning id into v_id;
        return jsonb_build_object('assist_id', v_id, 'limits', v_limits)
               || case when p_action = 'crosscheck' then jsonb_build_object('names_allowed', v_names) else '{}'::jsonb end;
    end if;

    -- draft (D68)
    select * into v_tpl from public.case_templates t where t.id = v_case.template_id;
    if not found or v_tpl.judgement is null then
        perform private.assist_refuse('draft_unavailable', 'RA409', 'This case template has no AI draft');
    end if;
    if not private.report_editable_status(v_case.status) then
        perform private.assist_refuse('report_locked', '55000', 'The report values are locked in this status');
    end if;
    v_latest := private.latest_case_judgement(p_case_id);
    if v_latest is null then
        perform private.assist_refuse('judgement_required', 'RA409', 'Record a judgement before drafting');
    end if;
    if p_judgement_id is null or p_judgement_id <> v_latest then
        perform private.assist_refuse('judgement_changed', 'RA409', 'The judgement changed. Reload and draft again',
                                      jsonb_build_object('judgement_id', v_latest));
    end if;

    -- one draft per case at a time
    perform pg_advisory_xact_lock(hashtextextended('report_draft:' || p_case_id::text, 0));
    update public.report_drafts d
       set status = 'failed', error_code = 'timeout', finished_at = now()
     where d.case_id = p_case_id
       and ((d.status = 'queued' and d.created_at < now() - interval '2 minutes')
            or (d.status = 'running' and coalesce(d.started_at, d.created_at) < now() - interval '10 minutes'));
    select d.id into v_draft from public.report_drafts d
     where d.case_id = p_case_id and d.status in ('queued', 'running') limit 1;
    if v_draft is not null then
        perform private.assist_refuse('draft_running', 'RA409', 'A draft of this case is already running',
                                      jsonb_build_object('draft_id', v_draft));
    end if;

    v_limits := private.assist_limit_check(v_uid, 'draft', p_case_id);
    perform private.assist_budget_check(true);

    -- retention: drafts finished more than 14 days ago lose their output (hashes stay)
    update public.report_drafts d set output = null
     where d.output is not null and d.finished_at < now() - interval '14 days';

    insert into public.model_calls (feature, case_id, user_id)
    values ('draft', p_case_id, v_uid) returning id into v_id;
    insert into public.report_drafts (case_id, judgement_id, template_id, model_call_id, requested_by, base_values_token)
    values (p_case_id, v_latest, v_tpl.id, v_id, v_uid, private.report_values_token(p_case_id))
    returning id into v_draft;
    return jsonb_build_object('assist_id', v_id, 'draft_id', v_draft, 'limits', v_limits);
end $$;
revoke all on function public.report_assist_begin(uuid, text, text, uuid) from public, anon;
grant execute on function public.report_assist_begin(uuid, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Service role: mark running, finish
-- ---------------------------------------------------------------------
create or replace function public.report_draft_mark_running(p_draft_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
    select d.status into v_status from public.report_drafts d where d.id = p_draft_id for update;
    if not found then
        raise exception 'Unknown draft' using errcode = 'P0002';
    end if;
    if v_status <> 'queued' then
        raise exception 'The draft is not queued (status %)', v_status using errcode = '55000';
    end if;
    update public.report_drafts set status = 'running', started_at = now() where id = p_draft_id;
end $$;
comment on function public.report_draft_mark_running(uuid) is 'D68: queued -> running before the model call; service role only';
revoke all on function public.report_draft_mark_running(uuid) from public, anon, authenticated;
grant execute on function public.report_draft_mark_running(uuid) to service_role;

-- Normalised value as save_case_field_values stores it, hashed: the D62 comparison
create or replace function private.assist_value_sha256(p_value text) returns text
language sql immutable set search_path = '' as $$
    select encode(extensions.digest(coalesce(nullif(btrim(replace(coalesce(p_value, ''), E'\r\n', E'\n'), E' \t\r\n'), ''), ''),
                                    'sha256'), 'hex');
$$;
revoke all on function private.assist_value_sha256(text) from public, anon, authenticated;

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
    v_code     text;
    v_sets     jsonb;
    v_key      text;
    v_val      jsonb;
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
        -- every evidence id the output cites is a file of this case
        if exists (select 1 from (
                       select r->>'evidence_id' as id
                         from jsonb_array_elements(case when jsonb_typeof(v_output->'fields') = 'array' then v_output->'fields' else '[]' end) f,
                              jsonb_array_elements(case when jsonb_typeof(f->'refs') = 'array' then f->'refs' else '[]' end) r
                       union all
                       select p->>'evidence_id'
                         from jsonb_array_elements(case when jsonb_typeof(v_output->'photos') = 'array' then v_output->'photos' else '[]' end) p) x
                    where x.id is null
                       or x.id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       or not exists (select 1 from public.evidence e where e.id = x.id::uuid and e.case_id = v_d.case_id)) then
            raise exception 'The draft cites a file that is not part of this case' using errcode = '22023';
        end if;
        -- rule 5: a field the outcome fixes may only carry the fixed value
        select o->'sets' into v_sets
          from public.case_judgements j
          join public.case_templates t on t.id = j.template_id
          cross join lateral jsonb_array_elements(t.judgement->'outcomes') o
         where j.id = v_d.judgement_id and o->>'key' = j.outcome_key;
        for v_key, v_val in select k, v from jsonb_each(coalesce(v_sets, '{}'::jsonb)) x(k, v) loop
            if jsonb_typeof(v_val) in ('string', 'null') and v_hashes ? v_key
               and (v_hashes->>v_key) <> private.assist_value_sha256(v_val #>> '{}') then
                v_code := 'contradicts_judgement';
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

create or replace function public.report_assist_finish(p_assist_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_row public.model_calls;
begin
    select * into v_row from public.model_calls m where m.id = p_assist_id for update;
    if not found then
        raise exception 'Unknown assist id' using errcode = 'P0002';
    end if;
    if v_row.finished_at is not null then
        raise exception 'This assist call is already finished' using errcode = '55000';
    end if;
    perform private.assist_finish_usage(v_row, p_result);
    perform private.assist_finish_verdicts(v_row, p_result);
    perform private.assist_finish_draft(v_row, p_result);
end $$;
comment on function public.report_assist_finish(uuid, jsonb) is
    'D65/D68: records the outcome of one assist call (counts, cost, hashes, evidence ids, name verdicts, draft result); '
    'service role only; once per call';
revoke all on function public.report_assist_finish(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.report_assist_finish(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 4. Provenance: format ids and draft ids
-- ---------------------------------------------------------------------
create or replace function private.assist_provenance(p_case_id uuid, p_field_key text, p_ref uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    v_call public.model_calls;
    v_d    public.report_drafts;
begin
    select * into v_call from public.model_calls m
     where m.id = p_ref and m.feature = 'format' and m.case_id = p_case_id
       and m.user_id = (select auth.uid()) and m.field_key = p_field_key
       and m.ok and m.finished_at is not null and m.output_sha256 is not null
       and m.created_at > now() - interval '24 hours';
    if found then
        return jsonb_build_object('id', v_call.id, 'action', 'format', 'model', v_call.model, 'judgement_id', null,
                                  'refs', v_call.evidence_refs, 'sha256', v_call.output_sha256);
    end if;

    select * into v_d from public.report_drafts d
     where d.id = p_ref and d.case_id = p_case_id and d.status = 'done'
       and d.output is not null and d.output_purged_at is null and d.finished_at > now() - interval '14 days'
       and d.output_hashes ? p_field_key;
    if not found then
        raise exception 'Unknown assist reference' using errcode = '22023';
    end if;
    if v_d.judgement_id is distinct from private.latest_case_judgement(p_case_id) then
        raise exception 'Draft is out of date' using errcode = '22023';
    end if;
    return jsonb_build_object(
        'id', v_d.id, 'action', 'draft', 'model', v_d.model, 'judgement_id', v_d.judgement_id,
        'refs', coalesce((select jsonb_agg(distinct r->'evidence_id')
                            from jsonb_array_elements(case when jsonb_typeof(v_d.output->'fields') = 'array'
                                                           then v_d.output->'fields' else '[]' end) f,
                                 jsonb_array_elements(case when jsonb_typeof(f->'refs') = 'array' then f->'refs' else '[]' end) r
                           where f->>'key' = p_field_key and jsonb_typeof(r->'evidence_id') = 'string'), '[]'::jsonb),
        'sha256', v_d.output_hashes->>p_field_key);
end $$;
revoke all on function private.assist_provenance(uuid, text, uuid) from public, anon, authenticated;
