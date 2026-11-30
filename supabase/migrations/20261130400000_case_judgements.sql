-- P2 WP1 (docs/17 §C1, D68): the office's judgement of a case (outcome + notes), recorded before the AI draft.
--
--   1. public.case_judgements: append-only (no update / delete for anyone); the latest row counts, earlier
--      rows stay as history. created_at uses clock_timestamp() so two judgements in one transaction still
--      have an order. template_id is the case template the outcome was chosen from.
--   2. record_case_judgement(case, outcome, notes): staff, private.can_manage_case, editable status
--      (private.report_editable_status), the case template has `judgement`, outcome one of its keys,
--      notes 1-4000 characters. Audit CASE_JUDGEMENT_RECORDED (without the notes).
--   3. private.latest_case_judgement(case) -> id (internal; not callable by clients).
--   4. RLS: staff on cases they may manage; field users nothing (rule 4); no direct writes.
-- The judgement is internal: it is not printed in the report.

create table public.case_judgements (
    id          uuid primary key default gen_random_uuid(),
    case_id     uuid not null references public.cases(id),
    template_id uuid not null references public.case_templates(id),
    outcome_key text not null check (outcome_key ~ '^[a-z][a-z0-9_]{1,40}$'),
    notes       text not null check (char_length(btrim(notes)) between 1 and 4000),
    created_by  uuid not null references public.profiles(id),
    created_at  timestamptz not null default clock_timestamp()
);
create index ix_case_judgements_case on public.case_judgements (case_id, created_at desc);
comment on table public.case_judgements is
    'D68: outcome + notes the office records before the AI draft; append-only, the latest row counts; staff only';

create or replace function private.case_judgements_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Judgements cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' then
        raise exception 'Judgements cannot be edited; record a new one' using errcode = '42501';
    end if;
    new.created_at := clock_timestamp();
    return new;
end $$;
create trigger trg_case_judgements_guard before insert or update or delete on public.case_judgements
    for each row execute function private.case_judgements_guard();
revoke all on function private.case_judgements_guard() from public, anon, authenticated;

alter table public.case_judgements enable row level security;
create policy p_case_judgements_staff_r on public.case_judgements for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));
comment on policy p_case_judgements_staff_r on public.case_judgements is
    'Staff on cases they may manage (same scope as private.can_manage_case, D44); field users nothing (rule 4)';
revoke all on table public.case_judgements from anon, public, authenticated;
grant select on table public.case_judgements to authenticated, service_role;

create or replace function private.latest_case_judgement(p_case_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
    select j.id from public.case_judgements j where j.case_id = p_case_id
     order by j.created_at desc, j.id desc limit 1;
$$;
revoke all on function private.latest_case_judgement(uuid) from public, anon, authenticated;

create or replace function public.record_case_judgement(p_case_id uuid, p_outcome_key text, p_notes text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := (select auth.uid());
    v_case  public.cases;
    v_tpl   public.case_templates;
    v_notes text := btrim(replace(coalesce(p_notes, ''), E'\r\n', E'\n'), E' \t\r\n');
    v_id    uuid;
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can record a judgement' using errcode = '42501';
    end if;
    select * into v_case from public.cases c where c.id = p_case_id for update;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'Only the case owner, an orchestrator or an admin can record a judgement' using errcode = '42501';
    end if;
    if not private.report_editable_status(v_case.status) then
        raise exception 'The report is locked in this status, so no judgement can be recorded' using errcode = '55000';
    end if;
    select * into v_tpl from public.case_templates t where t.id = v_case.template_id;
    if not found or v_tpl.judgement is null then
        raise exception 'This case template has no judgement outcomes' using errcode = '22023';
    end if;
    if p_outcome_key is null or not exists (select 1 from jsonb_array_elements(v_tpl.judgement->'outcomes') o
                                             where o->>'key' = p_outcome_key) then
        raise exception 'Unknown outcome for this case template' using errcode = '22023';
    end if;
    if char_length(v_notes) not between 1 and 4000 then
        raise exception 'Write notes of 1 to 4000 characters' using errcode = '22023';
    end if;

    insert into public.case_judgements (case_id, template_id, outcome_key, notes, created_by)
    values (p_case_id, v_tpl.id, p_outcome_key, v_notes, v_uid) returning id into v_id;
    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_uid, 'CASE_JUDGEMENT_RECORDED', 'case_judgements', v_id,
            jsonb_build_object('case_id', p_case_id, 'outcome_key', p_outcome_key, 'template_id', v_tpl.id,
                               'notes_length', char_length(v_notes)));
    return v_id;
end $$;
comment on function public.record_case_judgement(uuid, text, text) is
    'D68: records the office''s outcome + notes for a case (append-only; the latest counts)';
revoke all on function public.record_case_judgement(uuid, text, text) from public, anon;
grant execute on function public.record_case_judgement(uuid, text, text) to authenticated;
