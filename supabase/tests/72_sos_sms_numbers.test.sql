-- D90 decision 11, two SOS SMS numbers (20261214200000_sos_sms_numbers.sql): sos_sms_numbers table (no direct access),
-- sos_sms_numbers() for active users, set_sos_sms_numbers() admin only + audit, sos_sms_senders() staff only,
-- alert_device_state short ids, alert_device_sms (Toyam Alert forwards an SOS SMS; two phones dedupe to one record
-- and one SOS). Test numbers only (99999…). Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

-- ---------------------------------------------------------------------
-- Fixture (prefix 72): a1 admin, c1 orchestrator, b1 office, f1 / f2 field with phones, f3 field deactivated,
-- f4 field without a phone, f5 field with an unusable phone.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000a1','authenticated','authenticated','sms72-admin@example.com',null,'{"role":"admin","full_name":"SMS72 Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000c1','authenticated','authenticated','sms72-orch@example.com',null,'{"role":"orchestrator","full_name":"SMS72 Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sms72-office@example.com',null,'{"role":"office","full_name":"SMS72 Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000f1','authenticated','authenticated','sms72-f1@example.com',null,'{"role":"field","full_name":"SMS72 Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000f2','authenticated','authenticated','sms72-f2@example.com',null,'{"role":"field","full_name":"SMS72 Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000f3','authenticated','authenticated','sms72-f3@example.com',null,'{"role":"field","full_name":"SMS72 Field 3"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000f4','authenticated','authenticated','sms72-f4@example.com',null,'{"role":"field","full_name":"SMS72 Field 4"}','{}'),
 ('00000000-0000-0000-0000-000000000000','72000000-0000-4000-8000-0000000000f5','authenticated','authenticated','sms72-f5@example.com',null,'{"role":"field","full_name":"SMS72 Field 5"}','{}');
update public.profiles set phone = case right(id::text, 2)
    when 'f1' then '+91 99999 00001' when 'f2' then '9999900002' when 'f3' then '9999900003'
    when 'f4' then null when 'f5' then 'not a phone' end
 where id::text like '72000000-%' and role = 'field';
update public.profiles set is_active = false where id = '72000000-0000-4000-8000-0000000000f3';
-- no SOS dispatch secrets (wake is a no-op)
delete from vault.secrets where name in ('sos_dispatch_url', 'sos_dispatch_secret');

create temp table t_res (k text primary key, j jsonb) on commit drop;
grant all on t_res to authenticated, service_role;

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', '{"role":"service_role"}', true) $$;
create function pg_temp.keep(p_k text, p_j jsonb) returns jsonb language sql as $$
    insert into t_res (k, j) values (p_k, p_j) on conflict (k) do update set j = excluded.j returning j $$;
create function pg_temp.r(p_k text) returns jsonb language sql stable as $$ select j from t_res where k = p_k $$;
create function pg_temp.nums() returns text language sql stable as $$
    select coalesce(string_agg(slot || ':' || e164 || ':' || coalesce(label, '-'), ',' order by slot), '') from public.sos_sms_numbers $$;
create function pg_temp.app_id(p_n int) returns text language sql immutable as $$
    select 'app:' || encode(extensions.digest('sms72-' || p_n, 'sha256'), 'hex') $$;
create function pg_temp.fix() returns jsonb language sql stable as $$
    select jsonb_build_object('lat', 18.52043, 'lon', 73.85674, 'accuracy_m', 12, 'battery_pct', 64,
                              'recorded_at', to_char((now() - interval '2 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) $$;
create function pg_temp.fwd(p_dev text, p_secret text, p_id text, p_from text, p_short text) returns jsonb language sql as $$
    select public.alert_device_sms(p_dev::uuid, p_secret, p_id, p_from, 'TOYAM SOS ' || p_short || ' 18.52043,73.85674 a12 b64',
                                   now() - interval '1 minute', true, p_short, pg_temp.fix(), 64) $$;
create function pg_temp.n_sos(p_uid text) returns int language sql stable as $$
    select count(*)::int from public.sos_alerts where profile_id = p_uid::uuid $$;
grant execute on function pg_temp.keep(text, jsonb), pg_temp.r(text), pg_temp.app_id(int), pg_temp.fix(),
    pg_temp.fwd(text, text, text, text, text) to authenticated, service_role;

-- =====================================================================
-- [1-8] Schema and grants
-- =====================================================================
select has_table('public', 'sos_sms_numbers', '[1] sos_sms_numbers exists');
select ok((select relrowsecurity from pg_class where oid = 'public.sos_sms_numbers'::regclass), '[2] RLS is on');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'sos_sms_numbers'), 0,
    '[3] no policies: read only through sos_sms_numbers()');
select ok((select bool_and(not has_table_privilege(r, 'public.sos_sms_numbers', p))
             from unnest(array['anon', 'authenticated', 'service_role']) r,
                  unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p),
    '[4] no API role reads or writes the table directly');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
             from unnest(array['public.sos_sms_numbers()', 'public.set_sos_sms_numbers(jsonb)', 'public.sos_sms_senders()']) f),
    '[5] JWT RPCs: signed-in users yes, anon no');
select ok(has_function_privilege('service_role', 'public.alert_device_sms(uuid, text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute')
          and not has_function_privilege('authenticated', 'public.alert_device_sms(uuid, text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute')
          and not has_function_privilege('anon', 'public.alert_device_sms(uuid, text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute'),
    '[6] alert_device_sms: service role only');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('sos_sms_numbers', 'set_sos_sms_numbers', 'sos_sms_senders',
                                                          'alert_device_state', 'alert_device_sms')),
    '[7] definer functions pin an empty search_path');
select is((select count(*)::int from public.sos_sms_numbers), 0, '[8] no numbers in a fresh database (never in git / seed)');

-- =====================================================================
-- [9-16] Admin sets the numbers; audit; who reads
-- =====================================================================
select pg_temp.as_user('72000000-0000-4000-8000-0000000000a1');
select pg_temp.keep('set1', (select jsonb_agg(to_jsonb(s) order by s.slot) from public.set_sos_sms_numbers(
    '[{"slot": 1, "e164": "99999 00011", "label": "  Rahul (orchestrator)  "}, {"slot": 2, "e164": "+91 99999-00012", "label": "Desk"}]'::jsonb) s));
reset role;
select is(pg_temp.nums(), '1:+919999900011:Rahul (orchestrator),2:+919999900012:Desk', '[9] admin saves two numbers, normalised to E.164, labels trimmed');
select is((select jsonb_array_length(j) from t_res where k = 'set1'), 2, '[10] ... and gets the new rows back');
select is((select count(*)::int from public.sos_sms_numbers where updated_by = '72000000-0000-4000-8000-0000000000a1' and updated_at is not null), 2,
    '[11] updated_by / updated_at recorded');
select is((select (new_data -> 'numbers' -> 0 ->> 'e164') || '/' || jsonb_array_length(old_data -> 'numbers') || '/' || coalesce(record_id::text, '-')
             from public.audit_log where action = 'SOS_SMS_NUMBERS_SET' and actor_id = '72000000-0000-4000-8000-0000000000a1'),
    '+919999900011/0/-', '[12] audit_log SOS_SMS_NUMBERS_SET with the old and new lists');

select pg_temp.as_user('72000000-0000-4000-8000-0000000000f1');
select is((select string_agg(e164, ',' order by slot) from public.sos_sms_numbers()), '+919999900011,+919999900012',
    '[13] an active field operator reads the numbers');
select throws_ok($$select * from public.sos_sms_numbers$$, '42501', null, '[14] ... but not the table directly');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.sos_sms_numbers()), 2, '[15] office staff read the numbers');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000f3');
select throws_ok($$select * from public.sos_sms_numbers()$$, '42501', null, '[16] a deactivated field operator cannot');
reset role;

-- =====================================================================
-- [17-30] Only an admin; bad input refused; nothing half-saved
-- =====================================================================
select pg_temp.as_user('72000000-0000-4000-8000-0000000000b1');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"9999900099"}]')$$, '42501', null, '[17] office cannot set the numbers');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000c1');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"9999900099"}]')$$, '42501', null, '[18] orchestrator cannot set the numbers');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000f1');
select throws_ok($$select * from public.set_sos_sms_numbers('[]')$$, '42501', null, '[19] a field operator cannot set the numbers');
reset role;
select pg_temp.as_service();
select throws_ok($$select * from public.set_sos_sms_numbers('[]')$$, '42501', null, '[20] nor the service role (no admin behind it)');
reset role;

select pg_temp.as_user('72000000-0000-4000-8000-0000000000a1');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"abc"}]')$$, '22023', null, '[21] not a phone number: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"12345"}]')$$, '22023', null, '[22] too short: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":null}]')$$, '22023', null, '[23] no number: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":9999900011}]')$$, '22023', null, '[24] a number as JSON number: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"e164":"9999900011"},{"e164":"9999900012"},{"e164":"9999900013"}]')$$,
    '22023', 'At most two SOS numbers', '[25] more than two: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":3,"e164":"9999900011"}]')$$, '22023', null, '[26] slot 3: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"9999900011"},{"slot":1,"e164":"9999900012"}]')$$,
    '22023', null, '[27] the same slot twice: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('[{"slot":1,"e164":"9999900011"},{"slot":2,"e164":"+919999900011"}]')$$,
    '22023', 'The same number is given twice', '[28] the same number twice (any notation): refused');
select throws_ok(format($$select * from public.set_sos_sms_numbers(%L)$$, jsonb_build_array(jsonb_build_object('slot', 1, 'e164', '9999900011', 'label', repeat('x', 61)))),
    '22023', null, '[29] a label over 60 characters: refused');
select throws_ok($$select * from public.set_sos_sms_numbers('{"slot":1,"e164":"9999900011"}')$$, '22023', null, '[30] not a list: refused');
reset role;
select is(pg_temp.nums(), '1:+919999900011:Rahul (orchestrator),2:+919999900012:Desk', '[31] after the refusals the saved numbers are unchanged');

-- one number, slot from the position, blank label -> null; then none
select pg_temp.as_user('72000000-0000-4000-8000-0000000000a1');
select * from public.set_sos_sms_numbers('[{"e164":"0 99999 00021","label":"   "}]');
reset role;
select is(pg_temp.nums(), '1:+919999900021:-', '[32] replace all: one number, slot from its position, blank label stored as none');
select pg_temp.as_user('72000000-0000-4000-8000-0000000000a1');
select * from public.set_sos_sms_numbers('[]');
reset role;
select is(pg_temp.nums(), '', '[33] an empty list clears the numbers');
select is((select count(*)::int from public.audit_log where action = 'SOS_SMS_NUMBERS_SET' and actor_id = '72000000-0000-4000-8000-0000000000a1'), 3,
    '[34] every save is audited (refusals are not)');
select throws_ok($$truncate public.sos_sms_numbers$$, '42501', null, '[35] the table cannot be truncated');

-- =====================================================================
-- [36-39] sos_sms_senders(): staff only
-- =====================================================================
select pg_temp.as_user('72000000-0000-4000-8000-0000000000c1');
select is((select string_agg(fe_name || '=' || e164, ',' order by fe_name) from public.sos_sms_senders() where fe_name like 'SMS72%'),
    'SMS72 Field 1=+919999900001,SMS72 Field 2=+919999900002',
    '[36] staff get active FEs with a usable phone, normalised (not deactivated, no phone, bad phone, nor staff)');
select is((select profile_id::text from public.sos_sms_senders() where e164 = '+919999900001'), '72000000-0000-4000-8000-0000000000f1',
    '[37] ... with their profile id');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.sos_sms_senders() where fe_name like 'SMS72%'), 2, '[38] office reads them too');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000f1');
select throws_ok($$select * from public.sos_sms_senders()$$, '42501', null, '[39] a field operator cannot call sos_sms_senders');
reset role;

-- =====================================================================
-- [40-52] alert_device_sms (Toyam Alert forwards the SOS SMS) and alert_device_state short ids
-- =====================================================================
select pg_temp.as_user('72000000-0000-4000-8000-0000000000c1');
select pg_temp.keep('devc', public.register_alert_device('fcm-token-72-c1-aaaaaaaaaaaa', 'test'));
select throws_ok(format($$select public.alert_device_sms(%L, %L, %L, '+919999900001', 'TOYAM SOS', now(), true, null, null, null)$$,
    pg_temp.r('devc') ->> 'device_id', pg_temp.r('devc') ->> 'secret', pg_temp.app_id(1)),
    '42501', null, '[40] a signed-in user cannot call alert_device_sms');
reset role;
select pg_temp.as_user('72000000-0000-4000-8000-0000000000b1');
select pg_temp.keep('devb', public.register_alert_device('fcm-token-72-b1-bbbbbbbbbbbb', 'test'));
reset role;

select pg_temp.as_service();
select pg_temp.keep('fw1', pg_temp.fwd(pg_temp.r('devc') ->> 'device_id', pg_temp.r('devc') ->> 'secret', pg_temp.app_id(1), '+91 99999 00001', '7a2b3c4d'));
select pg_temp.keep('fw2', pg_temp.fwd(pg_temp.r('devb') ->> 'device_id', pg_temp.r('devb') ->> 'secret', pg_temp.app_id(1), '9999900001', '7a2b3c4d'));
reset role;
select is((select (j ->> 'result') || '/' || (j ->> 'outcome') || '/' || (j ->> 'duplicate') || '/' || (j ->> 'acknowledged') from t_res where k = 'fw1'),
    'ok/raised/false/false', '[41] the first phone''s forward raises the SOS');
select is((select (j ->> 'result') || '/' || (j ->> 'outcome') || '/' || (j ->> 'duplicate') || '/' || ((j ->> 'sos_id') = (pg_temp.r('fw1') ->> 'sos_id'))::text from t_res where k = 'fw2'),
    'ok/raised/true/true', '[42] the same SMS forwarded by a second phone: the first answer, marked duplicate');
select is((select count(*)::int || '/' || min(provider) || '/' || min(outcome) from public.sos_sms_messages where provider_message_id = pg_temp.app_id(1)),
    '1/alert_app/raised', '[43] one SMS record, provider alert_app');
select is(pg_temp.n_sos('72000000-0000-4000-8000-0000000000f1'), 1, '[44] one SOS');
select is((select source || '/' || sms_short_id from public.sos_alerts where id = (pg_temp.r('fw1') ->> 'sos_id')::uuid), 'sms/7a2b3c4d',
    '[45] the SOS is an SMS SOS with the short id');
select ok((select last_seen_at is not null from public.alert_devices where id = (pg_temp.r('devb') ->> 'device_id')::uuid),
    '[46] the forwarding phone is marked seen');

-- the provider path (decision 9) receiving the same SOS joins it
select pg_temp.as_service();
select pg_temp.keep('prov', public.raise_sos_by_sms('generic', 'prov-72-1', '+919999900001', 'TOYAM SOS 7a2b3c4d nofix', null, true, '7a2b3c4d', null, null));
-- state lists both short ids
select pg_temp.keep('st', public.alert_device_state((pg_temp.r('devc') ->> 'device_id')::uuid, pg_temp.r('devc') ->> 'secret'));
reset role;
select is((select (j ->> 'outcome') || '/' || ((j ->> 'sos_id') = (pg_temp.r('fw1') ->> 'sos_id'))::text from t_res where k = 'prov'),
    'joined/true', '[47] the same SOS through the provider joins the forwarded one');
select is((select (e ->> 'sms_short_id') || '/' || (e ->> 'client_short_id') from t_res, jsonb_array_elements(j -> 'sos') e
            where k = 'st' and e ->> 'sos_id' = pg_temp.r('fw1') ->> 'sos_id'),
    '7a2b3c4d/7a2b3c4d', '[48] alert_device_state lists sms_short_id and client_short_id');

-- an unknown sender, a wrong secret, a bad message id
select pg_temp.as_service();
select pg_temp.keep('unk', pg_temp.fwd(pg_temp.r('devc') ->> 'device_id', pg_temp.r('devc') ->> 'secret', pg_temp.app_id(2), '9999900099', '11112222'));
select pg_temp.keep('bad', pg_temp.fwd(pg_temp.r('devc') ->> 'device_id', repeat('0', 64), pg_temp.app_id(3), '9999900002', '33334444'));
select throws_ok(format($$select public.alert_device_sms(%L, %L, 'generic-1', '9999900002', 'TOYAM SOS', now(), true, null, null, null)$$,
    pg_temp.r('devc') ->> 'device_id', pg_temp.r('devc') ->> 'secret'), '22023', null, '[49] a message id not app: + 64 hex is refused');
reset role;
select is((select (j ->> 'result') || '/' || (j ->> 'outcome') || '/' || coalesce(j ->> 'sos_id', '-') from t_res where k = 'unk'),
    'ok/unknown_sender/-', '[50] an SMS from a number no active FE has: recorded, nothing raised');
select is((select (j ->> 'result') || '/' || coalesce(j ->> 'outcome', '-') from t_res where k = 'bad'), 'device_unknown/-',
    '[51] a wrong device secret: device_unknown, nothing done');
select is((select count(*)::int from public.sos_sms_messages where provider_message_id = pg_temp.app_id(3))
          + pg_temp.n_sos('72000000-0000-4000-8000-0000000000f2'), 0, '[52] ... no record and no SOS for that SMS');

select * from finish();
rollback;
