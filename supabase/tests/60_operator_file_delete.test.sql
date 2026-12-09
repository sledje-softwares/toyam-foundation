-- D80 operator file delete / office restore (20261208200000_operator_file_delete.sql): delete_own_evidence()
-- (field, own files only, any time, idempotent on client_request_id and on an already deleted file),
-- restore_evidence() (staff in D44 scope, orchestrator; field refused), append-only evidence_removals, the
-- deleted_at state written only through events, RLS visibility (uploader keeps the file, other operators lose it),
-- checklist unticks, report placement / choices / version exclude the file, OCR / video wanted, comments,
-- processing jobs skipped and re-queued, audit rows and staff-only notes. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(71);

-- ---------------------------------------------------------------------
-- Fixture (prefix 60): b1 office (owns D1), b2 office (out of scope), c1 orchestrator,
-- f1 field (task T1 on D1, sends P1 P2 P3, P4 withdrawn), f2 field (task T2 on D1).
-- Template TDV: vehicle section [dv_vehicle]. Checklist on T1: A [dv_vehicle], B [dv_any].
-- P1 vehicle + any, P2 any, P3 vehicle (no checklist), I1 insurer attachment.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','60000000-0000-4000-8000-0000000000b1','authenticated','authenticated','dv-off1@example.com',null,'{"role":"office","full_name":"DV Office One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','60000000-0000-4000-8000-0000000000b2','authenticated','authenticated','dv-off2@example.com',null,'{"role":"office","full_name":"DV Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','60000000-0000-4000-8000-0000000000c1','authenticated','authenticated','dv-orch@example.com',null,'{"role":"orchestrator","full_name":"DV Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','60000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919860000001','{"role":"field","full_name":"DV Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','60000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919860000002','{"role":"field","full_name":"DV Field Two"}','{}');
insert into public.insurers (id, name, code) values ('60100000-0000-4000-8000-000000000001', 'Delete Insurer', 'TDV');
insert into public.evidence_categories (id, code, name) values
 ('60900000-0000-4000-8000-000000000001', 'dv_vehicle', 'DV vehicle'),
 ('60900000-0000-4000-8000-000000000002', 'dv_any', 'DV any');
select public.load_case_template('{"insurer_code":"TDV","claim_type":"motor","variant":"od","name":"TDV OD","output_formats":["pdf"],
  "sections":[{"key":"claim","title":"Claim","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"}]},
     {"key":"vehicle","title":"Vehicle","categories":["dv_vehicle"],"fields":[{"key":"odometer","label":"Odometer","type":"number"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select '60300000-0000-4000-8000-000000000001', '60100000-0000-4000-8000-000000000001', 'TDV-1', 'motor', t.id,
       '60000000-0000-4000-8000-0000000000b1', 'office_review'
  from public.case_templates t where t.insurer_id = '60100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('60400000-0000-4000-8000-000000000001', '60300000-0000-4000-8000-000000000001', 'Garage', '60000000-0000-4000-8000-0000000000f1'),
 ('60400000-0000-4000-8000-000000000002', '60300000-0000-4000-8000-000000000001', 'Spot',   '60000000-0000-4000-8000-0000000000f2');
insert into public.task_checklist_items (id, task_id, position, description, category_id, is_mandatory) values
 ('60500000-0000-4000-8000-00000000000a', '60400000-0000-4000-8000-000000000001', 1, 'Vehicle photos', '60900000-0000-4000-8000-000000000001', true),
 ('60500000-0000-4000-8000-00000000000b', '60400000-0000-4000-8000-000000000001', 2, 'Any photos',     '60900000-0000-4000-8000-000000000002', false);

create temp table t_files (k text primary key, v jsonb) on commit drop;
insert into t_files
select k, jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', sha, 'mime_type', 'image/jpeg',
          'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
          'storage_path', 'cases/60300000-0000-4000-8000-000000000001/tasks/60400000-0000-4000-8000-000000000001/' || sha || '.jpg')
  from (values ('p1', repeat('d1', 32)), ('p2', repeat('d2', 32)), ('p3', repeat('d3', 32)), ('p4', repeat('d4', 32))) f (k, sha);
grant select on t_files to authenticated;
create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create temp table t_res (k text primary key, v jsonb) on commit drop;
grant all on t_res to authenticated;

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.id(p_k text) returns uuid language sql as $$ select v from t_ids where k = p_k $$;
create function pg_temp.cnt(p_item text) returns int language sql as $$
    select evidence_count::int from public.v_case_checklist where checklist_item_id = ('60500000-0000-4000-8000-00000000000' || p_item)::uuid $$;
create function pg_temp.photos() returns text language sql as $$
    select coalesce(string_agg(t.k, ',' order by t.k), '')
      from jsonb_array_elements(public.prepare_report_version('60300000-0000-4000-8000-000000000001') -> 'photos') x
      join t_ids t on t.v = (x->>'evidence_id')::uuid $$;

-- f1 sends P1, P2, P3 (three messages) and P4, which they withdraw
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select public.post_thread_message('60300000-0000-4000-8000-000000000001', ('60600000-0000-4000-8000-00000000000' || n)::uuid,
       'media', null, '60400000-0000-4000-8000-000000000001', null, (select jsonb_agg(v) from t_files where k = 'p' || n))
  from generate_series(1, 4) n;
select public.withdraw_message((select id from public.case_messages where client_message_id = '60600000-0000-4000-8000-000000000004'));
reset role; reset request.jwt.claims;
insert into t_ids select 'p' || right(e.sha256, 1), e.id from public.evidence e where e.sha256 in (repeat('d1', 32), repeat('d2', 32), repeat('d3', 32), repeat('d4', 32));
-- an office upload on the same case (sent by someone else; insurer attachments have no uploader at all)
insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
values ('60300000-0000-4000-8000-000000000001', 'photo', 'web_upload',
        'cases/60300000-0000-4000-8000-000000000001/files/' || repeat('d9', 32) || '.jpg', 'image/jpeg', repeat('d9', 32),
        '60000000-0000-4000-8000-0000000000b1');
insert into t_ids select 'i1', id from public.evidence where sha256 = repeat('d9', 32);
insert into public.evidence_labels (evidence_id, category_id, confidence, source, description)
values (pg_temp.id('p1'), '60900000-0000-4000-8000-000000000001', 0.9, 'llm', 'Front of the car'),
       (pg_temp.id('p1'), '60900000-0000-4000-8000-000000000002', 0.9, 'llm', null),
       (pg_temp.id('p2'), '60900000-0000-4000-8000-000000000002', 0.9, 'llm', null),
       (pg_temp.id('p3'), '60900000-0000-4000-8000-000000000001', 0.9, 'llm', 'Rear of the car');

-- [1-5] grants and structure
select ok(not has_function_privilege('anon', 'public.delete_own_evidence(uuid,uuid)', 'execute'), 'anon cannot call delete_own_evidence');
select ok(not has_function_privilege('anon', 'public.restore_evidence(uuid,text)', 'execute'), 'anon cannot call restore_evidence');
select ok(has_function_privilege('authenticated', 'public.delete_own_evidence(uuid,uuid)', 'execute'), 'signed-in users can call delete_own_evidence (it checks the role)');
select ok(not has_table_privilege('authenticated', 'public.evidence_removals', 'insert'), 'nobody inserts delete events directly');
select ok(not has_table_privilege('authenticated', 'public.evidence_removals', 'update'), 'nobody updates delete events');

-- [6-10] before: f2 sees f1's files; checklist covered; report has P1 and P3
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where id in (pg_temp.id('p1'), pg_temp.id('p2'), pg_temp.id('p3'))), 3,
    'another operator on the case sees the three files before the delete');
reset role; reset request.jwt.claims;
select is(pg_temp.cnt('a'), 2, 'item A is covered by P1 and P3');
select is(pg_temp.cnt('b'), 2, 'item B is covered by P1 and P2');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b1');
select is(pg_temp.photos(), 'p1,p3', 'the report places P1 and P3 in the vehicle section');
select lives_ok($$select public.set_report_photo_choices('60300000-0000-4000-8000-000000000001', 'vehicle',
                    jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.id('p1'), 'position', 1)))$$,
    'the office chooses P1 for the vehicle section');
reset role; reset request.jwt.claims;

-- [11-16] who may not delete
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f2');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('p1'), gen_random_uuid())$$,
    'P0002', 'File not found', 'another operator cannot delete the file (looks like no file)');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('i1'), gen_random_uuid())$$,
    'P0002', 'File not found', 'a file the office uploaded cannot be deleted by the operator');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('p4'), gen_random_uuid())$$,
    '55000', 'This file was withdrawn', 'a withdrawn file is refused');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('p1'), null)$$,
    '22023', 'evidence_id and client_request_id are required', 'client_request_id is required');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('p1'), gen_random_uuid())$$,
    '42501', 'Only field operators can delete the files they sent', 'office staff cannot use the operator delete');
select throws_ok($$update public.evidence set deleted_at = now(), deleted_by = '60000000-0000-4000-8000-0000000000f1' where id = pg_temp.id('p1')$$,
    '42501', 'Use delete_own_evidence() or restore_evidence()', 'staff cannot set deleted_at directly (guard)');
reset role; reset request.jwt.claims;

-- [17-24] f1 deletes P1; retries are idempotent
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
insert into t_res select 'd1', public.delete_own_evidence(pg_temp.id('p1'), '60700000-0000-4000-8000-000000000001');
select is((select v->>'replayed' from t_res where k = 'd1'), 'false', 'the operator deletes their photo');
insert into t_res select 'd1r', public.delete_own_evidence(pg_temp.id('p1'), '60700000-0000-4000-8000-000000000001');
select is((select v->>'replayed' from t_res where k = 'd1r'), 'true', 'a retry with the same client_request_id is a replay');
select is((select v->>'deleted_at' from t_res where k = 'd1r'), (select v->>'deleted_at' from t_res where k = 'd1'),
    'the replay returns the first delete time');
insert into t_res select 'd1b', public.delete_own_evidence(pg_temp.id('p1'), gen_random_uuid());
select is((select v->>'replayed' from t_res where k = 'd1b'), 'true', 'deleting an already deleted file with a new id is a no-op');
select throws_ok($$select public.delete_own_evidence(pg_temp.id('p2'), '60700000-0000-4000-8000-000000000001')$$,
    '42501', 'client_request_id is already used', 'a client_request_id used for another file is refused');
select is((select deleted_by from public.evidence where id = pg_temp.id('p1')), '60000000-0000-4000-8000-0000000000f1'::uuid,
    'the uploader still reads the deleted file, with deleted_by set (Deleted by me)');
select is((select count(*)::int from public.evidence_removals), 1, 'the operator reads their one delete event');
select throws_ok($$insert into public.evidence_removals (evidence_id, case_id, action, actor_id)
                   values (pg_temp.id('p2'), '60300000-0000-4000-8000-000000000001', 'delete', '60000000-0000-4000-8000-0000000000f1')$$,
    '42501', null::text, 'a direct insert of a delete event is refused');
reset role; reset request.jwt.claims;

-- [25-30] records: one event, audit row, staff-only note, jobs skipped, append-only
select is((select count(*)::int from public.evidence_removals where evidence_id = pg_temp.id('p1')), 1,
    'retries and the second delete stored no extra event');
select is((select count(*)::int from public.audit_log where action = 'EVIDENCE_DELETED_BY_OPERATOR' and record_id = pg_temp.id('p1')), 1,
    'the delete is in the audit log once');
select is((select visibility from public.case_messages
            where case_id = '60300000-0000-4000-8000-000000000001' and body like 'DV Field One deleted a photo%'), 'staff',
    'a staff-only note tells the office who deleted which file');
select is((select count(*)::int from public.processing_jobs where evidence_id = pg_temp.id('p1') and status = 'queued'), 0,
    'no job of the deleted file stays queued');
select ok((select bool_and(status = 'skipped' and last_error = 'deleted') from public.processing_jobs where evidence_id = pg_temp.id('p1')),
    'the queued jobs were skipped with reason deleted');
select throws_ok($$update public.evidence_removals set reason = 'x' where true$$, '42501',
    'File delete / restore records cannot be edited', 'delete events cannot be edited (even by the owner role)');

-- [31-35] visibility after the delete
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where id = pg_temp.id('p1')), 0, 'another operator no longer sees the deleted file');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = pg_temp.id('p1')), 0,
    'nor its labels');
select is((select count(*)::int from public.evidence_removals), 0, 'nor any delete event');
select throws_ok($$select public.add_evidence_comment(pg_temp.id('p1'), 'x', gen_random_uuid())$$,
    'P0002', 'File not found', 'another operator cannot comment on it (no such file, rule 4)');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.add_evidence_comment(pg_temp.id('p1'), 'x', gen_random_uuid())$$,
    '55000', 'This file was deleted', 'the uploader cannot comment on the deleted file (read-only)');
reset role; reset request.jwt.claims;

-- [36-44] checklist, report, OCR after the delete
select is(pg_temp.cnt('a'), 1, 'item A keeps P3 and stays ticked');
select is(pg_temp.cnt('b'), 1, 'item B keeps P2 and stays ticked');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '60500000-0000-4000-8000-00000000000a'), 1,
    'the uploader''s checklist counts without the deleted file too');
reset role; reset request.jwt.claims;
select ok(not public.ocr_wanted(pg_temp.id('p1')), 'no OCR is wanted for a deleted file');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b1');
select is(pg_temp.photos(), 'p3', 'the report leaves the deleted file out (its choice is ignored, P3 placed by category)');
select is((select count(*)::int from jsonb_array_elements(public.prepare_report_preview('60300000-0000-4000-8000-000000000001') -> 'unplaced_photos') x
            where (x->>'evidence_id')::uuid = pg_temp.id('p1')), 0, 'the preview does not list it as unplaced either');
select throws_ok($$select public.set_report_photo_choices('60300000-0000-4000-8000-000000000001', 'vehicle',
                     jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.id('p1'), 'position', 1)))$$,
    '22023', null::text, 'a deleted photo cannot be chosen for the report');
select is((select count(*)::int from public.evidence where id = pg_temp.id('p1') and deleted_at is not null), 1,
    'staff in scope still read the deleted file (Deleted by operator)');
select is((select count(*)::int from public.evidence_removals where evidence_id = pg_temp.id('p1')), 1,
    'staff in scope read the delete event');
reset role; reset request.jwt.claims;

-- [45] annexures refuse the deleted file
insert into public.reports (id, case_id, version, storage_path, uploaded_by)
values ('60800000-0000-4000-8000-000000000001', '60300000-0000-4000-8000-000000000001', 1,
        '60300000-0000-4000-8000-000000000001/60800000-0000-4000-8000-000000000001/report.pdf', '60000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.report_annexures (report_id, evidence_id, position)
                   values ('60800000-0000-4000-8000-000000000001', pg_temp.id('p1'), 1)$$,
    '23514', null::text, 'a deleted file cannot be an annexure');

-- [46-50] who may not restore
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.restore_evidence(pg_temp.id('p1'), null)$$,
    '42501', 'Only office staff can restore a deleted file', 'the operator cannot undelete');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f2');
select throws_ok($$select public.restore_evidence(pg_temp.id('p1'), null)$$,
    '42501', 'Only office staff can restore a deleted file', 'another operator cannot restore');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.restore_evidence(pg_temp.id('p1'), null)$$,
    'P0002', 'File not found', 'office staff out of scope cannot restore (D44)');
select is((select count(*)::int from public.evidence_removals), 0, 'office staff out of scope read no delete events');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.restore_evidence(pg_temp.id('p1'), repeat('x', 501))$$,
    '22023', 'A reason can be at most 500 characters', 'a reason over 500 characters is refused');

-- [51-60] b1 restores
select lives_ok($$select public.restore_evidence(pg_temp.id('p1'), '  Deleted by mistake, operator called  ')$$,
    'the office owner restores the file');
reset role; reset request.jwt.claims;
select is((select deleted_at from public.evidence where id = pg_temp.id('p1')), null, 'the file is no longer deleted');
select is((select reason from public.evidence_removals where evidence_id = pg_temp.id('p1') and action = 'restore'),
    'Deleted by mistake, operator called', 'the restore event keeps the trimmed reason');
select is((select count(*)::int from public.audit_log where action = 'EVIDENCE_RESTORED' and record_id = pg_temp.id('p1')), 1,
    'the restore is in the audit log');
select ok((select bool_and(status = 'queued') from public.processing_jobs where evidence_id = pg_temp.id('p1')),
    'jobs skipped by the delete are queued again');
select is((select visibility from public.case_messages
            where case_id = '60300000-0000-4000-8000-000000000001' and body like 'DV Office One restored a photo deleted by DV Field One%'), 'staff',
    'a staff-only note records the restore');
select is(pg_temp.cnt('a'), 2, 'item A counts P1 again');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where id = pg_temp.id('p1')), 1, 'the other operator sees the file again');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000b1');
select is(pg_temp.photos(), 'p1', 'the report uses the office''s choice P1 again');
select lives_ok($$select public.restore_evidence(pg_temp.id('p1'), null)$$, 'restoring a file that is not deleted is a no-op');
reset role; reset request.jwt.claims;
select is((select count(*)::int from public.evidence_removals where evidence_id = pg_temp.id('p1')), 2, 'the no-op stored no event');

-- [62-64] after the task closed the operator can still delete; the orchestrator restores
update public.tasks set status = 'completed' where id = '60400000-0000-4000-8000-000000000001';
select pg_temp.as_user('60000000-0000-4000-8000-0000000000f1');
select is((select public.delete_own_evidence(pg_temp.id('p2'), gen_random_uuid()) ->> 'replayed'), 'false',
    'the operator deletes a file after their task closed');
select is((select count(*)::int from public.evidence_removals), 2, 'the operator reads only their own delete events, not restores');
select pg_temp.as_user('60000000-0000-4000-8000-0000000000c1');
select lives_ok($$select public.restore_evidence(pg_temp.id('p2'))$$, 'the orchestrator restores without a reason');
reset role; reset request.jwt.claims;

-- [65-68] guard and events as the owner role
select throws_ok($$update public.evidence set deleted_at = now() where id = pg_temp.id('p3')$$, '42501',
    'Use delete_own_evidence() or restore_evidence()', 'deleted_at changes only through an event (owner role too)');
select throws_ok($$delete from public.evidence_removals where true$$, '42501',
    'File delete / restore records cannot be deleted', 'delete events cannot be removed');
select is((select deleted_at from public.evidence where id = pg_temp.id('p2')), null, 'P2 restored by the orchestrator');
select is((select count(*)::int from public.evidence where deleted_at is not null and case_id = '60300000-0000-4000-8000-000000000001'), 0,
    'nothing on the case is deleted at the end');

-- [69-71] the helper for readers that hold only an id
select ok(not private.evidence_is_removed(pg_temp.id('p3')), 'a file in use is not removed');
select ok(private.evidence_is_removed(pg_temp.id('p4')), 'a withdrawn file is removed');
select ok(private.evidence_is_removed(gen_random_uuid()), 'an unknown file counts as removed');

select * from finish();
rollback;
