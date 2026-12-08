-- D82 (20261208400000_task_done_after_upload.sql): an operator marks a task done only after at least one of their
-- files on it reached the server; office completion needs no upload; missing mandatory items still never block.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','62000000-0000-4000-8000-0000000000b1','authenticated','authenticated','tdu-off@example.com',null,'{"role":"office","full_name":"TDU Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','62000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919860000621','{"role":"field","full_name":"TDU Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','62000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919860000622','{"role":"field","full_name":"TDU Field 2"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('62100000-0000-4000-8000-000000000001', 'TDU Insurer', 'TDU', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id, status)
values ('62200000-0000-4000-8000-000000000001', '62100000-0000-4000-8000-000000000001', 'TDU-1', 'motor',
        '62000000-0000-4000-8000-0000000000b1', 'assigned');
insert into public.tasks (id, case_id, title, assignee_id, status) values
 ('62300000-0000-4000-8000-000000000001', '62200000-0000-4000-8000-000000000001', 'No files',      '62000000-0000-4000-8000-0000000000f1', 'pending'),
 ('62300000-0000-4000-8000-000000000002', '62200000-0000-4000-8000-000000000001', 'With a file',   '62000000-0000-4000-8000-0000000000f1', 'pending'),
 ('62300000-0000-4000-8000-000000000003', '62200000-0000-4000-8000-000000000001', 'Office closes', '62000000-0000-4000-8000-0000000000f1', 'pending'),
 ('62300000-0000-4000-8000-000000000004', '62200000-0000-4000-8000-000000000001', 'Other''s file',  '62000000-0000-4000-8000-0000000000f1', 'pending');
insert into public.task_checklist_items (task_id, position, description, is_mandatory, status) values
 ('62300000-0000-4000-8000-000000000002', 1, 'Front photo', true, 'pending');
-- T2: one file by f1; T4: one file captured by another operator (f2) only
insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
values
 ('62200000-0000-4000-8000-000000000001', '62300000-0000-4000-8000-000000000002', 'photo', 'camera',
  'cases/62200000-0000-4000-8000-000000000001/tasks/62300000-0000-4000-8000-000000000002/' || repeat('a1', 32) || '.jpg',
  'image/jpeg', repeat('a1', 32), '62000000-0000-4000-8000-0000000000f1'),
 ('62200000-0000-4000-8000-000000000001', '62300000-0000-4000-8000-000000000004', 'photo', 'camera',
  'cases/62200000-0000-4000-8000-000000000001/tasks/62300000-0000-4000-8000-000000000004/' || repeat('a2', 32) || '.jpg',
  'image/jpeg', repeat('a2', 32), '62000000-0000-4000-8000-0000000000f2');

select has_function('public', 'my_task_upload_count', array['uuid'], 'my_task_upload_count exists');
select is(private.task_upload_count('62300000-0000-4000-8000-000000000002', '62000000-0000-4000-8000-0000000000f1'), 1, 'helper counts the operator''s file');
select is(private.task_upload_count('62300000-0000-4000-8000-000000000004', '62000000-0000-4000-8000-0000000000f1'), 0, 'helper ignores another operator''s file');

set local role authenticated;
set local request.jwt.claims to '{"sub":"62000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is(public.my_task_upload_count('62300000-0000-4000-8000-000000000001'), 0, 'app count: no files yet');
select is(public.my_task_upload_count('62300000-0000-4000-8000-000000000002'), 1, 'app count: one file');
select throws_ok($$select public.complete_field_task('62300000-0000-4000-8000-000000000001')$$, 'P0001', null,
    'operator without an uploaded file cannot mark done');
select throws_like($$select public.complete_field_task('62300000-0000-4000-8000-000000000001')$$, 'no_files_on_task%',
    'the error names no_files_on_task');
select throws_ok($$select public.complete_field_task('62300000-0000-4000-8000-000000000004')$$, 'P0001', null,
    'another operator''s file does not count');
select lives_ok($$select public.complete_field_task('62300000-0000-4000-8000-000000000002')$$,
    'with one uploaded file the task can be marked done (required checklist item still open: not blocked)');
set local request.jwt.claims to '{"sub":"62000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$select public.complete_field_task('62300000-0000-4000-8000-000000000003')$$,
    'office marks complete without any upload');
reset role;
select is((select status::text from public.tasks where id = '62300000-0000-4000-8000-000000000001'), 'pending', 'refused task stays open');
select is((select count(*)::int from public.case_messages where task_id = '62300000-0000-4000-8000-000000000002'
            and visibility = 'staff' and body like 'Task completed by% 0 of 1 required checklist items collected'), 1,
    'the staff-only missing-items note is still posted');

select * from finish();
rollback;
