-- Images and PDFs reconcile (20261208900000_images_pdfs_reconcile.sql): the combined behaviour of D80 (operator
-- delete / office restore), D81 (insurer files shared with a task), D82 (task done after an upload), D83 (compiled
-- PDFs) and D77 mail-analysis wake-up where the parallel migrations redefine or depend on each other.
-- Self-contained; rolled back (vault secrets and net.http_request_queue rows included).
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

-- ---------------------------------------------------------------------
-- Fixture (prefix 65): b1 office (owns the case), f1 field (task T1 with item A [rc_vehicle]), f2 field (task T2).
-- f1 sends P1 (rc_vehicle) and P2 on T1; insurer attachment M1 (rc_vehicle) shared with T1.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','65000000-0000-4000-8000-0000000000b1','authenticated','authenticated','rc-off1@example.com',null,'{"role":"office","full_name":"RC Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','65000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919865000001','{"role":"field","full_name":"RC Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','65000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919865000002','{"role":"field","full_name":"RC Field Two"}','{}');
insert into public.insurers (id, name, code) values ('65100000-0000-4000-8000-000000000001', 'Reconcile Insurer', 'TRC');
insert into public.evidence_categories (id, code, name) values ('65900000-0000-4000-8000-000000000001', 'rc_vehicle', 'RC vehicle');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id, status)
values ('65300000-0000-4000-8000-000000000001', '65100000-0000-4000-8000-000000000001', 'TRC-1', 'motor',
        '65000000-0000-4000-8000-0000000000b1', 'assigned');
insert into public.tasks (id, case_id, title, assignee_id, status) values
 ('65400000-0000-4000-8000-000000000001', '65300000-0000-4000-8000-000000000001', 'Garage', '65000000-0000-4000-8000-0000000000f1', 'pending'),
 ('65400000-0000-4000-8000-000000000002', '65300000-0000-4000-8000-000000000001', 'Spot',   '65000000-0000-4000-8000-0000000000f2', 'pending');
insert into public.task_checklist_items (id, task_id, position, description, category_id, is_mandatory) values
 ('65500000-0000-4000-8000-00000000000a', '65400000-0000-4000-8000-000000000001', 1, 'Vehicle photos', '65900000-0000-4000-8000-000000000001', true);
insert into public.emails (id, gmail_message_id, from_address, subject, body_text, received_at, status, case_id) values
 ('65600000-0000-4000-8000-000000000001', 'rc-mail-1', 'claims@insurer.example', 'Claim TRC-1', 'Mail TRC-1', now(), 'processed',
  '65300000-0000-4000-8000-000000000001');
insert into public.email_attachments (id, email_id, filename, mime_type, storage_path, sha256, is_evidence)
values ('65610000-0000-4000-8000-000000000001', '65600000-0000-4000-8000-000000000001', 'rc.jpg', 'image/jpeg',
        'emails/65600000-0000-4000-8000-000000000001/att-1', repeat('e1', 32), true);
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, sha256,
                             original_filename, email_attachment_id, captured_by)
values ('65700000-0000-4000-8000-0000000000e1', '65300000-0000-4000-8000-000000000001', 'photo', 'email_attachment', 'supabase',
        'emails/65600000-0000-4000-8000-000000000001/att-1', 'image/jpeg', repeat('e1', 32), 'rc.jpg',
        '65610000-0000-4000-8000-000000000001', null);

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.id(p_k text) returns uuid language sql as $$ select v from t_ids where k = p_k $$;
create function pg_temp.cnt() returns int language sql as $$
    select evidence_count::int from public.v_case_checklist where checklist_item_id = '65500000-0000-4000-8000-00000000000a' $$;
create function pg_temp.photo(p_sha text) returns jsonb language sql as $$
    select jsonb_build_array(jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', p_sha,
        'mime_type', 'image/jpeg', 'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
        'storage_path', 'cases/65300000-0000-4000-8000-000000000001/tasks/65400000-0000-4000-8000-000000000001/' || p_sha || '.jpg')) $$;

-- the office shares M1 with T1; f1 sends P1 and P2
select pg_temp.as_user('65000000-0000-4000-8000-0000000000b1');
select public.share_task_files('65400000-0000-4000-8000-000000000001', array['65700000-0000-4000-8000-0000000000e1']::uuid[]);
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select public.post_thread_message('65300000-0000-4000-8000-000000000001', '65800000-0000-4000-8000-000000000001',
       'media', null, '65400000-0000-4000-8000-000000000001', null, pg_temp.photo(repeat('c1', 32)));
select public.post_thread_message('65300000-0000-4000-8000-000000000001', '65800000-0000-4000-8000-000000000002',
       'media', null, '65400000-0000-4000-8000-000000000001', null, pg_temp.photo(repeat('c2', 32)));
reset role; reset request.jwt.claims;
insert into t_ids select case e.sha256 when repeat('c1', 32) then 'p1' else 'p2' end, e.id
  from public.evidence e where e.sha256 in (repeat('c1', 32), repeat('c2', 32));
insert into public.evidence_labels (evidence_id, category_id, confidence, source, description)
values (pg_temp.id('p1'), '65900000-0000-4000-8000-000000000001', 0.9, 'llm', 'Front of the car'),
       ('65700000-0000-4000-8000-0000000000e1', '65900000-0000-4000-8000-000000000001', 0.9, 'llm', 'Insurer photo of the car');

-- ---------------------------------------------------------------------
-- 1. v_case_checklist: D80 + D81 together
-- ---------------------------------------------------------------------
select pg_temp.as_user('65000000-0000-4000-8000-0000000000b1');
select is(pg_temp.cnt(), 2, '[1] office: P1 and the insurer photo count for the item');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select is(pg_temp.cnt(), 1, '[2] f1: the shared insurer photo does not count (D81), P1 does');
select ok(exists (select 1 from public.evidence where id = '65700000-0000-4000-8000-0000000000e1'), '[3] f1 reads the shared insurer photo');
reset role; reset request.jwt.claims;
select is(private.task_upload_count('65400000-0000-4000-8000-000000000001', '65000000-0000-4000-8000-0000000000f1'), 2,
    '[4] two uploads on T1 before any delete');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select is(public.my_task_upload_count('65400000-0000-4000-8000-000000000001'), 2, '[5] my_task_upload_count agrees');

-- f1 deletes P1
select lives_ok($$select public.delete_own_evidence(pg_temp.id('p1'), '65a00000-0000-4000-8000-000000000001')$$, '[6] f1 deletes P1');
select is(pg_temp.cnt(), 0, '[7] f1: the deleted P1 no longer ticks the item; the insurer photo still does not');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000b1');
select is(pg_temp.cnt(), 1, '[8] office: only the insurer photo counts now (D80 filter kept with D81)');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where id = pg_temp.id('p1')), 0, '[9] f2 no longer sees the deleted P1');

-- D81 shared files are never deletable: insurer attachments have no uploader
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.delete_own_evidence('65700000-0000-4000-8000-0000000000e1', '65a00000-0000-4000-8000-000000000002')$$,
    'P0002', null, '[10] f1 cannot delete the insurer photo shared with them');
select ok(exists (select 1 from public.evidence where id = '65700000-0000-4000-8000-0000000000e1' and deleted_at is null),
    '[11] ... it stays shared and not deleted');

-- ---------------------------------------------------------------------
-- 2. D82 + D80: deleted (and withdrawn) files do not count toward Mark task done
-- ---------------------------------------------------------------------
select is(public.my_task_upload_count('65400000-0000-4000-8000-000000000001'), 1, '[12] P1 deleted: one upload left');
select lives_ok($$select public.delete_own_evidence(pg_temp.id('p2'), '65a00000-0000-4000-8000-000000000003')$$, '[13] f1 deletes P2');
select is(public.my_task_upload_count('65400000-0000-4000-8000-000000000001'), 0, '[14] no uploads left');
select throws_like($$select public.complete_field_task('65400000-0000-4000-8000-000000000001')$$, 'no_files_on_task%',
    '[15] f1 cannot mark T1 done with only deleted files');

-- ---------------------------------------------------------------------
-- 3. D83 + D80: a deleted photo cannot be a page; restore makes it one again
-- ---------------------------------------------------------------------
reset role; reset request.jwt.claims;
select is(private.compiled_pdf_source_problem(pg_temp.id('p2'), '65400000-0000-4000-8000-000000000001',
          '65000000-0000-4000-8000-0000000000f1'), 'deleted', '[16] source problem: deleted');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select throws_like($$select public.request_compiled_pdf('65400000-0000-4000-8000-000000000001', array[pg_temp.id('p2')], 'RC copy',
                                                         null, '65b00000-0000-4000-8000-000000000001')$$,
    '%deleted%', '[17] request_compiled_pdf refuses a deleted photo');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000b1');
select lives_ok($$select public.restore_evidence(pg_temp.id('p2'), 'Needed')$$, '[18] office restores P2');
reset role; reset request.jwt.claims;
select is(private.compiled_pdf_source_problem(pg_temp.id('p2'), '65400000-0000-4000-8000-000000000001',
          '65000000-0000-4000-8000-0000000000f1'), null, '[19] restored P2 can be a page again');
select is(private.task_upload_count('65400000-0000-4000-8000-000000000001', '65000000-0000-4000-8000-0000000000f1'), 1,
    '[20] restored P2 counts as an upload again');

-- ---------------------------------------------------------------------
-- 4. D83 compiled PDF under D80: accepted by the guard, no processing jobs, deletable by its operator
-- ---------------------------------------------------------------------
insert into public.case_messages (id, case_id, sender_id, kind, body, task_id, client_message_id)
values ('65c00000-0000-4000-8000-000000000001', '65300000-0000-4000-8000-000000000001', '65000000-0000-4000-8000-0000000000f1',
        'media', null, '65400000-0000-4000-8000-000000000001', '65c00000-0000-4000-8000-0000000000aa');
select lives_ok($$insert into public.evidence (id, case_id, task_id, message_id, evidence_type, capture_source, storage_backend,
                                               storage_path, mime_type, size_bytes, sha256, captured_by, original_filename, device_info)
                  values ('65c10000-0000-4000-8000-000000000001', '65300000-0000-4000-8000-000000000001',
                          '65400000-0000-4000-8000-000000000001', '65c00000-0000-4000-8000-000000000001', 'document',
                          'compiled_pdf', 'r2',
                          'cases/65300000-0000-4000-8000-000000000001/tasks/65400000-0000-4000-8000-000000000001/' || repeat('f1', 32) || '.pdf',
                          'application/pdf', 2000, repeat('f1', 32), '65000000-0000-4000-8000-0000000000f1', 'RC copy.pdf',
                          '{"pages":1}'::jsonb)$$, '[21] a compiled PDF row passes the evidence triggers');
select is((select deleted_at from public.evidence where id = '65c10000-0000-4000-8000-000000000001'), null, '[22] ... not deleted');
select is((select count(*)::int from public.processing_jobs where evidence_id = '65c10000-0000-4000-8000-000000000001'), 0,
    '[23] ... and gets no processing jobs');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000f1');
select lives_ok($$select public.delete_own_evidence('65c10000-0000-4000-8000-000000000001', '65a00000-0000-4000-8000-000000000004')$$,
    '[24] the operator deletes their compiled PDF');
select pg_temp.as_user('65000000-0000-4000-8000-0000000000b1');
select lives_ok($$select public.restore_evidence('65c10000-0000-4000-8000-000000000001', null)$$, '[25] the office restores it');
select is((select deleted_at from public.evidence where id = '65c10000-0000-4000-8000-000000000001'), null, '[26] ... back in use');

-- ---------------------------------------------------------------------
-- 5. wake_pipeline: a due mail-analysis job wakes the runner on its own (D77)
-- ---------------------------------------------------------------------
reset role; reset request.jwt.claims;
update public.processing_jobs set status = 'done', finished_at = now() where status in ('queued', 'running');
update public.compiled_pdf_jobs set status = 'done', finished_at = now() where status in ('queued', 'running');
update public.email_analysis_jobs set status = 'done', finished_at = now() where status in ('queued', 'running');
delete from vault.secrets where name in ('pipeline_run_url', 'pipeline_run_secret');
select vault.create_secret('http://127.0.0.1:9/functions/v1/pipeline-run-65', 'pipeline_run_url');
select vault.create_secret('test-secret-65', 'pipeline_run_secret');
update private.pipeline_wake_state set last_wake_at = null where id = 1;
select private.wake_pipeline();
select is((select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run-65'), 0,
    '[27] no work: no wake');
insert into public.email_analysis_jobs (email_id, case_id, run_after)
values ('65600000-0000-4000-8000-000000000001', '65300000-0000-4000-8000-000000000001', now() + interval '1 hour')
on conflict (email_id, case_id) do update set status = 'queued', run_after = excluded.run_after, finished_at = null;
select private.wake_pipeline();
select is((select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run-65'), 0,
    '[28] a mail job in back-off: no wake');
update public.email_analysis_jobs set run_after = now() - interval '1 second'
 where email_id = '65600000-0000-4000-8000-000000000001' and case_id = '65300000-0000-4000-8000-000000000001';
select private.wake_pipeline();
select is((select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run-65'), 1,
    '[29] a due mail-analysis job wakes the runner');
update private.pipeline_wake_state set last_wake_at = null where id = 1;
update public.email_analysis_jobs set status = 'running', run_after = now() + interval '1 hour'
 where email_id = '65600000-0000-4000-8000-000000000001' and case_id = '65300000-0000-4000-8000-000000000001';
select private.wake_pipeline();
select is((select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run-65'), 2,
    '[30] a running mail-analysis job keeps the runner awake');

select * from finish();
rollback;
