-- D88 location checks (20261211100000_location_checks.sql): post_thread_message / private.post_field_files record
-- public.evidence_location_checks for camera files with GPS that the phone reported as mocked or that carry a valid
-- signed network token (Vault geo_token_secret, within 10 min of the shot); bad tokens are ignored without failing
-- the post; staff in scope read the rows and case_location_flags(), field operators nothing; rows are immutable.
-- Self-contained; rolled back (the Vault secret included).
begin;
create extension if not exists pgtap with schema extensions;
select plan(63);

-- ---------------------------------------------------------------------
-- Fixture (prefix 68): b1 office (owns C1), b2 office (owns C2), o1 orchestrator, f1 field (task T1 on C1).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','68000000-0000-4000-8000-0000000000b1','authenticated','authenticated','lc-off1@example.com',null,'{"role":"office","full_name":"LC Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','68000000-0000-4000-8000-0000000000b2','authenticated','authenticated','lc-off2@example.com',null,'{"role":"office","full_name":"LC Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','68000000-0000-4000-8000-0000000000c1','authenticated','authenticated','lc-orch@example.com',null,'{"role":"orchestrator","full_name":"LC Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','68000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919868000001','{"role":"field","full_name":"LC Field 1"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('68100000-0000-4000-8000-000000000001', 'LC Insurer', 'LCI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('68300000-0000-4000-8000-000000000001', '68100000-0000-4000-8000-000000000001', 'LC-1', 'motor', '68000000-0000-4000-8000-0000000000b1'),
 ('68300000-0000-4000-8000-000000000002', '68100000-0000-4000-8000-000000000001', 'LC-2', 'motor', '68000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id)
values ('68400000-0000-4000-8000-000000000001', '68300000-0000-4000-8000-000000000001', 'Spot visit', '68000000-0000-4000-8000-0000000000f1');
delete from vault.secrets where name = 'geo_token_secret';

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select e.id from public.evidence e where e.case_id = '68300000-0000-4000-8000-000000000001' and e.sha256 = pg_temp.sha(p_n) $$;
-- a camera photo in Pune taken 2026-12-11 10:03 UTC, plus extra keys
create function pg_temp.file(p_n int, p_extra jsonb default '{}',
                             p_task text default '68400000-0000-4000-8000-000000000001') returns jsonb language sql as $$
    select jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', pg_temp.sha(p_n),
               'mime_type', 'image/jpeg', 'size_bytes', 1000, 'device_captured_at', '2026-12-11T10:03:00Z',
               'latitude', 18.5204, 'longitude', 73.8567, 'gps_accuracy_m', 12, 'capture_time_source', 'shutter',
               'storage_path', 'cases/68300000-0000-4000-8000-000000000001/tasks/' || p_task || '/' || pg_temp.sha(p_n) || '.jpg')
           || p_extra $$;
create function pg_temp.post(p_m int, p_items jsonb, p_task text default '68400000-0000-4000-8000-000000000001') returns uuid
language sql as $$
    select public.post_thread_message('68300000-0000-4000-8000-000000000001',
        ('68900000-0000-4000-8000-0000000000' || lpad(p_m::text, 2, '0'))::uuid, 'media', null, p_task::uuid, null, p_items) $$;
-- a token signed like the web Worker does (base64url without padding over the JSON payload)
create function pg_temp.tok(p jsonb, p_secret text default 'test-geo-secret-68') returns text language sql as $$
    select b || '.' || rtrim(translate(encode(extensions.hmac(convert_to(b, 'UTF8'), convert_to(p_secret, 'UTF8'), 'sha256'),
                                              'base64'), '+/', '-_'), '=')
      from (select rtrim(translate(replace(encode(convert_to(p::text, 'UTF8'), 'base64'), E'\n', ''), '+/', '-_'), '=') b) x $$;
-- Fixed vector made with Node (crypto.createHmac('sha256', 'test-geo-secret-68').update(body).digest('base64url')) over
-- {"v":1,"at":"2026-12-11T10:00:00.000Z","country":"IN","region":"Maharashtra","city":"Pune","lat":18.52,"lon":73.85,"org":"Reliance Jio"}
create function pg_temp.vec() returns text language sql as $$
    select 'eyJ2IjoxLCJhdCI6IjIwMjYtMTItMTFUMTA6MDA6MDAuMDAwWiIsImNvdW50cnkiOiJJTiIsInJlZ2lvbiI6Ik1haGFyYXNodHJhIiwiY2l0eSI6IlB1bmUiLCJsYXQiOjE4LjUyLCJsb24iOjczLjg1LCJvcmciOiJSZWxpYW5jZSBKaW8ifQ'
           || '.Tc8AEnVRvl34khsbehfc49mf2iikh3YEJ4bst1hGdwc' $$;
create function pg_temp.chk(p_n int) returns public.evidence_location_checks language sql as $$
    select c from public.evidence_location_checks c where c.evidence_id = pg_temp.ev(p_n) $$;
create function pg_temp.nrows() returns int language sql as $$
    select count(*)::int from public.evidence_location_checks where case_id = '68300000-0000-4000-8000-000000000001' $$;
create function pg_temp.sorted(p uuid[]) returns uuid[] language sql as $$ select array(select x from unnest(p) x order by x) $$;
create function pg_temp.ids(p_ns int[]) returns uuid[] language sql as $$
    select pg_temp.sorted(array(select pg_temp.ev(n) from unnest(p_ns) n)) $$;
grant execute on function pg_temp.sha(int), pg_temp.ev(int), pg_temp.file(int, jsonb, text), pg_temp.post(int, jsonb, text),
    pg_temp.vec(), pg_temp.sorted(uuid[]), pg_temp.ids(int[]), pg_temp.nrows() to authenticated;

-- =====================================================================
-- [1-10] Catalog: table, RLS, grants, functions
-- =====================================================================
select has_table('public', 'evidence_location_checks', '[1] evidence_location_checks exists');
select ok((select relrowsecurity from pg_class where oid = 'public.evidence_location_checks'::regclass), '[2] RLS is enabled');
select ok(has_table_privilege('authenticated', 'public.evidence_location_checks', 'select'), '[3] authenticated may select (RLS filters)');
select ok(not has_table_privilege('authenticated', 'public.evidence_location_checks', 'insert')
          and not has_table_privilege('authenticated', 'public.evidence_location_checks', 'update')
          and not has_table_privilege('authenticated', 'public.evidence_location_checks', 'delete')
          and not has_table_privilege('authenticated', 'public.evidence_location_checks', 'truncate'),
    '[4] authenticated holds no insert / update / delete / truncate');
select ok(not has_table_privilege('anon', 'public.evidence_location_checks', 'select'), '[5] anon holds nothing');
select is((select array_agg(policyname::text order by policyname) from pg_policies
            where schemaname = 'public' and tablename = 'evidence_location_checks'),
    array['p_evidence_location_checks_staff_r'], '[6] one policy only (staff read; none for field operators)');
select ok(not has_function_privilege('authenticated', 'private.verify_geo_token(text)', 'execute')
          and not has_function_privilege('anon', 'private.verify_geo_token(text)', 'execute'),
    '[7] verify_geo_token is closed to API roles');
select ok(has_function_privilege('authenticated', 'public.case_location_flags(uuid)', 'execute')
          and not has_function_privilege('anon', 'public.case_location_flags(uuid)', 'execute'),
    '[8] case_location_flags: signed-in users only');
select ok(not (select prosecdef from pg_proc where oid = 'public.case_location_flags(uuid)'::regprocedure),
    '[9] case_location_flags is security invoker (RLS applies)');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
            where oid = 'private.verify_geo_token(text)'::regprocedure),
    '[10] verify_geo_token is security definer with an empty search_path');

-- =====================================================================
-- [11-13] No secret: a valid token is ignored, the post goes through
-- =====================================================================
select is(private.verify_geo_token(pg_temp.vec()), null, '[11] no Vault secret: null');
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(1, jsonb_build_array(pg_temp.file(13, jsonb_build_object('geo_token', pg_temp.vec()))))$$,
    '[12] post with a token and no secret goes through');
reset role;
select ok(pg_temp.ev(13) is not null and pg_temp.chk(13) is null, '[13] ... file stored, no check row');

-- =====================================================================
-- [14-20] verify_geo_token
-- =====================================================================
select lives_ok($$select vault.create_secret('test-geo-secret-68', 'geo_token_secret')$$, '[14] secret created');
select is(private.verify_geo_token(pg_temp.vec()),
    '{"at": "2026-12-11T10:00:00+00:00", "lat": 18.52, "lon": 73.85, "org": "Reliance Jio", "city": "Pune", "region": "Maharashtra", "country": "IN"}'::jsonb,
    '[15] the Node-signed vector verifies (same encoding as the Worker)');
select ok(private.verify_geo_token(replace(pg_temp.vec(), '.Tc8A', '.Tc8B')) is null
          and private.verify_geo_token(replace(pg_temp.vec(), 'Gdwc', 'Gdwd')) is null,
    '[16] bad signature (also only in the unused low bits of the last character): null');
select is(private.verify_geo_token(pg_temp.tok('{"v":1,"at":"2026-12-11T10:00:00Z"}', 'another-secret')), null,
    '[17] signed with another secret: null');
select ok(private.verify_geo_token('not-a-token') is null and private.verify_geo_token('a.b') is null
          and private.verify_geo_token('') is null and private.verify_geo_token(null) is null
          and private.verify_geo_token('%%%.###') is null,
    '[18] garbage: null, no error');
select ok(private.verify_geo_token(pg_temp.tok('{"v":2,"at":"2026-12-11T10:00:00Z"}')) is null
          and private.verify_geo_token(pg_temp.tok('{"at":"2026-12-11T10:00:00Z"}')) is null
          and private.verify_geo_token(pg_temp.tok('{"v":1,"at":"yesterday-ish"}')) is null
          and private.verify_geo_token(pg_temp.tok('[1,2]')) is null
          and private.verify_geo_token(pg_temp.tok('"x"')) is null,
    '[19] v <> 1, no v, bad time, not an object: null');
select is(private.verify_geo_token(pg_temp.tok('{"v":1,"at":"2026-12-11T10:00:00Z","country":"in","lat":"18.52","lon":"73.85","city":"  Pu\u0001ne ","org":null}')),
    '{"at": "2026-12-11T10:00:00+00:00", "lat": 18.52, "lon": 73.85, "org": null, "city": "Pu ne", "region": null, "country": "IN"}'::jsonb,
    '[20] numeric strings and lower-case country accepted, text cleaned, missing values null');

-- =====================================================================
-- [21-38] Posting: what is recorded
-- =====================================================================
--  1 mocked, no token                         -> row, mocked
--  2 Node vector, GPS in Pune                  -> row, near
--  3 Node vector, GPS in Lucknow               -> row, far by distance
--  4 country US, no network lat / lon          -> row, far by country, no distance
--  5 bad signature                             -> no row
--  6 garbage token                             -> no row
--  7 v = 2                                     -> no row
--  8 token 10 min 1 s before the shot          -> no row
--  9 mocked + bad token                        -> row, mocked, no network
-- 10 gallery file, mocked + valid token        -> no row (D18)
-- 11 camera without GPS, mocked                -> no row
-- 12 location_mocked as the string "true"      -> no row
-- 15 token exactly 10 min before the shot      -> row, near
-- 16 token a few minutes after the shot, strings -> row, near
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(2, jsonb_build_array(
        pg_temp.file(1, '{"location_mocked": true}'),
        pg_temp.file(2, jsonb_build_object('geo_token', pg_temp.vec(), 'location_mocked', false)),
        pg_temp.file(3, jsonb_build_object('geo_token', pg_temp.vec(), 'latitude', 26.8467, 'longitude', 80.9462)),
        pg_temp.file(4, jsonb_build_object('geo_token', pg_temp.tok('{"v":1,"at":"2026-12-11T10:01:00Z","country":"US","city":"Ashburn"}'))),
        pg_temp.file(5, jsonb_build_object('geo_token', replace(pg_temp.vec(), '.Tc8A', '.Tc8B'))),
        pg_temp.file(6, '{"geo_token": "not-a-token"}'),
        pg_temp.file(7, jsonb_build_object('geo_token', pg_temp.tok('{"v":2,"at":"2026-12-11T10:01:00Z","country":"US"}'))),
        pg_temp.file(8, jsonb_build_object('geo_token', pg_temp.vec(), 'device_captured_at', '2026-12-11T10:10:01Z')),
        pg_temp.file(9, '{"location_mocked": true, "geo_token": "eyJ2IjoxfQ.AAAA"}'),
        pg_temp.file(10, jsonb_build_object('capture_source', 'gallery', 'capture_time_source', 'exif',
                                            'location_mocked', true, 'geo_token', pg_temp.vec())),
        pg_temp.file(11, '{"location_mocked": true, "latitude": null, "longitude": null}'),
        pg_temp.file(12, '{"location_mocked": "true"}'),
        pg_temp.file(15, jsonb_build_object('geo_token', pg_temp.vec(), 'device_captured_at', '2026-12-11T10:10:00Z')),
        pg_temp.file(16, jsonb_build_object('geo_token',
            pg_temp.tok('{"v":1,"at":"2026-12-11T10:07:30Z","country":"IN","lat":"18.6","lon":"73.8","org":"Bharti Airtel"}')))))$$,
    '[21] one message with good, bad and garbage tokens goes through');
select lives_ok($$select pg_temp.post(3, jsonb_build_array(pg_temp.file(14, jsonb_build_object(
        'location_mocked', true, 'geo_token', pg_temp.vec(), 'latitude', 26.8467, 'longitude', 80.9462))))$$,
    '[22] a second message (mocked and far)');
reset role;
select is((select count(*)::int from public.evidence where case_id = '68300000-0000-4000-8000-000000000001'), 16,
    '[23] every file is stored, whatever its token');
select ok((select location_mocked and network_at is null and network_distance_km is null and not network_far
             from pg_temp.chk(1)), '[24] mocked without token: mocked, no network data');
select ok((select not location_mocked and network_at = '2026-12-11T10:00:00Z' and network_country = 'IN'
                  and network_region = 'Maharashtra' and network_city = 'Pune' and network_org = 'Reliance Jio'
                  and network_lat = 18.52 and network_lon = 73.85 from pg_temp.chk(2)),
    '[25] valid token: network fields stored');
select ok((select network_distance_km between 0.1 and 2 and not network_far from pg_temp.chk(2)),
    '[26] ... distance about 0.7 km, not far');
select ok((select network_distance_km between 1170 and 1185 and network_far and not location_mocked from pg_temp.chk(3)),
    '[27] GPS in Lucknow vs network in Pune: ~1177 km, far');
select ok((select network_far and network_country = 'US' and network_distance_km is null and network_lat is null
             from pg_temp.chk(4)),
    '[28] foreign country without coordinates: far, no distance');
select ok(pg_temp.chk(5) is null and pg_temp.chk(6) is null and pg_temp.chk(7) is null,
    '[29] bad signature, garbage, v = 2: no row');
select ok(pg_temp.chk(8) is null, '[30] token more than 10 minutes from the shot: no row');
select ok((select location_mocked and network_at is null and not network_far from pg_temp.chk(9)),
    '[31] mocked with a bad token: mocked row, token ignored');
select ok(pg_temp.chk(10) is null, '[32] gallery file with location_mocked + valid token: no row (D18)');
select ok(pg_temp.chk(11) is null, '[33] camera file without GPS: no row');
select ok(pg_temp.chk(12) is null, '[34] location_mocked must be a JSON boolean');
select ok((select network_at is not null and not network_far from pg_temp.chk(15)), '[35] exactly 10 minutes: counted');
select ok((select network_org = 'Bharti Airtel' and network_distance_km between 5 and 15 and not network_far
             from pg_temp.chk(16)), '[36] token after the shot, coordinates as strings: distance computed');
select ok((select location_mocked and network_far and network_distance_km > 1000 from pg_temp.chk(14)),
    '[37] mocked and far on one file');
select is(pg_temp.nrows(), 8, '[38] eight check rows');

-- =====================================================================
-- [39-42] Replays and duplicates
-- =====================================================================
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select is(pg_temp.post(2, jsonb_build_array(pg_temp.file(1, '{"location_mocked": true}'))),
          (select id from public.case_messages where client_message_id = '68900000-0000-4000-8000-000000000002'),
    '[39] replay of a stored message returns it');
select lives_ok($$select pg_temp.post(4, jsonb_build_array(pg_temp.file(2, '{"location_mocked": true}')))$$,
    '[40] the same file in a new message (already stored) goes through');
reset role;
select is(pg_temp.nrows(), 8, '[41] replays write no row');
select ok(not (pg_temp.chk(2)).location_mocked, '[42] the stored row is not changed by a later claim');

-- =====================================================================
-- [43-44] Late path (task closed: private.post_field_files)
-- =====================================================================
insert into public.tasks (id, case_id, title, assignee_id)
values ('68400000-0000-4000-8000-000000000002', '68300000-0000-4000-8000-000000000001', 'Earlier visit', '68000000-0000-4000-8000-0000000000f1');
update public.tasks set status = 'completed' where id = '68400000-0000-4000-8000-000000000002';
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(5, jsonb_build_array(pg_temp.file(20,
        jsonb_build_object('device_captured_at', now(), 'location_mocked', true, 'geo_token', 'garbage'),
        '68400000-0000-4000-8000-000000000002')), '68400000-0000-4000-8000-000000000002')$$,
    '[43] late path stores the file');
reset role;
select ok((select location_mocked from pg_temp.chk(20)) and (select task_id from public.evidence where id = pg_temp.ev(20))
          = '68400000-0000-4000-8000-000000000002', '[44] late path: mocked row recorded');

-- =====================================================================
-- [45-50] Immutable; no direct writes
-- =====================================================================
select throws_ok($$update public.evidence_location_checks set location_mocked = false where evidence_id = pg_temp.ev(1)$$,
    '42501', 'Location checks cannot be edited', '[45] rows cannot be edited (trigger)');
select throws_ok($$delete from public.evidence_location_checks where evidence_id = pg_temp.ev(1)$$,
    '42501', 'Location checks cannot be deleted', '[46] rows cannot be deleted (trigger)');
select pg_temp.as_user('68000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.evidence_location_checks (evidence_id, case_id, location_mocked)
                   values (pg_temp.ev(12), '68300000-0000-4000-8000-000000000001', true)$$,
    '42501', null, '[47] office cannot insert');
select throws_ok($$update public.evidence_location_checks set network_far = false where evidence_id = pg_temp.ev(3)$$,
    '42501', null, '[48] office cannot update');
select throws_ok($$delete from public.evidence_location_checks where evidence_id = pg_temp.ev(3)$$,
    '42501', null, '[49] office cannot delete');
reset role;
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select throws_ok($$insert into public.evidence_location_checks (evidence_id, case_id, location_mocked)
                   values (pg_temp.ev(12), '68300000-0000-4000-8000-000000000001', false)$$,
    '42501', null, '[50] field cannot insert');
reset role;

-- =====================================================================
-- [51-56] Reads
-- =====================================================================
select pg_temp.as_user('68000000-0000-4000-8000-0000000000b1');
select is(pg_temp.nrows(), 9, '[51] office owner reads the nine rows');
select results_eq($$select mocked_count, far_count, pg_temp.sorted(mocked_evidence_ids), pg_temp.sorted(far_evidence_ids)
                      from public.case_location_flags('68300000-0000-4000-8000-000000000001')$$,
    $$select 4, 3, pg_temp.ids(array[1, 9, 14, 20]), pg_temp.ids(array[3, 4, 14])$$,
    '[52] office owner: 4 mocked, 3 far, with their ids');
reset role;
select pg_temp.as_user('68000000-0000-4000-8000-0000000000c1');
select is((select mocked_count + far_count from public.case_location_flags('68300000-0000-4000-8000-000000000001')), 7,
    '[53] orchestrator reads the counts');
reset role;
select pg_temp.as_user('68000000-0000-4000-8000-0000000000b2');
select results_eq($$select pg_temp.nrows(), mocked_count, far_count, mocked_evidence_ids, far_evidence_ids
                      from public.case_location_flags('68300000-0000-4000-8000-000000000001')$$,
    $$select 0, 0, 0, '{}'::uuid[], '{}'::uuid[]$$, '[54] office out of scope: no row, zero counts');
reset role;
select pg_temp.as_user('68000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.evidence_location_checks), 0, '[55] field operator on the case reads no row');
select results_eq($$select mocked_count, far_count, mocked_evidence_ids, far_evidence_ids
                      from public.case_location_flags('68300000-0000-4000-8000-000000000001')$$,
    $$select 0, 0, '{}'::uuid[], '{}'::uuid[]$$, '[56] field operator: zero counts, no ids');

-- =====================================================================
-- [57-60] Only files in use are counted
-- =====================================================================
select lives_ok($$select public.delete_own_evidence(pg_temp.ev(1), gen_random_uuid())$$, '[57] operator deletes file 1');
select lives_ok($$select public.withdraw_message((select id from public.case_messages
                                                    where client_message_id = '68900000-0000-4000-8000-000000000003'))$$,
    '[58] operator withdraws the message of file 14');
reset role;
select pg_temp.as_user('68000000-0000-4000-8000-0000000000b1');
select results_eq($$select mocked_count, far_count, pg_temp.sorted(mocked_evidence_ids), pg_temp.sorted(far_evidence_ids)
                      from public.case_location_flags('68300000-0000-4000-8000-000000000001')$$,
    $$select 2, 2, pg_temp.ids(array[9, 20]), pg_temp.ids(array[3, 4])$$,
    '[59] deleted and withdrawn files are not counted');
select is(pg_temp.nrows(), 9, '[60] their rows are kept');
reset role;

-- =====================================================================
-- [61-62] The writer ignores what it must not record
-- =====================================================================
select lives_ok($$select private.record_location_check(pg_temp.ev(10), '{"location_mocked": true}'),
                         private.record_location_check(null, '{"location_mocked": true}'),
                         private.record_location_check(pg_temp.ev(12), '"not an object"')$$,
    '[61] direct calls with a gallery file, no id, a non-object item raise nothing');
select ok(pg_temp.chk(10) is null and pg_temp.chk(12) is null, '[62] ... and record nothing');

select is((private.verify_geo_token(pg_temp.vec() || '=') ->> 'city'), 'Pune', '[63] a padded signature is accepted');

select * from finish();
rollback;
