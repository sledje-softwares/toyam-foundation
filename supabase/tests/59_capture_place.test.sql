-- D79 location line (20261208100000_capture_place.sql): evidence.capture_place / capture_time_source are taken from
-- the file objects of post_thread_message (open task and late path), cleaned (never refused), immutable and checked
-- on the table; insurer attachments take the EXIF location recorded by the intake function (service role only,
-- set once) at evidence insert; field users read the columns of the files they can see, never others'.
-- Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

-- ---------------------------------------------------------------------
-- Fixture (prefix 59): b1 office (owns C1), f1 field (task T1 on C1), f2 field (no task on C1).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','59000000-0000-4000-8000-0000000000b1','authenticated','authenticated','cp-off1@example.com',null,'{"role":"office","full_name":"CP Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','59000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919859000001','{"role":"field","full_name":"CP Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','59000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919859000002','{"role":"field","full_name":"CP Field 2"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('59100000-0000-4000-8000-000000000001', 'Place Insurer', 'CPI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('59300000-0000-4000-8000-000000000001', '59100000-0000-4000-8000-000000000001', 'CP-1', 'motor', '59000000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('59400000-0000-4000-8000-000000000001', '59300000-0000-4000-8000-000000000001', 'Spot visit', '59000000-0000-4000-8000-0000000000f1');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select e.id from public.evidence e where e.case_id = '59300000-0000-4000-8000-000000000001' and e.sha256 = pg_temp.sha(p_n) $$;
-- one photo of task p_task (source, file n, extra keys)
create function pg_temp.file(p_source text, p_n int, p_extra jsonb default '{}',
                             p_task text default '59400000-0000-4000-8000-000000000001') returns jsonb language sql as $$
    select jsonb_build_object('evidence_type', 'photo', 'capture_source', p_source, 'sha256', pg_temp.sha(p_n),
               'mime_type', 'image/jpeg', 'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
               'storage_path', 'cases/59300000-0000-4000-8000-000000000001/tasks/' || p_task || '/' || pg_temp.sha(p_n) || '.jpg') || p_extra $$;
create function pg_temp.post(p_n int, p_items jsonb, p_task text default '59400000-0000-4000-8000-000000000001') returns uuid
language sql as $$
    select public.post_thread_message('59300000-0000-4000-8000-000000000001',
        ('59900000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid, 'media', null, p_task::uuid, null, p_items) $$;
grant execute on function pg_temp.sha(int), pg_temp.ev(int), pg_temp.file(text, int, jsonb, text), pg_temp.post(int, jsonb, text)
    to authenticated;

-- =====================================================================
-- [1-6] Columns, checks, helpers
-- =====================================================================
select has_column('public', 'evidence', 'capture_place', '[1] evidence.capture_place exists');
select col_type_is('public', 'evidence', 'capture_place', 'text', '[2] ... as text');
select has_column('public', 'evidence', 'capture_time_source', '[3] evidence.capture_time_source exists');
select is(private.clean_capture_place(E'  Hazratganj,\n\tLucknow  '), 'Hazratganj, Lucknow', '[4] clean: controls and spaces collapsed');
select is(private.clean_capture_place('   '), null, '[5] clean: blank -> null');
select is(char_length(private.clean_capture_place(repeat('ab ', 100))), 160, '[6] clean: cut at 160');

-- =====================================================================
-- [7-16] Open task path
-- =====================================================================
select pg_temp.as_user('59000000-0000-4000-8000-0000000000f1');
-- 1 camera with place + shutter, 2 gallery with EXIF GPS + exif time, 3 older APK (no keys),
-- 4 gallery claiming 'shutter', 5 bogus source, 6 long place with controls, 7 share with file time
select lives_ok($$select pg_temp.post(1, jsonb_build_array(
        pg_temp.file('camera', 1, '{"latitude":26.8467,"longitude":80.9462,"capture_place":"Hazratganj, Lucknow","capture_time_source":"shutter"}'),
        pg_temp.file('gallery', 2, '{"latitude":19.07,"longitude":72.87,"capture_time_source":"exif"}'),
        pg_temp.file('camera', 3),
        pg_temp.file('gallery', 4, '{"capture_time_source":"shutter"}'),
        pg_temp.file('camera', 5, '{"capture_time_source":"sundial","capture_place":""}'),
        pg_temp.file('camera', 6, jsonb_build_object('capture_place', E'A\u0001B ' || repeat('x', 300))),
        pg_temp.file('share', 7, '{"capture_time_source":"file"}')))$$, '[7] files with and without the D79 keys are stored');
reset role;
select is((select capture_place from public.evidence where id = pg_temp.ev(1)), 'Hazratganj, Lucknow', '[8] place stored');
select is((select capture_time_source from public.evidence where id = pg_temp.ev(1)), 'shutter', '[9] shutter stored for a camera file');
select ok((select latitude = 19.07 and longitude = 72.87 and capture_time_source = 'exif' from public.evidence where id = pg_temp.ev(2)),
    '[10] gallery EXIF GPS and exif time stored');
select ok((select capture_place is null and capture_time_source is null from public.evidence where id = pg_temp.ev(3)),
    '[11] older APK: both null');
select is((select capture_time_source from public.evidence where id = pg_temp.ev(4)), null, '[12] shutter refused for a gallery file (null)');
select ok((select capture_place is null and capture_time_source is null from public.evidence where id = pg_temp.ev(5)),
    '[13] unknown source and empty place: null');
select is((select capture_place from public.evidence where id = pg_temp.ev(6)), 'A B ' || repeat('x', 156), '[14] long place cleaned and cut');
select is((select capture_time_source from public.evidence where id = pg_temp.ev(7)), 'file', '[15] file time source stored');
select is((select count(*)::int from public.evidence where case_id = '59300000-0000-4000-8000-000000000001'), 7, '[16] seven files');

-- =====================================================================
-- [17-19] Late path (task closed: private.post_field_files)
-- =====================================================================
insert into public.tasks (id, case_id, title, assignee_id)
values ('59400000-0000-4000-8000-000000000002', '59300000-0000-4000-8000-000000000001', 'Earlier visit', '59000000-0000-4000-8000-0000000000f1');
update public.tasks set status = 'completed' where id = '59400000-0000-4000-8000-000000000002';
select pg_temp.as_user('59000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(20, jsonb_build_array(pg_temp.file('camera', 20,
        jsonb_build_object('device_captured_at', now(), 'capture_place', 'Gomti Nagar, Lucknow', 'capture_time_source', 'shutter'),
        '59400000-0000-4000-8000-000000000002')), '59400000-0000-4000-8000-000000000002')$$, '[17] late path stores the file');
reset role;
select is((select capture_place from public.evidence where id = pg_temp.ev(20) and task_id = '59400000-0000-4000-8000-000000000002'),
    'Gomti Nagar, Lucknow', '[18] late path: place stored');
select is((select capture_time_source from public.evidence where id = pg_temp.ev(20)), 'shutter', '[19] late path: time source stored');

-- =====================================================================
-- [20-25] Immutable; table checks
-- =====================================================================
select throws_ok($$update public.evidence set capture_place = 'Elsewhere' where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[20] capture_place cannot change');
select throws_ok($$update public.evidence set capture_place = 'Later' where id = pg_temp.ev(3)$$,
    '42501', 'Evidence core fields are immutable', '[21] ... nor be set later');
select throws_ok($$update public.evidence set capture_time_source = 'exif' where id = pg_temp.ev(3)$$,
    '42501', 'Evidence core fields are immutable', '[22] capture_time_source cannot be set later');
select pg_temp.as_user('59000000-0000-4000-8000-0000000000b1');
select throws_ok($$update public.evidence set capture_place = null, relevance = 'relevant' where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[23] staff cannot clear it with a relevance change');
reset role;
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by, capture_place)
                   values ('59300000-0000-4000-8000-000000000001', 'photo', 'camera', 'x.jpg', 'image/jpeg', pg_temp.sha(40),
                           '59000000-0000-4000-8000-0000000000f1', E'a\nb')$$,
    '23514', null, '[24] table check: no control characters');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by, capture_time_source)
                   values ('59300000-0000-4000-8000-000000000001', 'photo', 'camera', 'x.jpg', 'image/jpeg', pg_temp.sha(41),
                           '59000000-0000-4000-8000-0000000000f1', 'sundial')$$,
    '23514', null, '[25] table check: time source values');

-- =====================================================================
-- [26-28] Reads: the operator who sent the files sees the columns; another operator sees no row
-- =====================================================================
select pg_temp.as_user('59000000-0000-4000-8000-0000000000f1');
select is((select capture_place from public.evidence where id = pg_temp.ev(1)), 'Hazratganj, Lucknow', '[26] field: own file place readable');
select pg_temp.as_user('59000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where case_id = '59300000-0000-4000-8000-000000000001'), 0, '[27] other field user: no rows');
select pg_temp.as_user('59000000-0000-4000-8000-0000000000b1');
select is((select capture_place from public.evidence where id = pg_temp.ev(1)), 'Hazratganj, Lucknow', '[28] office in scope: readable');
reset role;

-- =====================================================================
-- [29-34] record_attachment_location: service role only, validated, set once
-- =====================================================================
select ok(not has_function_privilege('authenticated', 'public.record_attachment_location(text, double precision, double precision, timestamptz)', 'execute'),
    '[29] authenticated cannot record attachment locations');
select ok(not has_function_privilege('anon', 'public.record_attachment_location(text, double precision, double precision, timestamptz)', 'execute'),
    '[30] anon cannot either');
set local role service_role;
select is(public.record_attachment_location(pg_temp.sha(50), 28.6139, 77.2090, '2026-12-06T08:00:00Z'), true, '[31] service role records a location');
select is(public.record_attachment_location(pg_temp.sha(50), 1, 2, null), false, '[32] second call for the same file keeps the first');
select throws_ok($$select public.record_attachment_location('ABC', 1, 2)$$, '22023', null, '[33] bad hash refused');
select throws_ok($$select public.record_attachment_location(pg_temp.sha(51), 0, 0)$$, '22023', null, '[34] 0,0 refused');
select public.record_attachment_location(pg_temp.sha(52), 12.97, 77.59, '1999-01-01T00:00:00Z');
reset role;

-- =====================================================================
-- [35-40] Insurer attachment evidence takes the recorded EXIF location at insert
-- =====================================================================
insert into public.emails (id, gmail_message_id, from_address, received_at, case_id)
values ('59600000-0000-4000-8000-000000000001', 'cp-msg-1', 'claims@insurer.example', now(), '59300000-0000-4000-8000-000000000001');
insert into public.email_attachments (id, email_id, filename, storage_path, sha256)
values ('59700000-0000-4000-8000-000000000050', '59600000-0000-4000-8000-000000000001', 'spot.jpg', 'emails/att/a.jpg', pg_temp.sha(50)),
       ('59700000-0000-4000-8000-000000000052', '59600000-0000-4000-8000-000000000001', 'old.jpg',  'emails/att/b.jpg', pg_temp.sha(52)),
       ('59700000-0000-4000-8000-000000000053', '59600000-0000-4000-8000-000000000001', 'none.jpg', 'emails/att/c.jpg', pg_temp.sha(53));
insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, sha256, email_attachment_id)
select '59300000-0000-4000-8000-000000000001', 'photo', 'email_attachment', 'supabase', a.storage_path, 'image/jpeg', a.sha256, a.id
  from public.email_attachments a where a.email_id = '59600000-0000-4000-8000-000000000001';
select ok((select latitude = 28.6139 and longitude = 77.2090 from public.evidence where id = pg_temp.ev(50)), '[35] attachment GPS copied');
select ok((select device_captured_at = '2026-12-06T08:00:00Z'::timestamptz and capture_time_source = 'exif' from public.evidence where id = pg_temp.ev(50)),
    '[36] attachment EXIF time copied as exif');
select ok((select latitude = 12.97 and device_captured_at is null and capture_time_source is null from public.evidence where id = pg_temp.ev(52)),
    '[37] implausible EXIF time dropped, GPS kept');
select ok((select latitude is null and capture_time_source is null from public.evidence where id = pg_temp.ev(53)),
    '[38] attachment without a recorded location: nothing');
-- a field file with the same hash as a recorded attachment is not touched (camera / gallery keep what the phone sent)
set local role service_role;
select public.record_attachment_location(pg_temp.sha(54), 10, 20);
reset role;
select pg_temp.as_user('59000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(60, jsonb_build_array(pg_temp.file('gallery', 54)))$$, '[39] a gallery file posts');
reset role;
select ok((select latitude is null from public.evidence where id = pg_temp.ev(54)), '[40] phone files never take attachment locations');

select * from finish();
rollback;
