-- P2 WP1 (docs/17 §D, D63): storage for cross-verification. Findings themselves are computed on request.
--
--   1. name_match_verdicts: cache of model verdicts per case and name pair (pair_hash = SHA-256 hex of the two
--      normalised names sorted, `namePairHash` in _shared/crosscheck). Set-once: written only by
--      report_assist_finish() (service role) from result.name_verdicts; a pair already cached is kept.
--   2. crosscheck_acknowledgements: the office's "values are fine" (note 1-500), keyed by the finding's
--      fingerprint (SHA-256 hex of the compared normalised values), append-only; written only by
--      acknowledge_crosscheck(). A changed value gives a new fingerprint, so the finding reopens.
--   3. RLS: staff on cases they may manage (D44); field users nothing (rule 4); no direct writes.
--   4. report_assist_finish() accepts name_verdicts for crosscheck / name_match calls.

-- ---------------------------------------------------------------------
-- 1. Name verdict cache
-- ---------------------------------------------------------------------
create table public.name_match_verdicts (
    id         uuid primary key default gen_random_uuid(),
    case_id    uuid not null references public.cases(id),
    pair_hash  text not null check (pair_hash ~ '^[0-9a-f]{64}$'),
    verdict    text not null check (verdict in ('same', 'different', 'unsure')),
    reason     text check (reason is null or char_length(reason) <= 200),
    model      text check (model is null or char_length(model) between 1 and 120),
    created_at timestamptz not null default now(),
    unique (case_id, pair_hash)
);
comment on table public.name_match_verdicts is
    'D63: model verdicts for name pairs the rules cannot settle, cached per case and pair (set-once; service role writes)';

-- ---------------------------------------------------------------------
-- 2. Acknowledgements
-- ---------------------------------------------------------------------
create table public.crosscheck_acknowledgements (
    id          uuid primary key default gen_random_uuid(),
    case_id     uuid not null references public.cases(id),
    fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
    note        text not null check (char_length(btrim(note)) between 1 and 500),
    created_by  uuid not null references public.profiles(id),
    created_at  timestamptz not null default now()
);
create index ix_crosscheck_ack_case on public.crosscheck_acknowledgements (case_id, fingerprint);
comment on table public.crosscheck_acknowledgements is
    'D63: office "values are fine" for one cross-check finding (fingerprint of the compared values); append-only';

-- Both tables: no update, no delete; server time on insert.
create or replace function private.crosscheck_rows_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op <> 'INSERT' then
        raise exception '% rows cannot be changed or deleted', tg_table_name using errcode = '42501';
    end if;
    new.created_at := now();
    return new;
end $$;
create trigger trg_name_match_verdicts_guard before insert or update or delete on public.name_match_verdicts
    for each row execute function private.crosscheck_rows_guard();
create trigger trg_crosscheck_ack_guard before insert or update or delete on public.crosscheck_acknowledgements
    for each row execute function private.crosscheck_rows_guard();
revoke all on function private.crosscheck_rows_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Access
-- ---------------------------------------------------------------------
alter table public.name_match_verdicts enable row level security;
alter table public.crosscheck_acknowledgements enable row level security;

create policy p_name_match_verdicts_staff_r on public.name_match_verdicts for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));
create policy p_crosscheck_ack_staff_r on public.crosscheck_acknowledgements for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));
comment on policy p_name_match_verdicts_staff_r on public.name_match_verdicts is
    'Staff on cases they may manage (same scope as private.can_manage_case, D44); field users nothing';
comment on policy p_crosscheck_ack_staff_r on public.crosscheck_acknowledgements is
    'Staff on cases they may manage (same scope as private.can_manage_case, D44); field users nothing';

revoke all on table public.name_match_verdicts, public.crosscheck_acknowledgements from anon, public, authenticated;
grant select on table public.name_match_verdicts, public.crosscheck_acknowledgements to authenticated;
grant select, insert on table public.name_match_verdicts to service_role;
grant select on table public.crosscheck_acknowledgements to service_role;

-- ---------------------------------------------------------------------
-- 4. acknowledge_crosscheck (staff in scope; any status: it does not change the report)
-- ---------------------------------------------------------------------
create or replace function public.acknowledge_crosscheck(p_case_id uuid, p_fingerprint text, p_note text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_note text := btrim(coalesce(p_note, ''));
    v_id   uuid;
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can acknowledge a cross-check' using errcode = '42501';
    end if;
    if not exists (select 1 from public.cases c where c.id = p_case_id) or not private.can_manage_case(p_case_id) then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if coalesce(p_fingerprint, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'The finding id must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if char_length(v_note) not between 1 and 500 then
        raise exception 'Write a note of 1 to 500 characters' using errcode = '22023';
    end if;
    insert into public.crosscheck_acknowledgements (case_id, fingerprint, note, created_by)
    values (p_case_id, p_fingerprint, v_note, v_uid) returning id into v_id;
    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_uid, 'CROSSCHECK_ACKNOWLEDGED', 'crosscheck_acknowledgements', v_id,
            jsonb_build_object('case_id', p_case_id, 'fingerprint', p_fingerprint));
    return v_id;
end $$;
comment on function public.acknowledge_crosscheck(uuid, text, text) is
    'D63: office marks the values of one cross-check finding as fine (note required); append-only';
revoke all on function public.acknowledge_crosscheck(uuid, text, text) from public, anon;
grant execute on function public.acknowledge_crosscheck(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 5. report_assist_finish: + name_verdicts (crosscheck / name_match calls)
-- ---------------------------------------------------------------------
-- result.name_verdicts: [{pair_hash, verdict: same|different|unsure, reason?}] (at most 20); a cached pair is kept.
create or replace function private.assist_finish_verdicts(p_row public.model_calls, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_list jsonb := p_result->'name_verdicts';
begin
    if v_list is null or jsonb_typeof(v_list) = 'null' then
        return;
    end if;
    if p_row.feature not in ('crosscheck', 'name_match') then
        raise exception 'result.name_verdicts is not accepted for this call' using errcode = '22023';
    end if;
    if p_row.case_id is null then
        raise exception 'This call has no case' using errcode = '22023';
    end if;
    if jsonb_typeof(v_list) <> 'array' or jsonb_array_length(v_list) > 20 then
        raise exception 'result.name_verdicts must be a list of at most 20 verdicts' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_list) x
                where jsonb_typeof(x) <> 'object'
                   or coalesce(x->>'pair_hash', '') !~ '^[0-9a-f]{64}$'
                   or coalesce(x->>'verdict', '') not in ('same', 'different', 'unsure')
                   or (x ? 'reason' and jsonb_typeof(x->'reason') not in ('string', 'null'))
                   or char_length(x->>'reason') > 200) then
        raise exception 'Each name verdict needs pair_hash, verdict same / different / unsure and a reason of at most 200 characters'
            using errcode = '22023';
    end if;
    insert into public.name_match_verdicts (case_id, pair_hash, verdict, reason, model)
    select distinct on (x->>'pair_hash') p_row.case_id, x->>'pair_hash', x->>'verdict', nullif(btrim(x->>'reason'), ''),
           left(p_result->>'model', 120)
      from jsonb_array_elements(v_list) x
    on conflict (case_id, pair_hash) do nothing;
end $$;
revoke all on function private.assist_finish_verdicts(public.model_calls, jsonb) from public, anon, authenticated;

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
    if p_result ? 'draft' then
        raise exception 'result.draft is not accepted for this call' using errcode = '22023';
    end if;
    perform private.assist_finish_usage(v_row, p_result);
    perform private.assist_finish_verdicts(v_row, p_result);
end $$;
revoke all on function public.report_assist_finish(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.report_assist_finish(uuid, jsonb) to service_role;
