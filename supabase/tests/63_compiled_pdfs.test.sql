-- D83 compiled PDFs (20261208510000_compiled_pdfs.sql): an operator asks for a PDF made from photos they sent on
-- their task (request_compiled_pdf, idempotent, 1-50 own photos of the task, not withdrawn / videos / other
-- operators' / other cases'; staff cannot ask on behalf); the runner RPCs (service role only) claim, read the
-- context, record the PDF (evidence compiled_pdf + thread message from the operator + pages + operator label,
-- no processing jobs) or fail / retry; visibility of jobs, pages and the result. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(78);

-- ---------------------------------------------------------------------
-- Fixture (prefix 63): b1 office (owns C1), b2 office (owns C2); f1 field (T1 on C1), f2 field (T2 on C1),
-- f3 field (T3 on C2). Category RC (needs OCR) on checklist item I1 of T1; item I2 on T2.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','63000000-0000-4000-8000-0000000000b1','authenticated','authenticated','cp-off1@example.com',null,'{"role":"office","full_name":"CP Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','63000000-0000-4000-8000-0000000000b2','authenticated','authenticated','cp-off2@example.com',null,'{"role":"office","full_name":"CP Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','63000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919863000001','{"role":"field","full_name":"CP Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','63000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919863000002','{"role":"field","full_name":"CP Field 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','63000000-0000-4000-8000-0000000000f3','authenticated','authenticated',null,'919863000003','{"role":"field","full_name":"CP Field 3"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('63100000-0000-4000-8000-000000000001', 'PDF Insurer', 'CPI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('63300000-0000-4000-8000-000000000001', '63100000-0000-4000-8000-000000000001', 'CP-1', 'motor', '63000000-0000-4000-8000-0000000000b1'),
       ('63300000-0000-4000-8000-000000000002', '63100000-0000-4000-8000-000000000001', 'CP-2', 'motor', '63000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id)
values ('63400000-0000-4000-8000-000000000001', '63300000-0000-4000-8000-000000000001', 'Garage visit', '63000000-0000-4000-8000-0000000000f1'),
       ('63400000-0000-4000-8000-000000000002', '63300000-0000-4000-8000-000000000001', 'Spot visit', '63000000-0000-4000-8000-0000000000f2'),
       ('63400000-0000-4000-8000-000000000003', '63300000-0000-4000-8000-000000000002', 'Garage visit', '63000000-0000-4000-8000-0000000000f3');
insert into public.evidence_categories (id, code, name, needs_ocr)
values ('63500000-0000-4000-8000-000000000001', 'cp_rc_copy', 'CP RC copy', true);
insert into public.task_checklist_items (id, task_id, position, description, category_id)
values ('63600000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 1, 'RC copy', '63500000-0000-4000-8000-000000000001'),
       ('63600000-0000-4000-8000-000000000002', '63400000-0000-4000-8000-000000000002', 1, 'Spot photos', null);

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true) $$;
create function pg_temp.sha(p_n int) returns text language sql as $$ select repeat(lpad(p_n::text, 2, '0'), 32) $$;
-- ids of the fixture's files, read as the table owner (RLS would hide other operators' files from the caller)
create temp table t_ev (sha256 text primary key, id uuid not null);
grant select on t_ev to authenticated, service_role;
create function pg_temp.ev(p_n int) returns uuid language sql as $$
    select coalesce((select t.id from t_ev t where t.sha256 = pg_temp.sha(p_n)),
                    (select e.id from public.evidence e where e.sha256 = pg_temp.sha(p_n))) $$;
create function pg_temp.cid(p_n int) returns uuid language sql as $$
    select ('63900000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
-- one file object for (case, task)
create function pg_temp.file(p_case text, p_task text, p_type text, p_n int) returns jsonb language sql as $$
    select jsonb_build_object('evidence_type', p_type, 'capture_source', 'gallery', 'sha256', pg_temp.sha(p_n),
               'mime_type', case p_type when 'video' then 'video/mp4' else 'image/jpeg' end, 'size_bytes', 1000,
               'device_captured_at', now() - interval '1 minute',
               'storage_path', 'cases/' || p_case || '/tasks/' || p_task || '/' || pg_temp.sha(p_n)
                               || case p_type when 'video' then '.mp4' else '.jpg' end) $$;
create function pg_temp.post(p_case text, p_task text, p_msg int, p_items jsonb) returns uuid language sql as $$
    select public.post_thread_message(p_case::uuid, pg_temp.cid(p_msg), 'media', null, p_task::uuid, null, p_items) $$;
-- request as the current user on T1 with the given files; client request id from n
create function pg_temp.req(p_n int, p_ids uuid[], p_title text default 'RC copy',
                            p_item uuid default null, p_task uuid default '63400000-0000-4000-8000-000000000001') returns uuid
language sql as $$
    select public.request_compiled_pdf(p_task, p_ids, p_title, p_item, ('63800000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid) $$;
create function pg_temp.rid(p_n int) returns uuid language sql as $$
    select ('63800000-0000-4000-8000-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create function pg_temp.job(p_n int) returns uuid language sql as $$
    select j.id from public.compiled_pdf_jobs j where j.client_request_id = pg_temp.rid(p_n) $$;
grant execute on function pg_temp.sha(int), pg_temp.ev(int), pg_temp.cid(int), pg_temp.file(text, text, text, int),
    pg_temp.post(text, text, int, jsonb), pg_temp.req(int, uuid[], text, uuid, uuid), pg_temp.rid(int), pg_temp.job(int)
    to authenticated, service_role;

-- f1 on T1: photos 1-3 (message 1), photo 4 (message 2), photos 5-6 (message 3), video 7 (message 4), photo 10
-- (message 5, withdrawn); f2 on T2: photo 8; f3 on T3 (C2): photo 9.
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f1');
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 1, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 1),
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 2),
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 3)));
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 2, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 4)));
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 3, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 5),
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 6)));
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 4, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'video', 7)));
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 5, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001', 'photo', 10)));
select public.withdraw_message((select m.id from public.case_messages m where m.client_message_id = pg_temp.cid(5)));
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f2');
select pg_temp.post('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000002', 6, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000002', 'photo', 8)));
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f3');
select pg_temp.post('63300000-0000-4000-8000-000000000002', '63400000-0000-4000-8000-000000000003', 7, jsonb_build_array(
    pg_temp.file('63300000-0000-4000-8000-000000000002', '63400000-0000-4000-8000-000000000003', 'photo', 9)));
reset role;
insert into t_ev select e.sha256, e.id from public.evidence e
 where e.case_id in ('63300000-0000-4000-8000-000000000001', '63300000-0000-4000-8000-000000000002');
-- a 1024 copy of photo 1
insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
values (pg_temp.ev(1), 1024, 'derived/63300000-0000-4000-8000-000000000001/' || pg_temp.sha(1) || '/w1024-' || repeat('c1', 32) || '.jpg',
        repeat('c1', 32), 90000, 1024, 768);

-- =====================================================================
-- [1-6] Schema
-- =====================================================================
select has_table('public', 'compiled_pdf_jobs', '[1] compiled_pdf_jobs exists');
select has_table('public', 'evidence_sources', '[2] evidence_sources exists');
select ok((select relrowsecurity from pg_class where oid = 'public.compiled_pdf_jobs'::regclass), '[3] RLS on compiled_pdf_jobs');
select ok((select relrowsecurity from pg_class where oid = 'public.evidence_sources'::regclass), '[4] RLS on evidence_sources');
select ok('compiled_pdf' = any (enum_range(null::public.capture_source)::text[]), '[5] capture_source compiled_pdf exists');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'private.compiled_pdf_source_problem(uuid, uuid, uuid)'::regprocedure),
    '[6] source helper is security definer with an empty search_path');

-- =====================================================================
-- [7-14] Request: stored, normalised, idempotent
-- =====================================================================
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f1');
select lives_ok($$select pg_temp.req(1, array[pg_temp.ev(3), pg_temp.ev(1), pg_temp.ev(4)], '  RC   copy  ', '63600000-0000-4000-8000-000000000001')$$,
    '[7] f1 asks for a PDF of three own photos of T1 from two messages');
select is((select title from public.compiled_pdf_jobs where id = pg_temp.job(1)), 'RC copy', '[8] title trimmed and spaces collapsed');
select is((select source_ids from public.compiled_pdf_jobs where id = pg_temp.job(1)), array[pg_temp.ev(3), pg_temp.ev(1), pg_temp.ev(4)],
    '[9] page order kept as chosen');
select is((select status::text || '/' || attempts || '/' || case_id || '/' || requested_by from public.compiled_pdf_jobs where id = pg_temp.job(1)),
    'queued/0/63300000-0000-4000-8000-000000000001/63000000-0000-4000-8000-0000000000f1', '[10] queued for f1 on C1');
select is(pg_temp.req(1, array[pg_temp.ev(5)], 'Other name'), pg_temp.job(1), '[11] same client_request_id: the stored request is returned');
select is((select count(*)::int from public.compiled_pdf_jobs where case_id = '63300000-0000-4000-8000-000000000001'), 1, '[12] ... and nothing new stored');
select lives_ok($$select pg_temp.req(2, array[pg_temp.ev(5), pg_temp.ev(6)], 'Claim form')$$, '[13] without a checklist item');
select is((select checklist_item_id from public.compiled_pdf_jobs where id = pg_temp.job(2)), null, '[14] ... item null');

-- =====================================================================
-- [15-32] Refused requests
-- =====================================================================
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1)], ' ab ')$$, '22023', 'The PDF name must be 3 to 80 characters', '[15] name of 2 characters');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1)], repeat('n', 81))$$, '22023', null, '[16] name of 81 characters');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1)], 'RC' || chr(1) || 'copy')$$, '22023', 'The PDF name contains control characters', '[17] control character');
select throws_ok($$select pg_temp.req(10, array[]::uuid[])$$, '22023', 'Choose 1 to 50 photos', '[18] no photos');
select throws_ok($$select pg_temp.req(10, array_fill(pg_temp.ev(1), array[51]))$$, '22023', 'Choose 1 to 50 photos', '[19] 51 photos');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1), pg_temp.ev(1)])$$, '22023', 'A photo is chosen twice', '[20] duplicate photo');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1), null])$$, '22023', 'A photo id is missing', '[21] null id');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1), pg_temp.ev(8)])$$, '42501', 'Photo 2 is not one of your photos on this task',
    '[22] another operator''s photo on the same case');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(9)])$$, '42501', 'Photo 1 is not one of your photos on this task', '[23] a photo of another case');
select throws_ok($$select pg_temp.req(10, array[gen_random_uuid()])$$, '42501', null, '[24] unknown id');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(7)])$$, '22023', 'Photo 1 is not a photo', '[25] a video');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1), pg_temp.ev(10)])$$, '22023', 'Photo 2 was withdrawn', '[26] a withdrawn photo');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1)], 'RC copy', '63600000-0000-4000-8000-000000000002')$$, '22023',
    'The checklist item is not on this task', '[27] checklist item of another task');
select throws_ok($$select pg_temp.req(10, array[pg_temp.ev(1)], 'RC copy', null, '63400000-0000-4000-8000-000000000002')$$, '42501',
    'You do not hold this task', '[28] a task f1 does not hold');
select throws_ok($$select public.request_compiled_pdf('63400000-0000-4000-8000-000000000001', array[pg_temp.ev(1)], 'RC copy', null, null)$$,
    '22023', 'client_request_id is required', '[29] no client_request_id');
select throws_ok($$select public.request_compiled_pdf('63400000-0000-4000-8000-000000000001', array[pg_temp.ev(1)], 'RC copy', null, pg_temp.cid(1))$$,
    '23505', 'client_request_id is already used', '[30] a client id already used by a thread message');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f2');
select throws_ok($$select pg_temp.req(1, array[pg_temp.ev(8)], 'Spot', null, '63400000-0000-4000-8000-000000000002')$$, '42501',
    'client_request_id is already used', '[31] f2 reusing f1''s client id');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000b1');
select throws_ok($$select pg_temp.req(11, array[pg_temp.ev(1)])$$, '42501', 'Only field operators can make a PDF from their photos',
    '[32] staff cannot ask on behalf of an operator');
reset role;
select is((select count(*)::int from public.compiled_pdf_jobs where case_id = '63300000-0000-4000-8000-000000000001'), 2, '[33] refused calls stored nothing');

-- =====================================================================
-- [34-41] Direct writes and runner RPCs are closed to signed-in users; who reads jobs
-- =====================================================================
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f1');
select throws_ok($$insert into public.compiled_pdf_jobs (client_request_id, case_id, task_id, requested_by, title, source_ids)
                   values (gen_random_uuid(), '63300000-0000-4000-8000-000000000001', '63400000-0000-4000-8000-000000000001',
                           '63000000-0000-4000-8000-0000000000f1', 'Direct', array[pg_temp.ev(1)])$$, '42501', null, '[34] no direct insert');
select throws_ok($$update public.compiled_pdf_jobs set status = 'done' where true$$, '42501', null, '[35] no direct update');
select throws_ok($$select public.claim_compiled_pdf_jobs(5, 'x', 5)$$, '42501', null, '[36] operator cannot claim');
select throws_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'x', '{}')$$, '42501', null, '[37] operator cannot record');
select is((select count(*)::int from public.compiled_pdf_jobs), 2, '[38] f1 reads their two requests');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.compiled_pdf_jobs), 0, '[39] f2 (same case) does not read f1''s requests');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.compiled_pdf_jobs where case_id = '63300000-0000-4000-8000-000000000001'), 2, '[40] owner office reads them');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.compiled_pdf_jobs), 0, '[41] office outside D44 scope reads none');
reset role;

-- =====================================================================
-- [42-48] Runner: claim and context
-- =====================================================================
select pg_temp.as_service();
select is((select count(*)::int from public.claim_compiled_pdf_jobs(1, 'w1', 5)), 1, '[42] one job claimed');
reset role;
select is((select status::text || '/' || attempts || '/' || locked_by from public.compiled_pdf_jobs where id = pg_temp.job(1)), 'running/1/w1',
    '[43] the oldest request runs, attempt 1');
create temp table t_ctx as select public.compiled_pdf_context(pg_temp.job(1)) as c;
grant select on t_ctx to service_role;
select is((select jsonb_array_length(c -> 'pages') from t_ctx), 3, '[44] context has three pages');
select is((select array_agg((p ->> 'evidence_id')::uuid order by (p ->> 'page_no')::int) from t_ctx, jsonb_array_elements(c -> 'pages') p),
    array[pg_temp.ev(3), pg_temp.ev(1), pg_temp.ev(4)], '[45] ... in the chosen order');
select ok((select bool_and((p ->> 'document')::boolean) and bool_and(p -> 'problem' = 'null'::jsonb) from t_ctx, jsonb_array_elements(c -> 'pages') p),
    '[46] the item''s category needs OCR: every page is a document; no problems');
select is((select c -> 'pages' -> 1 -> 'copy' ->> 'width' from t_ctx), '1024', '[47] the 1024 copy of photo 1 is offered');
select is((select c -> 'job' ->> 'category_code' from t_ctx), 'cp_rc_copy', '[48] category of the chosen item');

-- =====================================================================
-- [49-64] Runner: record
-- =====================================================================
create function pg_temp.result(p_sha text) returns jsonb language sql as $$
    select jsonb_build_object('sha256', p_sha, 'size_bytes', 123456,
        'storage_path', 'cases/63300000-0000-4000-8000-000000000001/tasks/63400000-0000-4000-8000-000000000001/' || p_sha || '.pdf',
        'pages', jsonb_build_array(
            jsonb_build_object('page_no', 1, 'evidence_id', pg_temp.ev(3), 'variant', 'original'),
            jsonb_build_object('page_no', 2, 'evidence_id', pg_temp.ev(1), 'variant', 'w1024'),
            jsonb_build_object('page_no', 3, 'evidence_id', pg_temp.ev(4), 'variant', 'original')),
        'skipped', '[]'::jsonb) $$;
grant execute on function pg_temp.result(text) to service_role;
select pg_temp.as_service();
select throws_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'w2', pg_temp.result(repeat('aa', 32)))$$, '22023', null,
    '[49] another worker cannot record');
select throws_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'w1', pg_temp.result(repeat('aa', 32)) || '{"storage_path":"cases/x.pdf"}')$$,
    '22023', 'storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.pdf', '[50] wrong storage path');
select throws_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'w1', pg_temp.result(repeat('aa', 32)) || '{"size_bytes":26214401}')$$,
    '22023', 'size_bytes must be 1 byte to 25 MB', '[51] over 25 MB');
select throws_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'w1', pg_temp.result(repeat('aa', 32))
                     || jsonb_build_object('pages', jsonb_build_array(jsonb_build_object('page_no', 1, 'evidence_id', pg_temp.ev(5), 'variant', 'original'))))$$,
    '22023', 'pages must list sources of the request as page 1..n', '[52] a page that is not a source of the request');
select lives_ok($$select public.record_compiled_pdf(pg_temp.job(1), 'w1', pg_temp.result(repeat('aa', 32)))$$, '[53] recorded');
reset role;
create temp table t_pdf as select * from public.evidence where sha256 = repeat('aa', 32);
select is((select evidence_type::text || '/' || capture_source::text || '/' || mime_type || '/' || original_filename || '/' || size_bytes from t_pdf),
    'document/compiled_pdf/application/pdf/RC copy.pdf/123456', '[54] evidence: document, compiled_pdf, named after the request');
select is((select captured_by::text || '/' || task_id || '/' || checklist_item_id || '/' || storage_backend from t_pdf),
    '63000000-0000-4000-8000-0000000000f1/63400000-0000-4000-8000-000000000001/63600000-0000-4000-8000-000000000001/r2',
    '[55] ... uploaded by the operator, on the task and checklist item, on R2');
select is((select m.sender_id::text || '/' || m.kind || '/' || m.task_id || '/' || m.client_message_id from public.case_messages m join t_pdf on t_pdf.message_id = m.id),
    '63000000-0000-4000-8000-0000000000f1/media/63400000-0000-4000-8000-000000000001/' || pg_temp.rid(1),
    '[56] posted in the thread as the operator''s message, keyed by the request''s client id');
select is((select array_agg(source_evidence_id order by page_no) from public.evidence_sources s join t_pdf on t_pdf.id = s.compiled_evidence_id),
    array[pg_temp.ev(3), pg_temp.ev(1), pg_temp.ev(4)], '[57] pages recorded in order');
select is((select string_agg(variant, ',' order by page_no) from public.evidence_sources s join t_pdf on t_pdf.id = s.compiled_evidence_id),
    'original,w1024,original', '[58] ... with the bytes used');
select is((select string_agg(k.code || '/' || l.source || '/' || l.created_by, ',') from public.evidence_labels l
             join public.evidence_categories k on k.id = l.category_id join t_pdf on t_pdf.id = l.evidence_id where l.is_active),
    'cp_rc_copy/operator/63000000-0000-4000-8000-0000000000f1', '[59] operator label from the checklist item''s category');
select is((select count(*)::int from public.processing_jobs j join t_pdf on t_pdf.id = j.evidence_id), 0, '[60] no processing jobs (never sent to the labeller)');
select is((select status::text || '/' || page_count || '/' || (evidence_id = (select id from t_pdf)) || '/' || (locked_by is null) from public.compiled_pdf_jobs where id = pg_temp.job(1)),
    'done/3/true/true', '[61] job done with the evidence and page count');
select ok((select count(*) = 3 from public.evidence where sha256 in (pg_temp.sha(1), pg_temp.sha(3), pg_temp.sha(4))
             and withdrawn_at is null and capture_source = 'gallery'), '[62] source photos unchanged');
select throws_ok($$update public.evidence_sources set page_no = 9 where true$$, '42501', 'The pages of a compiled PDF cannot be changed', '[63] pages cannot be changed');
select throws_ok($$delete from public.evidence_sources where true$$, '42501', null, '[64] ... nor deleted');

-- =====================================================================
-- [65-70] Who sees the result
-- =====================================================================
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.evidence where sha256 = repeat('aa', 32)), 1, '[65] the operator sees the PDF');
select is((select count(*)::int from public.evidence_sources), 3, '[66] ... and its pages');
select throws_ok($$select pg_temp.req(12, array[(select id from public.evidence where sha256 = repeat('aa', 32))])$$, '42501', null,
    '[67] a compiled PDF cannot be a page of another PDF');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f3');
select is((select count(*)::int from public.evidence_sources), 0, '[68] an operator of another case sees no pages');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.evidence_sources s join public.evidence e on e.id = s.compiled_evidence_id where e.sha256 = repeat('aa', 32)), 3,
    '[69] owner office sees the pages');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.evidence_sources), 0, '[70] office outside scope sees none');
reset role;

-- =====================================================================
-- [71-78] Failure, release and "Try again"
-- =====================================================================
select pg_temp.as_service();
select is((select count(*)::int from public.claim_compiled_pdf_jobs(5, 'w1', 5)), 1, '[71] the second job is claimed');
select lives_ok($$select public.release_compiled_pdf_job(pg_temp.job(2), 'w1')$$, '[72] handed back at the deadline');
reset role;
select is((select status::text || '/' || attempts from public.compiled_pdf_jobs where id = pg_temp.job(2)), 'queued/0', '[73] ... queued, attempt not charged');
select pg_temp.as_service();
select public.claim_compiled_pdf_jobs(5, 'w1', 5);
select public.complete_compiled_pdf_job(pg_temp.job(2), 'w1', 'failed', 'r2_put_http_503');
reset role;
select is((select status::text || '/' || (run_after > now()) || '/' || last_error from public.compiled_pdf_jobs where id = pg_temp.job(2)),
    'queued/true/r2_put_http_503', '[74] a failure with attempts left: queued with back-off');
update public.compiled_pdf_jobs set run_after = now() where id = pg_temp.job(2);
select pg_temp.as_service();
select public.claim_compiled_pdf_jobs(5, 'w1', 5);
select public.complete_compiled_pdf_job(pg_temp.job(2), 'w1', 'failed', 'too_large', true);
reset role;
select is((select status::text || '/' || last_error from public.compiled_pdf_jobs where id = pg_temp.job(2)), 'failed/too_large', '[75] a final failure ends failed');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f2');
select throws_ok($$select public.retry_compiled_pdf(pg_temp.job(2))$$, '42501', 'Not your PDF request', '[76] another operator cannot retry it');
select pg_temp.as_user('63000000-0000-4000-8000-0000000000f1');
select lives_ok($$select public.retry_compiled_pdf(pg_temp.job(2))$$, '[77] the operator tries again');
reset role;
select is((select status::text || '/' || attempts || '/' || coalesce(last_error, '-') from public.compiled_pdf_jobs where id = pg_temp.job(2)),
    'queued/0/-', '[78] ... queued with fresh attempts');

select * from finish();
rollback;
