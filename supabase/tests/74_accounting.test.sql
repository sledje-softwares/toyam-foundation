-- D93 accounting (20261219090000_accounting_enums.sql, 20261219100000_accounting.sql): grants; bills and fees (set,
-- audit, not below allocated / paid); FE payments (record, idempotency, proof path + upload, duplicate transaction id,
-- cancelled case, FE answers, dispute notifications, reopen / void rules); insurer receipts (split, sums, insurer
-- mismatch, over bill, on account, allocate later, void); immutability triggers; readers (accounts users all, FE own,
-- office nothing); views; storage bucket payment-proofs. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(133);

-- ---------------------------------------------------------------------
-- Fixture (prefix 74): a1 admin, c1 orchestrator, c2 orchestrator (inactive), b1 office (owns C1);
-- f1 field (tasks on C1, C2 completed), f2 field (task on C1, C4), f3 field (no task).
-- Insurers I1 (C1, C2, C4 cancelled, C5 submitted), I2 (C3).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000a1','authenticated','authenticated','ac-admin@example.com',null,'{"role":"admin","full_name":"AC Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000c1','authenticated','authenticated','ac-orch@example.com',null,'{"role":"orchestrator","full_name":"AC Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000c2','authenticated','authenticated','ac-orch2@example.com',null,'{"role":"orchestrator","full_name":"AC Orch Gone"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000b1','authenticated','authenticated','ac-office@example.com',null,'{"role":"office","full_name":"AC Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919874000001','{"role":"field","full_name":"AC Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919874000002','{"role":"field","full_name":"AC Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','74000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919874000003','{"role":"field","full_name":"AC Field 3"}','{}');
insert into public.insurers (id, name, code, tat_days) values
 ('74100000-0000-4000-8000-000000000001', 'AC Insurer 1', 'ACI1', 10),
 ('74100000-0000-4000-8000-000000000002', 'AC Insurer 2', 'ACI2', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('74300000-0000-4000-8000-000000000001', '74100000-0000-4000-8000-000000000001', 'AC-1', 'motor', '74000000-0000-4000-8000-0000000000b1'),
 ('74300000-0000-4000-8000-000000000002', '74100000-0000-4000-8000-000000000001', 'AC-2', 'motor', '74000000-0000-4000-8000-0000000000b1'),
 ('74300000-0000-4000-8000-000000000003', '74100000-0000-4000-8000-000000000002', 'AC-3', 'motor', '74000000-0000-4000-8000-0000000000b1'),
 ('74300000-0000-4000-8000-000000000004', '74100000-0000-4000-8000-000000000001', 'AC-4', 'motor', '74000000-0000-4000-8000-0000000000b1'),
 ('74300000-0000-4000-8000-000000000005', '74100000-0000-4000-8000-000000000001', 'AC-5', 'motor', '74000000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id) values
 ('74400000-0000-4000-8000-000000000001', '74300000-0000-4000-8000-000000000001', 'Spot', '74000000-0000-4000-8000-0000000000f1'),
 ('74400000-0000-4000-8000-000000000002', '74300000-0000-4000-8000-000000000002', 'Garage', '74000000-0000-4000-8000-0000000000f1'),
 ('74400000-0000-4000-8000-000000000003', '74300000-0000-4000-8000-000000000001', 'Hospital', '74000000-0000-4000-8000-0000000000f2'),
 ('74400000-0000-4000-8000-000000000004', '74300000-0000-4000-8000-000000000004', 'Spot', '74000000-0000-4000-8000-0000000000f2');
set local session_replication_role = replica;
update public.tasks set status = 'completed', completed_at = now() where id = '74400000-0000-4000-8000-000000000002';
update public.cases set status = 'cancelled' where id = '74300000-0000-4000-8000-000000000004';
update public.cases set status = 'submitted' where id = '74300000-0000-4000-8000-000000000005';
update public.profiles set is_active = false where id = '74000000-0000-4000-8000-0000000000c2';
set local session_replication_role = origin;

create function pg_temp.as_user(p text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', '74000000-0000-4000-8000-0000000000' || p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_postgres() returns void language sql as $$
    select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true) $$;
create function pg_temp.u(p text) returns uuid language sql immutable as $$ select ('74000000-0000-4000-8000-0000000000' || p)::uuid $$;
create function pg_temp.cs(n int) returns uuid language sql immutable as $$ select ('74300000-0000-4000-8000-00000000000' || n)::uuid $$;
create function pg_temp.ins(n int) returns uuid language sql immutable as $$ select ('74100000-0000-4000-8000-00000000000' || n)::uuid $$;
create function pg_temp.rid(n int) returns uuid language sql immutable as $$ select ('74900000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.fep(p_fe text, n int) returns text language sql immutable as $$
    select 'fe/' || pg_temp.u(p_fe) || '/' || pg_temp.rid(n) || '/proof.jpg' $$;
create function pg_temp.inp(p_ins int, n int) returns text language sql immutable as $$
    select 'insurer/' || pg_temp.ins(p_ins) || '/' || pg_temp.rid(n) || '/remit.pdf' $$;
-- upload an object as the current role
create function pg_temp.up(p_name text) returns void language sql as $$
    insert into storage.objects (bucket_id, name) values ('payment-proofs', p_name) $$;
-- record a payment as the current user (paid yesterday)
create function pg_temp.pay(p_fe text, n int, p_case int, p_amount bigint, p_method text, p_ref text, p_proof boolean)
returns uuid language sql as $$
    select public.record_fe_payment(pg_temp.cs(p_case), pg_temp.u(p_fe), p_amount, current_date - 1,
                                    p_method::public.fe_payment_method, p_ref,
                                    case when p_proof then pg_temp.fep(p_fe, n) end, null, pg_temp.rid(n)) $$;
create function pg_temp.rcpt(n int, p_ins int, p_amount bigint, p_tds bigint, p_ref text, p_alloc jsonb, p_proof boolean default false)
returns uuid language sql as $$
    select public.record_insurer_receipt(pg_temp.ins(p_ins), current_date - 1, p_amount, p_tds, 'neft', p_ref,
                                         case when p_proof then pg_temp.inp(p_ins, n) end, null, pg_temp.rid(n), p_alloc) $$;
create function pg_temp.al(p_case int, p_amount bigint) returns jsonb language sql immutable as $$
    select jsonb_build_object('case_id', pg_temp.cs(p_case), 'amount_paise', p_amount) $$;
-- 'ok', or the error's hint (machine code), or 'sqlstate:<code>' (also for PG 17's "Grant the required privileges" hint)
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_hint text; v_state text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate;
    if v_hint like 'Grant the required privileges%' then
        v_hint := null;
    end if;
    return coalesce(nullif(v_hint, ''), 'sqlstate:' || v_state);
end $$;
-- rows touched by a statement, or -1 when it raised
create function pg_temp.touched(p_sql text) returns int language plpgsql as $$
declare n int;
begin
    execute p_sql;
    get diagnostics n = row_count;
    return n;
exception when others then
    return -1;
end $$;
create function pg_temp.cm(p_case int) returns public.v_case_money language sql stable as $$
    select m from public.v_case_money m where m.case_id = pg_temp.cs(p_case) $$;
-- rows a role can see across every accounting table and view (and bucket objects)
create function pg_temp.visible() returns int language sql stable as $$
    select ((select count(*) from public.case_bills) + (select count(*) from public.fe_fees)
          + (select count(*) from public.fe_payments) + (select count(*) from public.fe_payment_events)
          + (select count(*) from public.insurer_receipts) + (select count(*) from public.insurer_receipt_allocations)
          + (select count(*) from public.v_case_money) + (select count(*) from public.v_insurer_money)
          + (select count(*) from public.v_fe_money) + (select count(*) from public.v_insurer_receipts)
          + (select count(*) from public.v_field_payments)
          + (select count(*) from storage.objects where bucket_id = 'payment-proofs'))::int $$;

-- =====================================================================
-- [1-8] catalog and grants
-- =====================================================================
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relrowsecurity
              and c.relname in ('case_bills', 'fe_fees', 'fe_payments', 'fe_payment_events', 'insurer_receipts',
                                'insurer_receipt_allocations')), 6, '[1] RLS on all six accounting tables');
select is((select coalesce(array_agg(distinct privilege_type::text order by privilege_type::text), '{}')
             from information_schema.role_table_grants
            where table_schema = 'public' and grantee = 'authenticated'
              and table_name in ('case_bills', 'fe_fees', 'fe_payments', 'fe_payment_events', 'insurer_receipts',
                                 'insurer_receipt_allocations', 'v_case_money', 'v_insurer_money', 'v_fe_money',
                                 'v_insurer_receipts', 'v_field_payments')),
          array['SELECT'], '[2] signed-in users only read the tables and views (writes go through the functions)');
select ok(not exists (select 1 from information_schema.role_table_grants
                       where table_schema = 'public' and grantee in ('anon', 'PUBLIC')
                         and table_name in ('case_bills', 'fe_fees', 'fe_payments', 'fe_payment_events', 'insurer_receipts',
                                            'insurer_receipt_allocations', 'v_case_money', 'v_insurer_money', 'v_fe_money',
                                            'v_insurer_receipts', 'v_field_payments')), '[3] anon holds nothing');
select ok((select bool_and(not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'))
             from unnest(array['public.set_case_bill(uuid, bigint, text, date, text)',
                               'public.set_fe_fee(uuid, uuid, bigint, text)',
                               'public.record_fe_payment(uuid, uuid, bigint, date, public.fe_payment_method, text, text, text, uuid)',
                               'public.respond_fe_payment(uuid, text, text)', 'public.resolve_fe_payment(uuid, text, text)',
                               'public.void_fe_payment(uuid, text)', 'public.note_fe_payment(uuid, text)',
                               'public.record_insurer_receipt(uuid, date, bigint, bigint, public.fe_payment_method, text, text, text, uuid, jsonb)',
                               'public.allocate_insurer_receipt(uuid, jsonb)', 'public.void_insurer_receipt(uuid, text)']) f),
          '[4] the ten functions: signed-in users yes, anon no');
select ok(not has_function_privilege('authenticated', 'private.acc_require()', 'execute')
          and not has_function_privilege('authenticated', 'private.acc_allocate(uuid, jsonb, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'private.acc_check_proof(text, text, uuid, uuid, boolean)', 'execute'),
          '[5] internal helpers are closed to signed-in users');
select ok((select bool_and(coalesce(c.reloptions @> array['security_invoker=true'], false))
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname in ('v_case_money', 'v_insurer_money', 'v_fe_money', 'v_insurer_receipts', 'v_field_payments')),
          '[6] the views run with the caller''s rights');
select results_eq($$select public, file_size_limit::bigint, allowed_mime_types from storage.buckets where id = 'payment-proofs'$$,
    $$values (false, 10485760::bigint, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])$$,
    '[7] payment-proofs: private, 10 MB, images + PDF');
-- functions never UPDATE / DELETE without WHERE (hosted safeupdate)
select is((select count(*)::int
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                  regexp_matches(pg_get_functiondef(p.oid), '(update\s+public\.\w+[^;]*;|delete\s+from\s+public\.\w+[^;]*;)', 'gi') m
            where n.nspname in ('public', 'private')
              and p.proname in ('set_case_bill', 'set_fe_fee', 'record_fe_payment', 'respond_fe_payment', 'resolve_fe_payment',
                                'void_fe_payment', 'note_fe_payment', 'record_insurer_receipt', 'allocate_insurer_receipt',
                                'void_insurer_receipt', 'acc_allocate')
              and m[1] !~* '\swhere\s'), 0, '[8] every UPDATE / DELETE in the functions has a WHERE');

-- =====================================================================
-- [9-21] bills and fees
-- =====================================================================
select pg_temp.as_user('c1');
select isnt(public.set_case_bill(pg_temp.cs(1), 100000, 'INV-1', current_date - 3, 'first'), null, '[9] orchestrator sets a bill');
select is(public.set_case_bill(pg_temp.cs(1), 120000, ' INV-1 ', current_date - 3, null),
          (select id from public.case_bills where case_id = pg_temp.cs(1)), '[10] changing it keeps the row');
select is((select amount_paise from public.case_bills where case_id = pg_temp.cs(1)), 120000::bigint, '[11] new amount stored');
select pg_temp.as_postgres();
select results_eq($$select (old_data ->> 'amount_paise')::bigint, (new_data ->> 'amount_paise')::bigint, actor_id
                      from public.audit_log where action = 'ACCOUNTS_BILL_SET'
                       and record_id = (select id from public.case_bills where case_id = pg_temp.cs(1)) order by id$$,
    $$values (null::bigint, 100000::bigint, pg_temp.u('c1')), (100000::bigint, 120000::bigint, pg_temp.u('c1'))$$,
    '[12] each bill change audited with old and new values');
select pg_temp.as_user('a1');
select isnt(public.set_case_bill(pg_temp.cs(2), 50000), null, '[13] admin sets a bill too');
select is(pg_temp.err($$select public.set_case_bill(pg_temp.cs(2), 50000, null, current_date + 3)$$), 'bad_date', '[14] invoice date not in the future');
select is(pg_temp.err($$select public.set_case_bill('74300000-0000-4000-8000-000000000099', 50000)$$), 'not_found', '[15] unknown case');
select is(pg_temp.err($$select public.set_case_bill(pg_temp.cs(2), 0)$$), 'bad_amount', '[16] amount above zero');
select pg_temp.as_user('c1');
select isnt(public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f1'), 5000, 'agreed on call'), null, '[17] fee for an FE on the case');
select is(pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f3'), 5000)$$), 'fe_not_on_case', '[18] not for an FE without a task there');
select is(pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('b1'), 5000)$$), 'not_field_user', '[19] not for an office user');
select pg_temp.as_user('b1');
select is(array[pg_temp.err($$select public.set_case_bill(pg_temp.cs(1), 1000)$$),
                pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f1'), 1000)$$),
                pg_temp.err($$select pg_temp.pay('f1', 90, 1, 100, 'cash', null, false)$$),
                pg_temp.err($$select pg_temp.rcpt(91, 1, 100, 0, 'UTRX91', '[]')$$),
                pg_temp.err($$select public.allocate_insurer_receipt(pg_temp.rid(91), '[]')$$),
                pg_temp.err($$select public.void_insurer_receipt(pg_temp.rid(91), 'whatever')$$),
                pg_temp.err($$select public.void_fe_payment(pg_temp.rid(91), 'whatever')$$),
                pg_temp.err($$select public.resolve_fe_payment(pg_temp.rid(91), 'reopen')$$),
                pg_temp.err($$select public.note_fe_payment(pg_temp.rid(91), 'whatever')$$)],
          array_fill('not_accounts_user'::text, array[9]), '[20] office employees can call none of the accounts functions');
select pg_temp.as_user('f1');
select is(array[pg_temp.err($$select public.set_case_bill(pg_temp.cs(1), 1000)$$),
                pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f1'), 99999)$$),
                pg_temp.err($$select pg_temp.pay('f1', 90, 1, 100, 'cash', null, false)$$)],
          array_fill('not_accounts_user'::text, array[3]), '[21] nor can a field operator (not even their own fee)');

-- =====================================================================
-- [22-30] proof uploads (storage insert policy)
-- =====================================================================
select pg_temp.as_user('c1');
select is(pg_temp.err($$select pg_temp.up(pg_temp.fep('f1', 1))$$), 'ok', '[22] orchestrator uploads a proof under a new id');
select is(pg_temp.err($$select pg_temp.up(pg_temp.inp(1, 20))$$), 'ok', '[23] ... and an insurer remittance');
select is(pg_temp.err($$select pg_temp.up('misc/proof.jpg')$$), 'sqlstate:42501', '[24] only the two path shapes');
select is(pg_temp.err($$select pg_temp.up('fe/' || pg_temp.u('b1') || '/' || pg_temp.rid(2) || '/p.jpg')$$), 'sqlstate:42501', '[25] fe/ path must name a field operator');
select is(pg_temp.err($$select pg_temp.up('insurer/74100000-0000-4000-8000-000000000099/' || pg_temp.rid(2) || '/p.pdf')$$), 'sqlstate:42501', '[26] insurer/ path must name an insurer');
select is(pg_temp.err($$select pg_temp.up('fe/' || pg_temp.u('f1') || '/' || pg_temp.rid(2) || '/../x.jpg')$$), 'sqlstate:42501', '[27] no odd file names');
select pg_temp.as_user('b1');
select is(pg_temp.err($$select pg_temp.up(pg_temp.fep('f1', 2))$$), 'sqlstate:42501', '[28] office cannot upload proofs');
select pg_temp.as_user('f1');
select is(pg_temp.err($$select pg_temp.up(pg_temp.fep('f1', 2))$$), 'sqlstate:42501', '[29] nor can the FE');
select pg_temp.as_user('a1');
select is(pg_temp.err($$select pg_temp.up(pg_temp.fep('f1', 5))$$) || pg_temp.err($$select pg_temp.up(pg_temp.fep('f2', 7))$$)
          || pg_temp.err($$select pg_temp.up(pg_temp.fep('f2', 8))$$), 'okokok', '[30] admin uploads too');

-- =====================================================================
-- [31-47] recording FE payments
-- =====================================================================
select pg_temp.as_user('c1');
select is(pg_temp.pay('f1', 1, 1, 2000, 'upi', ' UTR001 ', true), pg_temp.rid(1), '[31] payment recorded; id = client_request_id');
select is(pg_temp.pay('f1', 1, 1, 2000, 'upi', 'UTR001', true), pg_temp.rid(1), '[32] same request again returns the same id');
select is((select count(*)::int from public.fe_payments where client_request_id = pg_temp.rid(1)), 1, '[33] ... and adds nothing');
select is(pg_temp.err($$select pg_temp.pay('f1', 1, 1, 2500, 'upi', 'UTR001', true)$$), 'client_request_id_reused', '[34] same id, other payment: refused');
select results_eq($$select status::text, transaction_ref, proof_path, created_by, created_at = now() from public.fe_payments where id = pg_temp.rid(1)$$,
    $$values ('awaiting_fe'::text, 'UTR001'::text, pg_temp.fep('f1', 1), pg_temp.u('c1'), true)$$,
    '[35] awaiting the FE, ref trimmed, proof path, creator, database time');
select is(pg_temp.err($$select pg_temp.pay('f1', 2, 1, 2000, 'upi', 'UTR002', false)$$), 'proof_required', '[36] proof required unless cash');
select is(pg_temp.err($$select public.record_fe_payment(pg_temp.cs(1), pg_temp.u('f1'), 2000, current_date - 1, 'upi', 'UTR002', pg_temp.fep('f1', 1), null, pg_temp.rid(2))$$),
          'bad_proof_path', '[37] proof path must carry this payment''s id');
select is(pg_temp.err($$select public.record_fe_payment(pg_temp.cs(1), pg_temp.u('f1'), 2000, current_date - 1, 'upi', 'UTR002', pg_temp.fep('f2', 2), null, pg_temp.rid(2))$$),
          'bad_proof_path', '[38] ... and this FE');
select is(pg_temp.err($$select pg_temp.pay('f1', 3, 1, 2000, 'upi', 'UTR003', true)$$), 'proof_missing', '[39] the proof must be uploaded first');
select is(pg_temp.err($$select pg_temp.pay('f1', 3, 1, 2000, 'upi', null, true)$$), 'ref_required', '[40] transaction id required unless cash');
select is(pg_temp.err($$select pg_temp.pay('f1', 3, 1, 2000, 'upi', 'x', true)$$), 'bad_ref', '[41] transaction id 3-64 characters');
select is(pg_temp.pay('f1', 4, 1, 1000, 'cash', null, false), pg_temp.rid(4), '[42] cash: no transaction id or proof needed');
select is(pg_temp.err($$select pg_temp.pay('f1', 5, 1, 2000, 'neft', 'utr001', true)$$), 'duplicate_transaction_ref', '[43] same transaction id to the same FE (any case) refused');
select is(pg_temp.err($$select pg_temp.pay('f2', 6, 4, 2000, 'cash', null, false)$$), 'case_cancelled', '[44] not on a cancelled case');
select is(pg_temp.err($$select pg_temp.pay('f3', 6, 1, 2000, 'cash', null, false)$$), 'fe_not_on_case', '[45] not to an FE without a task on the case');
select is(pg_temp.err($$select public.record_fe_payment(pg_temp.cs(1), pg_temp.u('f1'), 2000, current_date + 3, 'cash', null, null, null, pg_temp.rid(6))$$),
          'bad_date', '[46] payment date not in the future');
select is(pg_temp.pay('f2', 6, 1, 1500, 'cash', null, false), pg_temp.rid(6), '[47] f2 paid in cash on C1');
select pg_temp.as_postgres();
select results_eq($$select kind::text, by from public.fe_payment_events where payment_id = pg_temp.rid(1) order by id$$,
    $$values ('recorded'::text, pg_temp.u('c1'))$$, '[48] recorded event logged');
select is((select count(*)::int from public.audit_log where action = 'ACCOUNTS_FE_PAYMENT_RECORDED' and record_id in (pg_temp.rid(1), pg_temp.rid(4), pg_temp.rid(6))),
          3, '[49] each payment audited once');

-- =====================================================================
-- [50-53] fee vs paid
-- =====================================================================
select pg_temp.as_user('c1');
select is(pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f1'), 2999)$$), 'fee_below_paid', '[50] fee not below what is paid (2000 + 1000)');
select is(pg_temp.err($$select public.set_fe_fee(pg_temp.cs(1), pg_temp.u('f1'), 3000, 'raised')$$), 'ok', '[51] equal is fine');
select is((select count(*)::int from public.audit_log where action = 'ACCOUNTS_FEE_SET'
             and record_id = (select id from public.fe_fees where case_id = pg_temp.cs(1) and fe_user_id = pg_temp.u('f1'))), 0,
          '[52] orchestrators do not read the audit log');
select pg_temp.as_postgres();
select is((select count(*)::int from public.audit_log where action = 'ACCOUNTS_FEE_SET'
             and record_id = (select id from public.fe_fees where case_id = pg_temp.cs(1) and fe_user_id = pg_temp.u('f1'))), 2,
          '[53] each fee change audited');

-- =====================================================================
-- [54-62] direct writes and immutability
-- =====================================================================
select pg_temp.as_user('c1');
select is(pg_temp.err($$insert into public.fe_payments (id, case_id, fe_user_id, amount_paise, paid_on, method, created_by, client_request_id)
                        values (pg_temp.rid(50), pg_temp.cs(1), pg_temp.u('f1'), 1, current_date, 'cash', auth.uid(), pg_temp.rid(50))$$),
          'sqlstate:42501', '[54] no direct insert into fe_payments');
select is(pg_temp.err($$update public.case_bills set amount_paise = 1 where true$$), 'sqlstate:42501', '[55] no direct update of bills');
select is(pg_temp.err($$update public.fe_payments set status = 'confirmed' where true$$), 'sqlstate:42501', '[56] no direct status change');
select pg_temp.as_postgres();
select is(pg_temp.err($$update public.fe_payments set amount_paise = 1 where id = pg_temp.rid(1)$$), 'sqlstate:42501', '[57] amount immutable (trigger, even for the owner role)');
select is(pg_temp.err($$update public.fe_payments set transaction_ref = 'UTR999' where id = pg_temp.rid(1)$$), 'sqlstate:42501', '[58] transaction id immutable');
select is(pg_temp.err($$delete from public.fe_payments where id = pg_temp.rid(1)$$), 'sqlstate:42501', '[59] payments never deleted');
select is(pg_temp.err($$update public.fe_payment_events set note = 'changed' where payment_id = pg_temp.rid(1)$$) || ' '
          || pg_temp.err($$delete from public.fe_payment_events where payment_id = pg_temp.rid(1)$$), 'sqlstate:42501 sqlstate:42501', '[60] events append-only');
select is(pg_temp.err($$truncate public.fe_payments cascade$$), 'sqlstate:42501', '[61] no truncate');
select is(pg_temp.err($$delete from public.case_bills where case_id = pg_temp.cs(1)$$) || ' '
          || pg_temp.err($$update public.case_bills set case_id = pg_temp.cs(2) where case_id = pg_temp.cs(1)$$), 'sqlstate:42501 sqlstate:42501',
          '[62] a bill is never deleted or moved to another case');

-- =====================================================================
-- [63-75] readers: FE own only, office nothing
-- =====================================================================
select pg_temp.as_user('f1');
select results_eq($$select id from public.fe_payments order by id$$, $$values (pg_temp.rid(1)), (pg_temp.rid(4))$$, '[63] f1 reads only own payments');
select results_eq($$select fe_user_id, amount_paise from public.fe_fees$$, $$values (pg_temp.u('f1'), 3000::bigint)$$, '[64] ... and only own fee');
select results_eq($$select payment_id, case_ref, amount_paise, status::text, has_proof, fee_paise, case_paid_paise from public.v_field_payments order by payment_id$$,
    $$values (pg_temp.rid(1), (select case_ref from public.cases where id = pg_temp.cs(1)), 2000::bigint, 'awaiting_fe'::text, true, 3000::bigint, 3000::bigint),
             (pg_temp.rid(4), (select case_ref from public.cases where id = pg_temp.cs(1)), 1000::bigint, 'awaiting_fe'::text, false, 3000::bigint, 3000::bigint)$$,
    '[65] v_field_payments: own payments with the agreed fee and total paid');
select is((select count(*)::int from public.case_bills) + (select count(*)::int from public.insurer_receipts)
          + (select count(*)::int from public.insurer_receipt_allocations) + (select count(*)::int from public.fe_payment_events)
          + (select count(*)::int from public.v_case_money) + (select count(*)::int from public.v_insurer_money)
          + (select count(*)::int from public.v_fe_money) + (select count(*)::int from public.v_insurer_receipts), 0,
          '[66] the FE sees no bills, receipts, events or accounts views');
select results_eq($$select name from storage.objects where bucket_id = 'payment-proofs'$$, $$values (pg_temp.fep('f1', 1))$$,
    '[67] the FE reads only the proof recorded on their own payment');
select pg_temp.as_user('f2');
select results_eq($$select payment_id from public.v_field_payments$$, $$values (pg_temp.rid(6))$$, '[68] f2: own payment only');
select is((select count(*)::int from public.fe_payments where fe_user_id = pg_temp.u('f1'))
          + (select count(*)::int from public.fe_fees where fe_user_id = pg_temp.u('f1')), 0, '[69] f2 sees nothing of f1');
select is((select count(*)::int from storage.objects where bucket_id = 'payment-proofs'), 0, '[70] ... nor f1''s proof');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(1), 'received')$$), 'not_found', '[71] f2 cannot answer f1''s payment');
select pg_temp.as_user('b1');
select is(pg_temp.visible(), 0, '[72] office employee: no row in any accounting table or view, no proof file (even on own case)');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(1), 'received')$$), 'not_field', '[73] office cannot answer for an FE');
select pg_temp.as_user('c1');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(1), 'received')$$), 'not_field', '[74] nor can the orchestrator');
select ok((select count(*) from storage.objects where bucket_id = 'payment-proofs') >= 5
          and (select count(*) from public.fe_payments) >= 3, '[75] orchestrator reads every proof and payment');

-- =====================================================================
-- [76-90] FE answers; disputes; reopen; void
-- =====================================================================
select pg_temp.as_user('f1');
select is(public.respond_fe_payment(pg_temp.rid(1), 'received'), 'confirmed'::public.fe_payment_status, '[76] Received -> confirmed');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(1), 'not_received', 'changed my mind')$$), 'bad_status', '[77] cannot answer twice');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(4), 'not_received')$$), 'note_required', '[78] Not received needs a note');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(4), 'not_received', 'no')$$), 'note_required', '[79] ... of 3+ characters');
select is(pg_temp.err($$select public.respond_fe_payment(pg_temp.rid(4), 'maybe', 'hmm hmm')$$), 'bad_response', '[80] only the three answers');
select is(public.respond_fe_payment(pg_temp.rid(4), 'wrong_amount', 'Got only 500'), 'disputed'::public.fe_payment_status, '[81] Wrong amount -> disputed');
select pg_temp.as_postgres();
select is((select count(*)::int from public.notifications where kind = 'fe_payment_disputed' and dedupe_key like '%' || pg_temp.rid(4)),
          (select count(*)::int from public.profiles where is_active and role in ('admin', 'orchestrator')),
          '[82] a dispute notifies every active orchestrator and admin');
select ok(not exists (select 1 from public.notifications where kind = 'fe_payment_disputed' and user_id in (pg_temp.u('c2'), pg_temp.u('b1'), pg_temp.u('f1')))
          and exists (select 1 from public.notifications where kind = 'fe_payment_disputed' and user_id = pg_temp.u('c1')
                        and case_id = pg_temp.cs(1) and dedupe_key = 'fe_payment_disputed:' || pg_temp.u('f1') || ':' || pg_temp.rid(4)),
          '[83] ... not the inactive orchestrator, office or the FE; key names the FE and the payment');
select results_eq($$select payment_id, kind::text, note, by from public.fe_payment_events where payment_id in (pg_temp.rid(1), pg_temp.rid(4)) order by id$$,
    $$values (pg_temp.rid(1), 'recorded'::text, null::text, pg_temp.u('c1')), (pg_temp.rid(4), 'recorded', null, pg_temp.u('c1')),
             (pg_temp.rid(1), 'received', null, pg_temp.u('f1')), (pg_temp.rid(4), 'wrong_amount', 'Got only 500', pg_temp.u('f1'))$$,
    '[84] answers logged with who and the note');
select is(pg_temp.err($$update public.fe_payments set status = 'void', void_reason = 'x x x', voided_by = pg_temp.u('c1'), voided_at = now() where id = pg_temp.rid(1)$$),
          'bad_status', '[85] a confirmed payment cannot move (trigger)');
select pg_temp.as_user('c1');
select is(pg_temp.err($$select public.void_fe_payment(pg_temp.rid(1), 'entered twice')$$), 'payment_confirmed', '[86] a confirmed payment cannot be voided');
select is(pg_temp.err($$select public.resolve_fe_payment(pg_temp.rid(1), 'reopen')$$), 'bad_status', '[87] only a disputed payment is resolved');
select is(pg_temp.err($$select public.resolve_fe_payment(pg_temp.rid(4), 'cancel')$$), 'bad_action', '[88] reopen or void only');
select is(public.resolve_fe_payment(pg_temp.rid(4), 'reopen', 'bank says credited, check again'), 'awaiting_fe'::public.fe_payment_status, '[89] reopen -> awaiting the FE');
select pg_temp.as_user('f1');
select is(public.respond_fe_payment(pg_temp.rid(4), 'not_received', 'Still nothing'), 'disputed'::public.fe_payment_status, '[90] the FE can answer again after a reopen');
select pg_temp.as_user('c1');
select is(pg_temp.err($$select public.resolve_fe_payment(pg_temp.rid(4), 'void')$$), 'note_required', '[91] void needs a reason');
select is(public.resolve_fe_payment(pg_temp.rid(4), 'void', 'cash never handed over'), 'void'::public.fe_payment_status, '[92] void a disputed payment');
select results_eq($$select status::text, void_reason, voided_by, voided_at is not null from public.fe_payments where id = pg_temp.rid(4)$$,
    $$values ('void'::text, 'cash never handed over'::text, pg_temp.u('c1'), true)$$, '[93] void columns set');
select is(pg_temp.err($$select public.void_fe_payment(pg_temp.rid(4), 'again again')$$), 'bad_status', '[94] cannot void twice');
select is(pg_temp.err($$select public.void_fe_payment(pg_temp.rid(6), '')$$), 'note_required', '[95] void_fe_payment needs a reason');
select is(pg_temp.err($$select public.note_fe_payment(pg_temp.rid(1), 'Checked the bank statement')$$), 'ok', '[96] an office note on any payment');
select results_eq($$select kind::text from public.fe_payment_events where payment_id = pg_temp.rid(4) order by id$$,
    $$values ('recorded'::text), ('wrong_amount'), ('reopened'), ('not_received'), ('voided')$$, '[97] full log of the disputed payment');
-- void an awaiting payment, then the same transaction id may be used again
select is(pg_temp.pay('f2', 7, 1, 700, 'imps', 'IMPS777', true), pg_temp.rid(7), '[98] f2 paid by IMPS');
select is(pg_temp.err($$select pg_temp.pay('f2', 8, 1, 700, 'imps', 'imps777', true)$$), 'duplicate_transaction_ref', '[99] same id again refused while live');
select is(pg_temp.err($$select public.void_fe_payment(pg_temp.rid(7), 'wrong case')$$), 'ok', '[100] void an awaiting payment');
select is(pg_temp.pay('f2', 8, 1, 700, 'imps', 'IMPS777', true), pg_temp.rid(8), '[101] after the void the transaction id can be entered again');
select pg_temp.as_postgres();
select is(pg_temp.err($$update public.fe_payments set void_reason = 'other reason' where id = pg_temp.rid(4)$$), 'sqlstate:42501', '[102] void reason set once');
select is(pg_temp.err($$update public.fe_payments set status = 'awaiting_fe' where id = pg_temp.rid(4)$$), 'bad_status', '[103] void is final');
select pg_temp.as_user('c1');
select is(pg_temp.err($$select pg_temp.up('fe/' || pg_temp.u('f1') || '/' || pg_temp.rid(1) || '/second.jpg')$$), 'sqlstate:42501',
          '[104] no new file under a recorded payment');
select is(pg_temp.touched($$update storage.objects set name = name where bucket_id = 'payment-proofs'$$) <= 0
          and pg_temp.touched($$delete from storage.objects where bucket_id = 'payment-proofs'$$) <= 0, true,
          '[105] proofs are never updated or deleted through the API');

-- =====================================================================
-- [106-125] insurer receipts
-- =====================================================================
select is(pg_temp.rcpt(20, 1, 90000, 10000, 'UTRINS1', jsonb_build_array(pg_temp.al(1, 60000), pg_temp.al(2, 40000)), true), pg_temp.rid(20),
          '[106] receipt recorded and split across two cases');
select results_eq($$select gross_paise, allocated_paise, unallocated_paise, case_count, voided from public.v_insurer_receipts where id = pg_temp.rid(20)$$,
    $$values (100000::bigint, 100000::bigint, 0::bigint, 2, false)$$, '[107] credited + TDS fully allocated');
select is(pg_temp.rcpt(20, 1, 90000, 10000, 'UTRINS1', jsonb_build_array(pg_temp.al(1, 60000), pg_temp.al(2, 40000)), true), pg_temp.rid(20),
          '[108] the same request again returns the same receipt');
select is((select count(*)::int from public.insurer_receipt_allocations where receipt_id = pg_temp.rid(20)), 2, '[109] ... without new lines');
select is(pg_temp.err($$select pg_temp.rcpt(21, 1, 5000, 0, 'utrins1', '[]')$$), 'duplicate_transaction_ref', '[110] same UTR from the same insurer refused');
select is(pg_temp.err($$select pg_temp.rcpt(21, 2, 5000, 0, 'UTRINS1', '[]')$$), 'ok', '[111] same UTR from another insurer is fine');
select is(pg_temp.err($$select pg_temp.rcpt(22, 1, 10000, 0, 'UTRINS22', jsonb_build_array(pg_temp.al(5, 20000)))$$), 'over_allocated', '[112] split above credited + TDS refused');
select ok(not exists (select 1 from public.insurer_receipts where id = pg_temp.rid(22)), '[113] ... and nothing of it kept');
select is(pg_temp.err($$select pg_temp.rcpt(22, 1, 10000, 0, 'UTRINS22', jsonb_build_array(pg_temp.al(3, 5000)))$$), 'insurer_mismatch', '[114] a case of another insurer refused');
select is(pg_temp.err($$select pg_temp.rcpt(22, 1, 100000, 0, 'UTRINS22', jsonb_build_array(pg_temp.al(2, 20000)))$$), 'over_bill', '[115] above the case''s bill refused (50000, 40000 received)');
select is(pg_temp.err($$select pg_temp.rcpt(22, 1, 100000, 0, 'UTRINS22', jsonb_build_array(pg_temp.al(5, 100), pg_temp.al(5, 100)))$$), 'bad_allocations', '[116] a case twice refused');
select is(pg_temp.err($$select pg_temp.rcpt(22, 1, 100000, 0, 'UTRINS22', '[{"case_id": "x", "amount_paise": 1.5}]')$$), 'bad_allocations', '[117] malformed lines refused');
select is(pg_temp.err($$select public.record_insurer_receipt(pg_temp.ins(1), current_date + 2, 100, 0, 'neft', 'UTRINS22', null, null, pg_temp.rid(22), '[]')$$), 'bad_date', '[118] not received in the future');
select is(pg_temp.rcpt(23, 1, 50000, 0, 'UTRINS23', '[]'), pg_temp.rid(23), '[119] a receipt with nothing split yet');
select is((select unallocated_paise from public.v_insurer_receipts where id = pg_temp.rid(23)), 50000::bigint, '[120] ... is all on account');
select is(public.allocate_insurer_receipt(pg_temp.rid(23), jsonb_build_array(pg_temp.al(2, 10000), pg_temp.al(5, 5000))), 2, '[121] allocated later (C5 has no bill)');
select is(pg_temp.err($$select public.allocate_insurer_receipt(pg_temp.rid(23), jsonb_build_array(pg_temp.al(2, 1)))$$), 'already_allocated', '[122] one line per case per receipt');
select is(pg_temp.err($$select public.allocate_insurer_receipt(pg_temp.rid(23), '[]')$$), 'bad_allocations', '[123] at least one line');
select is(pg_temp.err($$select public.set_case_bill(pg_temp.cs(1), 59999)$$), 'bill_below_allocated', '[124] a bill not below what receipts settled');
select is(pg_temp.err($$select public.void_insurer_receipt(pg_temp.rid(20), ' ')$$), 'note_required', '[125] void needs a reason');
select is(pg_temp.err($$select public.void_insurer_receipt(pg_temp.rid(20), 'wrong insurer statement')$$), 'ok', '[126] receipt voided');
select is((select count(*)::int from public.insurer_receipt_allocations where receipt_id = pg_temp.rid(20) and voided_at is not null and voided_by = pg_temp.u('c1')), 2,
          '[127] its allocations voided with it');
select is(pg_temp.err($$select public.void_insurer_receipt(pg_temp.rid(20), 'again again')$$) || ' '
          || pg_temp.err($$select public.allocate_insurer_receipt(pg_temp.rid(20), jsonb_build_array(pg_temp.al(5, 1)))$$),
          'receipt_void receipt_void', '[128] a void receipt cannot be voided again or allocated');
select is(pg_temp.err($$select pg_temp.rcpt(24, 1, 90000, 10000, 'UTRINS1', '[]')$$), 'ok', '[129] after the void the UTR may be entered again');
select pg_temp.as_postgres();
select is(pg_temp.err($$update public.insurer_receipts set amount_paise = 1 where id = pg_temp.rid(23)$$) || ' '
          || pg_temp.err($$update public.insurer_receipt_allocations set amount_paise = 1 where receipt_id = pg_temp.rid(23)$$) || ' '
          || pg_temp.err($$delete from public.insurer_receipt_allocations where receipt_id = pg_temp.rid(23)$$) || ' '
          || pg_temp.err($$insert into public.insurer_receipt_allocations (receipt_id, case_id, amount_paise, created_by) values (pg_temp.rid(23), pg_temp.cs(3), 1, pg_temp.u('c1'))$$),
          'sqlstate:42501 sqlstate:42501 sqlstate:42501 insurer_mismatch', '[130] receipts and allocations immutable; insurer checked on every insert');

-- =====================================================================
-- [131-133] views
-- =====================================================================
select pg_temp.as_user('c1');
select public.set_case_bill(pg_temp.cs(1), 30000, 'INV-1', current_date - 95, null);
select results_eq($$select bill_paise, received_paise, insurer_outstanding_paise, ageing_bucket, fe_fee_paise, fe_paid_paise, fe_confirmed_paise,
                           fe_awaiting_paise, fe_disputed_paise, fe_outstanding_paise, no_bill, fe_without_fee, disputed, awaiting_fe
                      from public.v_case_money where case_id in (pg_temp.cs(1), pg_temp.cs(2), pg_temp.cs(5)) order by case_ref$$,
    $$values (30000::bigint, 0::bigint, 30000::bigint, '90_plus'::text, 3000::bigint, 4200::bigint, 2000::bigint, 2200::bigint, 0::bigint, 1000::bigint, false, true, false, true),
             (50000::bigint, 10000::bigint, 40000::bigint, null::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, false, true, false, false),
             (null::bigint, 5000::bigint, null::bigint, null::text, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, true, false, false, false)$$,
    '[131] v_case_money: bill, received, outstanding, ageing, FE money and flags per case');
select results_eq($$select billed_paise, received_paise, credited_paise, tds_paise, outstanding_paise, outstanding_90_plus_paise,
                           no_bill_cases, unallocated_paise, unallocated_receipts
                      from public.v_insurer_money where insurer_id = pg_temp.ins(1)$$,
    $$values (80000::bigint, 15000::bigint, 140000::bigint, 10000::bigint, 70000::bigint, 30000::bigint, 1, 135000::bigint, 2)$$,
    '[132] v_insurer_money: billed, received, credited, TDS, outstanding, 90+, unallocated');
select results_eq($$select fe_user_id, fee_paise, paid_paise, confirmed_paise, awaiting_paise, disputed_paise, outstanding_paise, awaiting_count, disputed_count
                      from public.v_fe_money where fe_user_id in (pg_temp.u('f1'), pg_temp.u('f2'), pg_temp.u('f3')) order by full_name$$,
    $$values (pg_temp.u('f1'), 3000::bigint, 2000::bigint, 2000::bigint, 0::bigint, 0::bigint, 1000::bigint, 0, 0),
             (pg_temp.u('f2'), 0::bigint, 2200::bigint, 0::bigint, 2200::bigint, 0::bigint, 0::bigint, 2, 0),
             (pg_temp.u('f3'), 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0, 0)$$,
    '[133] v_fe_money per field operator');

select * from finish();
rollback;
