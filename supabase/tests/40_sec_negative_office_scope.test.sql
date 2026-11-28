-- Security negative tests (agent A, 2026-11-28), part 3: office employees outside their D44 scope.
-- Office A owns case A; office B owns case B. A must not read or change anything of case B: tables,
-- views, RPCs, and the storage buckets email-raw / reports. Also: staff writes that bypass the RPCs
-- (status, emails, uploaded report versions). Known gaps are TODO tests (SEC-DB-n,
-- docs/15-security-findings/A-db-rls.md). Self-contained fixture (ids 42…); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(61);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000000','42000000-0000-4000-8000-0000000000c1','authenticated','authenticated','so42-orch@example.com',null,'{"role":"orchestrator","full_name":"SO42 Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','42000000-0000-4000-8000-0000000000b1','authenticated','authenticated','so42-offa@example.com',null,'{"role":"office","full_name":"SO42 Office A"}','{}'),
 ('00000000-0000-0000-0000-000000000000','42000000-0000-4000-8000-0000000000b2','authenticated','authenticated','so42-offb@example.com',null,'{"role":"office","full_name":"SO42 Office B"}','{}'),
 ('00000000-0000-0000-0000-000000000000','42000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870042001','{"role":"field","full_name":"SO42 Field"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('42100000-0000-4000-8000-000000000001','SO42 Insurer','SO42',10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('42200000-0000-4000-8000-00000000000a','42100000-0000-4000-8000-000000000001','SO42-A','motor','42000000-0000-4000-8000-0000000000b1'),
 ('42200000-0000-4000-8000-00000000000b','42100000-0000-4000-8000-000000000001','SO42-B','motor','42000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id) values
 ('42300000-0000-4000-8000-00000000000b','42200000-0000-4000-8000-00000000000b','SO42 garage B','42000000-0000-4000-8000-0000000000f1');
select private.post_system_message('42200000-0000-4000-8000-00000000000b','SO42 B note',null,'text','42000000-0000-4000-8000-0000000000b2','staff');
insert into public.evidence (case_id, message_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
select '42200000-0000-4000-8000-00000000000b', m.id, 'photo', 'web_upload',
       'cases/42200000-0000-4000-8000-00000000000b/files/' || repeat('b1', 32) || '.jpg', 'image/jpeg', 10, repeat('b1', 32),
       '42000000-0000-4000-8000-0000000000b2'
  from public.case_messages m where m.body = 'SO42 B note';
-- emails: one linked to case B (with an attachment), one still unlinked (shared intake queue)
insert into public.emails (id, gmail_message_id, from_address, received_at, raw_storage_path, case_id, insurer_id) values
 ('42400000-0000-4000-8000-00000000000b','<so42-b@x>','claims@so42.test',now(),'emails/42400000-0000-4000-8000-00000000000b/raw.eml',
  '42200000-0000-4000-8000-00000000000b','42100000-0000-4000-8000-000000000001'),
 ('42400000-0000-4000-8000-0000000000aa','<so42-u@x>','claims@so42.test',now(),'emails/42400000-0000-4000-8000-0000000000aa/raw.eml',
  null,'42100000-0000-4000-8000-000000000001');
insert into public.email_attachments (id, email_id, filename, storage_path, sha256) values
 ('42500000-0000-4000-8000-00000000000b','42400000-0000-4000-8000-00000000000b','claim.pdf','emails/42400000-0000-4000-8000-00000000000b/claim.pdf',repeat('b0',32));
-- reports: an uploaded version on case B; a generated-scheme object of case B
insert into public.reports (id, case_id, version, storage_path, uploaded_by) values
 ('42600000-0000-4000-8000-0000000000b0','42200000-0000-4000-8000-00000000000b',1,'cases/42200000-0000-4000-8000-00000000000b/upload.pdf','42000000-0000-4000-8000-0000000000b2');
-- storage objects of case B (one per tamper variant below, so variants do not mask each other)
insert into storage.objects (bucket_id, name) values
 ('email-raw','emails/42400000-0000-4000-8000-00000000000b/raw.eml'),
 ('email-raw','emails/42400000-0000-4000-8000-00000000000b/claim.pdf'),
 ('email-raw','emails/42400000-0000-4000-8000-00000000000b/x1.pdf'),
 ('email-raw','emails/42400000-0000-4000-8000-00000000000b/x2.pdf'),
 ('reports','42200000-0000-4000-8000-00000000000b/42600000-0000-4000-8000-0000000000b9/report.pdf'),
 ('reports','cases/42200000-0000-4000-8000-00000000000b/upload.pdf'),
 ('reports','cases/42200000-0000-4000-8000-00000000000b/upload2.pdf');

create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql; return 'ran';
exception when others then return sqlstate;
end $f$;
create function pg_temp.visible_for_case(p_tables text[], p_case uuid) returns text[] language plpgsql as $f$
declare t text; n bigint; r text[] := '{}';
begin
  foreach t in array p_tables loop
    execute format('select count(*) from %s where case_id = $1', t) into n using p_case;
    if n > 0 then r := r || t; end if;
  end loop;
  return r;
end $f$;
create function pg_temp.sees_object(p_bucket text, p_name text) returns boolean language sql as $f$
  select exists (select 1 from storage.objects where bucket_id = p_bucket and name = p_name);
$f$;

set local role authenticated;
set local request.jwt.claims to '{"sub":"42000000-0000-4000-8000-0000000000b1","role":"authenticated"}';

-- [1] sanity: A sees their own case (so the negatives below are not vacuous)
select is((select count(*)::int from public.cases where id = '42200000-0000-4000-8000-00000000000a'), 1, 'A sees their own case');

-- [2-3] no row of case B in any case-scoped table or view
select is(pg_temp.visible_for_case(array['public.case_messages','public.evidence','public.tasks','public.case_field_values',
          'public.parties','public.case_entities','public.case_status_history','public.case_assignments','public.reports',
          'public.report_approvals','public.submissions','public.report_sends','public.emails','public.intake_extractions',
          'public.evidence_comments','public.v_report_progress','public.v_evidence_processing','public.case_thread_reads',
          'public.notifications'],
          '42200000-0000-4000-8000-00000000000b')
          || case when exists (select 1 from public.cases where id = '42200000-0000-4000-8000-00000000000b') then array['public.cases'] else '{}' end
          || case when exists (select 1 from public.v_case_dashboard where id = '42200000-0000-4000-8000-00000000000b') then array['public.v_case_dashboard'] else '{}' end,
    '{}'::text[],
    'A sees no row of case B in cases, thread, files, tasks, values, parties, history, reports, approvals, submissions, sends, emails, extractions, comments, views');
select is((select count(*)::int from public.email_attachments where email_id = '42400000-0000-4000-8000-00000000000b')
        + (select count(*)::int from public.evidence_labels l join public.evidence e on e.id = l.evidence_id where e.case_id = '42200000-0000-4000-8000-00000000000b')
        + (select count(*)::int from public.task_checklist_items where task_id = '42300000-0000-4000-8000-00000000000b')
        + (select count(*)::int from public.task_holds where task_id = '42300000-0000-4000-8000-00000000000b'),
    0, 'A sees no attachment, label, checklist item or hold of case B');

-- [4-9] writes on case B reach nothing
select is(pg_temp.try($$update public.cases set status = 'cancelled' where id = '42200000-0000-4000-8000-00000000000b'$$), 'ran', 'update of case B runs …');
reset role;
select isnt((select status::text from public.cases where id = '42200000-0000-4000-8000-00000000000b'), 'cancelled', '… but changes nothing');
set local role authenticated;
select throws_ok($$insert into public.tasks (case_id, title, assignee_id) values ('42200000-0000-4000-8000-00000000000b', 'x', '42000000-0000-4000-8000-0000000000f1')$$,
    '42501', null, 'A cannot insert a task on case B');
select throws_ok($$insert into public.case_messages (case_id, sender_id, kind, body, client_message_id) values ('42200000-0000-4000-8000-00000000000b', auth.uid(), 'text', 'x', gen_random_uuid())$$,
    '42501', null, 'A cannot write into case B''s thread');
select throws_ok($$update public.emails set case_id = '42200000-0000-4000-8000-00000000000b' where id = '42400000-0000-4000-8000-0000000000aa'$$,
    '42501', null, 'A cannot link an intake email to case B');
select throws_ok($$insert into public.cases (insurer_id, insurer_claim_no, claim_type, office_owner_id) values ('42100000-0000-4000-8000-000000000001', 'SO42-Y', 'motor', '42000000-0000-4000-8000-0000000000b2')$$,
    '42501', null, 'A cannot create a case owned by B');

-- [10-33] staff RPCs on case B refused
select throws_ok($$select public.post_staff_note('42200000-0000-4000-8000-00000000000b', gen_random_uuid(), 'x')$$, '42501', null, 'post_staff_note on B');
select throws_ok($$select public.post_thread_message('42200000-0000-4000-8000-00000000000b', gen_random_uuid(), 'text', 'x')$$, '42501', null, 'post_thread_message on B');
select throws_ok($$select public.create_field_task('42200000-0000-4000-8000-00000000000b', '42000000-0000-4000-8000-0000000000f1', 'x')$$, '42501', null, 'create_field_task on B');
select throws_ok($$select public.cancel_field_task('42300000-0000-4000-8000-00000000000b', 'because reasons')$$, '42501', null, 'cancel_field_task on B');
select throws_ok($$select public.reassign_field_task('42300000-0000-4000-8000-00000000000b', '42000000-0000-4000-8000-0000000000f1', 'because reasons')$$, '42501', null, 'reassign_field_task on B');
select throws_ok($$select public.update_field_task('42300000-0000-4000-8000-00000000000b', 'x', null, null, null)$$, '42501', null, 'update_field_task on B');
select throws_ok($$select public.complete_field_task('42300000-0000-4000-8000-00000000000b', null)$$, '42501', null, 'complete_field_task on B');
select throws_ok($$select public.reassign_case('42200000-0000-4000-8000-00000000000b', '42000000-0000-4000-8000-0000000000b1', 'mine now')$$, '42501', null, 'reassign_case (office never reassigns)');
select throws_ok($$select public.save_case_field_values('42200000-0000-4000-8000-00000000000b', '{}'::jsonb, '{}'::jsonb)$$, '42501', null, 'save_case_field_values on B');
select throws_ok($$select public.prepare_report_version('42200000-0000-4000-8000-00000000000b')$$, '42501', null, 'prepare_report_version on B');
select throws_ok($$select public.prepare_report_preview('42200000-0000-4000-8000-00000000000b')$$, '42501', null, 'prepare_report_preview on B');
select throws_ok($$select public.close_case('42200000-0000-4000-8000-00000000000b', null)$$, '42501', null, 'close_case on B');
select throws_ok($$select public.reopen_case('42200000-0000-4000-8000-00000000000b', 'insurer asked')$$, '42501', null, 'reopen_case on B');
select throws_ok($$select public.record_manual_submission('42200000-0000-4000-8000-00000000000b', 'other', array['pdf'], null, null, now(), '42600000-0000-4000-8000-0000000000b0')$$, '42501', null, 'record_manual_submission on B');
select throws_ok($$select public.request_report_send('42200000-0000-4000-8000-00000000000b', array['pdf'], array['x@y.z'], null, 's', 'b', null)$$, '42501', null, 'request_report_send on B');
select throws_ok($$select public.request_portal_pack('42200000-0000-4000-8000-00000000000b', array['pdf'])$$, '42501', null, 'request_portal_pack on B');
select throws_ok($$select public.report_send_target('42200000-0000-4000-8000-00000000000b')$$, '42501', null, 'report_send_target on B');
select throws_ok($$select public.retry_auto_assign('42200000-0000-4000-8000-00000000000b')$$, '42501', null, 'retry_auto_assign (orchestrator / admin only)');
select throws_ok($$select * from public.evidence_upload_target('42300000-0000-4000-8000-00000000000b', array[repeat('b1', 32)])$$, '42501', null, 'evidence_upload_target on B');
select throws_ok($$select public.mark_thread_read('42200000-0000-4000-8000-00000000000b')$$, '42501', null, 'mark_thread_read on B');
select throws_ok($$select public.approve_own_report('42600000-0000-4000-8000-0000000000b0', null)$$, '42501', null, 'approve_own_report (office never approves)');
select throws_ok($$select public.set_evidence_labels((select id from public.evidence where sha256 = repeat('b1', 32) limit 1), '{}')$$, 'P0002', null,
    'set_evidence_labels on B''s file: A cannot even resolve the id (RLS)');
select throws_ok($$insert into public.report_approvals (case_id, report_id, requested_by) values ('42200000-0000-4000-8000-00000000000b','42600000-0000-4000-8000-0000000000b0', auth.uid())$$,
    '42501', null, 'approval request on B');
select throws_ok($$insert into public.submissions (case_id, report_id, submitted_by, channel, formats) values ('42200000-0000-4000-8000-00000000000b','42600000-0000-4000-8000-0000000000b0', auth.uid(), 'other', array['pdf'])$$,
    '42501', null, 'submission on B');

-- [34-37] read-only RPCs return nothing for case B
select is((select count(*)::int from public.case_field_history('42200000-0000-4000-8000-00000000000b')), 0, 'case_field_history(B) is empty for A');
select is((select count(*)::int from public.case_outbox_status('42200000-0000-4000-8000-00000000000b')), 0, 'case_outbox_status(B) is empty for A');
select is((select count(*)::int from public.case_thread_state('42200000-0000-4000-8000-00000000000b') where staff_last_read_at is not null or field_last_read_at is not null),
    0, 'case_thread_state(B) tells A nothing');
select ok(not public.can_upload_case_file('42200000-0000-4000-8000-00000000000b') and not public.can_upload_evidence('42300000-0000-4000-8000-00000000000b'),
    'A may not upload to case B');

-- [38-39] storage before any tampering: B's mail and reports are closed to A
select ok(not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/raw.eml')
          and not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/claim.pdf'),
    'A cannot read case B''s raw mail or attachments (email-raw)');
select ok(not pg_temp.sees_object('reports', '42200000-0000-4000-8000-00000000000b/42600000-0000-4000-8000-0000000000b9/report.pdf')
          and not pg_temp.sees_object('reports', 'cases/42200000-0000-4000-8000-00000000000b/upload.pdf'),
    'A cannot read case B''s report files (reports)');

-- [40-46] SEC-DB-1 / SEC-DB-2: storage policies trust path columns that office users can write. Each tamper
-- below is made through a table A may write, on A's own case or the shared intake queue; afterwards A must
-- still not reach B's object.
select todo('SEC-DB-1: email-raw access follows caller-writable path columns (emails, email_attachments, evidence)', 4);
select pg_temp.try($$update public.emails set raw_storage_path = 'emails/42400000-0000-4000-8000-00000000000b/raw.eml'
                      where id = '42400000-0000-4000-8000-0000000000aa'$$);
select ok(not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/raw.eml'),
    'repointing an unlinked email''s raw_storage_path does not open B''s raw mail');
select pg_temp.try($$insert into public.email_attachments (email_id, filename, storage_path, sha256)
                      values ('42400000-0000-4000-8000-0000000000aa', 'x', 'emails/42400000-0000-4000-8000-00000000000b/claim.pdf', repeat('cd', 32))$$);
select ok(not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/claim.pdf'),
    'an attachment row added to an unlinked email does not open B''s attachment');
select pg_temp.try($$insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by)
                      values ('42200000-0000-4000-8000-00000000000a', 'document', 'web_upload', 'supabase',
                              'emails/42400000-0000-4000-8000-00000000000b/x1.pdf', 'application/pdf', 1, repeat('c1', 32), auth.uid())$$);
select ok(not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/x1.pdf'),
    'an evidence row (backend supabase) on A''s case does not open B''s file');
select pg_temp.try($$insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by, email_attachment_id)
                      values ('42200000-0000-4000-8000-00000000000a', 'document', 'email_attachment', 'supabase',
                              'emails/42400000-0000-4000-8000-00000000000b/x2.pdf', 'application/pdf', 1, repeat('c2', 32), auth.uid(),
                              '42500000-0000-4000-8000-00000000000b')$$);
select ok(not pg_temp.sees_object('email-raw', 'emails/42400000-0000-4000-8000-00000000000b/x2.pdf'),
    'an evidence row linked to B''s attachment id does not open B''s file');
select todo('SEC-DB-2: reports bucket access follows caller-writable reports / report_files paths', 3);
select pg_temp.try($$insert into public.reports (case_id, version, storage_path, uploaded_by) values ('42200000-0000-4000-8000-00000000000a', 1,
                      '42200000-0000-4000-8000-00000000000b/42600000-0000-4000-8000-0000000000b9/report.pdf', auth.uid())$$);
select ok(not pg_temp.sees_object('reports', '42200000-0000-4000-8000-00000000000b/42600000-0000-4000-8000-0000000000b9/report.pdf'),
    'an uploaded report row on A''s case does not open B''s generated report');
select pg_temp.try($$insert into public.reports (case_id, version, storage_path, uploaded_by) values ('42200000-0000-4000-8000-00000000000a', 2,
                      'cases/42200000-0000-4000-8000-00000000000b/upload.pdf', auth.uid())$$);
select ok(not pg_temp.sees_object('reports', 'cases/42200000-0000-4000-8000-00000000000b/upload.pdf'),
    'an uploaded report row on A''s case does not open B''s uploaded report');
select pg_temp.try($$update storage.objects set metadata = '{"tampered":true}'
                      where bucket_id = 'reports' and name = 'cases/42200000-0000-4000-8000-00000000000b/upload.pdf'$$);
reset role;
select is((select count(*)::int from storage.objects where metadata @> '{"tampered":true}'), 0, 'A cannot overwrite B''s report object');
set local role authenticated;

-- [47-50] SEC-DB-4: office staff write cases.status (and insert cases) directly, around the RPC guards
select todo('SEC-DB-4: office users change cases.status / insert cases directly, bypassing D46 and approval rules', 4);
select throws_ok($$update public.cases set status = 'submitted' where id = '42200000-0000-4000-8000-00000000000a'$$,
    '42501', null, 'A cannot mark their case submitted without a submission (hides it from overdue)');
reset role;
update public.cases set status = 'submitted' where id = '42200000-0000-4000-8000-00000000000a';
set local role authenticated;
select throws_ok($$update public.cases set status = 'office_review' where id = '42200000-0000-4000-8000-00000000000a'$$,
    '42501', null, 'A cannot reopen a submitted case without reopen_case (D46)');
select throws_ok($$update public.cases set status = 'cancelled' where id = '42200000-0000-4000-8000-00000000000a'$$,
    '42501', null, 'A cannot cancel their case with a direct update');
select throws_ok($$insert into public.cases (insurer_id, insurer_claim_no, claim_type, office_owner_id, case_ref)
                   values ('42100000-0000-4000-8000-000000000001', 'SO42-Z', 'motor', auth.uid(), 'INV-2099-999999')$$,
    '42501', null, 'A cannot insert a case (with a chosen case_ref) outside create_case_direct');
reset role;
update public.cases set status = 'received' where id = '42200000-0000-4000-8000-00000000000a';
set local role authenticated;

-- [51-53] SEC-DB-5: the shared intake queue (unlinked emails) is writable by every office user, unaudited
select todo('SEC-DB-5: office users delete / forge / edit intake emails directly', 3);
select throws_ok($$insert into public.emails (gmail_message_id, from_address, received_at) values ('<so42-forged@x>', 'claims@so42.test', now())$$,
    '42501', null, 'A cannot forge an intake email');
select throws_ok($$update public.emails set from_address = 'someone@else.test', subject = 'edited' where id = '42400000-0000-4000-8000-0000000000aa'$$,
    '42501', null, 'A cannot edit an intake email');
select pg_temp.try($$delete from public.emails where id = '42400000-0000-4000-8000-0000000000aa'$$);
reset role;
select is((select count(*)::int from public.emails where id = '42400000-0000-4000-8000-0000000000aa'), 1, 'A cannot delete an unlinked intake email');

-- [54-58] approvals: office never decides; decisions are final. SEC-DB-3: approved uploaded versions stay mutable.
insert into public.reports (id, case_id, version, storage_path, uploaded_by) values
 ('42600000-0000-4000-8000-0000000000a0','42200000-0000-4000-8000-00000000000a',10,'cases/42200000-0000-4000-8000-00000000000a/u.pdf','42000000-0000-4000-8000-0000000000b1');
update public.cases set status = 'office_review' where id = '42200000-0000-4000-8000-00000000000a';
insert into public.report_approvals (id, case_id, report_id, requested_by) values
 ('42800000-0000-4000-8000-0000000000a0','42200000-0000-4000-8000-00000000000a','42600000-0000-4000-8000-0000000000a0','42000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select pg_temp.try($$update public.report_approvals set decision = 'approved' where id = '42800000-0000-4000-8000-0000000000a0'$$);
select is((select decision::text from public.report_approvals where id = '42800000-0000-4000-8000-0000000000a0'),
    'pending', 'office A cannot approve their own request');
set local request.jwt.claims to '{"sub":"42000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select lives_ok($$update public.report_approvals set decision = 'approved' where id = '42800000-0000-4000-8000-0000000000a0'$$, 'the orchestrator approves');
select throws_ok($$update public.report_approvals set decision = 'changes_requested' where id = '42800000-0000-4000-8000-0000000000a0'$$,
    '42501', 'An approval is decided once', 'a decision cannot be changed');
set local request.jwt.claims to '{"sub":"42000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select todo('SEC-DB-3: an approved uploaded report version can be changed or deleted by the office owner', 2);
select throws_ok($$update public.reports set storage_path = 'cases/42200000-0000-4000-8000-00000000000a/swapped.pdf' where id = '42600000-0000-4000-8000-0000000000a0'$$,
    '42501', null, 'the file of an approved version cannot be swapped');
select pg_temp.try($$delete from public.reports where id = '42600000-0000-4000-8000-0000000000a0'$$);
reset role;
select is((select count(*)::int from public.report_approvals where id = '42800000-0000-4000-8000-0000000000a0'), 1,
    'an approved version (and its approval record) cannot be deleted');

-- [59-61] role changes take effect at once (profiles are read on every check, not the JWT)
update public.profiles set is_active = false where id = '42000000-0000-4000-8000-0000000000b1';
set local role authenticated;
select is((select count(*)::int from public.cases where id = '42200000-0000-4000-8000-00000000000a')
        + (select count(*)::int from public.emails), 0, 'a deactivated office user sees no case and no intake email');
reset role;
update public.profiles set is_active = true, role = 'field' where id = '42000000-0000-4000-8000-0000000000b1';
set local role authenticated;
select is((select count(*)::int from public.cases) + (select count(*)::int from public.emails), 0,
    'an office user turned field operator (no task) sees no case and no email');
select throws_ok($$select public.post_staff_note('42200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'x')$$, '42501', null,
    'an office user turned field operator cannot write staff notes on their former case');

select * from finish();
rollback;
