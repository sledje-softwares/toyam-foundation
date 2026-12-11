-- D86 piece C (20261210120000_recordings_runner.sql): record_recording_cut_frame, the poster frame of a cut video
-- file reused from a part whose middle lies inside the crop: service role only, running job of this worker, crop file
-- recorded, source among the crop's parts, frame time inside the crop, part not erased, part has a frame; plan mode
-- writes nothing; record mode copies the part's frame row to the D51 key of the crop file and re-queues its label
-- job; idempotent. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

-- Fixture (prefix 67): b1 office (owns C1), f1 field (T1 on C1, item I1). Recording R1 of f1: 3 video parts of 60 s;
-- parts 1 and 2 have a w512 frame, part 3 has none. Crops: 1 = 10-40 s (part 1, its middle 30 s inside),
-- 2 = 70-80 s (part 2, its middle 90 s outside), 3 = 130-170 s (part 3, no frame).
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','67000000-0000-4000-8000-0000000000b1','authenticated','authenticated','recrun-off1@example.com',null,'{"role":"office","full_name":"RECRUN Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','67000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919867000001','{"role":"field","full_name":"RECRUN Field 1"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('67100000-0000-4000-8000-000000000001', 'RECRUN Insurer', 'RRI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('67300000-0000-4000-8000-000000000001', '67100000-0000-4000-8000-000000000001', 'RR-1', 'motor', '67000000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('67400000-0000-4000-8000-000000000001', '67300000-0000-4000-8000-000000000001', 'Statement', '67000000-0000-4000-8000-0000000000f1');
insert into public.task_checklist_items (id, task_id, position, description)
values ('67600000-0000-4000-8000-000000000001', '67400000-0000-4000-8000-000000000001', 1, 'Driver statement');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select e.id from public.evidence e where e.sha256 = pg_temp.sha(p_n) $$;
create function pg_temp.job() returns uuid language sql as $$
    select j.id from public.recording_cut_jobs j where j.recording_id = '67700000-0000-4000-8000-000000000001' $$;
create function pg_temp.frame(p_crop int, p_src uuid, p_path text default null, p_worker text default 'w1') returns jsonb
language sql as $$ select public.record_recording_cut_frame(pg_temp.job(), p_worker, p_crop, p_src, p_path) $$;
create function pg_temp.cut(p_crop int, p_n int, p_dur int) returns jsonb language sql as $$
    select public.record_recording_cut_file(pg_temp.job(), 'w1', p_crop, jsonb_build_object(
        'sha256', pg_temp.sha(p_n), 'size_bytes', 1000, 'duration_ms', p_dur,
        'storage_path', 'cases/67300000-0000-4000-8000-000000000001/tasks/67400000-0000-4000-8000-000000000001/' || pg_temp.sha(p_n) || '.mp4')) $$;
grant execute on function pg_temp.sha(int), pg_temp.ev(int), pg_temp.job(), pg_temp.frame(int, uuid, text, text),
    pg_temp.cut(int, int, int) to authenticated, service_role;

-- three 60 s video parts of R1, posted by f1
select pg_temp.as_user('67000000-0000-4000-8000-0000000000f1');
select public.post_thread_message('67300000-0000-4000-8000-000000000001', '67800000-0000-4000-8000-000000000001', 'media', null,
    '67400000-0000-4000-8000-000000000001', null,
    (select jsonb_agg(jsonb_build_object(
         'evidence_type', 'video', 'capture_source', 'camera', 'sha256', pg_temp.sha(n), 'mime_type', 'video/mp4',
         'size_bytes', 1000, 'device_captured_at', now(),
         'storage_path', 'cases/67300000-0000-4000-8000-000000000001/tasks/67400000-0000-4000-8000-000000000001/' || pg_temp.sha(n) || '.mp4',
         'recording_id', '67700000-0000-4000-8000-000000000001', 'recording_part', n, 'duration_ms', 60000,
         'checklist_item_id', '67600000-0000-4000-8000-000000000001') order by n)
       from generate_series(1, 3) n));
reset role;
insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
select pg_temp.ev(n), 512, private.derivative_path('67300000-0000-4000-8000-000000000001', pg_temp.sha(n), 512, repeat('d' || n, 32)),
       repeat('d' || n, 32), 900 + n, 512, 288
  from (values (1), (2)) v (n);
select pg_temp.as_user('67000000-0000-4000-8000-0000000000f1');
select public.set_recording_crops('67700000-0000-4000-8000-000000000001',
    '[{"start_ms":10000,"end_ms":40000},{"start_ms":70000,"end_ms":80000},{"start_ms":130000,"end_ms":170000}]',
    '67900000-0000-4000-8000-000000000001');
reset role;
update public.recording_cut_jobs set due_at = now() - interval '1 minute' where recording_id = '67700000-0000-4000-8000-000000000001';
select private.queue_due_recording_cuts();
select pg_temp.as_service();
select public.claim_recording_cut_jobs(1, 'w1');

-- [1-2] who may call
reset role;
select ok(not has_function_privilege('authenticated', 'public.record_recording_cut_frame(uuid, text, int, uuid, text)', 'execute')
          and not has_function_privilege('anon', 'public.record_recording_cut_frame(uuid, text, int, uuid, text)', 'execute')
          and has_function_privilege('service_role', 'public.record_recording_cut_frame(uuid, text, int, uuid, text)', 'execute'),
    '[1] service role only');
select pg_temp.as_user('67000000-0000-4000-8000-0000000000f1');
select throws_ok($$select pg_temp.frame(1, pg_temp.ev(1))$$, '42501', null, '[2] an operator cannot call it');

-- [3-5] before the crop file exists
select pg_temp.as_service();
select throws_ok($$select pg_temp.frame(1, pg_temp.ev(1), null, 'w2')$$, '22023', null, '[3] another worker cannot');
select throws_ok($$select pg_temp.frame(1, pg_temp.ev(1))$$, '22023', 'Crop 1 has no file yet', '[4] no crop file yet');
select throws_ok($$select pg_temp.frame(9, pg_temp.ev(1))$$, '22023', 'The crop list has no crop 9', '[5] unknown crop');

-- [6-10] plan mode
select lives_ok($$select pg_temp.cut(1, 41, 30500)$$, '[6] crop 1 file recorded');
select is(pg_temp.frame(1, pg_temp.ev(1)),
    jsonb_build_object('done', false,
        'storage_path', private.derivative_path('67300000-0000-4000-8000-000000000001', pg_temp.sha(41), 512, repeat('d1', 32)),
        'source_path', private.derivative_path('67300000-0000-4000-8000-000000000001', pg_temp.sha(1), 512, repeat('d1', 32))),
    '[7] plan: target key of the crop file with the same frame bytes, and the part''s frame key');
reset role;
select is((select count(*)::int from public.evidence_derivatives where evidence_id = pg_temp.ev(41)), 0, '[8] plan mode writes nothing');
select pg_temp.as_service();
select throws_ok($$select pg_temp.frame(1, pg_temp.ev(2))$$, '22023', 'The source is not a part crop 1 was cut from', '[9] source outside the crop''s parts');
select throws_ok($$select pg_temp.frame(1, pg_temp.ev(1), 'derived/x/w512-y.jpg')$$, '22023', null, '[10] wrong key');

-- [11-14] record mode
reset role;
update public.processing_jobs set status = 'skipped', last_error = 'no_video_frame', finished_at = now()
 where evidence_id = pg_temp.ev(41) and stage = 'label';
select pg_temp.as_service();
select is((pg_temp.frame(1, pg_temp.ev(1),
           private.derivative_path('67300000-0000-4000-8000-000000000001', pg_temp.sha(41), 512, repeat('d1', 32)))) ->> 'recorded',
    'true', '[11] frame recorded');
reset role;
select is((select d.sha256 || '/' || d.size_bytes || '/' || d.pixel_width || 'x' || d.pixel_height from public.evidence_derivatives d
            where d.evidence_id = pg_temp.ev(41) and d.width = 512),
    repeat('d1', 32) || '/901/512x288', '[12] same frame bytes, size and pixel size as the part''s frame');
select is((select count(*)::int from public.processing_jobs where evidence_id = pg_temp.ev(41) and stage = 'label' and status = 'queued'),
    1, '[13] the crop file''s label job is queued again (labels from the frame)');
select pg_temp.as_service();
select is(pg_temp.frame(1, pg_temp.ev(1)) ->> 'done', 'true', '[14] again: already done, nothing new');

-- [15-19] range, missing frame, erased part
select lives_ok($$select pg_temp.cut(2, 42, 10500)$$, '[15] crop 2 file recorded');
select throws_ok($$select pg_temp.frame(2, pg_temp.ev(2))$$, '22023', 'The frame of this part is outside crop 2', '[16] part 2''s frame (90 s) is outside 70-80 s');
select lives_ok($$select pg_temp.cut(3, 43, 40500)$$, '[17] crop 3 file recorded');
select throws_ok($$select pg_temp.frame(3, pg_temp.ev(3))$$, 'P0002', 'The source part has no poster frame', '[18] part 3 has no frame');
select public.erase_recording_parts(pg_temp.job(), 'w1');
select throws_ok($$select pg_temp.frame(2, pg_temp.ev(2))$$, '55000', 'The source part is erased', '[19] no frame from an erased part');

select * from finish();
rollback;
