-- Security negative tests (agent A, 2026-11-28), part 4: integrity rules that must refuse.
-- Evidence immutability (rule 2), append-only messages / comments, duplicates and idempotency (rule 6),
-- trusted time (rule 3), status rules (D46, approval guard, compare-and-set, editable statuses).
-- Self-contained fixture (ids 43…, own template); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000c1','authenticated','authenticated','si43-orch@example.com',null,'{"role":"orchestrator","full_name":"SI43 Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000b1','authenticated','authenticated','si43-offa@example.com',null,'{"role":"office","full_name":"SI43 Office A"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870043001','{"role":"field","full_name":"SI43 Field T"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870043002','{"role":"field","full_name":"SI43 Field U"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('43100000-0000-4000-8000-000000000001','SI43 Insurer','SI43',10);
insert into public.case_templates (id, insurer_id, claim_type, name) values ('43900000-0000-4000-8000-000000000001','43100000-0000-4000-8000-000000000001','motor','SI43 template');
insert into public.case_template_sections (id, template_id, key, title, position) values ('43910000-0000-4000-8000-000000000001','43900000-0000-4000-8000-000000000001','s1','Section 1',1);
insert into public.case_template_fields (id, template_id, section_id, key, label, position, is_required) values
 ('43920000-0000-4000-8000-000000000001','43900000-0000-4000-8000-000000000001','43910000-0000-4000-8000-000000000001','si_note','SI note',1,true);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id, template_id) values
 ('43200000-0000-4000-8000-00000000000a','43100000-0000-4000-8000-000000000001','SI43-A','motor','43000000-0000-4000-8000-0000000000b1','43900000-0000-4000-8000-000000000001');
insert into public.tasks (id, case_id, title, assignee_id) values
 ('43300000-0000-4000-8000-00000000000a','43200000-0000-4000-8000-00000000000a','SI43 garage','43000000-0000-4000-8000-0000000000f1'),
 ('43300000-0000-4000-8000-0000000000a2','43200000-0000-4000-8000-00000000000a','SI43 spot','43000000-0000-4000-8000-0000000000f2');
insert into public.evidence_categories (id, code, name) values ('43a00000-0000-4000-8000-000000000001','si43_cat','SI43 category');

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.item(p_sha text) returns jsonb language sql as $f$
  select jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', p_sha, 'mime_type', 'image/jpeg',
           'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
           'storage_path', 'cases/43200000-0000-4000-8000-00000000000a/tasks/43300000-0000-4000-8000-00000000000a/' || p_sha || '.jpg');
$f$;
grant execute on function pg_temp.item(text) to authenticated;
create function pg_temp.rows(p_sql text) returns bigint language plpgsql as $f$
declare n bigint;
begin
  execute p_sql; get diagnostics n = row_count; return n;
end $f$;

-- operator T posts two photos (e1 is withdrawn later, e3 takes comments)
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
insert into t_ids select 'm1', public.post_thread_message('43200000-0000-4000-8000-00000000000a', '43700000-0000-4000-8000-000000000001',
       'media', 'garage', '43300000-0000-4000-8000-00000000000a', null, jsonb_build_array(pg_temp.item(repeat('e1', 32))));
insert into t_ids select 'e1', id from public.evidence where sha256 = repeat('e1', 32);
select public.post_thread_message('43200000-0000-4000-8000-00000000000a', '43700000-0000-4000-8000-000000000003',
       'media', 'garage 2', '43300000-0000-4000-8000-00000000000a', null, jsonb_build_array(pg_temp.item(repeat('e3', 32))));

-- [1-3] idempotency of thread messages and files (rule 6)
select is(public.post_thread_message('43200000-0000-4000-8000-00000000000a', '43700000-0000-4000-8000-000000000001',
          'media', 'garage again', '43300000-0000-4000-8000-00000000000a', null, jsonb_build_array(pg_temp.item(repeat('e1', 32)))),
    (select v from t_ids where k = 'm1'), 'a retry with the same client_message_id returns the stored message');
select lives_ok($$select public.post_thread_message('43200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'media', 'same file',
                  '43300000-0000-4000-8000-00000000000a', null, jsonb_build_array(pg_temp.item(repeat('e1', 32))))$$,
    'a new message with an already stored file is accepted …');
select is((select count(*)::int from public.evidence where case_id = '43200000-0000-4000-8000-00000000000a' and sha256 = repeat('e1', 32)), 1,
    '… and stores no second evidence row for the same (case, sha256)');
select throws_ok($$insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
                   select case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by
                     from public.evidence where id = (select v from t_ids where k = 'e1')$$,
    '23505', null, 'a direct duplicate (case_id, sha256) insert is refused');

-- [5-7] trusted time: the client cannot back-date
select lives_ok($$insert into public.case_messages (case_id, sender_id, kind, body, client_message_id, created_at)
                  values ('43200000-0000-4000-8000-00000000000a', auth.uid(), 'text', 'back-dated', '43700000-0000-4000-8000-000000000002', '2020-01-01')$$,
    'a message with a client created_at is accepted …');
select ok((select created_at > now() - interval '1 hour' from public.case_messages where client_message_id = '43700000-0000-4000-8000-000000000002'),
    '… but stamped with server time');
insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by,
                             server_received_at, created_at, relevance, withdrawn_at)
values ('43200000-0000-4000-8000-00000000000a', '43300000-0000-4000-8000-00000000000a', 'photo', 'camera',
        'cases/43200000-0000-4000-8000-00000000000a/tasks/43300000-0000-4000-8000-00000000000a/' || repeat('e2', 32) || '.jpg',
        'image/jpeg', 1, repeat('e2', 32), auth.uid(), '2020-01-01', '2020-01-01', 'relevant', now());
select ok((select server_received_at > now() - interval '1 hour' and created_at > now() - interval '1 hour'
                  and relevance = 'unreviewed' and withdrawn_at is null
             from public.evidence where sha256 = repeat('e2', 32)),
    'evidence server_received_at / created_at / relevance / withdrawn_at from the client are overwritten on insert');

-- [8-9] field users cannot set relevance, cannot withdraw by direct update
select is(pg_temp.rows($$update public.evidence set relevance = 'not_relevant' where id = (select v from t_ids where k = 'e1')$$), 0::bigint,
    'an operator''s relevance update reaches no row (no field update policy; evidence_guard also refuses)');
select is(pg_temp.rows($$update public.evidence set withdrawn_at = now() where id = (select v from t_ids where k = 'e1')$$), 0::bigint,
    'an operator cannot withdraw a file with a direct update');

-- [10-12] withdraw once
select lives_ok($$select public.withdraw_message((select v from t_ids where k = 'm1'))$$, 'the sender withdraws their message');
reset role;
create temp table t_w on commit drop as select withdrawn_at from public.evidence where id = (select v from t_ids where k = 'e1');
set local role authenticated;
select lives_ok($$select public.withdraw_message((select v from t_ids where k = 'm1'))$$, 'a second withdraw is a no-op');
reset role;
select is((select withdrawn_at from public.evidence where id = (select v from t_ids where k = 'e1')), (select withdrawn_at from t_w),
    'the withdraw time does not move on a second withdraw');

-- [13-24] office owner on core evidence fields (rule 2)
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select throws_ok($$update public.evidence set sha256 = repeat('ff', 32) where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence core fields are immutable', 'sha256 is immutable');
select throws_ok($$update public.evidence set storage_path = 'x' where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence core fields are immutable', 'storage_path is immutable');
select throws_ok($$update public.evidence set captured_by = auth.uid() where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence core fields are immutable', 'captured_by is immutable');
select throws_ok($$update public.evidence set server_received_at = '2020-01-01' where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence core fields are immutable', 'server_received_at is immutable');
select throws_ok($$update public.evidence set device_captured_at = '2020-01-01', latitude = 1, longitude = 1 where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence core fields are immutable', 'capture time and location are immutable');
select throws_ok($$update public.evidence set withdrawn_at = null, withdrawn_by = null where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence can be withdrawn only once', 'a withdrawal cannot be undone');
select throws_ok($$update public.evidence set archived_at = now() where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence archive fields are written by the archive job only', 'staff cannot write archive fields');
select lives_ok($$delete from public.evidence where id = (select v from t_ids where k = 'e1')$$, 'a staff delete runs …');
reset role;
select is((select count(*)::int from public.evidence where id = (select v from t_ids where k = 'e1')), 1, '… and removes nothing (no delete policy)');
select throws_ok($$delete from public.evidence where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence records cannot be deleted', 'even the table owner cannot delete evidence');
update public.evidence set archived_at = now(), archive_location = 'b2://x', archive_sha256_verified = true where id = (select v from t_ids where k = 'e1');
select throws_ok($$update public.evidence set archive_location = 'b2://y' where id = (select v from t_ids where k = 'e1')$$, '42501', 'Evidence archive fields can be set only once', 'archive fields are set once, even by the archive job');
select throws_ok($$update public.evidence set cloud_purged_at = now() where sha256 = repeat('e2', 32)$$, '23514', null, 'a cloud copy cannot be purged before a verified archive');

-- [25-26] relevance by staff records the real reviewer
set local role authenticated;
select lives_ok($$update public.evidence set relevance = 'relevant', relevance_by = '43000000-0000-4000-8000-0000000000c1', relevance_at = '2020-01-01'
                  where sha256 = repeat('e2', 32)$$, 'the owner marks relevance (spoofing who and when)');
select is((select relevance_by::text || '|' || (relevance_at > now() - interval '1 hour')::text from public.evidence where sha256 = repeat('e2', 32)),
    '43000000-0000-4000-8000-0000000000b1|true', 'relevance_by / relevance_at are the caller and server time');

-- [27-28] messages are append-only
select is(pg_temp.rows($$update public.case_messages set body = 'edited' where client_message_id = '43700000-0000-4000-8000-000000000002'$$), 0::bigint,
    'staff cannot edit a message (no update policy)');
reset role;
select throws_ok($$delete from public.case_messages where client_message_id = '43700000-0000-4000-8000-000000000002'$$, '42501', null, 'a message cannot be deleted (owner included)');

-- [29-33] comments: idempotency across authors, cap of 50, append-only
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
insert into t_ids select 'c1', public.add_evidence_comment((select id from public.evidence where sha256 = repeat('e3', 32)), 'first', '43800000-0000-4000-8000-000000000001');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select throws_ok($$select public.add_evidence_comment((select id from public.evidence where sha256 = repeat('e3', 32)), 'mine', '43800000-0000-4000-8000-000000000001')$$,
    '23505', null, 'another operator cannot reuse a client_comment_id');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select lives_ok($$select public.add_evidence_comment((select id from public.evidence where sha256 = repeat('e3', 32)), 'n' || g, gen_random_uuid())
                    from generate_series(2, 50) g$$, 'comments 2 … 50 are accepted');
select throws_ok($$select public.add_evidence_comment((select id from public.evidence where sha256 = repeat('e3', 32)), 'one too many', gen_random_uuid())$$,
    '54000', null, 'the 51st comment on a file by one author is refused');
reset role;
select throws_ok($$update public.evidence_comments set body = 'x' where id = (select v from t_ids where k = 'c1')$$, '42501', null, 'a comment cannot be edited (owner included)');
select throws_ok($$delete from public.evidence_comments where id = (select v from t_ids where k = 'c1')$$, '42501', null, 'a comment cannot be deleted (owner included)');

-- [34-35] duplicates on cases and emails
select throws_ok($$insert into public.cases (insurer_id, insurer_claim_no, claim_type) values ('43100000-0000-4000-8000-000000000001', 'SI43-A', 'motor')$$,
    '23505', null, 'a second case with the same (insurer, claim no.) is refused');
insert into public.emails (gmail_message_id, from_address, received_at) values ('<si43@x>', 'claims@si43.test', now());
select throws_ok($$insert into public.emails (gmail_message_id, from_address, received_at) values ('<si43@x>', 'claims@si43.test', now())$$,
    '23505', null, 'a second email with the same message id is refused');

-- [36-40] approval guard and compare-and-set (office owner)
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
reset role;
insert into public.reports (id, case_id, version, storage_path, uploaded_by)
values ('43600000-0000-4000-8000-0000000000a0', '43200000-0000-4000-8000-00000000000a', 1, 'cases/43200000-0000-4000-8000-00000000000a/u.pdf', '43000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select throws_ok($$insert into public.report_approvals (case_id, report_id, requested_by) values ('43200000-0000-4000-8000-00000000000a', '43600000-0000-4000-8000-0000000000a0', auth.uid())$$,
    '55000', 'Field work is still open', 'no approval request while field tasks are open');
reset role;
update public.tasks set status = 'cancelled' where case_id = '43200000-0000-4000-8000-00000000000a';
update public.cases set status = 'office_review' where id = '43200000-0000-4000-8000-00000000000a';
set local role authenticated;
select throws_ok($$insert into public.report_approvals (case_id, report_id, requested_by) values ('43200000-0000-4000-8000-00000000000a', '43600000-0000-4000-8000-0000000000a0', auth.uid())$$,
    '23514', null, 'no approval request while a required field is empty');
select is(public.save_case_field_values('43200000-0000-4000-8000-00000000000a', '{"si_note":"first"}', '{"si_note":null}') -> 'saved',
    '["si_note"]'::jsonb, 'a save against the loaded (empty) value is written');
select is(public.save_case_field_values('43200000-0000-4000-8000-00000000000a', '{"si_note":"stale overwrite"}', '{"si_note":null}') -> 'conflicts' -> 'si_note' ->> 'value',
    'first', 'a save against a stale expected value is returned as a conflict …');
select is((select value from public.case_field_values where case_id = '43200000-0000-4000-8000-00000000000a'), 'first', '… and not written');
select throws_ok($$select public.save_case_field_values('43200000-0000-4000-8000-00000000000a', '{"not_a_field":"x"}', '{"not_a_field":null}')$$,
    '22023', null, 'unknown field keys are refused');
select throws_ok($$insert into public.case_field_values (case_id, field_id, value, source) values ('43200000-0000-4000-8000-00000000000a', '43920000-0000-4000-8000-000000000001', 'direct', 'office')$$,
    '42501', null, 'staff cannot write field values directly');

-- [43-48] D46 / locked statuses: a submitted case refuses edits, new field work, task changes, approval requests
reset role;
update public.cases set status = 'submitted' where id = '43200000-0000-4000-8000-00000000000a';
set local role authenticated;
select throws_ok($$select public.save_case_field_values('43200000-0000-4000-8000-00000000000a', '{"si_note":"after send"}', '{"si_note":"first"}')$$,
    '55000', 'The report has been sent. Reopen the case to change it', 'no value edits on a submitted case');
select throws_ok($$select public.create_field_task('43200000-0000-4000-8000-00000000000a', '43000000-0000-4000-8000-0000000000f1', 'more work')$$,
    null, null, 'no new field task on a submitted case (D46)');
select throws_ok($$select public.create_field_task('43200000-0000-4000-8000-00000000000a', '43000000-0000-4000-8000-0000000000f1', 'redo', null, null,
                   're_investigation', null, null, '43300000-0000-4000-8000-00000000000a', 'insurer asked')$$,
    null, null, 'no re-investigation on a submitted case (D46)');
select throws_ok($$select public.reassign_field_task('43300000-0000-4000-8000-00000000000a', '43000000-0000-4000-8000-0000000000f2', 'swap please')$$,
    null, null, 'no task reassignment on a submitted case (D46)');
select throws_ok($$select public.prepare_report_version('43200000-0000-4000-8000-00000000000a')$$, '55000', null, 'no report generation on a submitted case');
select throws_ok($$insert into public.report_approvals (case_id, report_id, requested_by) values ('43200000-0000-4000-8000-00000000000a', '43600000-0000-4000-8000-0000000000a0', auth.uid())$$,
    '55000', null, 'no approval request on a submitted case');

select * from finish();
rollback;
