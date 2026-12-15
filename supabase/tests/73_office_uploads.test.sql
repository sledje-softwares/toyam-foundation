-- D92 office uploads (20261216100000_office_uploads.sql): office_upload_target and post_office_files. Scope (owner,
-- orchestrator; not another office user, not a field operator), closed cases refused, visibility per upload, category
-- label, copies and poster frame, duplicates named, idempotent retry. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(37);

-- Fixture (prefix 73): b1 office (owns C1, closed C3), b2 office (owns C2), c1 orchestrator, f1 field (task on C1).
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','73000000-0000-4000-8000-0000000000b1','authenticated','authenticated','ou-off1@example.com',null,'{"role":"office","full_name":"OU Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','73000000-0000-4000-8000-0000000000b2','authenticated','authenticated','ou-off2@example.com',null,'{"role":"office","full_name":"OU Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','73000000-0000-4000-8000-0000000000c1','authenticated','authenticated','ou-orch@example.com',null,'{"role":"orchestrator","full_name":"OU Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','73000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919873000001','{"role":"field","full_name":"OU Field 1"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('73100000-0000-4000-8000-000000000001', 'OU Insurer', 'OUI', 10);
insert into public.evidence_categories (id, code, name) values
 ('73200000-0000-4000-8000-000000000001', 'ou_rc', 'OU RC copy');
insert into public.evidence_categories (id, code, name, is_active) values
 ('73200000-0000-4000-8000-000000000002', 'ou_old', 'OU Old', false);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('73300000-0000-4000-8000-000000000001', '73100000-0000-4000-8000-000000000001', 'OU-1', 'motor', '73000000-0000-4000-8000-0000000000b1'),
 ('73300000-0000-4000-8000-000000000002', '73100000-0000-4000-8000-000000000001', 'OU-2', 'motor', '73000000-0000-4000-8000-0000000000b2'),
 ('73300000-0000-4000-8000-000000000003', '73100000-0000-4000-8000-000000000001', 'OU-3', 'motor', '73000000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('73400000-0000-4000-8000-000000000001', '73300000-0000-4000-8000-000000000001', 'Spot visit', '73000000-0000-4000-8000-0000000000f1');
set local session_replication_role = replica;
update public.cases set status = 'closed' where id = '73300000-0000-4000-8000-000000000003';
set local session_replication_role = origin;

create temp table t_res (k text primary key, j jsonb) on commit drop;
grant all on t_res to authenticated;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', '73000000-0000-4000-8000-0000000000' || p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.c(p_n int) returns uuid language sql as $$ select ('73300000-0000-4000-8000-00000000000' || p_n)::uuid $$;
create function pg_temp.file(p_n int, p_mime text default 'image/jpeg', p_ext text default 'jpg', p_extra jsonb default '{}', p_case int default 1)
returns jsonb language sql as $$
    select jsonb_build_object('sha256', pg_temp.sha(p_n), 'mime_type', p_mime, 'size_bytes', 1000,
               'original_filename', 'file ' || p_n || '.' || p_ext, 'device_captured_at', '2026-12-11T10:03:00Z',
               'capture_time_source', 'file',
               'storage_path', 'cases/' || pg_temp.c(p_case) || '/files/' || pg_temp.sha(p_n) || '.' || p_ext) || p_extra $$;
create function pg_temp.copy(p_n int, p_w int, p_copy int) returns jsonb language sql as $$
    select jsonb_build_object('width', p_w, 'sha256', pg_temp.sha(p_copy), 'size_bytes', 500, 'pixel_width', p_w, 'pixel_height', p_w / 2,
               'storage_path', 'derived/' || pg_temp.c(1) || '/' || pg_temp.sha(p_n) || '/w' || p_w || '-' || pg_temp.sha(p_copy) || '.jpg') $$;
create function pg_temp.post(p_m int, p_items jsonb, p_vis text default 'staff', p_cat uuid default null, p_note text default null, p_case int default 1)
returns jsonb language sql as $$
    select public.post_office_files(pg_temp.c(p_case), ('73900000-0000-4000-8000-0000000000' || lpad(p_m::text, 2, '0'))::uuid,
                                    p_items, p_vis, p_cat, p_note) $$;
create function pg_temp.keep(p_k text, p_j jsonb) returns jsonb language sql as $$
    insert into t_res (k, j) values (p_k, p_j) on conflict (k) do update set j = excluded.j returning j $$;
create function pg_temp.r(p_k text) returns jsonb language sql stable as $$ select j from t_res where k = p_k $$;
create function pg_temp.ev(p_n int) returns public.evidence language sql as $$
    select e from public.evidence e where e.case_id = pg_temp.c(1) and e.sha256 = pg_temp.sha(p_n) $$;

-- [1-3] grants
select ok(not has_function_privilege('anon', 'public.post_office_files(uuid, uuid, jsonb, text, uuid, text)', 'execute')
          and not has_function_privilege('anon', 'public.office_upload_target(uuid, text[])', 'execute'), '[1] anon holds neither');
select ok(has_function_privilege('authenticated', 'public.post_office_files(uuid, uuid, jsonb, text, uuid, text)', 'execute'), '[2] signed-in users may call');
select ok(not has_function_privilege('authenticated', 'private.require_office_upload(uuid)', 'execute'), '[3] the scope helper is closed');

-- [4-11] scope
select pg_temp.as_user('b1');
select is(public.office_upload_target(pg_temp.c(1), array[pg_temp.sha(1)]),
    jsonb_build_object('case_id', pg_temp.c(1), 'stored_sha256', '[]'::jsonb), '[4] the owner may upload; nothing stored yet');
select throws_ok($$select public.office_upload_target(pg_temp.c(2), array[pg_temp.sha(1)])$$, '42501', null, '[5] not on a colleague''s case');
select throws_ok($$select pg_temp.post(1, jsonb_build_array(pg_temp.file(1, p_case => 2)), p_case => 2)$$, '42501', null, '[6] ... nor record files there');
select throws_ok($$select public.office_upload_target(pg_temp.c(3), array[pg_temp.sha(1)])$$, '55000', null, '[7] a closed case takes no files');
select throws_ok($$select pg_temp.post(1, jsonb_build_array(pg_temp.file(1, p_case => 3)), p_case => 3)$$, '55000', null, '[8] ... in the second call either');
select throws_ok($$select public.office_upload_target(pg_temp.c(1), array['xyz'])$$, '22023', null, '[9] hashes are checked');
select pg_temp.as_user('f1');
select throws_ok($$select public.office_upload_target(pg_temp.c(1), array[pg_temp.sha(1)])$$, '42501', null, '[10] a field operator cannot use it');
select throws_ok($$select pg_temp.post(1, jsonb_build_array(pg_temp.file(1)))$$, '42501', null, '[11] ... on their own case either');

-- [12-21] a staff-only upload with a photo (copies, GPS), a video (frame, media), a Word file, category and note
select pg_temp.as_user('b1');
select lives_ok($$select pg_temp.keep('a', pg_temp.post(2, jsonb_build_array(
    pg_temp.file(1, p_extra => jsonb_build_object('latitude', 18.52, 'longitude', 73.85, 'capture_time_source', 'exif',
                                                  'copies', jsonb_build_array(pg_temp.copy(1, 512, 51), pg_temp.copy(1, 1024, 52)))),
    pg_temp.file(2, 'video/mp4', 'mp4', jsonb_build_object('media', '{"duration_ms": 8000, "width": 1280, "height": 720}'::jsonb,
                                                           'copies', jsonb_build_array(pg_temp.copy(2, 512, 53)))),
    pg_temp.file(3, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx')),
    'staff', '73200000-0000-4000-8000-000000000001', '  From the garage on WhatsApp '))$$, '[12] upload goes through');
select is(jsonb_array_length(pg_temp.r('a') -> 'added'), 3, '[13] three files added');
select is((select array[m.kind::text, m.visibility, m.body, m.sender_id::text] from public.case_messages m where m.id = (pg_temp.r('a') ->> 'message_id')::uuid),
    array['media', 'staff', 'From the garage on WhatsApp', '73000000-0000-4000-8000-0000000000b1'], '[14] one staff-only message with the note');
select is((select array_agg(distinct e.capture_source::text || ' ' || e.evidence_type::text order by e.capture_source::text || ' ' || e.evidence_type::text) from public.evidence e where e.case_id = pg_temp.c(1)),
    array['web_upload document', 'web_upload photo', 'web_upload video'], '[15] types follow the mime type');
select is((select array[(pg_temp.ev(1)).latitude::text, (pg_temp.ev(1)).capture_time_source, (pg_temp.ev(1)).captured_by::text]),
    array['18.52', 'exif', '73000000-0000-4000-8000-0000000000b1'], '[16] EXIF position and uploader kept');
select is((pg_temp.ev(2)).media_info ->> 'duration_ms', '8000', '[17] video length kept');
select is((select count(*)::int from public.evidence_derivatives d join public.evidence e on e.id = d.evidence_id where e.case_id = pg_temp.c(1)), 3,
    '[18] both photo copies and the poster frame are recorded');
select is((select count(*)::int from public.evidence_labels l join public.evidence e on e.id = l.evidence_id
            where e.case_id = pg_temp.c(1) and l.source = 'human' and l.is_active and l.category_id = '73200000-0000-4000-8000-000000000001'), 3,
    '[19] the chosen category is a human label on every file');
select is(public.office_upload_target(pg_temp.c(1), array[pg_temp.sha(1), pg_temp.sha(9)]) -> 'stored_sha256',
    jsonb_build_array(pg_temp.sha(1)), '[20] stored files are named');
reset role;
select is((select count(*)::int from public.processing_jobs j where j.evidence_id = (pg_temp.ev(1)).id and j.stage = 'label' and j.status = 'queued'), 1,
    '[21] the photo waits for the labeller like any other');

-- [22-26] visibility
select pg_temp.as_user('f1');
select is((select count(*)::int from public.evidence where case_id = pg_temp.c(1)), 0, '[22] the operator sees nothing of a staff-only upload');
select is((select count(*)::int from public.evidence_derivatives), 0, '[23] ... nor its copies');
select pg_temp.as_user('c1');
select lives_ok($$select pg_temp.keep('b', pg_temp.post(3, jsonb_build_array(pg_temp.file(4, 'application/pdf', 'pdf')), 'all'))$$, '[24] an orchestrator shares a PDF');
select pg_temp.as_user('f1');
select is((select array_agg(sha256::text) from public.evidence where case_id = pg_temp.c(1)), array[pg_temp.sha(4)], '[25] the operator sees the shared file only');
select is((select count(*)::int from public.case_messages where id = (pg_temp.r('b') ->> 'message_id')::uuid), 1, '[26] ... and its message');

-- [27-32] duplicates and retries
select pg_temp.as_user('b1');
select is(pg_temp.post(2, jsonb_build_array(pg_temp.file(1))) -> 'message_id', pg_temp.r('a') -> 'message_id', '[27] a retry answers with the stored message');
select is((select count(*)::int from public.evidence where case_id = pg_temp.c(1)), 4, '[28] ... and stores nothing again');
select is(pg_temp.keep('d', pg_temp.post(4, jsonb_build_array(pg_temp.file(1), pg_temp.file(5)))) -> 'already_there',
    jsonb_build_array(pg_temp.sha(1)), '[29] a file the case holds is skipped and named');
select is(jsonb_array_length(pg_temp.r('d') -> 'added'), 1, '[30] ... the new one is added');
select is(pg_temp.post(5, jsonb_build_array(pg_temp.file(1))) -> 'message_id', 'null'::jsonb, '[31] only known files: no message');
select pg_temp.as_user('c1');
select throws_ok($$select pg_temp.post(2, jsonb_build_array(pg_temp.file(6)))$$, '42501', null, '[32] someone else''s client_message_id is refused');

-- [33-37] bad input changes nothing
select pg_temp.as_user('b1');
select throws_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.file(6, 'text/html', 'html')))$$, '22023', null, '[33] HTML is refused');
select throws_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.file(6, p_extra => jsonb_build_object('storage_path',
    'cases/' || pg_temp.c(2) || '/files/' || pg_temp.sha(6) || '.jpg'))))$$, '23514', null, '[34] a key under another case is refused');
select throws_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.file(6, p_extra => jsonb_build_object('copies', jsonb_build_array(pg_temp.copy(1, 512, 54))))))$$,
    '22023', null, '[35] a copy of another file is refused');
select throws_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.file(6)), 'everyone')$$, '22023', null, '[36] visibility is staff or all');
select throws_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.file(6)), 'staff', '73200000-0000-4000-8000-000000000002')$$, '22023', null, '[37] a category out of use is refused');
select * from finish();
rollback;
