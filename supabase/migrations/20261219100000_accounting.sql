-- =====================================================================
-- D93 (2026-12-19), part 2 of 2: accounting for orchestrators and admins. Piece A (database).
-- Spec: docs/27-accounting.md ("Data model", "Proof files").
--
--   1. Tables (public, RLS on, never deleted, no direct writes for API roles; all writes through the functions):
--        case_bills                   one per case: what the insurer owes us (editable; never below what receipts
--                                     already settled for the case)
--        fe_fees                      agreed fee per FE per case (editable; never below what is paid and not void)
--        fe_payments                  money we sent to an FE; core columns immutable, state columns move only
--                                     through the functions (awaiting_fe -> confirmed | disputed -> ... | void)
--        fe_payment_events            append-only log of a payment (recorded, FE answers, reopen, void, notes)
--        insurer_receipts             one bank transfer from an insurer (credited amount + TDS); void set once
--        insurer_receipt_allocations  split of a receipt across the insurer's cases; void set once (with the receipt)
--   2. Readers: orchestrator + admin everything (private.is_accounts_user()); an FE their own fe_fees and
--      fe_payments rows and public.v_field_payments; office employees nothing (no rows, no views, no files).
--   3. Views (security invoker; empty for everyone but accounts users): v_case_money, v_insurer_money, v_fe_money,
--      v_insurer_receipts. Field view v_field_payments (security invoker over a definer helper; own rows only).
--   4. Functions: accounts users set_case_bill, set_fe_fee, record_fe_payment, resolve_fe_payment,
--      void_fe_payment, note_fe_payment, record_insurer_receipt, allocate_insurer_receipt, void_insurer_receipt;
--      the FE respond_fe_payment. Errors carry a machine-readable code in HINT. Every change writes audit_log
--      (ACCOUNTS_* actions). A dispute notifies every active orchestrator and admin (kind fe_payment_disputed).
--   5. Private Storage bucket payment-proofs (images + PDF, 10 MB): fe/{fe_user_id}/{payment_id}/{file} and
--      insurer/{insurer_id}/{receipt_id}/{file}. The web uploads first under a new id, then calls the function
--      with client_request_id = that id (the row's id) and the path; the function checks the path and that the
--      object exists. Accounts users read / insert (insert only while no row has that id yet); an FE reads only
--      the proof recorded on their own payment; nobody updates or deletes.
--   Money is INR in whole paise (bigint). "Today" is the IST date.
-- Pinned by supabase/tests/74_accounting.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Helpers (private)
-- ---------------------------------------------------------------------
-- Orchestrator or admin: the only place holding the accounts role list.
create or replace function private.is_accounts_user() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.current_user_role() in ('admin', 'orchestrator'), false);
$$;
revoke all on function private.is_accounts_user() from public, anon;
grant execute on function private.is_accounts_user() to authenticated, service_role;

create or replace function private.acc_require() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
    if (select auth.uid()) is null or not private.is_accounts_user() then
        raise exception 'Only an orchestrator or an admin can do this' using errcode = '42501', hint = 'not_accounts_user';
    end if;
    return (select auth.uid());
end $$;

create or replace function private.acc_today() returns date
language sql stable set search_path = '' as $$
    select (now() at time zone 'Asia/Kolkata')::date;
$$;

create or replace function private.acc_audit(p_action text, p_table text, p_id uuid, p_old jsonb, p_new jsonb)
returns void
language sql security definer set search_path = '' as $$
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), p_action, p_table, p_id, p_old, p_new);
$$;

-- Free text (note / reason): whitespace collapsed, no control characters, at most p_max characters; null when
-- empty and not required; 3..p_max characters when given.
create or replace function private.acc_text(p_text text, p_required boolean, p_max int, p_code text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
begin
    if v = '' then
        if p_required then
            raise exception 'A note is required (3 to % characters)', p_max using errcode = '22023', hint = p_code;
        end if;
        return null;
    end if;
    if char_length(v) not between 3 and p_max or v ~ '[[:cntrl:]]' then
        raise exception 'Text must be 3 to % characters without control characters', p_max
            using errcode = '22023', hint = p_code;
    end if;
    return v;
end $$;

create or replace function private.acc_amount(p_amount bigint, p_allow_zero boolean default false) returns bigint
language plpgsql immutable set search_path = '' as $$
begin
    if p_amount is null or p_amount < (case when p_allow_zero then 0 else 1 end) or p_amount > 100000000000 then
        raise exception 'Amount out of range' using errcode = '22023', hint = 'bad_amount';
    end if;
    return p_amount;
end $$;

-- Transaction id: trimmed, 3-64 characters of letters, digits and - _ / . : #; required unless cash.
create or replace function private.acc_ref(p_ref text, p_method public.fe_payment_method) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(coalesce(p_ref, '')), '');
begin
    if v is null then
        if p_method = 'cash' then
            return null;
        end if;
        raise exception 'A transaction id is required' using errcode = '22023', hint = 'ref_required';
    end if;
    if char_length(v) not between 3 and 64 or v !~ '^[A-Za-z0-9][A-Za-z0-9 _./:#-]*$' then
        raise exception 'Transaction id must be 3 to 64 letters / digits' using errcode = '22023', hint = 'bad_ref';
    end if;
    return v;
end $$;

-- 'fe/<uuid>/<uuid>/<file>' or 'insurer/<uuid>/<uuid>/<file>'
create or replace function private.acc_proof_shape_ok(p_name text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_name ~ ('^(fe|insurer)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                              || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                              || '/[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'), false);
$$;

-- Proof given to a function: right shape, under the owner / record id, and already uploaded.
create or replace function private.acc_check_proof(p_path text, p_prefix text, p_owner uuid, p_record uuid,
                                                   p_required boolean) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text := nullif(btrim(coalesce(p_path, '')), '');
begin
    if v is null then
        if p_required then
            raise exception 'A proof file is required unless the payment was in cash' using errcode = '22023',
                hint = 'proof_required';
        end if;
        return null;
    end if;
    if not private.acc_proof_shape_ok(v) or split_part(v, '/', 1) <> p_prefix
       or split_part(v, '/', 2) <> p_owner::text or split_part(v, '/', 3) <> p_record::text then
        raise exception 'Proof path must be %/%/%/<file>', p_prefix, p_owner, p_record
            using errcode = '22023', hint = 'bad_proof_path';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'payment-proofs' and o.name = v) then
        raise exception 'The proof file has not been uploaded' using errcode = '22023', hint = 'proof_missing';
    end if;
    return v;
end $$;

-- An FE "on the case": holds or held a task on it (assignee now, or an earlier holder per task_holds).
create or replace function private.acc_fe_on_case(p_case_id uuid, p_fe uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.tasks t where t.case_id = p_case_id and t.assignee_id = p_fe)
        or exists (select 1 from public.task_holds h join public.tasks t on t.id = h.task_id
                    where t.case_id = p_case_id and h.profile_id = p_fe);
$$;

create or replace function private.acc_require_fe_on_case(p_case_id uuid, p_fe uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
    if not exists (select 1 from public.cases c where c.id = p_case_id) then
        raise exception 'Case not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if not exists (select 1 from public.profiles p where p.id = p_fe and p.role = 'field') then
        raise exception 'Not a field operator' using errcode = '22023', hint = 'not_field_user';
    end if;
    if not private.acc_fe_on_case(p_case_id, p_fe) then
        raise exception 'This field operator never held a task on the case' using errcode = '22023',
            hint = 'fe_not_on_case';
    end if;
end $$;

-- Serialises money changes of one case (bills vs allocations) and of one FE on a case (fees vs payments).
create or replace function private.acc_lock(p_key text) returns void
language sql volatile set search_path = '' as $$
    select pg_advisory_xact_lock(hashtextextended('accounting:' || p_key, 0));
$$;

revoke all on function private.acc_require(), private.acc_today(), private.acc_audit(text, text, uuid, jsonb, jsonb),
    private.acc_text(text, boolean, int, text), private.acc_amount(bigint, boolean),
    private.acc_ref(text, public.fe_payment_method), private.acc_check_proof(text, text, uuid, uuid, boolean),
    private.acc_require_fe_on_case(uuid, uuid), private.acc_lock(text)
    from public, anon, authenticated;
revoke all on function private.acc_proof_shape_ok(text), private.acc_fe_on_case(uuid, uuid) from public, anon;
grant execute on function private.acc_proof_shape_ok(text), private.acc_fe_on_case(uuid, uuid), private.acc_today()
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table public.case_bills (
    id            uuid        primary key default gen_random_uuid(),
    case_id       uuid        not null unique references public.cases(id),
    amount_paise  bigint      not null check (amount_paise between 1 and 100000000000),
    invoice_no    text        check (invoice_no is null or char_length(invoice_no) between 1 and 64),
    invoice_date  date,
    note          text        check (note is null or char_length(note) between 3 and 500),
    created_by    uuid        not null references public.profiles(id),
    created_at    timestamptz not null default now(),
    updated_by    uuid        not null references public.profiles(id),
    updated_at    timestamptz not null default now()
);
create index ix_case_bills_created_by on public.case_bills (created_by);
create index ix_case_bills_updated_by on public.case_bills (updated_by);
comment on table public.case_bills is
    'D93: what the insurer owes for a case (as invoiced; GST not modelled). Editable through set_case_bill() only, '
    'never below the receipts allocated to the case; never deleted. Readers: orchestrator + admin.';

create table public.fe_fees (
    id            uuid        primary key default gen_random_uuid(),
    case_id       uuid        not null references public.cases(id),
    fe_user_id    uuid        not null references public.profiles(id),
    amount_paise  bigint      not null check (amount_paise between 1 and 100000000000),
    note          text        check (note is null or char_length(note) between 3 and 500),
    created_by    uuid        not null references public.profiles(id),
    created_at    timestamptz not null default now(),
    updated_by    uuid        not null references public.profiles(id),
    updated_at    timestamptz not null default now(),
    unique (case_id, fe_user_id)
);
create index ix_fe_fees_fe on public.fe_fees (fe_user_id);
create index ix_fe_fees_created_by on public.fe_fees (created_by);
create index ix_fe_fees_updated_by on public.fe_fees (updated_by);
comment on table public.fe_fees is
    'D93: agreed fee of an FE (who holds / held a task) for a case. Editable through set_fe_fee() only, never below '
    'what is paid and not void; never deleted. Readers: orchestrator + admin, the FE (own).';

create table public.fe_payments (
    id                 uuid                     primary key,          -- = client_request_id (part of the proof path)
    case_id            uuid                     not null references public.cases(id),
    fe_user_id         uuid                     not null references public.profiles(id),
    amount_paise       bigint                   not null check (amount_paise between 1 and 100000000000),
    paid_on            date                     not null,
    method             public.fe_payment_method not null,
    transaction_ref    text                     check (transaction_ref is null
                                                       or (char_length(transaction_ref) between 3 and 64
                                                           and transaction_ref = btrim(transaction_ref))),
    proof_path         text                     check (proof_path is null or private.acc_proof_shape_ok(proof_path)),
    note               text                     check (note is null or char_length(note) between 3 and 500),
    created_by         uuid                     not null references public.profiles(id),
    created_at         timestamptz              not null default now(),
    client_request_id  uuid                     not null unique,
    status             public.fe_payment_status not null default 'awaiting_fe',
    void_reason        text                     check (void_reason is null or char_length(void_reason) between 3 and 500),
    voided_by          uuid                     references public.profiles(id),
    voided_at          timestamptz,
    check (id = client_request_id),
    check (method = 'cash' or (transaction_ref is not null and proof_path is not null)),
    check (proof_path is null or proof_path like 'fe/' || fe_user_id::text || '/' || id::text || '/%'),
    check ((status = 'void') = (voided_at is not null)
           and (voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create unique index uq_fe_payments_ref on public.fe_payments (fe_user_id, upper(transaction_ref))
    where status <> 'void' and method <> 'cash' and transaction_ref is not null;
create index ix_fe_payments_fe on public.fe_payments (fe_user_id, created_at desc);
create index ix_fe_payments_case on public.fe_payments (case_id);
create index ix_fe_payments_open on public.fe_payments (status) where status in ('awaiting_fe', 'disputed');
create index ix_fe_payments_created_by on public.fe_payments (created_by);
create index ix_fe_payments_voided_by on public.fe_payments (voided_by) where voided_by is not null;
comment on table public.fe_payments is
    'D93: money sent to an FE for a case. Core columns immutable; status / void_* change only through '
    'respond_fe_payment(), resolve_fe_payment(), void_fe_payment(). A confirmed payment is final. Never deleted. '
    'Readers: orchestrator + admin, the FE (own, by fe_user_id).';

create table public.fe_payment_events (
    id          bigint                       generated always as identity primary key,
    payment_id  uuid                         not null references public.fe_payments(id),
    kind        public.fe_payment_event_kind not null,
    note        text                         check (note is null or char_length(note) between 3 and 500),
    by          uuid                         not null references public.profiles(id),
    at          timestamptz                  not null default now()
);
create index ix_fe_payment_events_payment on public.fe_payment_events (payment_id, at);
create index ix_fe_payment_events_by on public.fe_payment_events (by);
comment on table public.fe_payment_events is
    'D93: append-only log of an FE payment (recorded, FE answers, reopen, void, office notes). Readers: orchestrator '
    '+ admin.';

create table public.insurer_receipts (
    id                 uuid                     primary key,          -- = client_request_id (part of the proof path)
    insurer_id         uuid                     not null references public.insurers(id),
    received_on        date                     not null,
    amount_paise       bigint                   not null check (amount_paise between 1 and 100000000000),
    tds_paise          bigint                   not null default 0 check (tds_paise between 0 and 100000000000),
    method             public.fe_payment_method not null,
    transaction_ref    text                     check (transaction_ref is null
                                                       or (char_length(transaction_ref) between 3 and 64
                                                           and transaction_ref = btrim(transaction_ref))),
    proof_path         text                     check (proof_path is null or private.acc_proof_shape_ok(proof_path)),
    note               text                     check (note is null or char_length(note) between 3 and 500),
    created_by         uuid                     not null references public.profiles(id),
    created_at         timestamptz              not null default now(),
    client_request_id  uuid                     not null unique,
    void_reason        text                     check (void_reason is null or char_length(void_reason) between 3 and 500),
    voided_by          uuid                     references public.profiles(id),
    voided_at          timestamptz,
    check (id = client_request_id),
    check (method = 'cash' or transaction_ref is not null),
    check (proof_path is null or proof_path like 'insurer/' || insurer_id::text || '/' || id::text || '/%'),
    check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create unique index uq_insurer_receipts_ref on public.insurer_receipts (insurer_id, upper(transaction_ref))
    where voided_at is null and transaction_ref is not null;
create index ix_insurer_receipts_insurer on public.insurer_receipts (insurer_id, received_on desc);
create index ix_insurer_receipts_created_by on public.insurer_receipts (created_by);
create index ix_insurer_receipts_voided_by on public.insurer_receipts (voided_by) where voided_by is not null;
comment on table public.insurer_receipts is
    'D93: one transfer from an insurer (credited amount + TDS deducted). Core columns immutable; void set once '
    '(void_insurer_receipt()). Never deleted. Readers: orchestrator + admin.';

create table public.insurer_receipt_allocations (
    id            uuid        primary key default gen_random_uuid(),
    receipt_id    uuid        not null references public.insurer_receipts(id),
    case_id       uuid        not null references public.cases(id),
    amount_paise  bigint      not null check (amount_paise between 1 and 100000000000),  -- gross: credited + TDS share
    created_by    uuid        not null references public.profiles(id),
    created_at    timestamptz not null default now(),
    voided_by     uuid        references public.profiles(id),
    voided_at     timestamptz,
    unique (receipt_id, case_id),
    check ((voided_at is null) = (voided_by is null))
);
create index ix_insurer_receipt_allocations_case on public.insurer_receipt_allocations (case_id) where voided_at is null;
create index ix_insurer_receipt_allocations_created_by on public.insurer_receipt_allocations (created_by);
create index ix_insurer_receipt_allocations_voided_by on public.insurer_receipt_allocations (voided_by)
    where voided_by is not null;
comment on table public.insurer_receipt_allocations is
    'D93: part of a receipt settling one case of the same insurer (gross: credited + its TDS share). Written by '
    'record_insurer_receipt() / allocate_insurer_receipt(); voided with the receipt. Readers: orchestrator + admin.';

-- ---------------------------------------------------------------------
-- 2. Immutability: never deleted / truncated; core columns fixed; set-once columns change only from null
-- ---------------------------------------------------------------------
-- tg_argv[0]: comma-separated set-once columns; tg_argv[1]: freely mutable columns (still RPC-only for API roles).
create or replace function private.acc_row_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
    v_once text[] := string_to_array(coalesce(tg_argv[0], ''), ',');
    v_mut  text[] := string_to_array(coalesce(tg_argv[1], ''), ',');
    v_old  jsonb;
    v_new  jsonb;
    k      text;
begin
    if tg_op = 'DELETE' then
        raise exception '% rows are never deleted', tg_table_name using errcode = '42501';
    end if;
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    for k in select jsonb_object_keys(v_new) loop
        if (v_old -> k) is distinct from (v_new -> k) then
            if k = any (v_mut) then
                continue;
            elsif k = any (v_once) and (v_old -> k) = 'null'::jsonb then
                continue;
            end if;
            raise exception '%.% cannot be changed', tg_table_name, k using errcode = '42501';
        end if;
    end loop;
    return new;
end $$;

create or replace function private.acc_no_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception '% cannot be truncated', tg_table_name using errcode = '42501';
end $$;

-- Server time (rule 3): created_at on insert; updated_at on every insert / update of bills and fees.
create or replace function private.acc_set_times() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        if tg_table_name = 'fe_payment_events' then
            new.at := now();
            return new;
        end if;
        new.created_at := now();
    end if;
    if tg_table_name in ('case_bills', 'fe_fees') then
        new.updated_at := now();
    end if;
    return new;
end $$;

-- fe_payments: allowed status moves only; void columns with status void.
create or replace function private.acc_fe_payment_transition() returns trigger
language plpgsql set search_path = '' as $$
begin
    if new.status is distinct from old.status and not (
        (old.status = 'awaiting_fe' and new.status in ('confirmed', 'disputed', 'void'))
        or (old.status = 'disputed' and new.status in ('awaiting_fe', 'void'))) then
        raise exception 'A payment cannot move from % to %', old.status, new.status
            using errcode = '42501', hint = 'bad_status';
    end if;
    return new;
end $$;

-- Allocations: insert only for an active receipt of the case's insurer.
create or replace function private.acc_allocation_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if not exists (select 1 from public.insurer_receipts r join public.cases c on c.insurer_id = r.insurer_id
                    where r.id = new.receipt_id and c.id = new.case_id) then
        raise exception 'The case belongs to another insurer' using errcode = '23514', hint = 'insurer_mismatch';
    end if;
    if exists (select 1 from public.insurer_receipts r where r.id = new.receipt_id and r.voided_at is not null) then
        raise exception 'The receipt is void' using errcode = '23514', hint = 'receipt_void';
    end if;
    return new;
end $$;

create trigger trg_case_bills_guard before update or delete on public.case_bills
    for each row execute function private.acc_row_guard(
        '', 'amount_paise,invoice_no,invoice_date,note,updated_by,updated_at');
create trigger trg_fe_fees_guard before update or delete on public.fe_fees
    for each row execute function private.acc_row_guard('', 'amount_paise,note,updated_by,updated_at');
create trigger trg_fe_payments_guard before update or delete on public.fe_payments
    for each row execute function private.acc_row_guard('void_reason,voided_by,voided_at', 'status');
create trigger trg_fe_payments_transition before update of status on public.fe_payments
    for each row execute function private.acc_fe_payment_transition();
create trigger trg_fe_payment_events_guard before update or delete on public.fe_payment_events
    for each row execute function private.acc_row_guard('', '');
create trigger trg_insurer_receipts_guard before update or delete on public.insurer_receipts
    for each row execute function private.acc_row_guard('void_reason,voided_by,voided_at', '');
create trigger trg_insurer_receipt_allocations_guard before update or delete on public.insurer_receipt_allocations
    for each row execute function private.acc_row_guard('voided_by,voided_at', '');
create trigger trg_insurer_receipt_allocations_check before insert on public.insurer_receipt_allocations
    for each row execute function private.acc_allocation_check();

create trigger trg_case_bills_times before insert or update on public.case_bills
    for each row execute function private.acc_set_times();
create trigger trg_fe_fees_times before insert or update on public.fe_fees
    for each row execute function private.acc_set_times();
create trigger trg_fe_payments_times before insert on public.fe_payments
    for each row execute function private.acc_set_times();
create trigger trg_fe_payment_events_times before insert on public.fe_payment_events
    for each row execute function private.acc_set_times();
create trigger trg_insurer_receipts_times before insert on public.insurer_receipts
    for each row execute function private.acc_set_times();
create trigger trg_insurer_receipt_allocations_times before insert on public.insurer_receipt_allocations
    for each row execute function private.acc_set_times();

create trigger trg_case_bills_no_truncate before truncate on public.case_bills
    for each statement execute function private.acc_no_truncate();
create trigger trg_fe_fees_no_truncate before truncate on public.fe_fees
    for each statement execute function private.acc_no_truncate();
create trigger trg_fe_payments_no_truncate before truncate on public.fe_payments
    for each statement execute function private.acc_no_truncate();
create trigger trg_fe_payment_events_no_truncate before truncate on public.fe_payment_events
    for each statement execute function private.acc_no_truncate();
create trigger trg_insurer_receipts_no_truncate before truncate on public.insurer_receipts
    for each statement execute function private.acc_no_truncate();
create trigger trg_insurer_receipt_allocations_no_truncate before truncate on public.insurer_receipt_allocations
    for each statement execute function private.acc_no_truncate();

revoke all on function private.acc_row_guard(), private.acc_no_truncate(), private.acc_set_times(),
    private.acc_fe_payment_transition(), private.acc_allocation_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. RLS and grants (read only for API roles; writes through the functions)
-- ---------------------------------------------------------------------
alter table public.case_bills                  enable row level security;
alter table public.fe_fees                     enable row level security;
alter table public.fe_payments                 enable row level security;
alter table public.fe_payment_events           enable row level security;
alter table public.insurer_receipts            enable row level security;
alter table public.insurer_receipt_allocations enable row level security;

create policy p_case_bills_r on public.case_bills for select to authenticated
    using ((select private.is_accounts_user()));
create policy p_fe_fees_r on public.fe_fees for select to authenticated
    using ((select private.is_accounts_user()) or (fe_user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_payments_r on public.fe_payments for select to authenticated
    using ((select private.is_accounts_user()) or (fe_user_id = (select auth.uid()) and (select public.is_field())));
create policy p_fe_payment_events_r on public.fe_payment_events for select to authenticated
    using ((select private.is_accounts_user()));
create policy p_insurer_receipts_r on public.insurer_receipts for select to authenticated
    using ((select private.is_accounts_user()));
create policy p_insurer_receipt_allocations_r on public.insurer_receipt_allocations for select to authenticated
    using ((select private.is_accounts_user()));

comment on policy p_case_bills_r on public.case_bills is 'D93: orchestrator + admin; office and field nothing';
comment on policy p_fe_fees_r on public.fe_fees is 'D93: orchestrator + admin; the FE their own; office nothing';
comment on policy p_fe_payments_r on public.fe_payments is 'D93: orchestrator + admin; the FE their own; office nothing';
comment on policy p_fe_payment_events_r on public.fe_payment_events is 'D93: orchestrator + admin';
comment on policy p_insurer_receipts_r on public.insurer_receipts is 'D93: orchestrator + admin';
comment on policy p_insurer_receipt_allocations_r on public.insurer_receipt_allocations is 'D93: orchestrator + admin';

revoke all on public.case_bills, public.fe_fees, public.fe_payments, public.fe_payment_events, public.insurer_receipts,
    public.insurer_receipt_allocations from anon, public, authenticated, service_role;
grant select on public.case_bills, public.fe_fees, public.fe_payments, public.fe_payment_events,
    public.insurer_receipts, public.insurer_receipt_allocations to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Views
-- ---------------------------------------------------------------------
-- Per case (every case; accounts users only). Ageing from invoice_date, else the latest submission date (IST);
-- buckets only while the insurer still owes something.
create or replace view public.v_case_money with (security_invoker = true) as
with base as (
    select c.id as case_id, c.case_ref, c.insurer_id, i.name as insurer_name, c.status, c.received_at,
           c.office_owner_id,
           (select v.value from public.case_field_values v
              join public.case_template_fields f on f.id = v.field_id
             where v.case_id = c.id and f.key = 'insured_name' limit 1) as insured_name,
           b.amount_paise as bill_paise, b.invoice_no, b.invoice_date,
           (select max(s.submitted_at) from public.submissions s where s.case_id = c.id) as submitted_at,
           coalesce((select sum(a.amount_paise) from public.insurer_receipt_allocations a
                      where a.case_id = c.id and a.voided_at is null), 0)::bigint as received_paise,
           fe.fe_fee_paise, fe.fe_paid_paise, fe.fe_confirmed_paise, fe.fe_awaiting_paise, fe.fe_disputed_paise,
           fe.fe_outstanding_paise, fe.awaiting_count, fe.disputed_count,
           exists (select 1 from (select t.assignee_id as uid from public.tasks t where t.case_id = c.id
                                  union
                                  select h.profile_id from public.task_holds h join public.tasks t on t.id = h.task_id
                                   where t.case_id = c.id) w
                     join public.profiles p on p.id = w.uid and p.role = 'field'
                    where not exists (select 1 from public.fe_fees ff where ff.case_id = c.id and ff.fe_user_id = w.uid))
               as fe_without_fee
      from public.cases c
      join public.insurers i on i.id = c.insurer_id
      left join public.case_bills b on b.case_id = c.id
      cross join lateral (
          select coalesce(sum(x.fee), 0)::bigint as fe_fee_paise,
                 coalesce(sum(x.confirmed + x.awaiting), 0)::bigint as fe_paid_paise,
                 coalesce(sum(x.confirmed), 0)::bigint as fe_confirmed_paise,
                 coalesce(sum(x.awaiting), 0)::bigint as fe_awaiting_paise,
                 coalesce(sum(x.disputed), 0)::bigint as fe_disputed_paise,
                 coalesce(sum(greatest(x.fee - x.confirmed - x.awaiting, 0)), 0)::bigint as fe_outstanding_paise,
                 coalesce(sum(x.awaiting_n), 0)::int as awaiting_count,
                 coalesce(sum(x.disputed_n), 0)::int as disputed_count
            from (select u.fe_user_id,
                         coalesce((select ff.amount_paise from public.fe_fees ff
                                    where ff.case_id = c.id and ff.fe_user_id = u.fe_user_id), 0) as fee,
                         coalesce(sum(fp.amount_paise) filter (where fp.status = 'confirmed'), 0) as confirmed,
                         coalesce(sum(fp.amount_paise) filter (where fp.status = 'awaiting_fe'), 0) as awaiting,
                         coalesce(sum(fp.amount_paise) filter (where fp.status = 'disputed'), 0) as disputed,
                         count(fp.id) filter (where fp.status = 'awaiting_fe') as awaiting_n,
                         count(fp.id) filter (where fp.status = 'disputed') as disputed_n
                    from (select ff.fe_user_id from public.fe_fees ff where ff.case_id = c.id
                          union
                          select fp2.fe_user_id from public.fe_payments fp2 where fp2.case_id = c.id) u
                    left join public.fe_payments fp on fp.case_id = c.id and fp.fe_user_id = u.fe_user_id
                   group by u.fe_user_id) x
      ) fe
     where (select private.is_accounts_user())
), aged as (
    select base.*,
           case when bill_paise is null then null else greatest(bill_paise - received_paise, 0) end
               as insurer_outstanding_paise,
           coalesce(invoice_date, (submitted_at at time zone 'Asia/Kolkata')::date) as ageing_from
      from base
)
select case_id, case_ref, insurer_id, insurer_name, status, received_at, office_owner_id, insured_name,
       bill_paise, invoice_no, invoice_date, submitted_at, ageing_from,
       received_paise, insurer_outstanding_paise,
       case when coalesce(insurer_outstanding_paise, 0) > 0 and ageing_from is not null
            then private.acc_today() - ageing_from end as age_days,
       case when coalesce(insurer_outstanding_paise, 0) = 0 or ageing_from is null then null
            when private.acc_today() - ageing_from <= 30 then '0_30'
            when private.acc_today() - ageing_from <= 60 then '31_60'
            when private.acc_today() - ageing_from <= 90 then '61_90'
            else '90_plus' end as ageing_bucket,
       fe_fee_paise, fe_paid_paise, fe_confirmed_paise, fe_awaiting_paise, fe_disputed_paise, fe_outstanding_paise,
       awaiting_count, disputed_count,
       (bill_paise is null and status in ('submitted', 'closed')) as no_bill,
       (bill_paise is null and received_paise > 0) as received_without_bill,
       fe_without_fee,
       disputed_count > 0 as disputed,
       awaiting_count > 0 as awaiting_fe
  from aged;
comment on view public.v_case_money is
    'D93: money per case (bill, received from insurers, FE fees and payments, flags, ageing). Accounts users only.';

-- Receipts with the sum of their allocations (accounts users only).
create or replace view public.v_insurer_receipts with (security_invoker = true) as
select r.id, r.insurer_id, i.name as insurer_name, r.received_on, r.amount_paise, r.tds_paise,
       r.amount_paise + r.tds_paise as gross_paise, r.method, r.transaction_ref, r.proof_path, r.note,
       r.created_by, r.created_at, r.void_reason, r.voided_by, r.voided_at, r.voided_at is not null as voided,
       coalesce(a.allocated_paise, 0)::bigint as allocated_paise,
       case when r.voided_at is null then r.amount_paise + r.tds_paise - coalesce(a.allocated_paise, 0) else 0 end::bigint
           as unallocated_paise,
       coalesce(a.case_count, 0)::int as case_count
  from public.insurer_receipts r
  join public.insurers i on i.id = r.insurer_id
  left join lateral (select sum(x.amount_paise) as allocated_paise, count(*) as case_count
                       from public.insurer_receipt_allocations x
                      where x.receipt_id = r.id and x.voided_at is null) a on true
 where (select private.is_accounts_user());
comment on view public.v_insurer_receipts is
    'D93: insurer transfers with allocated / unallocated ("on account") amounts. Accounts users only.';

-- Per insurer (every insurer; accounts users only).
create or replace view public.v_insurer_money with (security_invoker = true) as
select i.id as insurer_id, i.name as insurer_name,
       coalesce(cm.billed_paise, 0)::bigint as billed_paise,
       coalesce(cm.received_paise, 0)::bigint as received_paise,
       coalesce(rc.credited_paise, 0)::bigint as credited_paise,
       coalesce(rc.tds_paise, 0)::bigint as tds_paise,
       coalesce(cm.outstanding_paise, 0)::bigint as outstanding_paise,
       coalesce(cm.o_0_30, 0)::bigint as outstanding_0_30_paise,
       coalesce(cm.o_31_60, 0)::bigint as outstanding_31_60_paise,
       coalesce(cm.o_61_90, 0)::bigint as outstanding_61_90_paise,
       coalesce(cm.o_90_plus, 0)::bigint as outstanding_90_plus_paise,
       cm.oldest_unpaid_from, cm.oldest_unpaid_days,
       coalesce(cm.cases_billed, 0)::int as cases_billed,
       coalesce(cm.cases_outstanding, 0)::int as cases_outstanding,
       coalesce(cm.no_bill_cases, 0)::int as no_bill_cases,
       coalesce(rc.unallocated_paise, 0)::bigint as unallocated_paise,
       coalesce(rc.unallocated_receipts, 0)::int as unallocated_receipts,
       rc.last_received_on
  from public.insurers i
  left join lateral (
      select sum(m.bill_paise) as billed_paise, sum(m.received_paise) as received_paise,
             sum(m.insurer_outstanding_paise) as outstanding_paise,
             sum(m.insurer_outstanding_paise) filter (where m.ageing_bucket = '0_30' or (m.ageing_bucket is null
                                                       and m.insurer_outstanding_paise > 0)) as o_0_30,
             sum(m.insurer_outstanding_paise) filter (where m.ageing_bucket = '31_60') as o_31_60,
             sum(m.insurer_outstanding_paise) filter (where m.ageing_bucket = '61_90') as o_61_90,
             sum(m.insurer_outstanding_paise) filter (where m.ageing_bucket = '90_plus') as o_90_plus,
             min(m.ageing_from) filter (where m.insurer_outstanding_paise > 0) as oldest_unpaid_from,
             max(m.age_days) as oldest_unpaid_days,
             count(*) filter (where m.bill_paise is not null) as cases_billed,
             count(*) filter (where m.insurer_outstanding_paise > 0) as cases_outstanding,
             count(*) filter (where m.no_bill) as no_bill_cases
        from public.v_case_money m where m.insurer_id = i.id) cm on true
  left join lateral (
      select sum(r.amount_paise) as credited_paise, sum(r.tds_paise) as tds_paise,
             sum(r.unallocated_paise) as unallocated_paise,
             count(*) filter (where r.unallocated_paise > 0) as unallocated_receipts,
             max(r.received_on) as last_received_on
        from public.v_insurer_receipts r where r.insurer_id = i.id and not r.voided) rc on true
 where (select private.is_accounts_user());
comment on view public.v_insurer_money is
    'D93: money per insurer (billed, received, TDS, outstanding by ageing bucket, unallocated receipts). Outstanding '
    'without an ageing date counts as 0-30. Accounts users only.';

-- Per field operator (every field profile; accounts users only).
create or replace view public.v_fe_money with (security_invoker = true) as
select p.id as fe_user_id, p.full_name, p.phone, p.region, p.is_active,
       coalesce(f.fee_paise, 0)::bigint as fee_paise,
       (coalesce(x.confirmed_paise, 0) + coalesce(x.awaiting_paise, 0))::bigint as paid_paise,
       coalesce(x.confirmed_paise, 0)::bigint as confirmed_paise,
       coalesce(x.awaiting_paise, 0)::bigint as awaiting_paise,
       coalesce(x.disputed_paise, 0)::bigint as disputed_paise,
       coalesce(o.outstanding_paise, 0)::bigint as outstanding_paise,
       coalesce(x.awaiting_count, 0)::int as awaiting_count,
       coalesce(x.disputed_count, 0)::int as disputed_count,
       coalesce(f.cases_with_fee, 0)::int as cases_with_fee,
       x.last_paid_on
  from public.profiles p
  left join lateral (select sum(ff.amount_paise) as fee_paise, count(*) as cases_with_fee
                       from public.fe_fees ff where ff.fe_user_id = p.id) f on true
  left join lateral (select sum(fp.amount_paise) filter (where fp.status = 'confirmed') as confirmed_paise,
                            sum(fp.amount_paise) filter (where fp.status = 'awaiting_fe') as awaiting_paise,
                            sum(fp.amount_paise) filter (where fp.status = 'disputed') as disputed_paise,
                            count(*) filter (where fp.status = 'awaiting_fe') as awaiting_count,
                            count(*) filter (where fp.status = 'disputed') as disputed_count,
                            max(fp.paid_on) filter (where fp.status <> 'void') as last_paid_on
                       from public.fe_payments fp where fp.fe_user_id = p.id) x on true
  left join lateral (select sum(greatest(ff.amount_paise
                                         - coalesce((select sum(fp.amount_paise) from public.fe_payments fp
                                                      where fp.case_id = ff.case_id and fp.fe_user_id = ff.fe_user_id
                                                        and fp.status in ('confirmed', 'awaiting_fe')), 0), 0))
                                as outstanding_paise
                       from public.fe_fees ff where ff.fe_user_id = p.id) o on true
 where p.role = 'field' and (select private.is_accounts_user());
comment on view public.v_fe_money is
    'D93: money per field operator (fees, paid = confirmed + awaiting, disputed, outstanding = per case fee minus '
    'paid, never below 0). Accounts users only.';

-- Field operator: own payments (and own fee per case). Definer helper so a payment stays visible after the task
-- moved to someone else; the caller must be an active field user and gets only their own rows.
create or replace function private.field_payment_rows()
returns table (payment_id uuid, case_id uuid, case_ref text, insured_name text, amount_paise bigint, paid_on date,
               method public.fe_payment_method, transaction_ref text, status public.fe_payment_status,
               has_proof boolean, proof_path text, note text, created_at timestamptz,
               fee_paise bigint, case_paid_paise bigint)
language sql stable security definer set search_path = '' as $$
    select fp.id, fp.case_id, c.case_ref,
           coalesce((select v.value from public.case_field_values v
                       join public.case_template_fields f on f.id = v.field_id
                      where v.case_id = c.id and f.key = 'insured_name' limit 1), c.insurer_claim_no),
           fp.amount_paise, fp.paid_on, fp.method, fp.transaction_ref, fp.status,
           fp.proof_path is not null, fp.proof_path, fp.note, fp.created_at,
           (select ff.amount_paise from public.fe_fees ff where ff.case_id = fp.case_id and ff.fe_user_id = fp.fe_user_id),
           coalesce((select sum(p2.amount_paise) from public.fe_payments p2
                      where p2.case_id = fp.case_id and p2.fe_user_id = fp.fe_user_id
                        and p2.status in ('confirmed', 'awaiting_fe')), 0)::bigint
      from public.fe_payments fp
      join public.cases c on c.id = fp.case_id
     where fp.fe_user_id = (select auth.uid())
       and private.current_user_role() = 'field';
$$;
revoke all on function private.field_payment_rows() from public, anon;
grant execute on function private.field_payment_rows() to authenticated, service_role;

create or replace view public.v_field_payments with (security_invoker = true) as
select * from private.field_payment_rows();
comment on view public.v_field_payments is
    'D93: a field operator''s own payments with the agreed fee and total paid (confirmed + awaiting) for that case. '
    'Nothing about insurers. Empty for every other role.';

revoke all on public.v_case_money, public.v_insurer_receipts, public.v_insurer_money, public.v_fe_money,
    public.v_field_payments from anon, public, authenticated, service_role;
grant select on public.v_case_money, public.v_insurer_receipts, public.v_insurer_money, public.v_fe_money,
    public.v_field_payments to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Functions: amounts owed
-- ---------------------------------------------------------------------
create or replace function public.set_case_bill(p_case_id uuid, p_amount_paise bigint, p_invoice_no text default null,
                                                p_invoice_date date default null, p_note text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid       uuid := private.acc_require();
    v_amount    bigint := private.acc_amount(p_amount_paise);
    v_invoice   text := nullif(btrim(regexp_replace(coalesce(p_invoice_no, ''), '\s+', ' ', 'g')), '');
    v_note      text := private.acc_text(p_note, false, 500, 'bad_note');
    v_old       public.case_bills;
    v_id        uuid;
    v_allocated bigint;
begin
    if not exists (select 1 from public.cases c where c.id = p_case_id) then
        raise exception 'Case not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_invoice is not null and (char_length(v_invoice) > 64 or v_invoice ~ '[[:cntrl:]]') then
        raise exception 'Invoice number must be at most 64 characters' using errcode = '22023', hint = 'bad_invoice_no';
    end if;
    if p_invoice_date is not null and (p_invoice_date > private.acc_today() or p_invoice_date < date '2000-01-01') then
        raise exception 'Invoice date cannot be in the future' using errcode = '22023', hint = 'bad_date';
    end if;
    perform private.acc_lock('case:' || p_case_id::text);
    select coalesce(sum(a.amount_paise), 0) into v_allocated
      from public.insurer_receipt_allocations a where a.case_id = p_case_id and a.voided_at is null;
    if v_amount < v_allocated then
        raise exception 'The bill cannot be less than the % paise already received for the case', v_allocated
            using errcode = '23514', hint = 'bill_below_allocated';
    end if;
    select * into v_old from public.case_bills b where b.case_id = p_case_id for update;
    if v_old.id is null then
        insert into public.case_bills (case_id, amount_paise, invoice_no, invoice_date, note, created_by, updated_by)
        values (p_case_id, v_amount, v_invoice, p_invoice_date, v_note, v_uid, v_uid)
        returning id into v_id;
        perform private.acc_audit('ACCOUNTS_BILL_SET', 'case_bills', v_id, null,
            jsonb_build_object('case_id', p_case_id, 'amount_paise', v_amount, 'invoice_no', v_invoice,
                               'invoice_date', p_invoice_date, 'note', v_note));
        return v_id;
    end if;
    if v_old.amount_paise = v_amount and v_old.invoice_no is not distinct from v_invoice
       and v_old.invoice_date is not distinct from p_invoice_date and v_old.note is not distinct from v_note then
        return v_old.id;
    end if;
    update public.case_bills b
       set amount_paise = v_amount, invoice_no = v_invoice, invoice_date = p_invoice_date, note = v_note,
           updated_by = v_uid
     where b.id = v_old.id;
    perform private.acc_audit('ACCOUNTS_BILL_SET', 'case_bills', v_old.id,
        jsonb_build_object('case_id', p_case_id, 'amount_paise', v_old.amount_paise, 'invoice_no', v_old.invoice_no,
                           'invoice_date', v_old.invoice_date, 'note', v_old.note),
        jsonb_build_object('case_id', p_case_id, 'amount_paise', v_amount, 'invoice_no', v_invoice,
                           'invoice_date', p_invoice_date, 'note', v_note));
    return v_old.id;
end $$;

create or replace function public.set_fe_fee(p_case_id uuid, p_fe_user_id uuid, p_amount_paise bigint,
                                             p_note text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := private.acc_require();
    v_amount bigint := private.acc_amount(p_amount_paise);
    v_note   text := private.acc_text(p_note, false, 500, 'bad_note');
    v_old    public.fe_fees;
    v_id     uuid;
    v_paid   bigint;
begin
    perform private.acc_require_fe_on_case(p_case_id, p_fe_user_id);
    perform private.acc_lock('fe:' || p_case_id::text || ':' || p_fe_user_id::text);
    select coalesce(sum(fp.amount_paise), 0) into v_paid
      from public.fe_payments fp
     where fp.case_id = p_case_id and fp.fe_user_id = p_fe_user_id and fp.status <> 'void';
    if v_amount < v_paid then
        raise exception 'The fee cannot be less than the % paise already paid', v_paid
            using errcode = '23514', hint = 'fee_below_paid';
    end if;
    select * into v_old from public.fe_fees f where f.case_id = p_case_id and f.fe_user_id = p_fe_user_id for update;
    if v_old.id is null then
        insert into public.fe_fees (case_id, fe_user_id, amount_paise, note, created_by, updated_by)
        values (p_case_id, p_fe_user_id, v_amount, v_note, v_uid, v_uid)
        returning id into v_id;
        perform private.acc_audit('ACCOUNTS_FEE_SET', 'fe_fees', v_id, null,
            jsonb_build_object('case_id', p_case_id, 'fe_user_id', p_fe_user_id, 'amount_paise', v_amount,
                               'note', v_note));
        return v_id;
    end if;
    if v_old.amount_paise = v_amount and v_old.note is not distinct from v_note then
        return v_old.id;
    end if;
    update public.fe_fees f set amount_paise = v_amount, note = v_note, updated_by = v_uid where f.id = v_old.id;
    perform private.acc_audit('ACCOUNTS_FEE_SET', 'fe_fees', v_old.id,
        jsonb_build_object('case_id', p_case_id, 'fe_user_id', p_fe_user_id, 'amount_paise', v_old.amount_paise,
                           'note', v_old.note),
        jsonb_build_object('case_id', p_case_id, 'fe_user_id', p_fe_user_id, 'amount_paise', v_amount,
                           'note', v_note));
    return v_old.id;
end $$;

-- ---------------------------------------------------------------------
-- 6. Functions: payments to FEs
-- ---------------------------------------------------------------------
-- p_client_request_id is generated by the web before the proof upload and becomes the payment id
-- (proof path fe/{fe_user_id}/{p_client_request_id}/{file}). A repeat call with the same id and the same payment
-- returns the id; with different values it is refused.
create or replace function public.record_fe_payment(
    p_case_id uuid, p_fe_user_id uuid, p_amount_paise bigint, p_paid_on date, p_method public.fe_payment_method,
    p_transaction_ref text, p_proof_path text, p_note text, p_client_request_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := private.acc_require();
    v_amount bigint := private.acc_amount(p_amount_paise);
    v_ref    text;
    v_note   text := private.acc_text(p_note, false, 500, 'bad_note');
    v_proof  text;
    v_old    public.fe_payments;
begin
    if p_client_request_id is null then
        raise exception 'client_request_id is required' using errcode = '22023', hint = 'bad_request_id';
    end if;
    if p_method is null then
        raise exception 'Method is required' using errcode = '22023', hint = 'bad_method';
    end if;
    v_ref := private.acc_ref(p_transaction_ref, p_method);
    select * into v_old from public.fe_payments fp where fp.client_request_id = p_client_request_id;
    if v_old.id is not null then
        if v_old.case_id = p_case_id and v_old.fe_user_id = p_fe_user_id and v_old.amount_paise = v_amount
           and v_old.paid_on = p_paid_on and v_old.method = p_method
           and v_old.transaction_ref is not distinct from v_ref then
            return v_old.id;
        end if;
        raise exception 'This request id was already used for another payment' using errcode = '23505',
            hint = 'client_request_id_reused';
    end if;
    if exists (select 1 from public.insurer_receipts r where r.id = p_client_request_id) then
        raise exception 'This request id was already used' using errcode = '23505', hint = 'client_request_id_reused';
    end if;
    perform private.acc_require_fe_on_case(p_case_id, p_fe_user_id);
    if exists (select 1 from public.cases c where c.id = p_case_id and c.status = 'cancelled') then
        raise exception 'The case is cancelled' using errcode = '22023', hint = 'case_cancelled';
    end if;
    if p_paid_on is null or p_paid_on > private.acc_today() or p_paid_on < date '2000-01-01' then
        raise exception 'Payment date cannot be in the future' using errcode = '22023', hint = 'bad_date';
    end if;
    v_proof := private.acc_check_proof(p_proof_path, 'fe', p_fe_user_id, p_client_request_id, p_method <> 'cash');
    perform private.acc_lock('fe:' || p_case_id::text || ':' || p_fe_user_id::text);
    if v_ref is not null and p_method <> 'cash' and exists (
        select 1 from public.fe_payments fp
         where fp.fe_user_id = p_fe_user_id and upper(fp.transaction_ref) = upper(v_ref)
           and fp.status <> 'void' and fp.method <> 'cash') then
        raise exception 'A payment with this transaction id to this field operator is already recorded'
            using errcode = '23505', hint = 'duplicate_transaction_ref';
    end if;
    begin
        insert into public.fe_payments (id, case_id, fe_user_id, amount_paise, paid_on, method, transaction_ref,
                                        proof_path, note, created_by, client_request_id)
        values (p_client_request_id, p_case_id, p_fe_user_id, v_amount, p_paid_on, p_method, v_ref, v_proof, v_note,
                v_uid, p_client_request_id);
    exception when unique_violation then
        raise exception 'This payment is already recorded (same request or transaction id)' using errcode = '23505',
            hint = 'duplicate_transaction_ref';
    end;
    insert into public.fe_payment_events (payment_id, kind, note, by)
    values (p_client_request_id, 'recorded', v_note, v_uid);
    perform private.acc_audit('ACCOUNTS_FE_PAYMENT_RECORDED', 'fe_payments', p_client_request_id, null,
        jsonb_build_object('case_id', p_case_id, 'fe_user_id', p_fe_user_id, 'amount_paise', v_amount,
                           'paid_on', p_paid_on, 'method', p_method, 'transaction_ref', v_ref,
                           'proof_path', v_proof));
    return p_client_request_id;
end $$;

-- The FE answers: 'received' -> confirmed; 'not_received' / 'wrong_amount' -> disputed (note 3-500 required).
-- Only from awaiting_fe; only on their own payment.
create or replace function public.respond_fe_payment(p_payment_id uuid, p_response text, p_note text default null)
returns public.fe_payment_status
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := (select auth.uid());
    v_p      public.fe_payments;
    v_note   text;
    v_status public.fe_payment_status;
    v_name   text;
    v_ref    text;
begin
    if v_uid is null or private.current_user_role() is distinct from 'field' then
        raise exception 'Only the field operator who was paid can answer' using errcode = '42501', hint = 'not_field';
    end if;
    if p_response is null or p_response not in ('received', 'not_received', 'wrong_amount') then
        raise exception 'Response must be received, not_received or wrong_amount' using errcode = '22023',
            hint = 'bad_response';
    end if;
    select * into v_p from public.fe_payments fp where fp.id = p_payment_id for update;
    if v_p.id is null or v_p.fe_user_id <> v_uid then
        raise exception 'Payment not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_p.status <> 'awaiting_fe' then
        raise exception 'This payment was already answered (%)', v_p.status using errcode = '22023', hint = 'bad_status';
    end if;
    v_note := private.acc_text(p_note, p_response <> 'received', 500,
                               case when p_response = 'received' then 'bad_note' else 'note_required' end);
    v_status := case when p_response = 'received' then 'confirmed' else 'disputed' end;
    update public.fe_payments fp set status = v_status where fp.id = v_p.id;
    insert into public.fe_payment_events (payment_id, kind, note, by)
    values (v_p.id, p_response::public.fe_payment_event_kind, v_note, v_uid);
    perform private.acc_audit('ACCOUNTS_FE_PAYMENT_RESPONDED', 'fe_payments', v_p.id,
        jsonb_build_object('status', v_p.status),
        jsonb_build_object('status', v_status, 'response', p_response, 'note', v_note));
    if v_status = 'disputed' then
        select p.full_name into v_name from public.profiles p where p.id = v_uid;
        select c.case_ref into v_ref from public.cases c where c.id = v_p.case_id;
        -- dedupe_key carries the FE id for the link /accounts/fe/{fe_user_id}
        insert into public.notifications (user_id, kind, case_id, title, body, dedupe_key)
        select pr.id, 'fe_payment_disputed', v_p.case_id,
               left(coalesce(v_name, 'A field operator') || ' says a payment did not arrive as recorded', 300),
               left(v_ref || ': ' || replace(p_response, '_', ' ') || ' - ' || v_note, 1000),
               'fe_payment_disputed:' || v_uid::text || ':' || v_p.id::text
          from public.profiles pr
         where pr.is_active and pr.role in ('admin', 'orchestrator')
        on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null do nothing;
    end if;
    return v_status;
end $$;

-- Accounts user on a disputed payment: 'reopen' (back to awaiting_fe; note optional) or 'void' (reason required).
create or replace function public.resolve_fe_payment(p_payment_id uuid, p_action text, p_note text default null)
returns public.fe_payment_status
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := private.acc_require();
    v_p    public.fe_payments;
    v_note text;
begin
    if p_action is null or p_action not in ('reopen', 'void') then
        raise exception 'Action must be reopen or void' using errcode = '22023', hint = 'bad_action';
    end if;
    v_note := private.acc_text(p_note, p_action = 'void', 500,
                               case when p_action = 'void' then 'note_required' else 'bad_note' end);
    select * into v_p from public.fe_payments fp where fp.id = p_payment_id for update;
    if v_p.id is null then
        raise exception 'Payment not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_p.status <> 'disputed' then
        raise exception 'Only a disputed payment can be resolved' using errcode = '22023', hint = 'bad_status';
    end if;
    if p_action = 'reopen' then
        update public.fe_payments fp set status = 'awaiting_fe' where fp.id = v_p.id;
        insert into public.fe_payment_events (payment_id, kind, note, by) values (v_p.id, 'reopened', v_note, v_uid);
        perform private.acc_audit('ACCOUNTS_FE_PAYMENT_REOPENED', 'fe_payments', v_p.id,
            jsonb_build_object('status', v_p.status), jsonb_build_object('status', 'awaiting_fe', 'note', v_note));
        return 'awaiting_fe';
    end if;
    update public.fe_payments fp
       set status = 'void', void_reason = v_note, voided_by = v_uid, voided_at = now()
     where fp.id = v_p.id;
    insert into public.fe_payment_events (payment_id, kind, note, by) values (v_p.id, 'voided', v_note, v_uid);
    perform private.acc_audit('ACCOUNTS_FE_PAYMENT_VOIDED', 'fe_payments', v_p.id,
        jsonb_build_object('status', v_p.status), jsonb_build_object('status', 'void', 'reason', v_note));
    return 'void';
end $$;

-- Accounts user: void an awaiting_fe or disputed payment (reason 3-500). A confirmed payment is final.
create or replace function public.void_fe_payment(p_payment_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := private.acc_require();
    v_reason text := private.acc_text(p_reason, true, 500, 'note_required');
    v_p      public.fe_payments;
begin
    select * into v_p from public.fe_payments fp where fp.id = p_payment_id for update;
    if v_p.id is null then
        raise exception 'Payment not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_p.status = 'confirmed' then
        raise exception 'A payment the field operator confirmed cannot be voided' using errcode = '22023',
            hint = 'payment_confirmed';
    end if;
    if v_p.status = 'void' then
        raise exception 'The payment is already void' using errcode = '22023', hint = 'bad_status';
    end if;
    update public.fe_payments fp
       set status = 'void', void_reason = v_reason, voided_by = v_uid, voided_at = now()
     where fp.id = v_p.id;
    insert into public.fe_payment_events (payment_id, kind, note, by) values (v_p.id, 'voided', v_reason, v_uid);
    perform private.acc_audit('ACCOUNTS_FE_PAYMENT_VOIDED', 'fe_payments', v_p.id,
        jsonb_build_object('status', v_p.status), jsonb_build_object('status', 'void', 'reason', v_reason));
end $$;

-- Accounts user: an office note on a payment's log (any status).
create or replace function public.note_fe_payment(p_payment_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := private.acc_require();
    v_note text := private.acc_text(p_note, true, 500, 'note_required');
begin
    if not exists (select 1 from public.fe_payments fp where fp.id = p_payment_id) then
        raise exception 'Payment not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    insert into public.fe_payment_events (payment_id, kind, note, by) values (p_payment_id, 'office_note', v_note, v_uid);
    perform private.acc_audit('ACCOUNTS_FE_PAYMENT_NOTE', 'fe_payments', p_payment_id, null,
        jsonb_build_object('note', v_note));
end $$;

-- ---------------------------------------------------------------------
-- 7. Functions: insurer receipts
-- ---------------------------------------------------------------------
-- Adds allocations [{case_id, amount_paise}] to an active receipt. Checks: lines well formed, no case twice, every
-- case of the receipt's insurer, not already allocated from this receipt, total of the receipt's allocations
-- <= credited + TDS, per case total of active allocations <= its bill when it has one. Returns lines added.
create or replace function private.acc_allocate(p_receipt_id uuid, p_allocations jsonb, p_uid uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
    v_r        public.insurer_receipts;
    v_line     jsonb;
    v_case     uuid;
    v_amount   bigint;
    v_cases    uuid[] := '{}';
    v_amounts  bigint[] := '{}';
    v_total    bigint := 0;
    v_existing bigint;
    v_bill     bigint;
    v_case_sum bigint;
    v_insurer  uuid;
    i          int;
begin
    if p_allocations is null or jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) > 500 then
        raise exception 'Allocations must be an array of at most 500 lines' using errcode = '22023',
            hint = 'bad_allocations';
    end if;
    select * into v_r from public.insurer_receipts r where r.id = p_receipt_id for update;
    if v_r.id is null then
        raise exception 'Receipt not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_r.voided_at is not null then
        raise exception 'The receipt is void' using errcode = '22023', hint = 'receipt_void';
    end if;
    for v_line in select value from jsonb_array_elements(p_allocations) loop
        if jsonb_typeof(v_line) <> 'object' or jsonb_typeof(v_line -> 'case_id') <> 'string'
           or jsonb_typeof(v_line -> 'amount_paise') <> 'number'
           or (v_line ->> 'case_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           or (v_line ->> 'amount_paise') !~ '^[0-9]{1,12}$' then
            raise exception 'Each allocation needs case_id and a whole amount_paise' using errcode = '22023',
                hint = 'bad_allocations';
        end if;
        v_case := (v_line ->> 'case_id')::uuid;
        v_amount := private.acc_amount((v_line ->> 'amount_paise')::bigint);
        if v_case = any (v_cases) then
            raise exception 'A case appears twice in the allocations' using errcode = '22023', hint = 'bad_allocations';
        end if;
        select c.insurer_id into v_insurer from public.cases c where c.id = v_case;
        if v_insurer is null then
            raise exception 'Case not found' using errcode = 'P0002', hint = 'not_found';
        end if;
        if v_insurer <> v_r.insurer_id then
            raise exception 'The case belongs to another insurer' using errcode = '22023', hint = 'insurer_mismatch';
        end if;
        v_cases := v_cases || v_case;
        v_amounts := v_amounts || v_amount;
        v_total := v_total + v_amount;
    end loop;
    if array_length(v_cases, 1) is null then
        return 0;
    end if;
    select coalesce(sum(a.amount_paise), 0) into v_existing
      from public.insurer_receipt_allocations a where a.receipt_id = v_r.id and a.voided_at is null;
    if v_existing + v_total > v_r.amount_paise + v_r.tds_paise then
        raise exception 'Allocations exceed the receipt (credited + TDS)' using errcode = '23514', hint = 'over_allocated';
    end if;
    -- per-case locks in a fixed order (no deadlock with set_case_bill)
    perform private.acc_lock('case:' || x::text) from (select unnest(v_cases) as x order by 1) s;
    for i in 1 .. array_length(v_cases, 1) loop
        if exists (select 1 from public.insurer_receipt_allocations a
                    where a.receipt_id = v_r.id and a.case_id = v_cases[i]) then
            raise exception 'This receipt already settles that case' using errcode = '23505', hint = 'already_allocated';
        end if;
        select b.amount_paise into v_bill from public.case_bills b where b.case_id = v_cases[i];
        if v_bill is not null then
            select coalesce(sum(a.amount_paise), 0) into v_case_sum
              from public.insurer_receipt_allocations a where a.case_id = v_cases[i] and a.voided_at is null;
            if v_case_sum + v_amounts[i] > v_bill then
                raise exception 'Allocation exceeds what is still owed on the case' using errcode = '23514',
                    hint = 'over_bill';
            end if;
        end if;
        insert into public.insurer_receipt_allocations (receipt_id, case_id, amount_paise, created_by)
        values (v_r.id, v_cases[i], v_amounts[i], p_uid);
    end loop;
    return array_length(v_cases, 1);
end $$;
revoke all on function private.acc_allocate(uuid, jsonb, uuid) from public, anon, authenticated;

-- p_client_request_id is generated before the proof upload and becomes the receipt id
-- (proof path insurer/{insurer_id}/{p_client_request_id}/{file}); a repeat with the same receipt returns the id.
create or replace function public.record_insurer_receipt(
    p_insurer_id uuid, p_received_on date, p_amount_paise bigint, p_tds_paise bigint,
    p_method public.fe_payment_method, p_transaction_ref text, p_proof_path text, p_note text,
    p_client_request_id uuid, p_allocations jsonb default '[]'::jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := private.acc_require();
    v_amount bigint := private.acc_amount(p_amount_paise);
    v_tds    bigint := private.acc_amount(coalesce(p_tds_paise, 0), true);
    v_ref    text;
    v_note   text := private.acc_text(p_note, false, 500, 'bad_note');
    v_proof  text;
    v_old    public.insurer_receipts;
    v_lines  int;
begin
    if p_client_request_id is null then
        raise exception 'client_request_id is required' using errcode = '22023', hint = 'bad_request_id';
    end if;
    if p_method is null then
        raise exception 'Method is required' using errcode = '22023', hint = 'bad_method';
    end if;
    v_ref := private.acc_ref(p_transaction_ref, p_method);
    select * into v_old from public.insurer_receipts r where r.client_request_id = p_client_request_id;
    if v_old.id is not null then
        if v_old.insurer_id = p_insurer_id and v_old.amount_paise = v_amount and v_old.tds_paise = v_tds
           and v_old.received_on = p_received_on and v_old.method = p_method
           and v_old.transaction_ref is not distinct from v_ref then
            return v_old.id;
        end if;
        raise exception 'This request id was already used for another receipt' using errcode = '23505',
            hint = 'client_request_id_reused';
    end if;
    if exists (select 1 from public.fe_payments fp where fp.id = p_client_request_id) then
        raise exception 'This request id was already used' using errcode = '23505', hint = 'client_request_id_reused';
    end if;
    if not exists (select 1 from public.insurers i where i.id = p_insurer_id) then
        raise exception 'Insurer not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if p_received_on is null or p_received_on > private.acc_today() or p_received_on < date '2000-01-01' then
        raise exception 'Date received cannot be in the future' using errcode = '22023', hint = 'bad_date';
    end if;
    v_proof := private.acc_check_proof(p_proof_path, 'insurer', p_insurer_id, p_client_request_id, false);
    perform private.acc_lock('insurer-ref:' || p_insurer_id::text);
    if v_ref is not null and exists (
        select 1 from public.insurer_receipts r
         where r.insurer_id = p_insurer_id and upper(r.transaction_ref) = upper(v_ref) and r.voided_at is null) then
        raise exception 'A receipt with this UTR from this insurer is already recorded' using errcode = '23505',
            hint = 'duplicate_transaction_ref';
    end if;
    begin
        insert into public.insurer_receipts (id, insurer_id, received_on, amount_paise, tds_paise, method,
                                             transaction_ref, proof_path, note, created_by, client_request_id)
        values (p_client_request_id, p_insurer_id, p_received_on, v_amount, v_tds, p_method, v_ref, v_proof, v_note,
                v_uid, p_client_request_id);
    exception when unique_violation then
        raise exception 'This receipt is already recorded (same request or UTR)' using errcode = '23505',
            hint = 'duplicate_transaction_ref';
    end;
    v_lines := private.acc_allocate(p_client_request_id, coalesce(p_allocations, '[]'::jsonb), v_uid);
    perform private.acc_audit('ACCOUNTS_RECEIPT_RECORDED', 'insurer_receipts', p_client_request_id, null,
        jsonb_build_object('insurer_id', p_insurer_id, 'received_on', p_received_on, 'amount_paise', v_amount,
                           'tds_paise', v_tds, 'method', p_method, 'transaction_ref', v_ref, 'proof_path', v_proof,
                           'allocations', coalesce(p_allocations, '[]'::jsonb)));
    return p_client_request_id;
end $$;

create or replace function public.allocate_insurer_receipt(p_receipt_id uuid, p_allocations jsonb)
returns int
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := private.acc_require();
    v_lines int;
begin
    if p_allocations is null or jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then
        raise exception 'Give at least one allocation' using errcode = '22023', hint = 'bad_allocations';
    end if;
    v_lines := private.acc_allocate(p_receipt_id, p_allocations, v_uid);
    perform private.acc_audit('ACCOUNTS_RECEIPT_ALLOCATED', 'insurer_receipts', p_receipt_id, null,
        jsonb_build_object('allocations', p_allocations));
    return v_lines;
end $$;

create or replace function public.void_insurer_receipt(p_receipt_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := private.acc_require();
    v_reason text := private.acc_text(p_reason, true, 500, 'note_required');
    v_r      public.insurer_receipts;
    v_n      int;
begin
    select * into v_r from public.insurer_receipts r where r.id = p_receipt_id for update;
    if v_r.id is null then
        raise exception 'Receipt not found' using errcode = 'P0002', hint = 'not_found';
    end if;
    if v_r.voided_at is not null then
        raise exception 'The receipt is already void' using errcode = '22023', hint = 'receipt_void';
    end if;
    update public.insurer_receipts r set void_reason = v_reason, voided_by = v_uid, voided_at = now()
     where r.id = v_r.id;
    update public.insurer_receipt_allocations a set voided_by = v_uid, voided_at = now()
     where a.receipt_id = v_r.id and a.voided_at is null;
    get diagnostics v_n = row_count;
    perform private.acc_audit('ACCOUNTS_RECEIPT_VOIDED', 'insurer_receipts', v_r.id, null,
        jsonb_build_object('reason', v_reason, 'allocations_voided', v_n));
end $$;

revoke all on function
    public.set_case_bill(uuid, bigint, text, date, text),
    public.set_fe_fee(uuid, uuid, bigint, text),
    public.record_fe_payment(uuid, uuid, bigint, date, public.fe_payment_method, text, text, text, uuid),
    public.respond_fe_payment(uuid, text, text),
    public.resolve_fe_payment(uuid, text, text),
    public.void_fe_payment(uuid, text),
    public.note_fe_payment(uuid, text),
    public.record_insurer_receipt(uuid, date, bigint, bigint, public.fe_payment_method, text, text, text, uuid, jsonb),
    public.allocate_insurer_receipt(uuid, jsonb),
    public.void_insurer_receipt(uuid, text)
    from public, anon;
grant execute on function
    public.set_case_bill(uuid, bigint, text, date, text),
    public.set_fe_fee(uuid, uuid, bigint, text),
    public.record_fe_payment(uuid, uuid, bigint, date, public.fe_payment_method, text, text, text, uuid),
    public.respond_fe_payment(uuid, text, text),
    public.resolve_fe_payment(uuid, text, text),
    public.void_fe_payment(uuid, text),
    public.note_fe_payment(uuid, text),
    public.record_insurer_receipt(uuid, date, bigint, bigint, public.fe_payment_method, text, text, text, uuid, jsonb),
    public.allocate_insurer_receipt(uuid, jsonb),
    public.void_insurer_receipt(uuid, text)
    to authenticated;

-- ---------------------------------------------------------------------
-- 8. Storage: bucket payment-proofs
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
    set public             = excluded.public,
        file_size_limit    = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

-- Read: accounts users any well-formed object; an FE only the proof recorded on their own payment.
-- plpgsql so the uuid casts run only after the shape check.
create or replace function private.can_read_payment_proof(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
    if not private.acc_proof_shape_ok(p_name) then
        return false;
    end if;
    if private.is_accounts_user() then
        return true;
    end if;
    return private.current_user_role() = 'field'
       and split_part(p_name, '/', 1) = 'fe'
       and split_part(p_name, '/', 2) = (select auth.uid())::text
       and exists (select 1 from public.fe_payments fp
                    where fp.id = split_part(p_name, '/', 3)::uuid
                      and fp.fe_user_id = (select auth.uid())
                      and fp.proof_path = p_name);
end $$;

-- Insert: accounts users, well-formed path, owner exists (a field profile / an insurer), and no payment / receipt
-- with that id yet (files are uploaded before the record; a recorded proof never gains siblings).
create or replace function private.can_insert_payment_proof(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    v_owner  uuid;
    v_record uuid;
begin
    if not private.acc_proof_shape_ok(p_name) or not private.is_accounts_user() then
        return false;
    end if;
    v_owner := split_part(p_name, '/', 2)::uuid;
    v_record := split_part(p_name, '/', 3)::uuid;
    if split_part(p_name, '/', 1) = 'fe' then
        if not exists (select 1 from public.profiles p where p.id = v_owner and p.role = 'field') then
            return false;
        end if;
    elsif not exists (select 1 from public.insurers i where i.id = v_owner) then
        return false;
    end if;
    return not exists (select 1 from public.fe_payments fp where fp.id = v_record)
       and not exists (select 1 from public.insurer_receipts r where r.id = v_record);
end $$;
revoke all on function private.can_read_payment_proof(text), private.can_insert_payment_proof(text) from public, anon;
grant execute on function private.can_read_payment_proof(text), private.can_insert_payment_proof(text)
    to authenticated, service_role;

create policy payment_proofs_select on storage.objects for select to authenticated
    using (bucket_id = 'payment-proofs' and private.can_read_payment_proof(name));
create policy payment_proofs_insert on storage.objects for insert to authenticated
    with check (bucket_id = 'payment-proofs' and private.can_insert_payment_proof(name));
-- no update / delete policy: proofs are never replaced or removed through the API
