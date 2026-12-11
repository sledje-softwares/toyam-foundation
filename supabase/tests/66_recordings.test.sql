-- D86 recordings (20261210100000_recordings_enum.sql, 20261210110000_recordings.sql): parts carry recording_id /
-- recording_part / duration (insert only, item checks, one uploader / task / type per recording); crop saves
-- (set_recording_crops: field only, own recording, open task or late window, crop list rules, idempotent, final
-- after the cut job started); cropped-out parts are not in use (RLS, checklist, upload count, comments, OCR /
-- video label wanted, removed helper, report readers); append-only crops; the cut job (waiting +48 h, hourly
-- queueing, newer save replaces it, claim, context, one crop file each, erase only after every crop file,
-- set-once erase state, done, failure + notification + retry); RLS readers. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(129);

-- ---------------------------------------------------------------------
-- Fixture (prefix 66): b1 office (owns C1), b2 office (owns C2), o1 orchestrator; f1 field (T1 on C1), f2 field
-- (T2 on C1), f3 field (T3 on C1). Category on checklist item I1 of T1; item I2 on T2.
-- Recordings of f1 on T1: R1 video (3 x 60 s, item I1), R2 audio (2 x 30 s); R3 video of f1 from media only;
-- R4 of f1 with parts 1 and 3 (incomplete); R5 of f3 on T3 (late window).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000b1','authenticated','authenticated','rec-off1@example.com',null,'{"role":"office","full_name":"REC Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000b2','authenticated','authenticated','rec-off2@example.com',null,'{"role":"office","full_name":"REC Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000c1','authenticated','authenticated','rec-orch@example.com',null,'{"role":"orchestrator","full_name":"REC Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919866000001','{"role":"field","full_name":"REC Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919866000002','{"role":"field","full_name":"REC Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','66000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919866000003','{"role":"field","full_name":"REC Field 3"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('66100000-0000-4000-8000-000000000001', 'REC Insurer', 'RCI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('66300000-0000-4000-8000-000000000001', '66100000-0000-4000-8000-000000000001', 'RC-1', 'motor', '66000000-0000-4000-8000-0000000000b1'),
       ('66300000-0000-4000-8000-000000000002', '66100000-0000-4000-8000-000000000001', 'RC-2', 'motor', '66000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id)
values ('66400000-0000-4000-8000-000000000001', '66300000-0000-4000-8000-000000000001', 'Statement', '66000000-0000-4000-8000-0000000000f1'),
       ('66400000-0000-4000-8000-000000000002', '66300000-0000-4000-8000-000000000001', 'Spot visit', '66000000-0000-4000-8000-0000000000f2'),
       ('66400000-0000-4000-8000-000000000003', '66300000-0000-4000-8000-000000000001', 'Garage visit', '66000000-0000-4000-8000-0000000000f3');
insert into public.evidence_categories (id, code, name)
values ('66500000-0000-4000-8000-000000000001', 'rec_statement', 'REC statement');
insert into public.task_checklist_items (id, task_id, position, description, category_id)
values ('66600000-0000-4000-8000-000000000001', '66400000-0000-4000-8000-000000000001', 1, 'Driver statement', '66500000-0000-4000-8000-000000000001'),
       ('66600000-0000-4000-8000-000000000002', '66400000-0000-4000-8000-000000000002', 1, 'Spot photos', null);

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.cid(p_n int) returns uuid language sql as $$
    select ('66900000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.ccid(p_n int) returns uuid language sql as $$
    select ('66800000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.rec(p_n int) returns uuid language sql as $$
    select ('66700000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
-- ids read as the table owner (RLS would hide rows from the caller)
create temp table t_ev (sha256 text primary key, id uuid not null);
grant select on t_ev to authenticated, service_role;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select coalesce((select t.id from t_ev t where t.sha256 = pg_temp.sha(p_n)),
                    (select e.id from public.evidence e where e.sha256 = pg_temp.sha(p_n))) $$;
-- one recording part item on T1 of C1 (other task / case via arguments)
create function pg_temp.part(p_n int, p_rec uuid, p_part int, p_dur int, p_type text default 'video',
                             p_task text default '66400000-0000-4000-8000-000000000001',
                             p_item text default null) returns jsonb language sql as $$
    select jsonb_strip_nulls(jsonb_build_object(
               'evidence_type', p_type, 'capture_source', 'camera', 'sha256', pg_temp.sha(p_n),
               'mime_type', case p_type when 'video' then 'video/mp4' when 'audio' then 'audio/mp4' else 'image/jpeg' end,
               'size_bytes', 1000, 'device_captured_at', now(),
               'storage_path', 'cases/66300000-0000-4000-8000-000000000001/tasks/' || p_task || '/' || pg_temp.sha(p_n)
                               || case p_type when 'video' then '.mp4' when 'audio' then '.m4a' else '.jpg' end,
               'recording_id', p_rec, 'recording_part', p_part, 'duration_ms', p_dur, 'checklist_item_id', p_item)) $$;
create function pg_temp.post(p_msg int, p_items jsonb, p_task text default '66400000-0000-4000-8000-000000000001') returns uuid
language sql as $$
    select public.post_thread_message('66300000-0000-4000-8000-000000000001', pg_temp.cid(p_msg), 'media', null,
                                      p_task::uuid, null, p_items) $$;
create function pg_temp.crop(p_rec int, p_crops jsonb, p_n int) returns jsonb language sql as $$
    select public.set_recording_crops(pg_temp.rec(p_rec), p_crops, pg_temp.ccid(p_n)) $$;
create function pg_temp.job(p_rec int) returns uuid language sql as $$
    select j.id from public.recording_cut_jobs j where j.recording_id = pg_temp.rec(p_rec) $$;
grant execute on function pg_temp.sha(int), pg_temp.cid(int), pg_temp.ccid(int), pg_temp.rec(int), pg_temp.ev(int),
    pg_temp.part(int, uuid, int, int, text, text, text), pg_temp.post(int, jsonb, text), pg_temp.crop(int, jsonb, int),
    pg_temp.job(int) to authenticated, service_role;

-- =====================================================================
-- [1-10] Schema
-- =====================================================================
select ok('recording_cut' = any (enum_range(null::public.capture_source)::text[]), '[1] capture_source recording_cut exists');
select has_column('public', 'evidence', 'recording_id', '[2] evidence.recording_id');
select has_column('public', 'evidence', 'cropped_out_at', '[3] evidence.cropped_out_at');
select has_column('public', 'evidence', 'content_erased_at', '[4] evidence.content_erased_at');
select ok((select relrowsecurity from pg_class where oid = 'public.recording_crops'::regclass), '[5] RLS on recording_crops');
select ok((select relrowsecurity from pg_class where oid = 'public.recording_cut_jobs'::regclass), '[6] RLS on recording_cut_jobs');
select ok(not has_function_privilege('authenticated', 'public.record_recording_cut_file(uuid, text, int, jsonb)', 'execute')
          and not has_function_privilege('authenticated', 'public.erase_recording_parts(uuid, text)', 'execute')
          and not has_function_privilege('authenticated', 'public.claim_recording_cut_jobs(int, text, int)', 'execute')
          and has_function_privilege('service_role', 'public.erase_recording_parts(uuid, text)', 'execute'),
    '[7] runner RPCs: service role only');
select is((select schedule from cron.job where jobname = 'recording-cut-queue'), '23 * * * *', '[8] hourly pg_cron job recording-cut-queue');
select ok((select prosrc ~ 'recording_cut_jobs' from pg_proc where oid = 'private.wake_pipeline()'::regprocedure),
    '[9] wake_pipeline also looks at recording cut jobs');
select ok((select bool_and(prosrc ~ 'cropped_out_at is null') from pg_proc
            where oid in ('public.prepare_report_version(uuid)'::regprocedure, 'private.report_annexures_validate()'::regprocedure,
                          'private.report_file_placement(uuid, uuid)'::regprocedure)),
    '[10] report readers leave cropped-out parts out');

-- =====================================================================
-- [11-30] Parts: stored with the recording keys; item and cross-row checks; insert only
-- =====================================================================
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(1, jsonb_build_array(
        pg_temp.part(1, pg_temp.rec(1), 1, 60000, 'video', p_item => '66600000-0000-4000-8000-000000000001'),
        pg_temp.part(2, pg_temp.rec(1), 2, 60000, 'video', p_item => '66600000-0000-4000-8000-000000000001')))$$,
    '[11] f1 posts parts 1-2 of R1');
select lives_ok($$select pg_temp.post(2, jsonb_build_array(
        pg_temp.part(3, pg_temp.rec(1), 3, 60000, 'video', p_item => '66600000-0000-4000-8000-000000000001')))$$,
    '[12] ... and part 3 in another message');
select lives_ok($$select pg_temp.post(3, jsonb_build_array(pg_temp.part(4, pg_temp.rec(2), 1, 30000, 'audio'),
                                                          pg_temp.part(5, pg_temp.rec(2), 2, 30000, 'audio')))$$,
    '[13] f1 posts audio recording R2 (2 parts)');
select is((select string_agg(recording_part || ':' || recording_duration_ms, ',' order by recording_part)
             from public.evidence where recording_id = pg_temp.rec(1)), '1:60000,2:60000,3:60000', '[14] R1 parts stored with numbers and lengths');
select lives_ok($$select pg_temp.post(4, jsonb_build_array((pg_temp.part(6, pg_temp.rec(3), 1, null, 'video'))
        || jsonb_build_object('media', jsonb_build_object('duration_ms', 42000, 'width', 720, 'height', 1280, 'recorded_at', null,
                                                          'original_sha256', repeat('ab', 32), 'original_size_bytes', 1000,
                                                          'original_mime', 'video/mp4', 'transcoded', false))))$$,
    '[15] a video part without duration_ms but with media');
select is((select recording_duration_ms from public.evidence where sha256 = pg_temp.sha(6)), 42000, '[16] ... takes media.duration_ms');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, 1000) - 'recording_part'))$$,
    '22023', 'File 1: recording_id and recording_part are sent together', '[17] recording_id without recording_part');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, 1000) || '{"recording_id":"abc"}'))$$,
    '22023', 'File 1: recording_id must be a UUID', '[18] recording_id not a UUID');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 0, 1000)))$$,
    '22023', 'File 1: recording_part must be a whole number from 1 to 10000', '[19] part 0');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 10001, 1000)))$$,
    '22023', 'File 1: recording_part must be a whole number from 1 to 10000', '[20] part 10001');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, 1000, 'photo')))$$,
    '22023', 'File 1: only audio and video files can be recording parts', '[21] a photo cannot be a part');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, 1000) || '{"capture_source":"gallery"}'))$$,
    '22023', 'File 1: a recording part has capture_source camera', '[22] a gallery file cannot be a part');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, null, 'audio')))$$,
    '22023', 'File 1: a recording part needs duration_ms (1 to 3600000)', '[23] audio part without duration');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(9), 1, 0)))$$,
    '22023', 'File 1: duration_ms must be a whole number from 1 to 3600000', '[24] duration 0');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(1), 2, 1000)))$$,
    '23505', null, '[25] part number already used in the recording');
select throws_ok($$select pg_temp.post(10, jsonb_build_array(pg_temp.part(10, pg_temp.rec(1), 4, 1000, 'audio')))$$,
    '22023', 'This recording belongs to another operator, task or file type', '[26] other file type in the same recording');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f2');
select throws_ok($$select pg_temp.post(11, jsonb_build_array(pg_temp.part(11, pg_temp.rec(1), 5, 1000, 'video', '66400000-0000-4000-8000-000000000002')),
                                       '66400000-0000-4000-8000-000000000002')$$,
    '22023', 'This recording belongs to another operator, task or file type', '[27] another operator cannot add to R1');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes,
                                               sha256, captured_by, recording_id, recording_part, recording_duration_ms)
                  values ('66300000-0000-4000-8000-000000000001', '66400000-0000-4000-8000-000000000001', 'video', 'recording_cut',
                          'cases/66300000-0000-4000-8000-000000000001/tasks/66400000-0000-4000-8000-000000000001/' || pg_temp.sha(12) || '.mp4',
                          'video/mp4', 10, pg_temp.sha(12), '66000000-0000-4000-8000-0000000000b1', pg_temp.rec(1), 9, 1000)$$,
    '42501', 'Files made on the server are recorded by the pipeline only', '[28] staff cannot insert a recording_cut file');
reset role;
insert into t_ev select e.sha256, e.id from public.evidence e where e.case_id = '66300000-0000-4000-8000-000000000001';
select throws_ok($$update public.evidence set recording_part = 7 where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[29] recording_part is insert only');
select throws_ok($$update public.evidence set recording_duration_ms = 1 where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[30] recording_duration_ms is insert only');

-- =====================================================================
-- [31-34] State columns: only through the crop save / the erase
-- =====================================================================
select throws_ok($$update public.evidence set cropped_out_at = now() where id = pg_temp.ev(1)$$,
    '42501', 'Use set_recording_crops()', '[31] cropped_out_at cannot be written directly');
select throws_ok($$update public.evidence set content_erased_at = now(), content_erased_reason = 'operator_crop' where id = pg_temp.ev(1)$$,
    '42501', 'Recording parts are erased by the cut job only', '[32] content_erased_at cannot be written directly');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, sha256, captured_by)
                  values ('66300000-0000-4000-8000-000000000001', 'video', 'recording_cut',
                          'cases/66300000-0000-4000-8000-000000000001/files/' || pg_temp.sha(13) || '.mp4', pg_temp.sha(13),
                          '66000000-0000-4000-8000-0000000000f1')$$,
    '23514', null, '[33] a recording_cut file needs its recording keys (table check)');
select throws_ok($$update public.evidence set relevance = relevance, deleted_at = deleted_at, recording_id = gen_random_uuid() where id = pg_temp.ev(4)$$,
    '42501', 'Evidence core fields are immutable', '[34] recording_id is insert only');

-- in-use baselines before any crop
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '66600000-0000-4000-8000-000000000001'),
    3, '[35] checklist item I1 counts the 3 parts of R1');
select is(private.task_upload_count('66400000-0000-4000-8000-000000000001', '66000000-0000-4000-8000-0000000000f1'),
    6, '[36] f1 has 6 files in use on T1');
-- a 512 poster frame for parts 1 and 2 (video label wanted)
insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
select pg_temp.ev(n), 512, private.derivative_path('66300000-0000-4000-8000-000000000001', pg_temp.sha(n), 512, repeat('d' || n, 32)),
       repeat('d' || n, 32), 900, 512, 288
  from (values (1), (2)) v (n);

-- =====================================================================
-- [37-58] Crop list rules and who may crop
-- =====================================================================
select pg_temp.as_user('66000000-0000-4000-8000-0000000000b1');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000}]', 1)$$, 'not_field:%', '[37] office staff cannot crop');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f2');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000}]', 1)$$, 'recording_not_found:%', '[38] another operator cannot crop R1');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select throws_like($$select pg_temp.crop(50, '[{"start_ms":0,"end_ms":5000}]', 1)$$, 'recording_not_found:%', '[39] unknown recording');
select throws_like($$select public.set_recording_crops(pg_temp.rec(1), '[{"start_ms":0,"end_ms":5000}]', null)$$, 'bad_request:%', '[40] client_crop_id required');
select throws_like($$select pg_temp.crop(1, '[]', 1)$$, 'crops_count:%', '[41] no crops');
select throws_like($$select pg_temp.crop(1, (select jsonb_agg(jsonb_build_object('start_ms', g * 2000, 'end_ms', g * 2000 + 1000)) from generate_series(0, 20) g), 1)$$,
    'crops_count:%', '[42] 21 crops');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000},{"start_ms":4000,"end_ms":9000}]', 1)$$, 'crops_overlap:%', '[43] overlapping crops');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":10000,"end_ms":15000},{"start_ms":0,"end_ms":5000}]', 1)$$, 'crops_unsorted:%', '[44] crops out of order');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":999}]', 1)$$, 'crop_too_short:%', '[45] crop under 1 s');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":600001}]', 1)$$, 'crop_too_long:%', '[46] crop over 10 min');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":170000,"end_ms":180001}]', 1)$$, 'crop_outside_recording:%', '[47] crop past the end');
select throws_like($$select pg_temp.crop(1, jsonb_build_array(jsonb_build_object('start_ms', 0, 'end_ms', 5000, 'name', repeat('n', 81))), 1)$$,
    'crop_name_too_long:%', '[48] name of 81 characters');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000,"checklist_item_id":"66600000-0000-4000-8000-000000000002"}]', 1)$$,
    'crop_item_not_on_task:%', '[49] checklist item of another task');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000,"speed":2}]', 1)$$, 'crops_invalid:%', '[50] unknown key');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0.5,"end_ms":5000}]', 1)$$, 'crops_invalid:%', '[51] fractional start');
-- R4: parts 1 and 3 only
select pg_temp.post(5, jsonb_build_array(pg_temp.part(20, pg_temp.rec(4), 1, 10000), pg_temp.part(21, pg_temp.rec(4), 3, 10000)));
select throws_like($$select pg_temp.crop(4, '[{"start_ms":0,"end_ms":5000}]', 1)$$, 'recording_incomplete:%', '[53] parts still missing');
select is((select count(*)::int from public.recording_crops), 0, '[54] nothing stored by refused saves');
select throws_ok($$insert into public.recording_crops (recording_id, case_id, task_id, crops, total_ms, kept_ms, actor_id, client_crop_id)
                  values (pg_temp.rec(1), '66300000-0000-4000-8000-000000000001', '66400000-0000-4000-8000-000000000001',
                          '[{"start_ms":0,"end_ms":5000}]', 1, 1, '66000000-0000-4000-8000-0000000000f1', gen_random_uuid())$$,
    '42501', null, '[55] no direct insert into recording_crops');
select lives_ok($$select pg_temp.crop(2, '[{"start_ms":0,"end_ms":10000},{"start_ms":10000,"end_ms":20000}]', 9)$$, '[57] touching crops are fine (R2)');
select is((select kept_ms || '/' || total_ms from public.recording_crops where client_crop_id = pg_temp.ccid(9)), '20000/60000', '[58] kept / total stored');

-- =====================================================================
-- [59-80] A valid save on R1 hides the part outside every crop
-- =====================================================================
-- crop 1 0-30 s (part 1), crop 2 120-150 s (part 3); part 2 (60-120 s) is outside both (touching only)
select is((pg_temp.crop(1, '[{"start_ms":0,"end_ms":30000,"name":"  Driver   statement ","checklist_item_id":"66600000-0000-4000-8000-000000000001"},
                            {"start_ms":120000,"end_ms":150000}]', 1)) ->> 'replayed', 'false', '[59] f1 saves two crops on R1');
select is((select crops from public.recording_crops where client_crop_id = pg_temp.ccid(1)),
    '[{"name":"Driver statement","end_ms":30000,"start_ms":0,"checklist_item_id":"66600000-0000-4000-8000-000000000001"},
      {"name":null,"end_ms":150000,"start_ms":120000,"checklist_item_id":null}]'::jsonb, '[60] crops stored normalised');
select is((pg_temp.crop(1, '[{"start_ms":0,"end_ms":9000}]', 1)) ->> 'replayed', 'true', '[61] same client_crop_id: the stored save is returned');
select is((select count(*)::int from public.recording_crops where recording_id = pg_temp.rec(1)), 1, '[62] ... nothing new stored');
select throws_like($$select pg_temp.crop(2, '[{"start_ms":0,"end_ms":5000}]', 1)$$, 'client_crop_id_used:%', '[63] client_crop_id reused for another recording');
reset role;
select is((select string_agg(recording_part || ':' || (cropped_out_at is not null), ',' order by recording_part)
             from public.evidence where recording_id = pg_temp.rec(1)), '1:false,2:true,3:false', '[64] only part 2 is cropped out');
select is((select status::text || '/' || last_error from public.processing_jobs where evidence_id = pg_temp.ev(2) and stage = 'label'),
    'skipped/cropped_out', '[65] part 2''s queued label job skipped');
select is((select status::text from public.processing_jobs where evidence_id = pg_temp.ev(1) and stage = 'label'), 'queued', '[66] part 1''s stays queued');
select is((select j.status || '/' || (j.due_at = c.created_at + interval '48 hours') || '/' || (j.crop_id = c.id)
             from public.recording_cut_jobs j join public.recording_crops c on c.client_crop_id = pg_temp.ccid(1)
            where j.recording_id = pg_temp.rec(1)), 'waiting/true/true', '[67] cut job waiting, due 48 h after the save');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '66600000-0000-4000-8000-000000000001'),
    2, '[68] v_case_checklist no longer counts part 2');
select is(private.task_upload_count('66400000-0000-4000-8000-000000000001', '66000000-0000-4000-8000-0000000000f1'),
    6, '[69] task_upload_count leaves part 2 out (R1 x 2, R2 part 1 (R2 crops end at 20 s), R3, R4 x 2)');
select ok(private.evidence_is_removed(pg_temp.ev(2)) and not private.evidence_is_removed(pg_temp.ev(1)), '[70] evidence_is_removed');
select ok(not private.video_label_wanted(pg_temp.ev(2)) and private.video_label_wanted(pg_temp.ev(1)), '[71] video_label_wanted');
select ok(not public.ocr_wanted(pg_temp.ev(2)) and public.ocr_wanted(pg_temp.ev(1)), '[72] ocr_wanted');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where recording_id = pg_temp.rec(1)), 2, '[73] another operator no longer sees part 2');
select throws_ok($$select public.add_evidence_comment(pg_temp.ev(2), 'hello', gen_random_uuid())$$, 'P0002', 'File not found',
    '[74] ... nor comments on it');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.evidence where recording_id = pg_temp.rec(1)), 3, '[75] the uploader still reads the row');
select throws_ok($$select public.add_evidence_comment(pg_temp.ev(2), 'hello', gen_random_uuid())$$, '55000',
    'This part of the recording was cropped out', '[76] no comment on a cropped-out part');
select lives_ok($$select public.add_evidence_comment(pg_temp.ev(1), 'hello', gen_random_uuid())$$, '[77] a part in use takes comments');
-- a newer save widens crop 2 to 90-150 s: part 2 back in use, its job queued again, the job follows the save
select lives_ok($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":30000,"name":"Driver statement"},{"start_ms":90000,"end_ms":150000}]', 2)$$,
    '[78] f1 saves again');
reset role;
select is((select count(*)::int from public.evidence where recording_id = pg_temp.rec(1) and cropped_out_at is not null), 0, '[79] part 2 in use again');
select is((select status::text from public.processing_jobs where evidence_id = pg_temp.ev(2) and stage = 'label'), 'queued', '[80] ... its label job queued again');
select is((select (j.crop_id = c.id) || '/' || (j.due_at = c.created_at + interval '48 hours') || '/' || count(*) over ()
             from public.recording_cut_jobs j join public.recording_crops c on c.client_crop_id = pg_temp.ccid(2)
            where j.recording_id = pg_temp.rec(1)), 'true/true/1', '[81] one job, pointing at the newer save');

-- a part arriving after the save lies outside every crop
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.post(6, jsonb_build_array(pg_temp.part(7, pg_temp.rec(1), 4, 60000)))$$, '[82] part 4 arrives late');
reset role;
insert into t_ev select e.sha256, e.id from public.evidence e where e.sha256 = pg_temp.sha(7);
select ok((select cropped_out_at is not null from public.evidence where id = pg_temp.ev(7)), '[83] ... stored cropped out');
select is((select status::text || '/' || last_error from public.processing_jobs where evidence_id = pg_temp.ev(7) and stage = 'label'),
    'skipped/cropped_out', '[84] ... with its label job skipped');

-- =====================================================================
-- [85-89] Append-only crops; late window
-- =====================================================================
select throws_ok($$update public.recording_crops set kept_ms = 1 where client_crop_id = pg_temp.ccid(1)$$, '42501', 'Crop saves cannot be edited', '[85] crops cannot be edited');
select throws_ok($$delete from public.recording_crops where client_crop_id = pg_temp.ccid(1)$$, '42501', 'Crop saves cannot be deleted', '[86] crops cannot be deleted');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f3');
select pg_temp.post(7, jsonb_build_array(pg_temp.part(30, pg_temp.rec(5), 1, 20000, 'video', '66400000-0000-4000-8000-000000000003')),
                    '66400000-0000-4000-8000-000000000003');
reset role;
update public.tasks set status = 'completed' where id = '66400000-0000-4000-8000-000000000003';
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f3');
select lives_ok($$select pg_temp.crop(5, '[{"start_ms":0,"end_ms":5000}]', 30)$$, '[87] task done, inside the late window: crop accepted');
reset role;
update public.task_holds set held_from = now() - interval '80 hours', held_until = now() - interval '73 hours'
 where task_id = '66400000-0000-4000-8000-000000000003';
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f3');
select throws_like($$select pg_temp.crop(5, '[{"start_ms":0,"end_ms":6000}]', 31)$$, 'task_closed:%', '[88] late window over: refused');
reset role;
select ok((select count(*) = 1 from public.recording_crops where recording_id = pg_temp.rec(5)), '[89] only the first save of R5 stored');

-- =====================================================================
-- [90-95] RLS readers
-- =====================================================================
select pg_temp.as_user('66000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.recording_crops), 4, '[90] office owner of C1 reads the crop saves');
select is((select count(*)::int from public.recording_cut_jobs), 3, '[91] ... and the cut jobs');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.recording_crops) + (select count(*)::int from public.recording_cut_jobs), 0,
    '[92] office of another case reads none');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.recording_crops) + (select count(*)::int from public.recording_cut_jobs), 0,
    '[93] another operator reads none');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.recording_crops), 3, '[94] the operator reads their own saves');
select is((select count(*)::int from public.recording_cut_jobs), 2, '[95] ... and their own jobs');
reset role;

-- =====================================================================
-- [96-124] Cut job: queue, claim, crop files, erase, done; final
-- =====================================================================
select is(private.queue_due_recording_cuts(), 0, '[96] nothing due before 48 h');
update public.recording_cut_jobs set due_at = now() - interval '1 minute' where recording_id = pg_temp.rec(1);
select is(private.queue_due_recording_cuts(), 1, '[97] due job queued by the hourly run');
select pg_temp.as_service();
select is((select count(*)::int from public.claim_recording_cut_jobs(5, 'w1')), 1, '[98] runner claims it');
select is((select status || '/' || attempts from public.recording_cut_jobs where id = pg_temp.job(1)), 'running/1', '[99] running, attempt 1');
select is((select jsonb_array_length(c -> 'crops') || '/' || jsonb_array_length(c -> 'parts')
             from public.recording_cut_context(pg_temp.job(1)) c), '2/4', '[100] context: 2 crops, 4 parts');
select is((select c -> 'crops' -> 1 -> 'part_ids' from public.recording_cut_context(pg_temp.job(1)) c),
    jsonb_build_array(pg_temp.ev(2), pg_temp.ev(3)), '[101] crop 2 spans parts 2 and 3');
select throws_like($$select public.erase_recording_parts(pg_temp.job(1), 'w1')$$, 'crop_files_missing:%', '[102] no erase before the crop files');
select throws_like($$select public.complete_recording_cut_job(pg_temp.job(1), 'w1', 'done')$$, 'not_erased:%', '[103] not done before the erase');
reset role;
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000}]', 3)$$, 'recording_final:%', '[104] no new crops once the job runs');
select throws_ok($$select public.record_recording_cut_file(pg_temp.job(1), 'w1', 1, '{}')$$, '42501', null, '[105] an operator cannot record a cut file');
select pg_temp.as_service();
select throws_ok($$select public.record_recording_cut_file(pg_temp.job(1), 'w1', 1, jsonb_build_object('sha256', repeat('c1', 32),
        'storage_path', 'cases/x/' || repeat('c1', 32) || '.mp4', 'size_bytes', 1000, 'duration_ms', 30000))$$,
    '22023', 'storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.mp4', '[106] wrong storage path');
select throws_ok($$select public.record_recording_cut_file(pg_temp.job(1), 'w1', 1, jsonb_build_object('sha256', repeat('c1', 32),
        'storage_path', 'cases/66300000-0000-4000-8000-000000000001/tasks/66400000-0000-4000-8000-000000000001/' || repeat('c1', 32) || '.mp4',
        'size_bytes', 1000, 'duration_ms', 50000))$$,
    '22023', 'duration_ms must be a whole number from 1 to the crop length plus 10 s', '[107] duration longer than the crop');
select throws_ok($$select public.record_recording_cut_file(pg_temp.job(1), 'w2', 1, '{}')$$, '22023', null, '[108] another worker cannot record');
select is((public.record_recording_cut_file(pg_temp.job(1), 'w1', 1, jsonb_build_object('sha256', repeat('c1', 32),
        'storage_path', 'cases/66300000-0000-4000-8000-000000000001/tasks/66400000-0000-4000-8000-000000000001/' || repeat('c1', 32) || '.mp4',
        'size_bytes', 1000, 'duration_ms', 30500, 'builder', 'test'))) ->> 'replayed', 'false', '[109] crop 1 recorded');
reset role;
select is((select capture_source || '/' || captured_by || '/' || task_id || '/' || recording_part || '/' || recording_duration_ms || '/'
                  || checklist_item_id || '/' || original_filename || '/' || (cropped_out_at is null)
             from public.evidence where sha256 = repeat('c1', 32)),
    'recording_cut/66000000-0000-4000-8000-0000000000f1/66400000-0000-4000-8000-000000000001/1/30500/66600000-0000-4000-8000-000000000001/Driver statement.mp4/true',
    '[110] crop file: the operator''s, same task, crop number, recording''s item, crop name');
select is((select m.sender_id::text || '/' || m.client_message_id from public.case_messages m
             join public.evidence e on e.message_id = m.id where e.sha256 = repeat('c1', 32)),
    '66000000-0000-4000-8000-0000000000f1/' || md5('recording_cut:' || pg_temp.rec(1)::text || ':1')::uuid,
    '[111] posted as the operator''s message with a deterministic client_message_id');
select is((select string_agg(s.page_no || ':' || (s.source_evidence_id = pg_temp.ev(1)), ',') from public.evidence_sources s
             join public.evidence e on e.id = s.compiled_evidence_id where e.sha256 = repeat('c1', 32)), '1:true', '[112] sources: part 1');
select is((select l.source::text || '/' || l.category_id from public.evidence_labels l join public.evidence e on e.id = l.evidence_id
            where e.sha256 = repeat('c1', 32)), 'operator/66500000-0000-4000-8000-000000000001', '[113] operator label from the item''s category');
select pg_temp.as_service();
select is((public.record_recording_cut_file(pg_temp.job(1), 'w1', 1, '{}')) ->> 'replayed', 'true', '[114] crop 1 again: replayed');
select throws_like($$select public.erase_recording_parts(pg_temp.job(1), 'w1')$$, 'crop_files_missing: 1 %', '[115] still one crop file missing');
select lives_ok($$select public.record_recording_cut_file(pg_temp.job(1), 'w1', 2, jsonb_build_object('sha256', repeat('c2', 32),
        'storage_path', 'cases/66300000-0000-4000-8000-000000000001/tasks/66400000-0000-4000-8000-000000000001/' || repeat('c2', 32) || '.mp4',
        'size_bytes', 2000, 'duration_ms', 61000))$$, '[116] crop 2 recorded');
select is((select jsonb_array_length(r -> 'parts') from public.erase_recording_parts(pg_temp.job(1), 'w1') r), 4, '[117] erase lists the 4 parts to delete');
reset role;
select is((select count(*)::int from public.evidence where recording_id = pg_temp.rec(1) and capture_source = 'camera'
              and content_erased_at is not null and content_erased_reason = 'operator_crop' and cropped_out_at is not null),
    4, '[118] every part erased and out of use');
select is((select string_agg(s.source_evidence_id::text, ',' order by s.page_no) from public.evidence_sources s
             join public.evidence e on e.id = s.compiled_evidence_id where e.sha256 = repeat('c2', 32)),
    pg_temp.ev(2) || ',' || pg_temp.ev(3), '[119] crop 2 sources: parts 2 and 3');
select pg_temp.as_service();
select lives_ok($$select public.erase_recording_parts(pg_temp.job(1), 'w1')$$, '[120] erase again: idempotent');
reset role;
select is((select count(*)::int from public.audit_log where action = 'RECORDING_CUT_ERASED' and record_id = pg_temp.job(1)), 1, '[121] one audit event');
select set_config('app.recording_erase', 'on', true);
select throws_ok($$update public.evidence set content_erased_at = now() + interval '1 second' where id = pg_temp.ev(1)$$, '42501',
    'Recording content can be erased only once', '[122] erase state is set once');
select set_config('app.recording_erase', 'off', true);
select pg_temp.as_service();
select lives_ok($$select public.complete_recording_cut_job(pg_temp.job(1), 'w1', 'done')$$, '[123] job done after the erase');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select throws_like($$select pg_temp.crop(1, '[{"start_ms":0,"end_ms":5000}]', 4)$$, 'recording_final:%', '[124] crops are final after the job');
reset role;
select is(private.task_upload_count('66400000-0000-4000-8000-000000000001', '66000000-0000-4000-8000-0000000000f1'),
    6, '[125] files in use on T1: R2 part 1, R3, R4 x 2 and the 2 crop files (not the erased or cut-away parts)');

-- =====================================================================
-- [126-131] Failure: notification, retry, crop again
-- =====================================================================
update public.recording_cut_jobs set due_at = now() - interval '1 minute' where recording_id = pg_temp.rec(2);
select private.queue_due_recording_cuts();
select pg_temp.as_service();
select public.claim_recording_cut_jobs(5, 'w1');
select public.complete_recording_cut_job(pg_temp.job(2), 'w1', 'failed', 'remux failed', true);
reset role;
select is((select count(*)::int from public.notifications where kind = 'recording_cut_failed' and dedupe_key = 'recording_cut:' || pg_temp.job(2)
              and user_id = '66000000-0000-4000-8000-0000000000c1'), 1, '[126] final failure notifies the orchestrator');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.retry_recording_cut_job(pg_temp.job(2))$$, '42501', null, '[127] office staff cannot retry a cut');
select pg_temp.as_user('66000000-0000-4000-8000-0000000000c1');
select lives_ok($$select public.retry_recording_cut_job(pg_temp.job(2))$$, '[128] the orchestrator retries it');
reset role;
select is((select status || '/' || attempts from public.recording_cut_jobs where id = pg_temp.job(2)), 'queued/0', '[129] ... queued with fresh attempts');
select pg_temp.as_service();
select public.claim_recording_cut_jobs(5, 'w1');
select public.complete_recording_cut_job(pg_temp.job(2), 'w1', 'failed', 'remux failed again', true);
select pg_temp.as_user('66000000-0000-4000-8000-0000000000f1');
select is((pg_temp.crop(2, '[{"start_ms":0,"end_ms":5000}]', 5)) ->> 'replayed', 'false', '[130] a failed job without crop files can be cropped again');
reset role;
select is((select status || '/' || attempts || '/' || (due_at > now()) from public.recording_cut_jobs where id = pg_temp.job(2)),
    'waiting/0/true', '[131] ... the job waits again for the new save');

select * from finish();
rollback;
