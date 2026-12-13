-- D89 FE location trail (20261211200000_location_trail.sql): location_points is insert-only (delete only by the
-- purge), read by orchestrator / admin for every FE and by an office employee only inside the task_holds windows
-- of cases they manage (also a reassigned task's old window); field operators and anon read nothing. Points are
-- stored by the service-role RPC record_location_points (idempotent, bad points skipped but acknowledged); the
-- device credential is checked by location_device_check; the daily purge keeps points of open cases and of cases
-- finished less than 30 days ago. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(66);

-- ---------------------------------------------------------------------
-- Fixture (prefix 69): a1 admin, o1 orchestrator, b1 office (owns C1), b2 office (owns C2), f1 / f2 / f3 field.
--   T1 on C1: held by f1 [now-5h, now-3h], then reassigned to f2 [now-3h, open).   T2 on C2: f1 [now-2h, open).
--   Points: P1 f1 @-6h (no task), P2 f1 @-4h (T1, old window), P3 f1 @-1h (T2), P4 f2 @-4h (no task), P5 f2 @-1h (T1).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000a1','authenticated','authenticated','lt-admin@example.com',null,'{"role":"admin","full_name":"LT Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000c1','authenticated','authenticated','lt-orch@example.com',null,'{"role":"orchestrator","full_name":"LT Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000b1','authenticated','authenticated','lt-off1@example.com',null,'{"role":"office","full_name":"LT Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000b2','authenticated','authenticated','lt-off2@example.com',null,'{"role":"office","full_name":"LT Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919869100001','{"role":"field","full_name":"LT Field 1","region":"Maharashtra"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919869100002','{"role":"field","full_name":"LT Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','69000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919869100003','{"role":"field","full_name":"LT Field 3"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('69100000-0000-4000-8000-000000000001', 'Trail Insurer', 'LTI', 10);
select public.load_case_template('{"insurer_code":"LTI","claim_type":"motor","variant":"od","name":"LTI OD","requires_approval":false,"output_formats":["pdf"],
  "sections":[{"key":"insured","title":"Insured","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","required":true}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select x.id, '69100000-0000-4000-8000-000000000001', x.no, 'motor', t.id, x.owner, 'assigned'
  from public.case_templates t join public.insurers i on i.id = t.insurer_id,
       (values ('69300000-0000-4000-8000-000000000001'::uuid, 'LTI-1', '69000000-0000-4000-8000-0000000000b1'::uuid),
               ('69300000-0000-4000-8000-000000000002'::uuid, 'LTI-2', '69000000-0000-4000-8000-0000000000b2'::uuid),
               ('69300000-0000-4000-8000-000000000003'::uuid, 'LTI-3', '69000000-0000-4000-8000-0000000000b1'::uuid),
               ('69300000-0000-4000-8000-000000000004'::uuid, 'LTI-4', '69000000-0000-4000-8000-0000000000b1'::uuid),
               ('69300000-0000-4000-8000-000000000005'::uuid, 'LTI-5', '69000000-0000-4000-8000-0000000000b1'::uuid)) x (id, no, owner)
 where i.code = 'LTI' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id, status) values
 ('69400000-0000-4000-8000-000000000001', '69300000-0000-4000-8000-000000000001', 'Visit garage', '69000000-0000-4000-8000-0000000000f2', 'pending'),
 ('69400000-0000-4000-8000-000000000002', '69300000-0000-4000-8000-000000000002', 'Visit spot',   '69000000-0000-4000-8000-0000000000f1', 'pending');
update public.task_holds set held_from = now() - interval '3 hours' where task_id = '69400000-0000-4000-8000-000000000001';
update public.task_holds set held_from = now() - interval '2 hours' where task_id = '69400000-0000-4000-8000-000000000002';
insert into public.task_holds (task_id, profile_id, held_from, held_until)
values ('69400000-0000-4000-8000-000000000001', '69000000-0000-4000-8000-0000000000f1', now() - interval '5 hours', now() - interval '3 hours');

insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at, lat, lon, accuracy_m, mocked)
values
 ('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', '69600000-0000-4000-8000-000000000001', 'fix', now() - interval '6 hours', 18.52, 73.85, 10, false),
 ('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', '69600000-0000-4000-8000-000000000002', 'fix', now() - interval '4 hours', 18.53, 73.86, 10, false),
 ('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', '69600000-0000-4000-8000-000000000003', 'location_off', now() - interval '1 hour', null, null, null, null),
 ('69000000-0000-4000-8000-0000000000f2', '69500000-0000-4000-8000-0000000000f2', '69600000-0000-4000-8000-000000000004', 'fix', now() - interval '4 hours', 19.10, 72.87, 12, true),
 ('69000000-0000-4000-8000-0000000000f2', '69500000-0000-4000-8000-0000000000f2', '69600000-0000-4000-8000-000000000005', 'duty_start', now() - interval '1 hour', null, null, null, null);

-- devices: f1 (active), f3 (deactivated below), b1 (office: not a field operator), f2 finished
insert into public.field_devices (device_id, profile_id, secret_sha256, finished_at) values
 ('69500000-0000-4000-8000-0000000000f1', '69000000-0000-4000-8000-0000000000f1', encode(extensions.digest(repeat('a1', 32), 'sha256'), 'hex'), null),
 ('69500000-0000-4000-8000-0000000000f3', '69000000-0000-4000-8000-0000000000f3', encode(extensions.digest(repeat('a3', 32), 'sha256'), 'hex'), null),
 ('69500000-0000-4000-8000-0000000000b1', '69000000-0000-4000-8000-0000000000b1', encode(extensions.digest(repeat('b1', 32), 'sha256'), 'hex'), null),
 ('69500000-0000-4000-8000-0000000000f2', '69000000-0000-4000-8000-0000000000f2', encode(extensions.digest(repeat('a2', 32), 'sha256'), 'hex'), now());
update public.profiles set is_active = false where id = '69000000-0000-4000-8000-0000000000f3';

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.seen() returns text[] language sql as $$
    select coalesce(array_agg(right(client_point_id::text, 1) order by client_point_id), '{}')
      from public.location_points where client_point_id::text like '69600000-%' $$;
grant execute on function pg_temp.seen() to authenticated;

-- =====================================================================
-- [1-12] Schema, grants
-- =====================================================================
select has_table('public', 'location_points', '[1] location_points exists');
select ok((select relrowsecurity from pg_class where oid = 'public.location_points'::regclass), '[2] RLS is enabled');
select policies_are('public', 'location_points', array['p_location_points_staff_r'], '[3] only the staff read policy');
select ok(not has_table_privilege('authenticated', 'public.location_points', 'insert')
          and not has_table_privilege('authenticated', 'public.location_points', 'update')
          and not has_table_privilege('authenticated', 'public.location_points', 'delete'),
    '[4] signed-in users cannot write location_points');
select ok(not has_table_privilege('anon', 'public.location_points', 'select'), '[5] anon cannot read location_points');
select ok(not has_table_privilege('service_role', 'public.location_points', 'insert')
          and not has_table_privilege('service_role', 'public.location_points', 'update')
          and not has_table_privilege('service_role', 'public.location_points', 'delete'),
    '[6] the service role writes only through record_location_points');
select ok(has_function_privilege('service_role', 'public.record_location_points(uuid, uuid, jsonb)', 'execute')
          and not has_function_privilege('authenticated', 'public.record_location_points(uuid, uuid, jsonb)', 'execute')
          and not has_function_privilege('anon', 'public.record_location_points(uuid, uuid, jsonb)', 'execute'),
    '[7] record_location_points is service role only');
select ok(has_function_privilege('service_role', 'public.location_device_check(uuid, text)', 'execute')
          and not has_function_privilege('authenticated', 'public.location_device_check(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'public.location_device_check(uuid, text)', 'execute'),
    '[8] location_device_check is service role only');
select ok(has_function_privilege('authenticated', 'public.location_trail(uuid, timestamptz, timestamptz)', 'execute')
          and has_function_privilege('authenticated', 'public.location_trail_people()', 'execute')
          and not has_function_privilege('anon', 'public.location_trail(uuid, timestamptz, timestamptz)', 'execute')
          and not has_function_privilege('anon', 'public.location_trail_people()', 'execute'),
    '[9] staff reads: signed-in users yes, anon no');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (('private', 'can_see_location_point'), ('private', 'purge_location_points'),
                                             ('public', 'record_location_points'), ('public', 'location_device_check'))),
    '[10] definer functions pin an empty search_path');
select ok(not (select p.prosecdef from pg_proc p where p.oid = 'public.location_trail(uuid, timestamptz, timestamptz)'::regprocedure)
          and not (select p.prosecdef from pg_proc p where p.oid = 'public.location_trail_people()'::regprocedure),
    '[11] location_trail and location_trail_people run as the caller (RLS applies)');
select is((select schedule from cron.job where jobname = 'location-trail-purge'), '0 22 * * *', '[12] purge job daily 22:00 UTC (03:30 IST)');

-- =====================================================================
-- [13-24] Who reads which point
-- =====================================================================
select pg_temp.as_user('69000000-0000-4000-8000-0000000000a1');
select is(pg_temp.seen(), array['1','2','3','4','5'], '[13] admin reads every point');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000c1');
select is(pg_temp.seen(), array['1','2','3','4','5'], '[14] orchestrator reads every point');
select is((select count(*)::int from public.location_trail('69000000-0000-4000-8000-0000000000f1', now() - interval '1 day', now())), 3,
    '[15] orchestrator: location_trail returns all of f1''s points');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000b1');
select is(pg_temp.seen(), array['2','5'], '[16] office b1 reads f1 in the reassigned task''s old window and f2 in the current one, nothing else');
select is((select array_agg(kind::text order by recorded_at) from public.location_trail('69000000-0000-4000-8000-0000000000f1', now() - interval '1 day', now())),
    array['fix'], '[17] b1: location_trail of f1 holds only the point inside the window on b1''s case');
select is((select array_agg(full_name order by full_name) from public.location_trail_people()), array['LT Field 1', 'LT Field 2'],
    '[18] b1: location_trail_people lists the two FEs b1 may see');
select is((select region from public.location_trail_people() where profile_id = '69000000-0000-4000-8000-0000000000f1'), 'Maharashtra',
    '[19] location_trail_people carries the FE''s state');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000b2');
select is(pg_temp.seen(), array['3'], '[20] office b2 reads only f1''s point during the task on b2''s case');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000f1');
select is(pg_temp.seen(), '{}'::text[], '[21] a field operator reads none of their own points');
select is((select count(*)::int from public.location_trail_people()), 0, '[22] ... and no FE in location_trail_people');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.location_trail('69000000-0000-4000-8000-0000000000f2', now() - interval '1 day', now())), 0,
    '[23] f2 gets nothing from location_trail');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.location_points$$, '42501', null, '[24] anon cannot read location_points');
reset role;

-- =====================================================================
-- [25-31] No direct writes; the guard refuses update / delete / truncate
-- =====================================================================
select pg_temp.as_user('69000000-0000-4000-8000-0000000000f1');
select throws_ok($$insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at)
                   values ('69000000-0000-4000-8000-0000000000f1', gen_random_uuid(), gen_random_uuid(), 'duty_start', now())$$,
    '42501', null, '[25] a field operator cannot insert a point directly');
reset role;
select pg_temp.as_user('69000000-0000-4000-8000-0000000000c1');
select throws_ok($$update public.location_points set lat = 0 where client_point_id = '69600000-0000-4000-8000-000000000001'$$,
    '42501', null, '[26] the orchestrator cannot update a point');
select throws_ok($$delete from public.location_points where client_point_id = '69600000-0000-4000-8000-000000000001'$$,
    '42501', null, '[27] the orchestrator cannot delete a point');
reset role;
select throws_ok($$update public.location_points set lat = 0 where client_point_id = '69600000-0000-4000-8000-000000000001'$$,
    '42501', 'Location points cannot be changed', '[28] the guard refuses an update even by the owner');
select throws_ok($$delete from public.location_points where client_point_id = '69600000-0000-4000-8000-000000000001'$$,
    '42501', 'Location points are deleted only by the retention purge', '[29] the guard refuses a delete outside the purge');
select throws_ok($$truncate public.location_points$$, '42501', 'Location points cannot be truncated', '[30] truncate is refused');
insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at, received_at)
values ('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', '69600000-0000-4000-8000-000000000009', 'duty_end',
        now() - interval '2 hours', now() - interval '2 days');
select ok((select received_at > now() - interval '1 minute' from public.location_points where client_point_id = '69600000-0000-4000-8000-000000000009'),
    '[31] received_at is the server clock whatever the writer sends');

-- =====================================================================
-- [32-38] location_device_check
-- =====================================================================
set local role service_role;
select is((select result || ':' || coalesce(profile_id::text, '-') from public.location_device_check('69500000-0000-4000-8000-0000000000f1', repeat('a1', 32))),
    'ok:69000000-0000-4000-8000-0000000000f1', '[32] the right secret of an active FE''s device: ok + profile');
select is((select result from public.location_device_check('69500000-0000-4000-8000-0000000000f1', repeat('ff', 32))), 'device_unknown',
    '[33] a wrong secret: device_unknown');
select is((select result from public.location_device_check('69500000-0000-4000-8000-0000000000ee', repeat('a1', 32))), 'device_unknown',
    '[34] an unknown device: device_unknown');
select is((select result from public.location_device_check('69500000-0000-4000-8000-0000000000f2', repeat('a2', 32))), 'device_unknown',
    '[35] a finished (remote-signed-out) device: device_unknown');
select is((select result from public.location_device_check('69500000-0000-4000-8000-0000000000f3', repeat('a3', 32))), 'not_allowed',
    '[36] a deactivated FE: not_allowed');
select is((select result from public.location_device_check('69500000-0000-4000-8000-0000000000b1', repeat('b1', 32))), 'not_allowed',
    '[37] a device of an office user: not_allowed');
select ok((select profile_id is null from public.location_device_check('69500000-0000-4000-8000-0000000000f3', repeat('a3', 32))),
    '[38] no profile id unless ok');

-- =====================================================================
-- [39-52] record_location_points (as the service role)
-- =====================================================================
create temp table t_res (k text primary key, r jsonb) on commit drop;
grant all on t_res to service_role;
insert into t_res select 'first', public.record_location_points('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', jsonb_build_array(
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000001', 'kind', 'duty_start', 'recorded_at', to_char(now() - interval '20 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS') || '+00:00', 'battery_pct', 64),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000002', 'kind', 'fix', 'recorded_at', to_char((now() - interval '19 minutes') at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS') || '+05:30',
                       'lat', 18.52043, 'lon', 73.85674, 'accuracy_m', 12.5, 'mocked', false, 'battery_pct', 63),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000003', 'kind', 'location_off', 'recorded_at', to_char(now() - interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z',
                       'lat', 18.5, 'lon', 73.8, 'accuracy_m', 5, 'mocked', true, 'battery_pct', 150)));
select is((select r -> 'stored' from t_res where k = 'first'), '3'::jsonb, '[39] three valid points stored');
select is((select r -> 'rejected' from t_res where k = 'first'), '0'::jsonb, '[40] none rejected');
select is((select jsonb_array_length(r -> 'accepted') from t_res where k = 'first'), 3, '[41] all three acknowledged');
insert into t_res select 'again', public.record_location_points('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', jsonb_build_array(
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000001', 'kind', 'duty_start', 'recorded_at', to_char(now() - interval '20 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000002', 'kind', 'fix', 'recorded_at', to_char(now() - interval '19 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'lat', 1, 'lon', 1)));
select is((select (r -> 'stored')::text || '/' || (r -> 'rejected')::text || '/' || jsonb_array_length(r -> 'accepted') from t_res where k = 'again'), '0/0/2',
    '[42] sending the same points again stores nothing and acknowledges both (idempotent)');
reset role;
select is((select count(*)::int from public.location_points where client_point_id::text like '69700000-%'), 3, '[43] still three rows');
select is((select lat || ',' || lon || ',' || accuracy_m || ',' || mocked || ',' || battery_pct from public.location_points
            where client_point_id = '69700000-0000-4000-8000-000000000002'), '18.52043,73.85674,12.5,false,63',
    '[44] the fix keeps its first values (lat, lon, accuracy, mocked, battery)');
select is((select coalesce(lat::text, 'null') || ',' || coalesce(accuracy_m::text, 'null') || ',' || coalesce(mocked::text, 'null') || ',' || coalesce(battery_pct::text, 'null')
             from public.location_points where client_point_id = '69700000-0000-4000-8000-000000000003'), 'null,null,null,null',
    '[45] an event point is stored without a location; a battery of 150 is dropped');
select ok((select abs(extract(epoch from (recorded_at - (now() - interval '19 minutes')))) < 2 from public.location_points
            where client_point_id = '69700000-0000-4000-8000-000000000002'), '[46] recorded_at keeps the device offset (+05:30)');

set local role service_role;
insert into t_res select 'bad', public.record_location_points('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', jsonb_build_array(
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000011', 'kind', 'teleport', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000012', 'kind', 'fix', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'lat', 91, 'lon', 73),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000013', 'kind', 'fix', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000014', 'kind', 'no_fix', 'recorded_at', to_char(now() + interval '20 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000015', 'kind', 'no_fix', 'recorded_at', to_char(now() - interval '31 days', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', 'not-a-uuid', 'kind', 'no_fix', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000016', 'kind', 'no_fix', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS')),
    '"just a string"'::jsonb,
    jsonb_build_object('client_point_id', '69600000-0000-4000-8000-000000000004', 'kind', 'no_fix', 'recorded_at', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000017', 'kind', 'no_fix', 'recorded_at', to_char(now() - interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z')));
select is((select r -> 'rejected' from t_res where k = 'bad'), '9'::jsonb,
    '[47] unknown kind, lat out of range, fix without lat / lon, future, too old, bad id, no offset, not an object, someone else''s id: 9 rejected');
select is((select r -> 'stored' from t_res where k = 'bad'), '1'::jsonb, '[48] the one good point in the batch is stored');
select is((select array_agg(x order by x) from jsonb_array_elements_text((select r -> 'accepted' from t_res where k = 'bad')) x),
    array['69600000-0000-4000-8000-000000000004', '69700000-0000-4000-8000-000000000011', '69700000-0000-4000-8000-000000000012',
          '69700000-0000-4000-8000-000000000013', '69700000-0000-4000-8000-000000000014', '69700000-0000-4000-8000-000000000015',
          '69700000-0000-4000-8000-000000000016', '69700000-0000-4000-8000-000000000017', 'not-a-uuid'],
    '[49] every point with an id is acknowledged, bad ones too (the queue never blocks)');
reset role;
select is((select count(*)::int from public.location_points where client_point_id::text like '69700000-0000-4000-8000-00000000001%'), 1,
    '[50] only the good point of that batch is in the table');
select is((select profile_id::text from public.location_points where client_point_id = '69600000-0000-4000-8000-000000000004'),
    '69000000-0000-4000-8000-0000000000f2', '[51] another FE''s point is not taken over');

-- end-of-duty reason (asked when duty is ended during a location problem)
set local role service_role;
insert into t_res select 'reason', public.record_location_points('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', jsonb_build_array(
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000021', 'kind', 'duty_end', 'recorded_at', to_char(now() - interval '3 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'end_reason', 'no_signal'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000022', 'kind', 'duty_end', 'recorded_at', to_char(now() - interval '2 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'end_reason', 'other', 'end_note', '  ' || repeat('x', 300) || '  '),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000023', 'kind', 'fix', 'recorded_at', to_char(now() - interval '2 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'lat', 18.5, 'lon', 73.8, 'end_reason', 'no_signal', 'end_note', 'n'),
    jsonb_build_object('client_point_id', '69700000-0000-4000-8000-000000000024', 'kind', 'duty_end', 'recorded_at', to_char(now() - interval '1 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') || 'Z', 'end_reason', 'gone_home', 'end_note', 'n')));
reset role;
select is((select end_reason || '/' || coalesce(end_note, 'null') from public.location_points where client_point_id = '69700000-0000-4000-8000-000000000021'),
    'no_signal/null', '[63] duty_end keeps its reason');
select is((select end_reason || '/' || char_length(end_note) || '/' || left(end_note, 1) from public.location_points where client_point_id = '69700000-0000-4000-8000-000000000022'),
    'other/200/x', '[64] the note is trimmed and cut to 200 characters');
select is((select coalesce(end_reason, 'null') || '/' || coalesce(end_note, 'null') from public.location_points where client_point_id = '69700000-0000-4000-8000-000000000023'),
    'null/null', '[65] a reason on a point that is not duty_end is dropped (the point is kept)');
select is((select coalesce(end_reason, 'null') || '/' || coalesce(end_note, 'null') from public.location_points where client_point_id = '69700000-0000-4000-8000-000000000024'),
    'null/null', '[66] an unknown reason is dropped with its note (the duty_end is kept)');
set local role service_role;
select throws_ok(format($$select public.record_location_points('69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', %L::jsonb)$$,
                        (select jsonb_agg(jsonb_build_object('client_point_id', gen_random_uuid(), 'kind', 'no_fix', 'recorded_at', '2026-12-11T10:00:00Z'))
                           from generate_series(1, 501))),
    '22023', 'At most 500 points per request', '[52] more than 500 points are refused');
select throws_ok($$select public.record_location_points('69000000-0000-4000-8000-0000000000f2', '69500000-0000-4000-8000-0000000000f1', '[]'::jsonb)$$,
    '42501', null, '[53] a device of another FE is refused');
select throws_ok($$select public.record_location_points('69000000-0000-4000-8000-0000000000f3', '69500000-0000-4000-8000-0000000000f3', '[]'::jsonb)$$,
    '42501', null, '[54] a deactivated FE is refused');
reset role;

-- =====================================================================
-- [55-62] Purge: open case kept, finished 31 days ago deleted, finished 10 days ago kept, no task: 30 days
--   C3 open, f1 held T3 [now-40d, now-39d];  C4 closed 31 days ago, T4 [now-38d, now-37d];
--   C5 cancelled 10 days ago, T5 [now-36d, now-35d].  Points (f1): Q1 @-39.5d (C3), Q2 @-37.5d (C4), Q3 @-35.5d (C5),
--   Q4 @-33d (no task), Q5 @-20d (no task).
-- =====================================================================
insert into public.tasks (id, case_id, title, assignee_id, status) values
 ('69400000-0000-4000-8000-000000000003', '69300000-0000-4000-8000-000000000003', 'Old visit 3', '69000000-0000-4000-8000-0000000000f1', 'pending'),
 ('69400000-0000-4000-8000-000000000004', '69300000-0000-4000-8000-000000000004', 'Old visit 4', '69000000-0000-4000-8000-0000000000f1', 'pending'),
 ('69400000-0000-4000-8000-000000000005', '69300000-0000-4000-8000-000000000005', 'Old visit 5', '69000000-0000-4000-8000-0000000000f1', 'pending');
update public.task_holds h set held_from = now() - make_interval(days => x.d), held_until = now() - make_interval(days => x.d - 1)
  from (values ('69400000-0000-4000-8000-000000000003'::uuid, 40), ('69400000-0000-4000-8000-000000000004'::uuid, 38),
               ('69400000-0000-4000-8000-000000000005'::uuid, 36)) x (t, d)
 where h.task_id = x.t;
update public.cases set status = 'closed' where id = '69300000-0000-4000-8000-000000000004';
update public.cases set status = 'cancelled' where id = '69300000-0000-4000-8000-000000000005';
update public.case_status_history set changed_at = now() - interval '31 days'
 where case_id = '69300000-0000-4000-8000-000000000004' and to_status = 'closed';
update public.case_status_history set changed_at = now() - interval '10 days'
 where case_id = '69300000-0000-4000-8000-000000000005' and to_status = 'cancelled';
insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at, lat, lon)
select '69000000-0000-4000-8000-0000000000f1', '69500000-0000-4000-8000-0000000000f1', x.id, 'fix', now() - x.age, 18.5, 73.8
  from (values ('69800000-0000-4000-8000-000000000001'::uuid, interval '39 days 12 hours'),
               ('69800000-0000-4000-8000-000000000002'::uuid, interval '37 days 12 hours'),
               ('69800000-0000-4000-8000-000000000003'::uuid, interval '35 days 12 hours'),
               ('69800000-0000-4000-8000-000000000004'::uuid, interval '33 days'),
               ('69800000-0000-4000-8000-000000000005'::uuid, interval '20 days')) x (id, age);

select is(private.purge_location_points(), 2, '[55] the purge deletes two points');
select ok(exists (select 1 from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000001'),
    '[56] a point on an open case is kept, however old');
select ok(not exists (select 1 from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000002'),
    '[57] a point on a case closed 31 days ago is deleted');
select ok(exists (select 1 from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000003'),
    '[58] a point on a case cancelled 10 days ago is kept');
select ok(not exists (select 1 from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000004'),
    '[59] a point with no task older than 30 days is deleted');
select ok(exists (select 1 from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000005'),
    '[60] a point with no task younger than 30 days is kept');
select is(current_setting('app.location_purge', true), 'off', '[61] the purge switches its guard off again');
select throws_ok($$delete from public.location_points where client_point_id = '69800000-0000-4000-8000-000000000005'$$,
    '42501', 'Location points are deleted only by the retention purge', '[62] after the purge a delete is refused again');

select * from finish();
rollback;
