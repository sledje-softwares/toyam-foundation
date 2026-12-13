-- D90 emergency SOS (20261213100000_sos.sql): sos_alerts / sos_locations / alert_devices, RLS (every active staff
-- user reads every SOS and its locations; a field operator only their own; alert_devices owner only; no direct
-- writes), set-once acknowledgement by orchestrator / admin only, no delete, one open SOS per FE (a second raise
-- joins it), idempotent raise / locations, device-credential variants for the service role, alert phones
-- (secret shown once, hash stored, one active row per token, credential check with lock), staff reads
-- active_sos / sos_history, dispatch plan / done, pg_net wake + pg_cron job, realtime publication.
-- Self-contained; rolled back (vault secrets and net.http_request_queue rows included).
begin;
create extension if not exists pgtap with schema extensions;
select plan(160);

-- ---------------------------------------------------------------------
-- Fixture (prefix 70): a1 admin, c1 orchestrator, b1 / b2 office (b2 deactivated later), f1 / f2 / f3 field,
-- f4 field (deactivated). Field devices: f1, f2 active; f2 finished (e2); f4 (inactive user); b1 (office).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000a1','authenticated','authenticated','sos-admin@example.com',null,'{"role":"admin","full_name":"SOS Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000c1','authenticated','authenticated','sos-orch@example.com',null,'{"role":"orchestrator","full_name":"SOS Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sos-off1@example.com',null,'{"role":"office","full_name":"SOS Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000b2','authenticated','authenticated','sos-off2@example.com',null,'{"role":"office","full_name":"SOS Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870000001','{"role":"field","full_name":"SOS Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870000002','{"role":"field","full_name":"SOS Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919870000003','{"role":"field","full_name":"SOS Field 3"}','{}'),
 ('00000000-0000-0000-0000-000000000000','70000000-0000-4000-8000-0000000000f4','authenticated','authenticated',null,'919870000004','{"role":"field","full_name":"SOS Field 4"}','{}');
update public.profiles set is_active = false where id = '70000000-0000-4000-8000-0000000000f4';
insert into public.field_devices (device_id, profile_id, secret_sha256, finished_at) values
 ('70500000-0000-4000-8000-0000000000f1', '70000000-0000-4000-8000-0000000000f1', encode(extensions.digest(repeat('a1', 32), 'sha256'), 'hex'), null),
 ('70500000-0000-4000-8000-0000000000f2', '70000000-0000-4000-8000-0000000000f2', encode(extensions.digest(repeat('a2', 32), 'sha256'), 'hex'), null),
 ('70500000-0000-4000-8000-0000000000e2', '70000000-0000-4000-8000-0000000000f2', encode(extensions.digest(repeat('e2', 32), 'sha256'), 'hex'), now()),
 ('70500000-0000-4000-8000-0000000000f4', '70000000-0000-4000-8000-0000000000f4', encode(extensions.digest(repeat('a4', 32), 'sha256'), 'hex'), null),
 ('70500000-0000-4000-8000-0000000000b1', '70000000-0000-4000-8000-0000000000b1', encode(extensions.digest(repeat('b1', 32), 'sha256'), 'hex'), null);

-- no SOS secrets yet (wake is a no-op)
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
create function pg_temp.sid(p_k text) returns uuid language sql stable as $$ select (j ->> 'sos_id')::uuid from t_res where k = p_k $$;
-- one location: point n, recorded p_mins minutes ago
create function pg_temp.loc(p_n int, p_src text default 'update', p_mins int default 1) returns jsonb language sql stable as $$
    select jsonb_build_object('client_point_id', '70600000-0000-4000-8000-' || lpad(p_n::text, 12, '0'),
                              'source', p_src,
                              'recorded_at', to_char((now() - make_interval(mins => p_mins)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                              'lat', 18.5 + p_n / 1000.0, 'lon', 73.8, 'accuracy_m', 12.5, 'mocked', false, 'battery_pct', 64) $$;
create function pg_temp.visible_sos() returns text[] language sql stable as $$
    select coalesce(array_agg(right(profile_id::text, 2) order by profile_id), '{}') from public.sos_alerts
     where profile_id::text like '70000000-%' $$;
create function pg_temp.visible_locs() returns int language sql stable as $$
    select count(*)::int from public.sos_locations where client_point_id::text like '70600000-%' $$;
create function pg_temp.reqs() returns int language sql as $$
    select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/sos-dispatch' $$;
grant execute on function pg_temp.keep(text, jsonb), pg_temp.r(text), pg_temp.sid(text), pg_temp.loc(int, text, int),
    pg_temp.visible_sos(), pg_temp.visible_locs() to authenticated, service_role;

-- =====================================================================
-- [1-20] Schema, grants, catalog
-- =====================================================================
select has_table('public', 'sos_alerts', '[1] sos_alerts exists');
select has_table('public', 'sos_locations', '[2] sos_locations exists');
select has_table('public', 'alert_devices', '[3] alert_devices exists');
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.sos_alerts'::regclass, 'public.sos_locations'::regclass, 'public.alert_devices'::regclass)),
    '[4] RLS is enabled on all three');
select policies_are('public', 'sos_alerts', array['p_sos_alerts_r'], '[5] sos_alerts: one read policy');
select policies_are('public', 'sos_locations', array['p_sos_locations_r'], '[6] sos_locations: one read policy');
select policies_are('public', 'alert_devices', array['p_alert_devices_own_r'], '[7] alert_devices: one read policy');
select ok((select bool_and(not has_table_privilege(r, t, p))
             from unnest(array['authenticated', 'service_role', 'anon']) r,
                  unnest(array['public.sos_alerts', 'public.sos_locations', 'public.alert_devices']) t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) p),
    '[8] nobody (anon, authenticated, service_role) writes the three tables directly');
select ok((select bool_and(not has_table_privilege('anon', t, 'select'))
             from unnest(array['public.sos_alerts', 'public.sos_locations', 'public.alert_devices']) t),
    '[9] anon cannot read them');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
             from unnest(array['public.raise_sos(uuid, timestamptz, integer, text, jsonb)', 'public.add_sos_locations(uuid, jsonb)',
                               'public.acknowledge_sos(uuid, text)', 'public.register_alert_device(text, text)',
                               'public.unregister_alert_device(uuid)', 'public.active_sos()', 'public.sos_history(integer, timestamptz)']) f),
    '[10] JWT RPCs: signed-in users yes, anon no');
select ok((select bool_and(has_function_privilege('service_role', f, 'execute')
                           and not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array['public.raise_sos_for_device(uuid, uuid, uuid, timestamptz, integer, text, jsonb)',
                               'public.add_sos_locations_for_device(uuid, uuid, uuid, jsonb)',
                               'public.alert_device_state(uuid, text)', 'public.alert_device_token(uuid, text, text)',
                               'public.sos_dispatch_plan()', 'public.sos_dispatch_done(uuid[], uuid[], uuid[])']) f),
    '[11] device / dispatch RPCs: service role only');
select ok((select bool_and(not has_function_privilege(r, 'private.wake_sos_dispatch()', 'execute'))
             from unnest(array['anon', 'authenticated', 'service_role']) r),
    '[12] wake_sos_dispatch: nobody but its owner');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname = 'public' and p.proname in ('raise_sos', 'add_sos_locations', 'raise_sos_for_device',
                       'add_sos_locations_for_device', 'acknowledge_sos', 'register_alert_device', 'unregister_alert_device',
                       'alert_device_state', 'alert_device_token', 'active_sos', 'sos_history', 'sos_dispatch_plan',
                       'sos_dispatch_done'))
               or (n.nspname = 'private' and p.proname in ('can_acknowledge_sos', 'own_sos_ids', 'sos_raise', 'sos_add',
                       'sos_insert_locations', 'alert_device_check', 'wake_sos_dispatch', 'sos_rows'))),
    '[13] definer functions pin an empty search_path');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname = 'can_acknowledge_sos'
              and pg_get_functiondef(p.oid) ~ $re$'orchestrator', 'admin'$re$), 1,
    '[14] the acknowledging roles are listed in private.can_acknowledge_sos()');
select ok((select indisunique and pg_get_expr(indpred, indrelid) ~ 'acknowledged_at IS NULL'
             from pg_index where indexrelid = 'public.ux_sos_alerts_open_per_fe'::regclass),
    '[15] one open SOS per FE: partial unique index');
select ok((select indisunique and pg_get_expr(indpred, indrelid) ~ 'finished_at IS NULL'
             from pg_index where indexrelid = 'public.ux_alert_devices_active_token'::regclass),
    '[16] one active alert device per FCM token');
select is((select schedule from cron.job where jobname = 'sos-redispatch'), '* * * * *', '[17] sos-redispatch every minute');
select is((select command from cron.job where jobname = 'sos-redispatch'), 'select private.wake_sos_dispatch()',
    '[18] ... calling private.wake_sos_dispatch()');
select is((select array_agg(tablename::text order by tablename) from pg_publication_tables
            where pubname = 'supabase_realtime' and schemaname = 'public' and tablename in ('sos_alerts', 'sos_locations')),
    array['sos_alerts', 'sos_locations'], '[19] both SOS tables are in the realtime publication');
select is((select array_agg(tgname::text order by tgname) from pg_trigger
            where tgrelid = 'public.sos_alerts'::regclass and tgname like 'trg_sos_alerts_wake%'),
    array['trg_sos_alerts_wake_ack', 'trg_sos_alerts_wake_insert'], '[20] wake triggers on insert and on acknowledgement');

-- =====================================================================
-- [21-36] raise_sos with the field user's JWT
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select pg_temp.keep('f1a', public.raise_sos('70700000-0000-4000-8000-000000000001', now() - interval '1 minute', 64, 'app',
    jsonb_build_array(pg_temp.loc(1, 'sos_fix', 1), pg_temp.loc(2, 'trail', 20))));
select is((select (j ->> 'created')::boolean::text || '/' || (j ->> 'joined') || '/' || (j ->> 'acknowledged') || '/'
                  || (j ->> 'stored') || '/' || (j ->> 'rejected') || '/' || coalesce(j ->> 'acknowledged_by_name', '-')
             from t_res where k = 'f1a'),
    'true/false/false/2/0/-', '[21] first raise creates the SOS with two locations; not acknowledged');
select ok((select j ? 'sos_id' and j ? 'acknowledged_at' and j ? 'acknowledged_by_name' and j ? 'ack_note' and j ? 'raised_at'
             from t_res where k = 'f1a'), '[22] the answer carries the status object');
select pg_temp.keep('f1a2', public.raise_sos('70700000-0000-4000-8000-000000000001', now() - interval '1 minute', 64, 'app',
    jsonb_build_array(pg_temp.loc(1, 'sos_fix', 1), pg_temp.loc(2, 'trail', 20))));
select is((select (j ->> 'sos_id') || '/' || (j ->> 'created') || '/' || (j ->> 'joined') || '/' || (j ->> 'stored') || '/' || (j ->> 'rejected')
             from t_res where k = 'f1a2'),
    pg_temp.sid('f1a')::text || '/false/false/0/0', '[23] the same raise again: same SOS, nothing new (idempotent)');
select pg_temp.keep('f1b', public.raise_sos('70700000-0000-4000-8000-000000000002', now(), 60, 'notification',
    jsonb_build_array(pg_temp.loc(3, 'sos_fix', 0))));
select is((select (j ->> 'sos_id') || '/' || (j ->> 'created') || '/' || (j ->> 'joined') || '/' || (j ->> 'stored') from t_res where k = 'f1b'),
    pg_temp.sid('f1a')::text || '/false/true/1', '[24] a second SOS while one is open joins it and adds the fix');
select is(pg_temp.visible_sos(), array['f1'], '[25] f1 sees one SOS (their own)');
select is(pg_temp.visible_locs(), 3, '[26] ... and its three locations');
select pg_temp.keep('f1bad', public.raise_sos('70700000-0000-4000-8000-000000000001', null, null, 'app', jsonb_build_array(
    pg_temp.loc(4) || '{"lat": 91}', pg_temp.loc(5) || '{"lon": -181}', pg_temp.loc(6) || '{"lat": 1e400}',
    pg_temp.loc(7) || jsonb_build_object('recorded_at', to_char((now() + interval '11 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    pg_temp.loc(8) || '{"recorded_at": "2026-12-13 10:00:00"}', pg_temp.loc(9) || '{"source": "radio"}',
    pg_temp.loc(10) || '{"client_point_id": "not-a-uuid"}', pg_temp.loc(11) - 'lat', '"just text"'::jsonb,
    (pg_temp.loc(12) || '{"accuracy_m": -5, "battery_pct": 101, "mocked": "yes"}'::jsonb) - 'source')));
select is((select (j ->> 'stored') || '/' || (j ->> 'rejected') from t_res where k = 'f1bad'), '1/9',
    '[27] bad locations are skipped and counted (lat / lon range, huge number, future, no offset, source, id, missing lat, not an object)');
select is((select source || '/' || coalesce(accuracy_m::text, '-') || '/' || coalesce(battery_pct::text, '-') || '/' || coalesce(mocked::text, '-')
             from public.sos_locations where client_point_id = '70600000-0000-4000-8000-000000000012'),
    'update/-/-/-', '[28] out-of-range optional values are stored empty; missing source = update');
select throws_ok($$select public.raise_sos('70700000-0000-4000-8000-000000000009', now(), 50, 'app',
    (select jsonb_agg(pg_temp.loc(100 + g)) from generate_series(1, 21) g))$$, '22023', 'At most 20 locations per request',
    '[29] more than 20 locations: 22023');
select throws_ok($$select public.raise_sos('70700000-0000-4000-8000-000000000009', now(), 50, 'app', '{}'::jsonb)$$, '22023', null,
    '[30] locations not an array: 22023');
select throws_ok($$select public.raise_sos('70700000-0000-4000-8000-000000000009', now(), 50, 'sms', '[]'::jsonb)$$, '22023', null,
    '[31] unknown source: 22023');
select throws_ok($$select public.raise_sos(null, now(), 50, 'app', '[]'::jsonb)$$, '22023', null, '[32] no client_sos_id: 22023');
reset role;

select pg_temp.as_user('70000000-0000-4000-8000-0000000000f2');
select throws_ok($$select public.raise_sos('70700000-0000-4000-8000-000000000001', now(), 50, 'app', '[]'::jsonb)$$, '42501', null,
    '[33] another FE cannot use f1''s client_sos_id');
select is(pg_temp.visible_sos(), '{}'::text[], '[34] f2 cannot see f1''s SOS');
select is(pg_temp.visible_locs(), 0, '[35] ... nor its locations');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.raise_sos('70700000-0000-4000-8000-000000000008', now(), 50, 'app', '[]'::jsonb)$$, '42501', null,
    '[36] office staff cannot raise an SOS');
reset role;

-- =====================================================================
-- [37-46] Device-credential variants (service role)
-- =====================================================================
select pg_temp.as_service();
select pg_temp.keep('f2a', public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f2',
    '70700000-0000-4000-8000-000000000021', now() + interval '2 hours', 150, 'notification',
    jsonb_build_array(pg_temp.loc(21, 'sos_fix', 2), pg_temp.loc(22, 'trail', 30), pg_temp.loc(23, 'trail', 40),
                      pg_temp.loc(24, 'trail', 50), pg_temp.loc(25, 'trail', 60), pg_temp.loc(26, 'trail', 70),
                      pg_temp.loc(27, 'trail', 80))));
select is((select (j ->> 'created') || '/' || (j ->> 'stored') from t_res where k = 'f2a'), 'true/7',
    '[37] service role raises for f2''s device with seven locations');
reset role;
select is((select device_id::text || '/' || source || '/' || coalesce(battery_pct::text, '-') || '/' || (raised_at = now())::text
             from public.sos_alerts where id = pg_temp.sid('f2a')),
    '70500000-0000-4000-8000-0000000000f2/notification/-/true',
    '[38] device stored; battery 150 stored empty; a raise time 2 h in the future becomes the server time');
select is((select device_id from public.sos_alerts where id = pg_temp.sid('f1a')), null, '[39] the JWT raise has no device');
select pg_temp.as_service();
select throws_ok($$select public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000e2',
    '70700000-0000-4000-8000-000000000031', now(), 50, 'notification', '[]'::jsonb)$$, '42501', null, '[40] finished device: 42501');
select throws_ok($$select public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f1',
    '70700000-0000-4000-8000-000000000031', now(), 50, 'notification', '[]'::jsonb)$$, '42501', null, '[41] someone else''s device: 42501');
select throws_ok($$select public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f4', '70500000-0000-4000-8000-0000000000f4',
    '70700000-0000-4000-8000-000000000031', now(), 50, 'notification', '[]'::jsonb)$$, '42501', null, '[42] deactivated FE: 42501');
select throws_ok($$select public.raise_sos_for_device('70000000-0000-4000-8000-0000000000b1', '70500000-0000-4000-8000-0000000000b1',
    '70700000-0000-4000-8000-000000000031', now(), 50, 'notification', '[]'::jsonb)$$, '42501', null, '[43] office user''s device: 42501');
select pg_temp.keep('f2u', public.add_sos_locations_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f2',
    pg_temp.sid('f2a'), jsonb_build_array(pg_temp.loc(28, 'update', 0))));
select is((select (j ->> 'sos_id') || '/' || (j ->> 'stored') || '/' || (j ->> 'acknowledged') from t_res where k = 'f2u'),
    pg_temp.sid('f2a')::text || '/1/false', '[44] update through the device adds the fix and answers the status');
select throws_ok(format($$select public.add_sos_locations_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f2',
    %L, '[]'::jsonb)$$, pg_temp.sid('f1a')), 'P0002', null, '[45] the device cannot update another FE''s SOS (P0002)');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f2');
select throws_ok($$select public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f2',
    '70700000-0000-4000-8000-000000000031', now(), 50, 'notification', '[]'::jsonb)$$, '42501', null,
    '[46] a field user cannot call the service variant');
reset role;

-- =====================================================================
-- [47-55] add_sos_locations with the JWT
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select pg_temp.keep('f1u', public.add_sos_locations(pg_temp.sid('f1a'), jsonb_build_array(pg_temp.loc(30, 'update', 0), pg_temp.loc(31, 'update', 0))));
select is((select (j ->> 'stored') || '/' || (j ->> 'rejected') || '/' || (j ->> 'acknowledged') from t_res where k = 'f1u'), '2/0/false',
    '[47] f1 adds two fixes to their SOS');
select is((select (j ->> 'stored') || '/' || (j ->> 'rejected') from (select public.add_sos_locations(pg_temp.sid('f1a'),
             jsonb_build_array(pg_temp.loc(30, 'update', 0))) j) x), '0/0', '[48] the same point again: nothing new (idempotent)');
select is((select (j ->> 'stored') || '/' || (j ->> 'rejected') from (select public.add_sos_locations(pg_temp.sid('f1a'),
             jsonb_build_array(pg_temp.loc(21, 'update', 0))) j) x), '0/1', '[49] another SOS''s point id is rejected, never moved');
select is((select sos_id from public.sos_locations where client_point_id = '70600000-0000-4000-8000-000000000021'), null,
    '[50] ... (f1 cannot even see that point)');
select is((select (j ->> 'sos_id')::uuid from (select public.add_sos_locations(pg_temp.sid('f1a'), '[]'::jsonb) j) x), pg_temp.sid('f1a'),
    '[51] an empty update answers the status (poll)');
select throws_ok(format($$select public.add_sos_locations(%L, '[]'::jsonb)$$, pg_temp.sid('f2a')), 'P0002', null,
    '[52] f1 cannot update f2''s SOS (P0002)');
select throws_ok($$select public.add_sos_locations('70700000-0000-4000-8000-0000000000ff', '[]'::jsonb)$$, 'P0002', null,
    '[53] unknown SOS: P0002');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select throws_ok(format($$select public.add_sos_locations(%L, '[]'::jsonb)$$, pg_temp.sid('f1a')), '42501', null,
    '[54] office cannot add locations');
reset role;
select is((select count(*)::int from public.sos_locations where sos_id = pg_temp.sid('f1a')), 6, '[55] f1''s SOS holds six locations');

-- =====================================================================
-- [56-67] Who reads what
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select is(pg_temp.visible_sos(), array['f1', 'f2'], '[56] office b1 sees every SOS (not through case scope)');
select is(pg_temp.visible_locs(), 14, '[57] ... and every location');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select is(pg_temp.visible_sos(), array['f1', 'f2'], '[58] orchestrator sees every SOS');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000a1');
select is(pg_temp.visible_locs(), 14, '[59] admin sees every location');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f2');
select is(pg_temp.visible_sos(), array['f2'], '[60] f2 sees only their own SOS');
select is(pg_temp.visible_locs(), 8, '[61] ... and its eight locations');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f3');
select is(pg_temp.visible_sos(), '{}'::text[], '[62] f3 (no SOS) sees none');
select is(pg_temp.visible_locs(), 0, '[63] ... and no location');
reset role;
update public.profiles set is_active = false where id = '70000000-0000-4000-8000-0000000000b2';
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b2');
select is(pg_temp.visible_sos(), '{}'::text[], '[64] a deactivated office user sees nothing');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select throws_ok($$insert into public.sos_alerts (client_sos_id, profile_id, raised_at, source)
    values ('70700000-0000-4000-8000-000000000041', '70000000-0000-4000-8000-0000000000f1', now(), 'app')$$, '42501', null,
    '[65] a field user cannot insert an SOS directly');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select throws_ok(format($$update public.sos_alerts set ack_note = 'x' where id = %L$$, pg_temp.sid('f1a')), '42501', null,
    '[66] an orchestrator cannot update an SOS directly');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.sos_alerts$$, '42501', null, '[67] anon cannot read sos_alerts');
reset role;

-- =====================================================================
-- [68-74] active_sos / sos_history
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select is((select array_agg(fe_name || '/' || coalesce(fe_phone, '-') order by fe_name) from public.active_sos()),
    array['SOS Field 1/919870000001', 'SOS Field 2/919870000002'], '[68] active_sos: both open SOS with FE name and phone');
select is((select jsonb_array_length(locations) from public.active_sos() where sos_id = pg_temp.sid('f2a')), 6,
    '[69] ... at most six locations each');
select is((select array(select e ->> 'source' from jsonb_array_elements(locations) e)
             from public.active_sos() where sos_id = pg_temp.sid('f2a')),
    array['update', 'sos_fix', 'trail', 'trail', 'trail', 'trail'], '[70] ... newest first');
select ok((select (locations -> 0) ?& array['id', 'source', 'recorded_at', 'received_at', 'lat', 'lon', 'accuracy_m', 'mocked', 'battery_pct']
             from public.active_sos() where sos_id = pg_temp.sid('f1a')), '[71] a location carries time, place, accuracy, mocked, battery');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select throws_ok($$select * from public.active_sos()$$, '42501', null, '[72] a field user cannot call active_sos');
select throws_ok($$select * from public.sos_history()$$, '42501', null, '[73] ... nor sos_history');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select is((select count(*)::int from public.sos_history(1)), 1, '[74] sos_history honours the limit');
reset role;

-- =====================================================================
-- [75-91] Acknowledge: orchestrator / admin only, set once, final
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select throws_ok(format($$select public.acknowledge_sos(%L, 'ok')$$, pg_temp.sid('f1a')), '42501', null,
    '[75] office cannot acknowledge');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select throws_ok(format($$select public.acknowledge_sos(%L, 'ok')$$, pg_temp.sid('f1a')), '42501', null,
    '[76] the FE cannot acknowledge (no cancel by the FE)');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select throws_ok(format($$select public.acknowledge_sos(%L, %L)$$, pg_temp.sid('f1a'), repeat('x', 501)), '22023', null,
    '[77] a note over 500 characters: 22023');
select throws_ok($$select public.acknowledge_sos('70700000-0000-4000-8000-0000000000ff', null)$$, 'P0002', null, '[78] unknown SOS: P0002');
select pg_temp.keep('ack1', public.acknowledge_sos(pg_temp.sid('f1a'), '  Calling him now  '));
select is((select (j ->> 'acknowledged') || '/' || (j ->> 'acknowledged_by_name') || '/' || (j ->> 'ack_note') || '/' || (j ->> 'already_acknowledged')
             from t_res where k = 'ack1'),
    'true/SOS Orchestrator/Calling him now/false', '[79] the orchestrator acknowledges with a note');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000a1');
select pg_temp.keep('ack2', public.acknowledge_sos(pg_temp.sid('f1a'), 'false alarm'));
select is((select (j ->> 'acknowledged_by_name') || '/' || (j ->> 'ack_note') || '/' || (j ->> 'already_acknowledged') from t_res where k = 'ack2'),
    'SOS Orchestrator/Calling him now/true', '[80] a second acknowledgement changes nothing and says so');
select pg_temp.keep('ack3', public.acknowledge_sos(pg_temp.sid('f2a'), null));
select is((select (j ->> 'acknowledged_by_name') || '/' || coalesce(j ->> 'ack_note', '-') from t_res where k = 'ack3'),
    'SOS Admin/-', '[81] an admin may acknowledge too (Q38 default)');
reset role;
select is((select acknowledged_by::text from public.sos_alerts where id = pg_temp.sid('f1a')), '70000000-0000-4000-8000-0000000000c1',
    '[82] acknowledged_by recorded');
select is((select count(*)::int from public.audit_log where action = 'SOS_ACKNOWLEDGED' and record_id in (pg_temp.sid('f1a'), pg_temp.sid('f2a'))), 2,
    '[83] each acknowledgement is audited once');
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select is((select (j ->> 'acknowledged') || '/' || (j ->> 'acknowledged_by_name') || '/' || (j ->> 'ack_note') || '/' || (j ->> 'stored')
             from (select public.add_sos_locations(pg_temp.sid('f1a'), jsonb_build_array(pg_temp.loc(32, 'update', 0))) j) x),
    'true/SOS Orchestrator/Calling him now/1', '[84] the FE''s next update learns about the acknowledgement');
reset role;
-- set once (as the table owner, past every grant)
select throws_ok(format($$update public.sos_alerts set ack_note = 'changed' where id = %L$$, pg_temp.sid('f1a')), '42501',
    'The acknowledgement is final', '[85] the note cannot change after the acknowledgement');
select throws_ok(format($$update public.sos_alerts set acknowledged_at = null, acknowledged_by = null, ack_note = null where id = %L$$, pg_temp.sid('f1a')),
    '42501', 'The acknowledgement is final', '[86] an acknowledgement cannot be undone');
select throws_ok(format($$update public.sos_alerts set raised_at = now() - interval '1 day' where id = %L$$, pg_temp.sid('f1a')),
    '42501', 'The SOS itself cannot be changed', '[87] the SOS itself cannot change');
select throws_ok(format($$delete from public.sos_alerts where id = %L$$, pg_temp.sid('f1a')), '42501', 'An SOS is never deleted',
    '[88] an SOS is never deleted');
select throws_ok($$delete from public.sos_locations where client_point_id = '70600000-0000-4000-8000-000000000001'$$, '42501', null,
    '[89] a location is never deleted');
select throws_ok($$update public.sos_locations set lat = 0 where client_point_id = '70600000-0000-4000-8000-000000000001'$$, '42501', null,
    '[90] ... nor changed');
select throws_ok($$truncate public.sos_alerts cascade$$, '42501', 'SOS records cannot be truncated', '[91] truncate is refused');

-- =====================================================================
-- [92-95] One open SOS per FE
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select pg_temp.keep('f1c', public.raise_sos('70700000-0000-4000-8000-000000000003', now(), 55, 'app', '[]'::jsonb));
select ok((select (j ->> 'created')::boolean and (j ->> 'sos_id')::uuid <> pg_temp.sid('f1a') from t_res where k = 'f1c'),
    '[92] after the acknowledgement the FE can raise a new SOS');
reset role;
select throws_ok($$insert into public.sos_alerts (client_sos_id, profile_id, raised_at, source)
    values ('70700000-0000-4000-8000-000000000042', '70000000-0000-4000-8000-0000000000f1', now(), 'app')$$, '23505', null,
    '[93] a second open SOS for the same FE is refused by the index');
select is((select count(*)::int from public.sos_alerts where profile_id = '70000000-0000-4000-8000-0000000000f1'), 2,
    '[94] f1 has two SOS in the history');
select is((select acknowledged_at from public.sos_alerts where id = pg_temp.sid('f1c')), null, '[95] the new one is open');

-- =====================================================================
-- [96-112] Alert devices
-- =====================================================================
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select pg_temp.keep('dev1', public.register_alert_device('fcm-token-70-b1-aaaaaaaaaaaa', '1.0.0'));
select ok((select (j ->> 'secret') ~ '^[0-9a-f]{64}$' and (j ->> 'device_id') ~ '^[0-9a-f-]{36}$' from t_res where k = 'dev1'),
    '[96] register answers a device id and a 64-hex secret');
select throws_ok($$select public.register_alert_device('short', null)$$, '22023', null, '[97] a bad token: 22023');
select throws_ok($$select public.register_alert_device('fcm token with spaces 70', null)$$, '22023', null, '[98] a token with spaces: 22023');
select is((select count(*)::int from public.alert_devices), 1, '[99] b1 reads their own alert device');
reset role;
select is((select secret_sha256 from public.alert_devices where id = (pg_temp.r('dev1') ->> 'device_id')::uuid),
    encode(extensions.digest(pg_temp.r('dev1') ->> 'secret', 'sha256'), 'hex'), '[100] only the SHA-256 of the secret is stored');
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select pg_temp.keep('dev2', public.register_alert_device('fcm-token-70-b1-aaaaaaaaaaaa', '1.0.0'));
select pg_temp.keep('dev3', public.register_alert_device('fcm-token-70-c1-cccccccccccc', null));
select is((select count(*)::int from public.alert_devices), 2, '[101] the orchestrator reads only their own two rows');
reset role;
select is((select finish_reason from public.alert_devices where id = (pg_temp.r('dev1') ->> 'device_id')::uuid), 'replaced',
    '[102] the same token registered again finishes the older row');
select is((select count(*)::int from public.alert_devices where fcm_token = 'fcm-token-70-b1-aaaaaaaaaaaa' and finished_at is null), 1,
    '[103] one active row per token');
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.register_alert_device('fcm-token-70-f1-ffffffffffff', null)$$, '42501', null,
    '[104] a field user cannot register an alert phone');
select is((select count(*)::int from public.alert_devices), 0, '[105] a field user reads no alert devices');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.alert_devices where profile_id <> '70000000-0000-4000-8000-0000000000b1'), 0,
    '[106] b1 cannot read the orchestrator''s devices');
select is(public.unregister_alert_device((pg_temp.r('dev3') ->> 'device_id')::uuid), false, '[107] unregister someone else''s device: false');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select is(public.unregister_alert_device((pg_temp.r('dev3') ->> 'device_id')::uuid), true, '[108] the owner unregisters');
select is(public.unregister_alert_device((pg_temp.r('dev3') ->> 'device_id')::uuid), false, '[109] ... once');
select throws_ok(format($$select public.alert_device_state(%L, %L)$$, pg_temp.r('dev2') ->> 'device_id', pg_temp.r('dev2') ->> 'secret'),
    '42501', null, '[110] a signed-in user cannot call alert_device_state');
reset role;
select throws_ok(format($$update public.alert_devices set finished_at = null, finish_reason = null where id = %L$$, pg_temp.r('dev3') ->> 'device_id'),
    '42501', 'A finished alert device stays finished', '[111] a finished device stays finished');
select throws_ok(format($$update public.alert_devices set secret_sha256 = repeat('0', 64) where id = %L$$, pg_temp.r('dev2') ->> 'device_id'),
    '42501', null, '[112] the credential hash cannot change');

-- =====================================================================
-- [113-117] alert_device_state / alert_device_token (service role)
-- =====================================================================
select pg_temp.as_service();
select pg_temp.keep('st1', public.alert_device_state((pg_temp.r('dev2') ->> 'device_id')::uuid, pg_temp.r('dev2') ->> 'secret'));
select is((select (j ->> 'result') || '/' || (select string_agg((e ->> 'fe_name') || ':' || (e ->> 'acknowledged'), ',' order by e ->> 'fe_name', e ->> 'acknowledged')
                                               from jsonb_array_elements(j -> 'sos') e)
             from t_res where k = 'st1'),
    'ok/SOS Field 1:false,SOS Field 1:true,SOS Field 2:true', '[113] state: open and recently acknowledged SOS with their state');
select ok((select (e -> 'latest') ?& array['lat', 'lon', 'accuracy_m', 'recorded_at'] and e ? 'acknowledged_by_name' and e ? 'fe_phone'
             from t_res, jsonb_array_elements(j -> 'sos') e where k = 'st1' and (e ->> 'sos_id')::uuid = pg_temp.sid('f2a')),
    '[114] ... each with the acknowledgement and the latest location');
select is((select string_agg(public.alert_device_state((pg_temp.r('dev2') ->> 'device_id')::uuid, s) ->> 'result', ',')
             from unnest(array[repeat('0', 64), 'not-hex']) s), 'device_unknown,device_unknown', '[115] wrong secret: device_unknown');
select is(public.alert_device_state((pg_temp.r('dev3') ->> 'device_id')::uuid, pg_temp.r('dev3') ->> 'secret') ->> 'result', 'device_unknown',
    '[116] finished device: device_unknown');
select is(public.alert_device_token((pg_temp.r('dev2') ->> 'device_id')::uuid, pg_temp.r('dev2') ->> 'secret', 'fcm-token-70-c1-new-dddddddd') ->> 'result',
    'ok', '[117] token: the device sends its new FCM token');
reset role;
select ok((select fcm_token = 'fcm-token-70-c1-new-dddddddd' and last_seen_at is not null
             from public.alert_devices where id = (pg_temp.r('dev2') ->> 'device_id')::uuid), '[118] new token and last_seen_at stored');

-- =====================================================================
-- [119-122] Dispatch: wake (pg_net), plan, done; locks after wrong secrets
-- =====================================================================
select is(pg_temp.reqs(), 0, '[119] no request without the Vault secrets');
select vault.create_secret('http://127.0.0.1:9/functions/v1/sos-dispatch', 'sos_dispatch_url');
select vault.create_secret('test-secret-70', 'sos_dispatch_secret');
select pg_temp.as_service();
select pg_temp.keep('f2b', public.raise_sos_for_device('70000000-0000-4000-8000-0000000000f2', '70500000-0000-4000-8000-0000000000f2',
    '70700000-0000-4000-8000-000000000022', now(), 40, 'notification', '[]'::jsonb));
select pg_temp.keep('plan', public.sos_dispatch_plan());
select public.sos_dispatch_done(array[pg_temp.sid('f1c'), pg_temp.sid('f2b')], array[pg_temp.sid('f1a'), pg_temp.sid('f2a')],
    array[(pg_temp.r('dev2') ->> 'device_id')::uuid]);
reset role;
select is((select (headers ->> 'x-sos-dispatch-secret') || ' ' || convert_from(body, 'UTF8') from net.http_request_queue
            where url = 'http://127.0.0.1:9/functions/v1/sos-dispatch' limit 1),
    'test-secret-70 {}', '[120] a new SOS wakes the dispatcher with the secret header');
select is((select string_agg((e ->> 'kind') || ':' || (e ->> 'fe_name'), ',' order by e ->> 'kind', e ->> 'fe_name')
             from t_res, jsonb_array_elements(j -> 'alerts') e where k = 'plan')
          || ' | ' || (select string_agg(e ->> 'fcm_token', ',') from t_res, jsonb_array_elements(j -> 'devices') e where k = 'plan'),
    'ring:SOS Field 1,ring:SOS Field 2,stop:SOS Field 1,stop:SOS Field 2 | fcm-token-70-c1-new-dddddddd',
    '[121] plan: ring the open SOS, stop the acknowledged ones, to active staff phones only');
select ok((select bool_and(last_dispatch_at = now() and dispatch_count = 1) from public.sos_alerts
            where id in (pg_temp.sid('f1a'), pg_temp.sid('f2a'), pg_temp.sid('f1c'), pg_temp.sid('f2b')))
          and (select finish_reason = 'unregistered' from public.alert_devices where id = (pg_temp.r('dev2') ->> 'device_id')::uuid)
          and not exists (select 1 from jsonb_array_elements(public.sos_dispatch_plan() -> 'alerts') e where e ->> 'kind' = 'stop'
                           and (e ->> 'sos_id')::uuid in (pg_temp.sid('f1a'), pg_temp.sid('f2a'))),
    '[122] done: dispatch recorded, stops no longer pending, the unregistered phone is finished');

-- the acknowledgement wakes the dispatcher too
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select public.acknowledge_sos(pg_temp.sid('f1c'), null);
reset role;
select is(pg_temp.reqs(), 2, '[123] an acknowledgement wakes the dispatcher');
-- an acknowledgement that arrives while a ring is being dispatched keeps its stop pending
update public.sos_alerts set last_dispatch_at = now() - interval '1 minute' where id = pg_temp.sid('f2b');
select pg_temp.as_user('70000000-0000-4000-8000-0000000000a1');
select public.acknowledge_sos(pg_temp.sid('f2b'), 'seen');
reset role;
select pg_temp.as_service();
select public.sos_dispatch_done(array[pg_temp.sid('f2b')], null, null);
select ok(exists (select 1 from jsonb_array_elements(public.sos_dispatch_plan() -> 'alerts') e
                   where e ->> 'kind' = 'stop' and (e ->> 'sos_id')::uuid = pg_temp.sid('f2b')),
    '[124] a ring marked done after the acknowledgement does not swallow the stop');
select public.sos_dispatch_done(null, array[pg_temp.sid('f1c'), pg_temp.sid('f2b')], null);
select is(jsonb_array_length(public.sos_dispatch_plan() -> 'alerts'), 0, '[125] nothing left to dispatch');
reset role;
select private.wake_sos_dispatch();
select is(pg_temp.reqs(), 3, '[126] with nothing open or pending the wake sends nothing (cron is idle)');

-- alert device of a deactivated user; failed-secret lock
select pg_temp.as_user('70000000-0000-4000-8000-0000000000b1');
select pg_temp.keep('dev4', public.register_alert_device('fcm-token-70-b1-bbbbbbbbbbbb', null));
reset role;
update public.profiles set is_active = false where id = '70000000-0000-4000-8000-0000000000b1';
select pg_temp.as_service();
select is(public.alert_device_state((pg_temp.r('dev4') ->> 'device_id')::uuid, pg_temp.r('dev4') ->> 'secret') ->> 'result', 'not_allowed',
    '[127] the owner was deactivated: not_allowed');
select is((select array_agg(public.alert_device_state((pg_temp.r('dev4') ->> 'device_id')::uuid, repeat('9', 64)) ->> 'result' order by g)
             from generate_series(1, 5) g),
    array['device_unknown', 'device_unknown', 'device_unknown', 'device_unknown', 'device_locked'], '[128] five wrong secrets lock the device');
select is(public.alert_device_state((pg_temp.r('dev4') ->> 'device_id')::uuid, pg_temp.r('dev4') ->> 'secret') ->> 'result', 'device_locked',
    '[129] ... even for the right secret, for an hour');
select throws_ok(format($$select public.alert_device_token(%L, %L, 'bad token')$$, pg_temp.r('dev4') ->> 'device_id', pg_temp.r('dev4') ->> 'secret'),
    '22023', null, '[130] token: a bad token is 22023');
reset role;
select is((select count(*)::int from public.audit_log where action = 'ALERT_DEVICE_LOCKED' and record_id = (pg_temp.r('dev4') ->> 'device_id')::uuid), 1,
    '[131] the lock is audited');
-- at most 10 active alert phones per user
select pg_temp.as_user('70000000-0000-4000-8000-0000000000a1');
select public.register_alert_device('fcm-token-70-a1-limit-' || lpad(g::text, 4, '0'), null) from generate_series(1, 11) g;
reset role;
select is((select count(*) filter (where finished_at is null)::text || '/' || count(*) filter (where finish_reason = 'limit')::text
             from public.alert_devices where profile_id = '70000000-0000-4000-8000-0000000000a1'), '10/1',
    '[132] at most ten active alert phones per user');

-- =====================================================================
-- [133-160] SOS by SMS (raise_sos_by_sms, sos_sms_messages, phone_e164)
-- =====================================================================
create function pg_temp.sms(p_id text, p_from text, p_body text, p_is_sos boolean, p_short text, p_loc jsonb, p_batt int default null)
returns jsonb language sql as $$
    select public.raise_sos_by_sms('generic', p_id, p_from, p_body, null, p_is_sos, p_short, p_loc, p_batt) $$;
grant execute on function pg_temp.sms(text, text, text, boolean, text, jsonb, int) to service_role;
create function pg_temp.fix(p_mins int) returns jsonb language sql stable as $$
    select jsonb_build_object('lat', 18.52043, 'lon', 73.85674, 'accuracy_m', 12, 'battery_pct', 64,
                              'recorded_at', to_char((now() - make_interval(mins => p_mins)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) $$;
grant execute on function pg_temp.fix(int) to service_role;
create function pg_temp.n_sos() returns int language sql stable as $$
    select count(*)::int from public.sos_alerts where profile_id::text like '70000000-%' $$;
create temp table t_n0 on commit drop as select pg_temp.n_sos() as n;
update public.profiles set phone = '0987-000-0003' where id = '70000000-0000-4000-8000-0000000000f2';   -- f2 and f3: same number

select is((select array_agg(private.phone_e164(x) order by o) from unnest(array['+91 98700 00001', '09870000001', '9870000001',
            '919870000001', '0091 9870000001', '(987) 000-0001', '+44 20 7946 0958', 'TOYAM', '12345', null]) with ordinality t (x, o)),
    array['+919870000001', '+919870000001', '+919870000001', '+919870000001', '+919870000001', '+919870000001', '+442079460958',
          null, null, null]::text[], '[133] phone_e164: Indian numbers to +91, international kept, anything else null');
select ok(has_function_privilege('service_role', 'public.raise_sos_by_sms(text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute')
          and not has_function_privilege('authenticated', 'public.raise_sos_by_sms(text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute')
          and not has_function_privilege('anon', 'public.raise_sos_by_sms(text, text, text, text, timestamptz, boolean, text, jsonb, integer)', 'execute'),
    '[134] raise_sos_by_sms: service role only');
select policies_are('public', 'sos_sms_messages', array['p_sos_sms_messages_staff_r'], '[135] sos_sms_messages: one staff read policy');
select ok(not has_table_privilege('authenticated', 'public.sos_sms_messages', 'insert')
          and not has_table_privilege('service_role', 'public.sos_sms_messages', 'insert')
          and not has_table_privilege('anon', 'public.sos_sms_messages', 'select'),
    '[136] nobody inserts SMS records directly; anon reads nothing');

select pg_temp.as_service();
select pg_temp.keep('s_not', pg_temp.sms('m-1', '+919870000001', 'Hello office', false, null, null));
select pg_temp.keep('s_unknown', pg_temp.sms('m-2', '+919999999999', 'TOYAM SOS 11111111 nofix', true, '11111111', null));
select pg_temp.keep('s_inactive', pg_temp.sms('m-3', '9870000004', 'TOYAM SOS 22222222 nofix', true, '22222222', null));
select pg_temp.keep('s_amb', pg_temp.sms('m-4', '+919870000003', 'TOYAM SOS 33333333 nofix', true, '33333333', null));
reset role;
select is((select string_agg(j ->> 'outcome', ',' order by k) from t_res where k in ('s_amb', 's_inactive', 's_not', 's_unknown')),
    'ambiguous_sender,unknown_sender,not_sos,unknown_sender',
    '[137] not an SOS / unknown number / deactivated FE / two FEs with that number: recorded only');
select is(pg_temp.n_sos(), (select n from t_n0), '[138] ... and no SOS was raised');
select is((select string_agg(coalesce(profile_id::text, '-') || '/' || coalesce(sos_id::text, '-'), ',') from public.sos_sms_messages
            where provider_message_id in ('m-1', 'm-2', 'm-3', 'm-4')), '-/-,-/-,-/-,-/-', '[139] the records name no FE and no SOS');

-- f1 has no open SOS: an SMS raises one
select pg_temp.as_service();
select pg_temp.keep('s1', public.raise_sos_by_sms('generic', 'm-10', '+91 98700 00001', 'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z',
    now() - interval '1 minute', true, '7F3A9C2E', pg_temp.fix(3), 64));
reset role;
select is((select (j ->> 'outcome') || '/' || (j ->> 'duplicate') || '/' || (j ->> 'acknowledged') || '/' || (j ->> 'stored') from t_res where k = 's1'),
    'raised/false/false/1', '[140] an SMS from a known FE raises an SOS with its location');
select is((select source || '/' || sms_short_id || '/' || left(client_sos_id::text, 8) || '/' || battery_pct || '/' || (device_id is null)::text
                  || '/' || (raised_at = now() - interval '1 minute')::text
             from public.sos_alerts where id = pg_temp.sid('s1')),
    'sms/7f3a9c2e/7f3a9c2e/64/true/true', '[141] source sms, short id kept (also as the client id prefix), battery, provider time');
select is((select source || '/' || lat || ',' || lon || '/' || accuracy_m || '/' || battery_pct from public.sos_locations where sos_id = pg_temp.sid('s1')),
    'sos_fix/18.52043,73.85674/12/64', '[142] the SMS location is stored as the SOS fix');
select is((select profile_id::text || '/' || outcome || '/' || from_e164 from public.sos_sms_messages where provider_message_id = 'm-10'),
    '70000000-0000-4000-8000-0000000000f1/raised/+919870000001', '[143] the SMS record names the FE, the SOS and the normalised number');
select pg_temp.as_service();
select pg_temp.keep('s1dup', pg_temp.sms('m-10', '+919870000001', 'TOYAM SOS 7f3a9c2e', true, '7f3a9c2e', null));
select pg_temp.keep('s1b', pg_temp.sms('m-11', '+919870000001', 'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z', true, '7f3a9c2e', pg_temp.fix(3), 64));
reset role;
select is((select (j ->> 'outcome') || '/' || (j ->> 'duplicate') || '/' || (j ->> 'sos_id') from t_res where k = 's1dup'),
    'raised/true/' || pg_temp.sid('s1')::text, '[144] the same provider message again: the first answer, marked duplicate');
select is((select count(*)::int from public.sos_sms_messages where provider_message_id = 'm-10'), 1, '[145] ... recorded once');
select is((select (j ->> 'outcome') || '/' || (j ->> 'sos_id') || '/' || (j ->> 'stored') from t_res where k = 's1b'),
    'joined/' || pg_temp.sid('s1')::text || '/0', '[146] a second SMS of the same SOS joins it; the same fix is not stored twice');
select is(pg_temp.n_sos(), (select n + 1 from t_n0), '[147] one SOS so far');

-- the internet raise of the same SOS (client id starts with the short id) joins it
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select pg_temp.keep('s1net', public.raise_sos('7f3a9c2e-0000-4000-8000-000000000001', now(), 63, 'notification', '[]'::jsonb));
reset role;
select is((select (j ->> 'sos_id') || '/' || (j ->> 'created') || '/' || (j ->> 'joined') from t_res where k = 's1net'),
    pg_temp.sid('s1')::text || '/false/true', '[148] the internet raise with the same short id joins the SMS SOS');
-- acknowledged; a late SMS of that SOS joins it (no new alarm) and learns the acknowledgement
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select public.acknowledge_sos(pg_temp.sid('s1'), 'Calling him now');
reset role;
select pg_temp.as_service();
select pg_temp.keep('s1late', pg_temp.sms('m-12', '+919870000001', 'TOYAM SOS 7f3a9c2e nofix', true, '7f3a9c2e', null));
reset role;
select is((select (j ->> 'outcome') || '/' || (j ->> 'sos_id') || '/' || (j ->> 'acknowledged') || '/' || (j ->> 'acknowledged_by_name') from t_res where k = 's1late'),
    'joined/' || pg_temp.sid('s1')::text || '/true/SOS Orchestrator', '[149] a late SMS of an acknowledged SOS joins it: no new alarm');
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select pg_temp.keep('s1net2', public.raise_sos('7f3a9c2e-0000-4000-8000-000000000002', now(), 63, 'notification', '[]'::jsonb));
reset role;
select is((select (j ->> 'sos_id') || '/' || (j ->> 'acknowledged') from t_res where k = 's1net2'),
    pg_temp.sid('s1')::text || '/true', '[150] a late internet raise of that SOS joins the acknowledged one too');
select is(pg_temp.n_sos(), (select n + 1 from t_n0), '[151] still one SOS');

-- a new SOS by SMS (another short id), then an SMS of yet another short id joins the open one; no short id at all too
select pg_temp.as_service();
select pg_temp.keep('s2', pg_temp.sms('m-20', '9870000001', 'toyam   sos  aaaaaaaa garbled', true, 'aaaaaaaa', null));
select pg_temp.keep('s3', pg_temp.sms('m-21', '9870000001', 'TOYAM SOS bbbbbbbb nofix', true, 'bbbbbbbb', null));
select pg_temp.keep('s4', pg_temp.sms('m-22', '9870000001', 'TOYAM SOS', true, null, null));
reset role;
select is((select string_agg((j ->> 'outcome') || ':' || ((j ->> 'sos_id')::uuid = pg_temp.sid('s2'))::text, ',' order by k) from t_res where k in ('s2', 's3', 's4')),
    'raised:true,joined:true,joined:true', '[152] new SOS by SMS; other SMS while it is open join it');
select is((select count(*)::int from public.sos_locations where sos_id = pg_temp.sid('s2')), 0,
    '[153] an SMS without a fix adds no location');

-- rate limit: 10 SMS a sender per 10 minutes (the unknown number has sent one)
select pg_temp.as_service();
select pg_temp.sms('m-r' || g, '+919999999999', 'TOYAM SOS', true, null, null) from generate_series(1, 9) g;
select pg_temp.keep('s_rl', pg_temp.sms('m-r10', '+91 99999 99999', 'TOYAM SOS', true, null, null));
reset role;
select is((select j ->> 'outcome' from t_res where k = 's_rl'), 'rate_limited', '[154] the 11th SMS from one number in 10 minutes is rate limited');
select throws_ok($$select public.raise_sos_by_sms('generic', '', '+919870000001', 'TOYAM SOS', null, true, null, null, null)$$, '22023', null,
    '[155] a provider message id is required');
select throws_ok($$select public.raise_sos_by_sms('Bad Provider!', 'x', '+919870000001', 'TOYAM SOS', null, true, null, null, null)$$, '22023', null,
    '[156] a bad provider name is refused');

-- who reads the SMS records; they never change
select pg_temp.as_user('70000000-0000-4000-8000-0000000000c1');
select ok((select count(*) from public.sos_sms_messages) >= 20, '[157] staff read the SMS records');
reset role;
select pg_temp.as_user('70000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.sos_sms_messages), 0, '[158] a field user reads none, not even their own');
reset role;
select throws_ok($$update public.sos_sms_messages set outcome = 'raised' where provider_message_id = 'm-2'$$, '42501', null, '[159] an SMS record cannot change');
select throws_ok($$delete from public.sos_sms_messages where provider_message_id = 'm-2'$$, '42501', null, '[160] ... nor be deleted');

select * from finish();
rollback;
