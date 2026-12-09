-- =====================================================================
-- D84 (user decision 2026-12-08): task intention, "what to look for".
--
-- When the office raises a field task it states what the operator and the AI should specifically look for
-- (e.g. "Garage visit: confirm the damage matches the rear-end collision story; read chassis and engine no.;
-- note odometer; look for old repaired damage"). Each checklist carries a default the admin writes; the office
-- form pre-fills it and the office edits it per task. The operator reads it at the top of the task. The labeller
-- uses it as a focus, NOT a limit: it still labels, describes and reads details in full, and in addition says what
-- the file shows about the intention (note + verdict).
--
--   1. checklist_templates.default_intention (null or 1..1000 characters after trimming). Set through
--      save_checklist_template(..., p_default_intention): null = keep, '' = clear (admin only, as before).
--   2. tasks.intention (null or 1..1000 characters). Same readers as the task row: staff in scope (D44) and the
--      assigned operator (p_tasks_field_r). Field users still cannot change it (tasks_field_guard allows status only).
--      Staff have no UPDATE policy on tasks: changes go through
--        - create_field_task(..., p_intention)            (new last parameter, default null)
--        - set_task_intention(p_task_id, p_intention)     (open task, case still taking field work; thread line the
--                                                           operator sees, notification, audit TASK_INTENTION_UPDATED
--                                                           with the old and new text = the history)
--   3. evidence_labels.intention_answered ('yes' | 'partly' | 'no' | 'not_applicable') and intention_note
--      (1..500 characters; needs a verdict). LLM rows only (guard), immutable like the other label fields, stored on
--      the first row of the answer by record_llm_labels() (an invalid verdict is dropped, never fails the write).
--   4. private.file_active_labels() and public.v_field_evidence_labels gain intention_note, intention_answered (last
--      columns): the operator reads them for the files he can see, like the description (user decision: they are
--      part of the AI description).
--
-- Merge note (parallel work of 2026-12-08): create_field_task and save_checklist_template are NOT copied here. The
-- existing functions are renamed into `private` (create_field_task_core / save_checklist_template_core) and wrapped,
-- so a body changed by an earlier migration keeps its changes; a changed SIGNATURE makes the ALTER below fail loudly.
-- Redefined (copied from 20261204000000 with the intention additions only): private.evidence_labels_guard(),
-- public.record_llm_labels(), private.file_active_labels(), public.v_field_evidence_labels.
-- Pinned by supabase/tests/64_task_intention.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Text rule shared by checklists and tasks
-- ---------------------------------------------------------------------
-- null / blank -> null; otherwise trimmed (CRLF -> LF), 1..1000 characters.
create function private.intention_text(p text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(replace(replace(coalesce(p, ''), E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n');
begin
    if v = '' then
        return null;
    end if;
    if char_length(v) > 1000 then
        raise exception 'What to look for can be at most 1000 characters' using errcode = '22023';
    end if;
    return v;
end $$;
comment on function private.intention_text(text) is
    'D84: normalised task / checklist intention (null when blank; trimmed; at most 1000 characters, else 22023)';
revoke all on function private.intention_text(text) from public, anon;
grant execute on function private.intention_text(text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1-2. Columns
-- ---------------------------------------------------------------------
alter table public.checklist_templates
    add column default_intention text
        constraint ct_default_intention_len check (default_intention is null
                                                   or char_length(btrim(default_intention)) between 1 and 1000);
comment on column public.checklist_templates.default_intention is
    'D84: what a task with this checklist should look for; pre-fills the task''s intention (editable per task).';

alter table public.tasks
    add column intention text
        constraint tasks_intention_len check (intention is null or char_length(btrim(intention)) between 1 and 1000);
comment on column public.tasks.intention is
    'D84: what the operator and the AI should specifically look for on this task (a focus, not a limit). Staff in '
    'scope and the assigned operator read it; changed only through create_field_task / set_task_intention.';

-- ---------------------------------------------------------------------
-- 1. Checklist editor: save_checklist_template(..., p_default_intention)
-- ---------------------------------------------------------------------
alter function public.save_checklist_template(uuid, int, text, public.claim_type, uuid, jsonb)
    rename to save_checklist_template_core;
alter function public.save_checklist_template_core(uuid, int, text, public.claim_type, uuid, jsonb) set schema private;
-- still security invoker (checks is_admin() and writes as the caller); reachable only through the wrapper
revoke all on function private.save_checklist_template_core(uuid, int, text, public.claim_type, uuid, jsonb) from public, anon;
grant execute on function private.save_checklist_template_core(uuid, int, text, public.claim_type, uuid, jsonb)
    to authenticated, service_role;

-- p_default_intention: null = leave as it is (callers from before D84), '' = clear, text = set (1..1000).
create function public.save_checklist_template(
    p_template_id uuid, p_expected_version int, p_name text, p_claim_type public.claim_type,
    p_insurer_id uuid, p_items jsonb, p_default_intention text default null)
returns table (id uuid, version int)
language plpgsql security invoker set search_path = '' as $$
declare
    v_text text;
    v_id   uuid;
    v_ver  int;
begin
    if p_default_intention is not null then
        v_text := private.intention_text(p_default_intention);  -- before any write
    end if;
    select r.id, r.version into v_id, v_ver
      from private.save_checklist_template_core(p_template_id, p_expected_version, p_name, p_claim_type,
                                                p_insurer_id, p_items) r;
    if p_default_intention is not null then
        update public.checklist_templates t set default_intention = v_text
         where t.id = v_id and t.default_intention is distinct from v_text;
    end if;
    return query select v_id, v_ver;
end $$;
comment on function public.save_checklist_template(uuid, int, text, public.claim_type, uuid, jsonb, text) is
    'Checklist editor save (admin): name, scope, items (D57) and, D84, the default intention (null = keep, '''' = clear)';
revoke all on function public.save_checklist_template(uuid, int, text, public.claim_type, uuid, jsonb, text) from public, anon;
grant execute on function public.save_checklist_template(uuid, int, text, public.claim_type, uuid, jsonb, text)
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2a. create_field_task(..., p_intention)
-- ---------------------------------------------------------------------
alter function public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb)
    rename to create_field_task_core;
alter function public.create_field_task_core(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb)
    set schema private;
revoke all on function private.create_field_task_core(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb)
    from public, anon, authenticated;

-- Every check of the core (staff, D44 scope, case status, assignee, checklist, items) is unchanged; the intention
-- is checked first so a bad one creates nothing. The core posts the assignment message and notifies the operator.
create function public.create_field_task(
    p_case_id uuid, p_assignee_id uuid, p_title text, p_instructions text default null,
    p_checklist_template_id uuid default null, p_kind public.task_kind default 'initial',
    p_due_at timestamptz default null, p_location_text text default null, p_parent_task_id uuid default null,
    p_reason text default null, p_items jsonb default null, p_intention text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_text text := private.intention_text(p_intention);
    v_task uuid;
begin
    v_task := private.create_field_task_core(p_case_id, p_assignee_id, p_title, p_instructions, p_checklist_template_id,
                                             p_kind, p_due_at, p_location_text, p_parent_task_id, p_reason, p_items);
    if v_text is not null then
        update public.tasks t set intention = v_text where t.id = v_task;
    end if;
    return v_task;
end $$;
comment on function public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb, text) is
    'Office assigns field work (D57 items) and, D84, states what to look for (p_intention, null / blank = none)';
revoke all on function public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb, text)
    from public, anon;
grant execute on function public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb, text)
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2b. set_task_intention: the office changes what to look for on an open task
-- ---------------------------------------------------------------------
-- Same rules as the checklist edits (private.lock_task_for_checklist_edit: staff, D44 scope, open task, case still
-- taking field work). Returns false when nothing changed. The thread line and the notification tell the operator;
-- audit_log keeps the old and the new text (the history).
create function public.set_task_intention(p_task_id uuid, p_intention text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    v      public.tasks := private.lock_task_for_checklist_edit(p_task_id);
    v_text text := private.intention_text(p_intention);
    v_ref  text;
begin
    if v_text is not distinct from v.intention then
        return false;
    end if;
    update public.tasks t set intention = v_text where t.id = v.id;

    select c.case_ref into v_ref from public.cases c where c.id = v.case_id;
    perform private.post_system_message(v.case_id,
        case when v_text is null then 'What to look for removed: ' else 'What to look for updated: ' end || v.title, v.id);
    if v.assignee_id is not null then
        perform private.notify(v.assignee_id, 'task_updated', v.case_id,
            coalesce(v_ref, '') || ': what to look for changed', left(coalesce(v_text, 'Removed'), 300),
            'task_intention:' || v.id || ':' || md5(coalesce(v_text, '')));
    end if;
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), 'TASK_INTENTION_UPDATED', 'tasks', v.id,
            jsonb_build_object('intention', v.intention), jsonb_build_object('intention', v_text));
    return true;
end $$;
comment on function public.set_task_intention(uuid, text) is
    'D84: office changes what to look for on an open field task (null / blank removes it); thread line, notification, audit';
revoke all on function public.set_task_intention(uuid, text) from public, anon;
grant execute on function public.set_task_intention(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Label columns, guard, writer
-- ---------------------------------------------------------------------
alter table public.evidence_labels
    add column intention_answered text
        constraint evidence_labels_intention_answered_check
            check (intention_answered in ('yes', 'partly', 'no', 'not_applicable')),
    add column intention_note text
        constraint evidence_labels_intention_note_len
            check (intention_note is null or char_length(btrim(intention_note)) between 1 and 500),
    add constraint evidence_labels_intention_pair check (intention_note is null or intention_answered is not null);
comment on column public.evidence_labels.intention_answered is
    'D84: does this file answer its task''s intention: yes / partly / no / not_applicable. LLM answers of files on a '
    'task with an intention only; first row of the answer; same readers as the description.';
comment on column public.evidence_labels.intention_note is
    'D84: what the file shows about the task''s intention (or what it does not show), <= 500 characters; needs a verdict.';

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
        if (new.intention_answered is not null or new.intention_note is not null) and new.source <> 'llm' then
            raise exception 'Only labeller answers say whether a file answers the task''s intention' using errcode = '42501';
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

-- Lenient readers used by record_llm_labels (a bad verdict must not lose the labels).
create function private.clean_intention_answered(p jsonb) returns text
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p -> 'intention_answered') = 'string'
                 and lower(btrim(p ->> 'intention_answered')) in ('yes', 'partly', 'no', 'not_applicable')
                then lower(btrim(p ->> 'intention_answered')) end;
$$;
create function private.clean_intention_note(p jsonb) returns text
language sql immutable set search_path = '' as $$
    select case when private.clean_intention_answered(p) is not null and jsonb_typeof(p -> 'intention_note') = 'string'
                then btrim(left(nullif(btrim(p ->> 'intention_note'), ''), 500)) end;
$$;
revoke all on function private.clean_intention_answered(jsonb), private.clean_intention_note(jsonb) from public, anon, authenticated;
grant execute on function private.clean_intention_answered(jsonb), private.clean_intention_note(jsonb) to service_role;

-- p_result / p_superseded: {pipeline_version, model, labels: [{code, confidence}], fields: [{key, confidence}],
--                           needs_detail, detail_reason, description, transcript, transcript_en,
--                           details: [{kind, value, label}], intention_answered, intention_note}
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
                                            details, intention_answered, intention_note, model)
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
               case when x.o = 1 then private.clean_intention_answered(p_superseded) end,
               case when x.o = 1 then private.clean_intention_note(p_superseded) end,
               left(p_superseded->>'model', 100)
          from jsonb_array_elements(p_superseded->'labels') with ordinality as x(l, o)
          join public.evidence_categories c on c.code = x.l->>'code';
        get diagnostics v_old = row_count;
    end if;

    -- first occurrence of a code wins (the parser already removes duplicates)
    insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, is_active,
                                        needs_detail, detail_reason, description, transcript, transcript_en,
                                        details, intention_answered, intention_note, model)
    select p_evidence_id, d.category_id, d.confidence, 'llm', v_version, not v_human,
           coalesce((p_result->>'needs_detail')::boolean, true),
           left(nullif(btrim(p_result->>'detail_reason'), ''), 300),
           case when d.rn = 1 then left(nullif(btrim(p_result->>'description'), ''), 1000) end,
           case when d.rn = 1 then left(nullif(btrim(p_result->>'transcript'), ''), 8000) end,
           case when d.rn = 1 and nullif(btrim(p_result->>'transcript'), '') is not null
                then left(nullif(btrim(p_result->>'transcript_en'), ''), 12000) end,
           case when d.rn = 1 then private.clean_label_details(p_result->'details') end,
           case when d.rn = 1 then private.clean_intention_answered(p_result) end,
           case when d.rn = 1 then private.clean_intention_note(p_result) end,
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
    'translation (D75), the details read from the file (D78, invalid items dropped) and the answer to the task''s '
    'intention (D84, an invalid verdict dropped) on the first row';

revoke all on function public.record_llm_labels(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_llm_labels(uuid, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 4. Field view gains the answer to the intention
-- ---------------------------------------------------------------------
drop view public.v_field_evidence_labels;
drop function private.file_active_labels(uuid);

-- Active labels of one file, without confidence / model / version. Definer so it can read the rows the field
-- user does not select directly; only reachable through v_field_evidence_labels, whose `evidence` rows are
-- already filtered by the caller's RLS (`private` is not exposed by the API).
create function private.file_active_labels(p_evidence_id uuid)
returns table (label_id uuid, category_id uuid, category_code text, category_name text,
               source public.label_source, description text, created_at timestamptz, transcript text,
               transcript_en text, details jsonb, intention_note text, intention_answered text)
language sql stable security definer set search_path = '' as $$
    select l.id, l.category_id, c.code, c.name, l.source, l.description, l.created_at, l.transcript, l.transcript_en,
           l.details, l.intention_note, l.intention_answered
      from public.evidence_labels l
      join public.evidence_categories c on c.id = l.category_id
     where l.evidence_id = p_evidence_id and l.is_active
     order by l.created_at, l.id;
$$;

create view public.v_field_evidence_labels with (security_invoker = true) as
select e.id as evidence_id, e.case_id, l.label_id, l.category_id, l.category_code, l.category_name,
       l.source, l.description, l.created_at, l.transcript, l.transcript_en, l.details,
       l.intention_note, l.intention_answered
  from public.evidence e
 cross join lateral private.file_active_labels(e.id) l
 where (select public.is_field());

comment on view public.v_field_evidence_labels is
    'D56 (amended 2026-11-28), D75, D78, D84: active labels of the files a field user can see (RLS on evidence), with '
    'category, LLM description, transcript, its English translation, the details read from the file and the answer '
    'to the task''s intention; never confidence, model, version or OCR (rule 4). Empty for staff, who read evidence_labels.';

revoke all on function private.file_active_labels(uuid) from public, anon;
grant execute on function private.file_active_labels(uuid) to authenticated, service_role;
revoke all on public.v_field_evidence_labels from anon, public;
grant select on public.v_field_evidence_labels to authenticated, service_role;
