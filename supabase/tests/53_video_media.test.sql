-- D74 videos (20261201100000_video_media.sql): the `media` object per video file of post_thread_message (open
-- task and late path) is validated (22023) and stored in evidence.media_info (videos only, immutable, table
-- check); a video's poster frame is its 512 copy (1024 refused); recording the frame re-queues the label job
-- once; a label job skipped while the frame exists goes back to the queue; media_info is read with the evidence
-- row (same RLS). Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(62);

-- ---------------------------------------------------------------------
-- Fixture (prefix 53): b1 office (owns C1), b2 office (owns C2), f1 field (task T1 on C1), f2 field (task T2 on C2).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','53000000-0000-4000-8000-0000000000b1','authenticated','authenticated','vm-off1@example.com',null,'{"role":"office","full_name":"VM Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','53000000-0000-4000-8000-0000000000b2','authenticated','authenticated','vm-off2@example.com',null,'{"role":"office","full_name":"VM Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','53000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919853000001','{"role":"field","full_name":"VM Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','53000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919853000002','{"role":"field","full_name":"VM Field 2"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('53100000-0000-4000-8000-000000000001', 'Video Insurer', 'VMI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('53300000-0000-4000-8000-000000000001', '53100000-0000-4000-8000-000000000001', 'VM-1', 'motor', '53000000-0000-4000-8000-0000000000b1'),
       ('53300000-0000-4000-8000-000000000002', '53100000-0000-4000-8000-000000000001', 'VM-2', 'motor', '53000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id)
values ('53400000-0000-4000-8000-000000000001', '53300000-0000-4000-8000-000000000001', 'Garage visit', '53000000-0000-4000-8000-0000000000f1'),
       ('53400000-0000-4000-8000-000000000002', '53300000-0000-4000-8000-000000000002', 'Spot visit', '53000000-0000-4000-8000-0000000000f2');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select e.id from public.evidence e where e.case_id = '53300000-0000-4000-8000-000000000001' and e.sha256 = pg_temp.sha(p_n) $$;
-- a valid media object
create function pg_temp.media() returns jsonb language sql as $$
    select ('{"duration_ms":12500,"width":1280,"height":720,"recorded_at":"2026-11-30T10:15:30.123Z",
             "original_sha256":"' || repeat('ab', 32) || '","original_size_bytes":48000000,"original_mime":"video/quicktime",
             "transcoded":true}')::jsonb $$;
-- one file object of task T1 (type, file n, extra keys)
create function pg_temp.file(p_type text, p_n int, p_extra jsonb default '{}') returns jsonb language sql as $$
    select jsonb_build_object('evidence_type', p_type, 'capture_source', 'gallery', 'sha256', pg_temp.sha(p_n),
               'mime_type', case p_type when 'video' then 'video/mp4' else 'image/jpeg' end, 'size_bytes', 1000,
               'device_captured_at', now() - interval '1 minute',
               'storage_path', 'cases/53300000-0000-4000-8000-000000000001/tasks/53400000-0000-4000-8000-000000000001/'
                               || pg_temp.sha(p_n) || case p_type when 'video' then '.mp4' else '.jpg' end) || p_extra $$;
-- post one message with the given files (client message id from n)
create function pg_temp.post(p_n int, p_items jsonb) returns uuid language sql as $$
    select public.post_thread_message('53300000-0000-4000-8000-000000000001',
        ('53900000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid, 'media', null,
        '53400000-0000-4000-8000-000000000001', null, p_items) $$;
-- one video (file 90) with the given media object
create function pg_temp.post_media(p_media jsonb) returns uuid language sql as $$
    select pg_temp.post(90, jsonb_build_array(pg_temp.file('video', 90, jsonb_build_object('media', p_media)))) $$;
create function pg_temp.frame(p_n int, p_w int) returns jsonb language sql as $$
    select public.record_device_derivative('53300000-0000-4000-8000-000000000001', pg_temp.sha(p_n), p_w,
        'derived/53300000-0000-4000-8000-000000000001/' || pg_temp.sha(p_n) || '/w' || p_w || '-' || repeat('f' || (p_n % 10)::text, 32) || '.jpg',
        repeat('f' || (p_n % 10)::text, 32), 30000, p_w, (p_w * 9) / 16) $$;
create function pg_temp.label_jobs(p_n int) returns text language sql as $$
    select coalesce(string_agg(j.status::text || '/' || j.attempts, ',' order by j.id), 'none')
      from public.processing_jobs j where j.evidence_id = pg_temp.ev(p_n) and j.stage = 'label' $$;
grant execute on function pg_temp.sha(int), pg_temp.ev(int), pg_temp.media(), pg_temp.file(text, int, jsonb),
    pg_temp.post(int, jsonb), pg_temp.post_media(jsonb), pg_temp.frame(int, int) to authenticated;

-- =====================================================================
-- [1-8] Column, check, stored values
-- =====================================================================
select has_column('public', 'evidence', 'media_info', '[1] evidence.media_info exists');
select col_type_is('public', 'evidence', 'media_info', 'jsonb', '[2] ... as jsonb');

select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
-- V1 media, V2 no media (older APK), V3 media with recorded_at null, V4 / V5 no media, P6 photo
select lives_ok($$select pg_temp.post(1, jsonb_build_array(
        pg_temp.file('video', 1, jsonb_build_object('media', pg_temp.media())),
        pg_temp.file('video', 2),
        pg_temp.file('video', 3, jsonb_build_object('media', pg_temp.media() || '{"recorded_at":null,"transcoded":false}')),
        pg_temp.file('video', 4, '{"media":null}'),
        pg_temp.file('video', 5),
        pg_temp.file('photo', 6)))$$, '[3] videos with and without media and a photo are stored');
reset role;
select is((select media_info from public.evidence where id = pg_temp.ev(1)), pg_temp.media(), '[4] media is stored as sent');
select is((select media_info ->> 'duration_ms' from public.evidence where id = pg_temp.ev(1)), '12500', '[5] duration_ms readable');
select ok((select media_info is null from public.evidence where id = pg_temp.ev(2))
      and (select media_info is null from public.evidence where id = pg_temp.ev(4))
      and (select media_info is null from public.evidence where id = pg_temp.ev(6)),
    '[6] no media (absent or JSON null) and photos: null');
select is((select media_info -> 'recorded_at' from public.evidence where id = pg_temp.ev(3)), 'null'::jsonb,
    '[7] recorded_at null accepted');
select is((select count(*)::int from public.evidence where case_id = '53300000-0000-4000-8000-000000000001'), 6,
    '[8] six files stored');

-- =====================================================================
-- [9-31] Invalid media refused with 22023 before anything is stored
-- =====================================================================
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select throws_ok($$select pg_temp.post_media('"long"')$$, '22023', 'File 1: media must be an object', '[9] not an object');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"codec":"h264"}')$$, '22023',
    'File 1: media has unknown keys: codec', '[10] unknown key');
select throws_ok($$select pg_temp.post_media(pg_temp.media() - 'duration_ms')$$, '22023',
    'File 1: media.duration_ms must be an integer from 0 to 86400000', '[11] duration_ms missing');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"duration_ms":-1}')$$, '22023', null, '[12] duration_ms negative');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"duration_ms":1.5}')$$, '22023', null, '[13] duration_ms fractional');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"duration_ms":"12500"}')$$, '22023', null, '[14] duration_ms as a string');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"duration_ms":86400001}')$$, '22023', null, '[15] duration_ms above a day');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"width":0}')$$, '22023',
    'File 1: media.width must be an integer from 1 to 8192', '[16] width 0');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"height":8193}')$$, '22023',
    'File 1: media.height must be an integer from 1 to 8192', '[17] height above 8192');
select throws_ok($$select pg_temp.post_media(pg_temp.media() - 'recorded_at')$$, '22023',
    'File 1: media.recorded_at is required (null when unknown)', '[18] recorded_at missing');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"recorded_at":"yesterday"}')$$, '22023',
    'File 1: media.recorded_at must be an ISO 8601 timestamp with Z or an offset (e.g. 2026-11-30T10:15:30Z), or null',
    '[19] recorded_at not ISO');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"recorded_at":"2026-11-30T10:15:30"}')$$, '22023', null,
    '[20] recorded_at without a zone');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"recorded_at":"2026-13-40T10:15:30Z"}')$$, '22023', null,
    '[21] recorded_at not a real date');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"recorded_at":1764497730}')$$, '22023', null,
    '[22] recorded_at as a number');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || jsonb_build_object('original_sha256', repeat('AB', 32)))$$, '22023',
    'File 1: media.original_sha256 must be 64 lower-case hex characters', '[23] original_sha256 upper case');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"original_size_bytes":0}')$$, '22023',
    'File 1: media.original_size_bytes must be a positive integer', '[24] original_size_bytes 0');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"original_mime":""}')$$, '22023',
    'File 1: media.original_mime must be text of 1 to 100 characters', '[25] original_mime empty');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || jsonb_build_object('original_mime', repeat('v', 101)))$$, '22023', null,
    '[26] original_mime of 101 characters');
select throws_ok($$select pg_temp.post_media(pg_temp.media() || '{"transcoded":"yes"}')$$, '22023',
    'File 1: media.transcoded must be true or false', '[27] transcoded not a boolean');
select throws_ok($$select pg_temp.post(91, jsonb_build_array(pg_temp.file('photo', 91, jsonb_build_object('media', pg_temp.media()))))$$,
    '22023', 'File 1: media is only sent with a video', '[28] media on a photo');
select throws_ok($$select pg_temp.post(92, jsonb_build_array(pg_temp.file('video', 92),
                     pg_temp.file('video', 93, jsonb_build_object('media', pg_temp.media() || '{"width":"1280"}'))))$$,
    '22023', 'File 2: media.width must be an integer from 1 to 8192', '[29] the message names the file');
reset role;
select is((select count(*)::int from public.evidence where case_id = '53300000-0000-4000-8000-000000000001'), 6,
    '[30] nothing was stored by the refused calls');
select is((select count(*)::int from public.case_messages where client_message_id::text like '53900000-0000-4000-8000-0000000000_%'), 1,
    '[31] ... and no message');

-- =====================================================================
-- [32-34] Late path (private.post_field_files) validates and stores too
-- =====================================================================
insert into public.tasks (id, case_id, title, assignee_id)
values ('53400000-0000-4000-8000-000000000003', '53300000-0000-4000-8000-000000000001', 'Earlier visit', '53000000-0000-4000-8000-0000000000f1');
update public.tasks set status = 'completed' where id = '53400000-0000-4000-8000-000000000003';
create function pg_temp.late(p_n int, p_media jsonb) returns uuid language sql as $$
    select public.post_thread_message('53300000-0000-4000-8000-000000000001',
        ('53900000-0000-4000-8000-0000000001' || lpad(p_n::text, 2, '0'))::uuid, 'media', null,
        '53400000-0000-4000-8000-000000000003', null,
        jsonb_build_array(jsonb_build_object('evidence_type', 'video', 'capture_source', 'share', 'sha256', pg_temp.sha(p_n),
            'mime_type', 'video/mp4', 'size_bytes', 1000, 'device_captured_at', now(), 'media', p_media,
            'storage_path', 'cases/53300000-0000-4000-8000-000000000001/tasks/53400000-0000-4000-8000-000000000003/' || pg_temp.sha(p_n) || '.mp4'))) $$;
grant execute on function pg_temp.late(int, jsonb) to authenticated;
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select throws_ok($$select pg_temp.late(20, pg_temp.media() || '{"extra":1}')$$, '22023', 'File 1: media has unknown keys: extra',
    '[32] late path: unknown key refused');
select lives_ok($$select pg_temp.late(21, pg_temp.media())$$, '[33] late path: a video with media is stored');
reset role;
select is((select media_info from public.evidence where id = pg_temp.ev(21) and task_id = '53400000-0000-4000-8000-000000000003'),
    pg_temp.media(), '[34] late path: media stored');

-- =====================================================================
-- [35-40] Immutable and table check
-- =====================================================================
select throws_ok($$update public.evidence set media_info = pg_temp.media() || '{"duration_ms":1}' where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[35] media_info cannot change');
select throws_ok($$update public.evidence set media_info = pg_temp.media() where id = pg_temp.ev(2)$$,
    '42501', 'Evidence core fields are immutable', '[36] ... nor be set later');
select pg_temp.as_user('53000000-0000-4000-8000-0000000000b1');
select throws_ok($$update public.evidence set media_info = null, relevance = 'relevant' where id = pg_temp.ev(1)$$,
    '42501', 'Evidence core fields are immutable', '[37] staff cannot clear it with a relevance change');
reset role;
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by, media_info)
                   values ('53300000-0000-4000-8000-000000000001', 'photo', 'camera', 'x.jpg', 'image/jpeg', pg_temp.sha(40),
                           '53000000-0000-4000-8000-0000000000f1', pg_temp.media())$$,
    '23514', null, '[38] table check: media_info only on videos');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by, media_info)
                   values ('53300000-0000-4000-8000-000000000001', 'video', 'camera', 'x.mp4', 'video/mp4', pg_temp.sha(41),
                           '53000000-0000-4000-8000-0000000000f1', pg_temp.media() || '{"bad":1}')$$,
    '23514', null, '[39] table check: the shape is checked on direct inserts');
select is((select pg_get_constraintdef(oid) from pg_constraint where conname = 'evidence_media_info_check'),
    'CHECK (((media_info IS NULL) OR ((evidence_type = ''video''::evidence_type) AND (private.video_media_problem(media_info) IS NULL))))',
    '[40] the column check');

-- =====================================================================
-- [41-47] Poster frame = 512 copy of a video
-- =====================================================================
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select is(pg_temp.frame(1, 512) ->> 'recorded', 'true', '[41] the video''s 512 frame is recorded');
select throws_ok($$select pg_temp.frame(1, 1024)$$, '22023', 'A video has one poster frame, recorded at width 512',
    '[42] a 1024 copy of a video is refused');
select throws_ok($$select pg_temp.frame(2, 384)$$, '22023', 'A video has one poster frame, recorded at width 512',
    '[43] ... as is 384');
select is(pg_temp.frame(6, 1024) ->> 'recorded', 'true', '[44] photos keep their 1024 copy');
select is(public.device_derivative_target('53400000-0000-4000-8000-000000000001', array[pg_temp.sha(1), pg_temp.sha(6), pg_temp.sha(2)]) -> 'originals',
    jsonb_build_object(pg_temp.sha(1), '{"evidence_type":"video","widths":[512]}'::jsonb, pg_temp.sha(6), '[1024]'::jsonb,
                       pg_temp.sha(2), '{"evidence_type":"video","widths":[]}'::jsonb),
    '[45] device_derivative_target: photos a width list, videos {evidence_type, widths}');
reset role;
select throws_ok($$insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256)
                   values (pg_temp.ev(2), 1024, 'derived/53300000-0000-4000-8000-000000000001/' || pg_temp.sha(2) || '/w1024-' || repeat('e', 64) || '.jpg',
                           repeat('e', 64))$$,
    '22023', 'A video has one poster frame, recorded at width 512', '[46] the table guard refuses it too');
select is((select string_agg(d.width::text, ',') from public.evidence_derivatives d where d.evidence_id = pg_temp.ev(1)), '512',
    '[47] only the frame is stored for the video');

-- =====================================================================
-- [48-56] Label queue
-- =====================================================================
-- V1: its label job was still queued when the frame came: nothing changes
select is(pg_temp.label_jobs(1), 'queued/0', '[48] a queued label job stays as it is when the frame is recorded');
-- V2: the pipeline skipped it (no frame yet); the frame queues it again
update public.processing_jobs set status = 'skipped', attempts = 1, finished_at = now(), last_error = 'no_video_frame'
 where evidence_id = pg_temp.ev(2) and stage = 'label';
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select is(pg_temp.frame(2, 512) ->> 'recorded', 'true', '[49] V2 frame recorded');
select is(pg_temp.frame(2, 512) ->> 'recorded', 'false', '[50] ... the retry changes nothing');
reset role;
select is(pg_temp.label_jobs(2), 'queued/0', '[51] the skipped label job is queued again, once (no new row)');
select is((select last_error from public.processing_jobs where evidence_id = pg_temp.ev(2) and stage = 'label'), null,
    '[52] ... with its error cleared');
-- V3: already labelled by the model: the frame does not re-queue
update public.processing_jobs set status = 'done', attempts = 1, finished_at = now() where evidence_id = pg_temp.ev(3) and stage = 'label';
select set_config('request.jwt.claims', '{}', true);   -- the labeller (no signed-in user)
insert into public.evidence_labels (evidence_id, category_id, confidence, source)
select pg_temp.ev(3), c.id, 0.8, 'llm' from public.evidence_categories c order by c.code limit 1;
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select pg_temp.frame(3, 512);
reset role;
select is(pg_temp.label_jobs(3), 'done/1', '[53] a video with an LLM label is not queued again');
-- V4: the job was running when the frame came; it finishes skipped (no_video_frame) and goes back to the queue
update public.processing_jobs set status = 'running', attempts = 1, locked_at = now(), locked_by = 'test', started_at = now()
 where evidence_id = pg_temp.ev(4) and stage = 'label';
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select pg_temp.frame(4, 512);
reset role;
select is(pg_temp.label_jobs(4), 'running/1', '[54] a running job is left to the worker');
select public.complete_processing_job((select id from public.processing_jobs where evidence_id = pg_temp.ev(4) and stage = 'label'),
                                      'skipped', 'no_video_frame');
select is(pg_temp.label_jobs(4), 'queued/1', '[55] skipped while the frame exists: back to the queue');
-- V5: no label job at all: the frame inserts one
delete from public.processing_jobs where evidence_id = pg_temp.ev(5);
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select pg_temp.frame(5, 512);
reset role;
select is(pg_temp.label_jobs(5), 'queued/0', '[56] no label job: one is queued');
-- a photo's skipped label job stays skipped
update public.processing_jobs set status = 'running', attempts = 1 where evidence_id = pg_temp.ev(6) and stage = 'label';
select public.complete_processing_job((select id from public.processing_jobs where evidence_id = pg_temp.ev(6) and stage = 'label'),
                                      'skipped', 'device OCR present');
select is(pg_temp.label_jobs(6), 'skipped/1', '[57] other skipped label jobs are final as before');

-- =====================================================================
-- [58-62] Reads: same rows as the evidence
-- =====================================================================
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f1');
select is((select media_info ->> 'duration_ms' from public.evidence where id = pg_temp.ev(1)), '12500',
    '[58] the operator reads media_info of their own video');
select pg_temp.as_user('53000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where case_id = '53300000-0000-4000-8000-000000000001'), 0,
    '[59] another operator sees no file of the case, media_info included');
select pg_temp.as_user('53000000-0000-4000-8000-0000000000b1');
select is((select media_info ->> 'original_mime' from public.evidence where id = pg_temp.ev(1)), 'video/quicktime',
    '[60] the office owner reads media_info');
select pg_temp.as_user('53000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.evidence where case_id = '53300000-0000-4000-8000-000000000001'), 0,
    '[61] an office user outside the case sees nothing (D44)');
reset role;
select is((select (private.report_file_json(e) -> 'media_info' ->> 'duration_ms') || '/' || (private.report_file_json(p) ? 'media_info')::text
             from public.evidence e, public.evidence p where e.id = pg_temp.ev(1) and p.id = pg_temp.ev(6)),
    '12500/false', '[62] report payload: videos carry media_info, photos unchanged');

select * from finish();
rollback;
