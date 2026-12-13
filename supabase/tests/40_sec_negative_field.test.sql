-- Security negative tests (agent A, 2026-11-28), part 2: field operators (rule 4, D32, D54, D56).
-- Operator T holds a task on case A; operator N holds a task only on case B. Everything below must be
-- refused or invisible. Known gaps are TODO tests (SEC-DB-n, docs/15-security-findings/A-db-rls.md).
-- Self-contained fixture (ids 41…); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000000','41000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sn41-offa@example.com',null,'{"role":"office","full_name":"SN41 Office A"}','{}'),
 ('00000000-0000-0000-0000-000000000000','41000000-0000-4000-8000-0000000000b2','authenticated','authenticated','sn41-offb@example.com',null,'{"role":"office","full_name":"SN41 Office B"}','{}'),
 ('00000000-0000-0000-0000-000000000000','41000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870041001','{"role":"field","full_name":"SN41 Field T"}','{}'),
 ('00000000-0000-0000-0000-000000000000','41000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870041002','{"role":"field","full_name":"SN41 Field N"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('41100000-0000-4000-8000-000000000001','SN41 Insurer','SN41',10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('41200000-0000-4000-8000-00000000000a','41100000-0000-4000-8000-000000000001','SN41-A','motor','41000000-0000-4000-8000-0000000000b1'),
 ('41200000-0000-4000-8000-00000000000b','41100000-0000-4000-8000-000000000001','SN41-B','motor','41000000-0000-4000-8000-0000000000b2');
insert into public.tasks (id, case_id, title, assignee_id) values
 ('41300000-0000-4000-8000-00000000000a','41200000-0000-4000-8000-00000000000a','SN41 garage A','41000000-0000-4000-8000-0000000000f1'),
 ('41300000-0000-4000-8000-00000000000b','41200000-0000-4000-8000-00000000000b','SN41 garage B','41000000-0000-4000-8000-0000000000f2');
select private.post_system_message('41200000-0000-4000-8000-00000000000a','SN41 A all',null,'text','41000000-0000-4000-8000-0000000000b1','all');
select private.post_system_message('41200000-0000-4000-8000-00000000000a','SN41 A staff',null,'text','41000000-0000-4000-8000-0000000000b1','staff');
select private.post_system_message('41200000-0000-4000-8000-00000000000b','SN41 B all',null,'text','41000000-0000-4000-8000-0000000000b2','all');
-- office files on case A: one posted to the field (a1), one in a staff-only note (a2)
insert into public.evidence (case_id, message_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
select '41200000-0000-4000-8000-00000000000a', m.id, 'photo', 'web_upload',
       'cases/41200000-0000-4000-8000-00000000000a/files/' || sha || '.jpg', 'image/jpeg', 10, sha, '41000000-0000-4000-8000-0000000000b1'
  from (values ('SN41 A all', repeat('a1', 32)), ('SN41 A staff', repeat('a2', 32))) v (body, sha)
  join public.case_messages m on m.body = v.body;
insert into public.evidence_categories (id, code, name) values ('41a00000-0000-4000-8000-000000000001','sn41_cat','SN41 category'),
                                                                 ('41a00000-0000-4000-8000-000000000002','sn41_cat2','SN41 category 2');
insert into public.evidence_labels (evidence_id, category_id, confidence, source, description, model, transcript)
select e.id, '41a00000-0000-4000-8000-000000000001', 0.42, 'llm', 'SN41 desc ' || right(e.sha256, 2), 'sn41-secret-model', 'SN41 transcript'
  from public.evidence e where e.sha256 in (repeat('a1', 32), repeat('a2', 32));
insert into public.evidence_ocr (evidence_id, engine, text)
select e.id, 'paddleocr', 'SN41 SECRET OCR' from public.evidence e where e.sha256 = repeat('a1', 32);
-- D88: location check of a visible file (staff only)
insert into public.evidence_location_checks (evidence_id, case_id, location_mocked)
select e.id, e.case_id, true from public.evidence e where e.sha256 = repeat('a1', 32);
-- D89: T's own location point, taken while holding the task on case A (staff only, not even T reads it)
insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at, lat, lon)
values ('41000000-0000-4000-8000-0000000000f1', '41b00000-0000-4000-8000-000000000001', '41b00000-0000-4000-8000-000000000002', 'fix', now(), 18.5, 73.8);
-- staff-side records on case A that the field must never see
insert into public.reports (id, case_id, version, storage_path, uploaded_by)
values ('41600000-0000-4000-8000-0000000000a0','41200000-0000-4000-8000-00000000000a',1,'cases/41200000-0000-4000-8000-00000000000a/u.pdf','41000000-0000-4000-8000-0000000000b1');
insert into public.emails (id, gmail_message_id, from_address, received_at, raw_storage_path, case_id, insurer_id)
values ('41400000-0000-4000-8000-00000000000a','<sn41-a@x>','claims@sn41.test',now(),'emails/41400000-0000-4000-8000-00000000000a/raw.eml',
        '41200000-0000-4000-8000-00000000000a','41100000-0000-4000-8000-000000000001');
insert into storage.objects (bucket_id, name) values
 ('email-raw','emails/41400000-0000-4000-8000-00000000000a/raw.eml'),
 ('reports','cases/41200000-0000-4000-8000-00000000000a/u.pdf');

create temp table t_ids (k text primary key, v uuid) on commit drop;
insert into t_ids select 'a1', id from public.evidence where sha256 = repeat('a1', 32);
insert into t_ids select 'a2', id from public.evidence where sha256 = repeat('a2', 32);
insert into t_ids select 'm_all', id from public.case_messages where body = 'SN41 A all';
grant select on t_ids to authenticated;

-- counts as the caller (RLS applies): returns the tables in the list that show any row
create function pg_temp.visible_tables(p_tables text[]) returns text[] language plpgsql as $f$
declare t text; n bigint; r text[] := '{}';
begin
  foreach t in array p_tables loop
    execute format('select count(*) from %s', t) into n;
    if n > 0 then r := r || t; end if;
  end loop;
  return r;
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

set local role authenticated;
set local request.jwt.claims to '{"sub":"41000000-0000-4000-8000-0000000000f1","role":"authenticated"}';

-- [1-4] case scope
select is((select count(*)::int from public.cases where id = '41200000-0000-4000-8000-00000000000a'), 1, 'T sees the case they hold a task on');
select is((select count(*)::int from public.cases where id = '41200000-0000-4000-8000-00000000000b'), 0, 'T does not see another operator''s case');
select is((select count(*)::int from public.case_messages where case_id = '41200000-0000-4000-8000-00000000000b'), 0, 'T reads no message of case B');
select is((select count(*)::int from public.tasks where case_id = '41200000-0000-4000-8000-00000000000b'), 0, 'T reads no task of case B');

-- [5-6] D32 staff-only messages
select is((select count(*)::int from public.case_messages where visibility = 'staff'), 0, 'T reads no staff-only message');
select is((select count(*)::int from public.field_case_list() where last_message_preview like '%staff%'), 0,
    'field_case_list() never previews a staff-only message');

-- [7-9] files: only those posted to everyone
select is((select count(*)::int from public.evidence where id = (select v from t_ids where k = 'a1')), 1, 'T sees the office file posted to the field');
select is((select count(*)::int from public.evidence where id = (select v from t_ids where k = 'a2')), 0, 'T does not see the file in a staff-only note');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = (select v from t_ids where k = 'a2')), 0,
    'v_field_evidence_labels hides the staff-only file''s label');

-- [10-12] v_field_evidence_labels exposes description + transcript (+ its English translation, D75, the details read from the file, D78, and the answer to the task's intention, D84), never confidence / model / OCR
select is((select array_agg(column_name::text order by column_name) from information_schema.columns
            where table_schema = 'public' and table_name = 'v_field_evidence_labels'),
    array['case_id','category_code','category_id','category_name','created_at','description','details','evidence_id','intention_answered',
          'intention_note','label_id','source','transcript','transcript_en'],
    'v_field_evidence_labels has no confidence, model, pipeline or OCR column');
select is((select description || '|' || transcript from public.v_field_evidence_labels where evidence_id = (select v from t_ids where k = 'a1')),
    'SN41 desc a1|SN41 transcript', 'T reads the description and transcript of a visible file');
select is((select count(*)::int from public.evidence_labels), 0, 'T reads no evidence_labels row directly (confidence / model stay hidden)');

-- [13] staff-only tables: nothing visible
select is(pg_temp.visible_tables(array['public.emails','public.email_attachments','public.intake_extractions',
          'public.evidence_ocr','public.evidence_field_matches','public.field_suggestions','public.case_templates',
          'public.case_template_fields','public.case_template_sections','public.case_template_checklists',
          'public.case_template_category_fields','public.case_template_section_categories','public.checklist_templates',
          'public.checklist_template_items','public.reports','public.report_files','public.report_annexures',
          'public.report_approvals','public.submissions','public.report_sends','public.audit_log',
          'public.case_status_history','public.case_assignments','public.app_settings','public.assignment_rules',
          'public.assignment_rule_members','public.task_holds','public.entities','public.case_entities',
          'public.v_report_progress','public.v_case_checklist','public.evidence_location_checks',
          'public.location_points']),
    '{}'::text[],
    'T sees no row of emails, extractions, OCR, matches, suggestions, templates, reports, approvals, submissions, sends, audit, history');

-- [14] only their own profile
select is((select count(*)::int from public.profiles), 1, 'T reads only their own profile');
-- [15] storage: nothing in email-raw / reports
select is((select count(*)::int from storage.objects where bucket_id in ('email-raw', 'reports', 'report-templates')), 0,
    'T reads no object in email-raw, reports or report-templates');

-- [16-28] direct writes refused
select throws_ok($$insert into public.tasks (case_id, title, assignee_id) values ('41200000-0000-4000-8000-00000000000b', 'x', auth.uid())$$,
    '42501', null, 'T cannot create a task');
select throws_ok($$update public.tasks set case_id = '41200000-0000-4000-8000-00000000000b' where id = '41300000-0000-4000-8000-00000000000a'$$,
    '42501', 'Field users may only update task status', 'T cannot move their task to another case (would widen field_case_ids)');
select throws_ok($$update public.tasks set assignee_id = '41000000-0000-4000-8000-0000000000f2' where id = '41300000-0000-4000-8000-00000000000a'$$,
    '42501', 'Field users may only update task status', 'T cannot hand their task to another operator');
select throws_ok($$update public.tasks set status = 'completed' where id = '41300000-0000-4000-8000-00000000000a'$$,
    '42501', 'Use "Mark task done" in the app to finish field work', 'T cannot complete a task with a direct update');
select throws_ok($$insert into public.case_messages (case_id, sender_id, kind, body, visibility, client_message_id)
                   values ('41200000-0000-4000-8000-00000000000a', auth.uid(), 'text', 'x', 'staff', gen_random_uuid())$$,
    '42501', null, 'T cannot write a staff-only message');
select throws_ok($$insert into public.case_messages (case_id, sender_id, kind, body, client_message_id)
                   values ('41200000-0000-4000-8000-00000000000a', auth.uid(), 'system', 'x', gen_random_uuid())$$,
    '42501', 'System messages are written by the system only', 'T cannot write a system message');
select throws_ok($$insert into public.case_messages (case_id, sender_id, kind, body, client_message_id)
                   values ('41200000-0000-4000-8000-00000000000b', auth.uid(), 'text', 'x', gen_random_uuid())$$,
    '42501', null, 'T cannot post on a case without a task');
select throws_ok($$insert into public.case_messages (case_id, sender_id, kind, body, client_message_id)
                   values ('41200000-0000-4000-8000-00000000000a', '41000000-0000-4000-8000-0000000000b1', 'text', 'x', gen_random_uuid())$$,
    '42501', null, 'T cannot post as somebody else');
select throws_ok($$insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
                   values ('41200000-0000-4000-8000-00000000000a', '41300000-0000-4000-8000-00000000000a', 'photo', 'web_upload',
                           'cases/41200000-0000-4000-8000-00000000000a/tasks/41300000-0000-4000-8000-00000000000a/' || repeat('f8', 32) || '.jpg',
                           'image/jpeg', 1, repeat('f8', 32), auth.uid())$$,
    '42501', null, 'T cannot store a file as an office web upload');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source)
                   values ((select v from t_ids where k = 'a1'), '41a00000-0000-4000-8000-000000000001', 1, 'llm')$$,
    '42501', null, 'T cannot write an AI label');
select throws_ok($$insert into public.evidence_comments (evidence_id, case_id, author_id, body, client_comment_id)
                   values ((select v from t_ids where k = 'a1'), '41200000-0000-4000-8000-00000000000a', auth.uid(), 'x', gen_random_uuid())$$,
    '42501', null, 'T cannot insert a comment directly (only add_evidence_comment)');
select lives_ok($$update public.profiles set role = 'admin' where id = auth.uid()$$, 'T''s update of their own role runs');
select is(private.current_user_role()::text, 'field', '… but changes nothing (no update policy on profiles for field)');

-- [29-45] RPCs refused for a field operator
select throws_ok($$select public.set_evidence_labels((select v from t_ids where k = 'a1'), '{}')$$, '42501', null, 'set_evidence_labels refused');
select throws_ok($$select public.save_case_field_values('41200000-0000-4000-8000-00000000000a', '{}'::jsonb, '{}'::jsonb)$$, '42501', null, 'save_case_field_values refused');
select throws_ok($$select public.prepare_report_version('41200000-0000-4000-8000-00000000000a')$$, '42501', null, 'prepare_report_version refused');
select throws_ok($$select public.prepare_report_preview('41200000-0000-4000-8000-00000000000a')$$, '42501', null, 'prepare_report_preview refused');
select throws_ok($$select public.create_field_task('41200000-0000-4000-8000-00000000000a', auth.uid(), 'x')$$, '42501', null, 'create_field_task refused');
select throws_ok($$select public.close_case('41200000-0000-4000-8000-00000000000a', null)$$, '42501', null, 'close_case refused');
select throws_ok($$select public.post_staff_note('41200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'x')$$, '42501', null, 'post_staff_note refused');
select throws_ok($$select * from public.admin_list_users()$$, '42501', null, 'admin_list_users refused');
select throws_ok($$select public.confirm_intake(gen_random_uuid(), gen_random_uuid(), '{}'::jsonb)$$, '42501', null, 'confirm_intake refused');
select throws_ok($$select public.request_report_send('41200000-0000-4000-8000-00000000000a', array['pdf'], array['x@y.z'], null, 's', 'b', null)$$, '42501', null, 'request_report_send refused');
select throws_ok($$select public.complete_field_task('41300000-0000-4000-8000-00000000000b', null)$$, '42501', null, 'complete_field_task on another operator''s task refused');
select throws_ok($$select public.withdraw_message((select v from t_ids where k = 'm_all'))$$, '42501', 'Only the sender can withdraw a message', 'withdrawing an office message refused');
select throws_ok($$select public.add_evidence_comment((select v from t_ids where k = 'a2'), 'x', gen_random_uuid())$$, 'P0002', 'File not found', 'comment on a staff-only file refused');
select throws_ok($$select public.record_device_ocr('41200000-0000-4000-8000-00000000000a', repeat('a1', 32), 1600, 'v', 'en', 'text', '[]'::jsonb, 0.9, null)$$,
    'P0002', null, 'record_device_ocr on an office file refused');
select throws_ok($$select public.device_derivative_target('41300000-0000-4000-8000-00000000000b', array[repeat('a1', 32)])$$, '42501', 'Task not found', 'device_derivative_target on another operator''s task refused');
select throws_ok($$select * from public.evidence_upload_target('41300000-0000-4000-8000-00000000000b', array[repeat('a1', 32)])$$, '42501', 'Task not found', 'evidence_upload_target on another operator''s task refused');
select throws_ok($$select public.set_availability('41000000-0000-4000-8000-0000000000b1', 'on_leave', null)$$, '42501', null, 'set_availability for someone else refused');

-- [46-48] operator N (task only on case B) against case A
set local request.jwt.claims to '{"sub":"41000000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select is(pg_temp.visible_for_case(array['public.case_messages','public.evidence','public.tasks',
          'public.case_field_values','public.parties','public.evidence_comments','public.v_field_evidence_labels'],
          '41200000-0000-4000-8000-00000000000a')
          || case when exists (select 1 from public.cases where id = '41200000-0000-4000-8000-00000000000a') then array['public.cases'] else '{}' end,
    '{}'::text[],
    'N sees no row of case A: case, messages, files, tasks, values, parties, comments, labels');
select throws_ok($$select public.add_evidence_comment((select v from t_ids where k = 'a1'), 'x', gen_random_uuid())$$, 'P0002', 'File not found',
    'N cannot comment on a file of case A');
select throws_ok($$select public.post_thread_message('41200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'text', 'x')$$, '42501', null,
    'N cannot post into case A''s thread');

-- [49-50] SEC-DB-7: an operator tag may carry a free-text description / model, which the office UI falls back to as
-- the "AI description" (apps/web/lib/evidence-item.ts aiTextFromLabels) and which v_field_evidence_labels returns.
set local request.jwt.claims to '{"sub":"41000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
values ('41200000-0000-4000-8000-00000000000a', '41300000-0000-4000-8000-00000000000a', 'photo', 'camera',
        'cases/41200000-0000-4000-8000-00000000000a/tasks/41300000-0000-4000-8000-00000000000a/' || repeat('f9', 32) || '.jpg',
        'image/jpeg', 1, repeat('f9', 32), auth.uid());
-- SEC-DB-7: fixed in 20261129000000_sec_db_fixes.sql
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, description)
                   select id, '41a00000-0000-4000-8000-000000000001', 1, 'operator', 'Looks like an AI caption'
                     from public.evidence where sha256 = repeat('f9', 32)$$,
    '42501', null, 'an operator tag cannot carry a description');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, model)
                   select id, '41a00000-0000-4000-8000-000000000002', 0.99, 'operator', 'claude-x'
                     from public.evidence where sha256 = repeat('f9', 32)$$,
    '42501', null, 'an operator tag cannot name a model');

-- [51-52] deactivated operator: role helpers drop to null, nothing visible
reset role;
update public.profiles set is_active = false where id = '41000000-0000-4000-8000-0000000000f1';
set local role authenticated;
select is((select count(*)::int from public.cases), 0, 'a deactivated operator sees no case');
select throws_ok($$select public.add_evidence_comment((select v from t_ids where k = 'a1'), 'x', gen_random_uuid())$$, '42501', null,
    'a deactivated operator cannot comment');

select * from finish();
rollback;
