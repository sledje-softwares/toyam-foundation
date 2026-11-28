-- 20261129000000_sec_db_fixes.sql (docs/15-security-findings): staff writes only through RPCs (SEC-DB-4/5),
-- storage helpers bound to the row's own identity (SEC-DB-1/2), evidence keys bound to the case (SEC-API-2),
-- locked report versions (SEC-DB-3), API-role grants (SEC-DB-6), operator tags (SEC-DB-7); and the RPCs that
-- replace the direct writes still work. Self-contained fixture (ids 43…); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(58);

-- ---------------------------------------------------------------------
-- Fixture
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000a1','authenticated','authenticated','sf43-admin@example.com',null,'{"role":"admin","full_name":"SF43 Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000c1','authenticated','authenticated','sf43-orch@example.com',null,'{"role":"orchestrator","full_name":"SF43 Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sf43-offa@example.com',null,'{"role":"office","full_name":"SF43 Office A"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000b2','authenticated','authenticated','sf43-offb@example.com',null,'{"role":"office","full_name":"SF43 Office B"}','{}'),
 ('00000000-0000-0000-0000-000000000000','43000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870043001','{"role":"field","full_name":"SF43 Field"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('43100000-0000-4000-8000-000000000001','SF43 Insurer','SF43',10);
select public.load_case_template('{"insurer_code":"SF43","claim_type":"motor","variant":"od","name":"SF43 OD","requires_approval":true,"output_formats":["pdf"],
  "sections":[{"key":"insured","title":"Insured","fields":[{"key":"insurer_claim_no","label":"Claim no","source":"intake","required":true}]}]}');
create temp table t_tpl on commit drop as
    select t.id from public.case_templates t where t.insurer_id = '43100000-0000-4000-8000-000000000001' and t.is_active;
grant select on t_tpl to authenticated;
insert into public.evidence_categories (id, code, name) values ('43a00000-0000-4000-8000-000000000001','sf43_cat','SF43 category');

-- cases: A (office A, field task), B (office B), R / Q (office A, ready for approval), S (office A, submitted)
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id) values
 ('43200000-0000-4000-8000-00000000000a','43100000-0000-4000-8000-000000000001','SF43-A','motor','43000000-0000-4000-8000-0000000000b1'),
 ('43200000-0000-4000-8000-00000000000b','43100000-0000-4000-8000-000000000001','SF43-B','motor','43000000-0000-4000-8000-0000000000b2'),
 ('43200000-0000-4000-8000-00000000000c','43100000-0000-4000-8000-000000000001','SF43-R','motor','43000000-0000-4000-8000-0000000000b1'),
 ('43200000-0000-4000-8000-00000000000d','43100000-0000-4000-8000-000000000001','SF43-Q','motor','43000000-0000-4000-8000-0000000000b1'),
 ('43200000-0000-4000-8000-00000000000e','43100000-0000-4000-8000-000000000001','SF43-S','motor','43000000-0000-4000-8000-0000000000b1');
insert into public.case_field_values (case_id, field_id, value)
select c.id, f.id, c.insurer_claim_no from public.cases c join public.case_template_fields f on f.template_id = c.template_id
 where c.id in ('43200000-0000-4000-8000-00000000000c', '43200000-0000-4000-8000-00000000000d') and f.is_required
on conflict do nothing;
update public.cases set status = 'office_review' where id in ('43200000-0000-4000-8000-00000000000c', '43200000-0000-4000-8000-00000000000d');
update public.cases set status = 'submitted' where id = '43200000-0000-4000-8000-00000000000e';
insert into public.tasks (id, case_id, title, assignee_id) values
 ('43300000-0000-4000-8000-00000000000a','43200000-0000-4000-8000-00000000000a','SF43 visit','43000000-0000-4000-8000-0000000000f1');

-- emails: EB linked to case B; unlinked EU (forged path to B's mail), EV (intake scheme), EF (failed, no sha yet),
-- EW (sha does not match its path), EX / ER (pending review)
insert into public.emails (id, gmail_message_id, from_address, received_at, raw_storage_path, raw_sha256, status, case_id, insurer_id) values
 ('43400000-0000-4000-8000-00000000000b','<sf43-b@x>','claims@sf43.test',now(),'emails/43400000-0000-4000-8000-00000000000b/raw.eml',null,'processed',
  '43200000-0000-4000-8000-00000000000b','43100000-0000-4000-8000-000000000001'),
 ('43400000-0000-4000-8000-0000000000aa','<sf43-u@x>','claims@sf43.test',now(),'emails/43400000-0000-4000-8000-00000000000b/raw.eml',null,'processed',null,'43100000-0000-4000-8000-000000000001'),
 ('43400000-0000-4000-8000-0000000000ab','<sf43-v@x>','claims@sf43.test',now(),'emails/2026/11/' || repeat('ab', 32) || '/message.eml',repeat('ab', 32),'processed',null,'43100000-0000-4000-8000-000000000001'),
 ('43400000-0000-4000-8000-0000000000ac','<sf43-f@x>','claims@sf43.test',now(),'emails/2026/11/' || repeat('ac', 32) || '/message.eml',null,'failed',null,null),
 ('43400000-0000-4000-8000-0000000000ad','<sf43-w@x>','claims@sf43.test',now(),'emails/2026/11/' || repeat('ee', 32) || '/message.eml',repeat('ad', 32),'processed',null,'43100000-0000-4000-8000-000000000001'),
 ('43400000-0000-4000-8000-0000000000ae','<sf43-x@x>','claims@sf43.test',now(),'emails/43400000-0000-4000-8000-0000000000ae/raw.eml',null,'processed',null,'43100000-0000-4000-8000-000000000001'),
 ('43400000-0000-4000-8000-0000000000af','<sf43-r@x>','claims@sf43.test',now(),'emails/43400000-0000-4000-8000-0000000000af/raw.eml',null,'processed',null,'43100000-0000-4000-8000-000000000001');
insert into public.email_attachments (id, email_id, filename, storage_path, sha256) values
 ('43500000-0000-4000-8000-0000000000b1','43400000-0000-4000-8000-00000000000b','claim.pdf','emails/43400000-0000-4000-8000-00000000000b/claim.pdf',repeat('b0', 32)),
 ('43500000-0000-4000-8000-0000000000b2','43400000-0000-4000-8000-00000000000b','rc.pdf','emails/att/' || repeat('b2', 32) || '.pdf',repeat('b2', 32)),
 ('43500000-0000-4000-8000-0000000000a1','43400000-0000-4000-8000-0000000000aa','x.pdf','emails/43400000-0000-4000-8000-00000000000b/claim.pdf',repeat('c1', 32)),
 ('43500000-0000-4000-8000-0000000000a2','43400000-0000-4000-8000-0000000000aa','y.pdf','emails/att/' || repeat('b2', 32) || '.pdf',repeat('c2', 32)),
 ('43500000-0000-4000-8000-0000000000a3','43400000-0000-4000-8000-0000000000ab','z.pdf','emails/att/' || repeat('c3', 32) || '.pdf',repeat('c3', 32));
insert into public.intake_extractions (id, email_id, model, extracted) values
 ('43700000-0000-4000-8000-0000000000ae','43400000-0000-4000-8000-0000000000ae','fixture','{"insurer_claim_no":"SF43-X"}'),
 ('43700000-0000-4000-8000-0000000000af','43400000-0000-4000-8000-0000000000af','fixture','{}');
-- a trusted writer links B's attachment as evidence of case A (the email stays on case B)
insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, email_attachment_id)
values ('43200000-0000-4000-8000-00000000000a','document','email_attachment','supabase','emails/43400000-0000-4000-8000-00000000000b/claim.pdf',
        'application/pdf',1,repeat('b0', 32),'43500000-0000-4000-8000-0000000000b1');

-- reports: RF on A pointing at B's objects (trusted writer), RA on A with its own path, RR / RQ for approval
insert into public.reports (id, case_id, version, storage_path, uploaded_by) values
 ('43600000-0000-4000-8000-0000000000b0','43200000-0000-4000-8000-00000000000b',1,'cases/43200000-0000-4000-8000-00000000000b/upload.pdf','43000000-0000-4000-8000-0000000000b2'),
 ('43600000-0000-4000-8000-0000000000a1','43200000-0000-4000-8000-00000000000a',1,'cases/43200000-0000-4000-8000-00000000000b/upload.pdf','43000000-0000-4000-8000-0000000000b1'),
 ('43600000-0000-4000-8000-0000000000a2','43200000-0000-4000-8000-00000000000a',2,'43200000-0000-4000-8000-00000000000a/43600000-0000-4000-8000-0000000000a2/scan.pdf','43000000-0000-4000-8000-0000000000b1'),
 ('43600000-0000-4000-8000-0000000000c1','43200000-0000-4000-8000-00000000000c',1,'cases/43200000-0000-4000-8000-00000000000c/u.pdf','43000000-0000-4000-8000-0000000000b1'),
 ('43600000-0000-4000-8000-0000000000d1','43200000-0000-4000-8000-00000000000d',1,'cases/43200000-0000-4000-8000-00000000000d/u.pdf','43000000-0000-4000-8000-0000000000b1');
insert into public.report_files (report_id, format, storage_path) values
 ('43600000-0000-4000-8000-0000000000a1','pdf','43200000-0000-4000-8000-00000000000b/43600000-0000-4000-8000-0000000000b9/extra.pdf'),
 ('43600000-0000-4000-8000-0000000000c1','docx','cases/43200000-0000-4000-8000-00000000000c/u.docx');

insert into storage.objects (bucket_id, name) values
 ('email-raw','emails/43400000-0000-4000-8000-00000000000b/raw.eml'),
 ('email-raw','emails/43400000-0000-4000-8000-00000000000b/claim.pdf'),
 ('email-raw','emails/att/' || repeat('b2', 32) || '.pdf'),
 ('email-raw','emails/2026/11/' || repeat('ab', 32) || '/message.eml'),
 ('email-raw','emails/2026/11/' || repeat('ac', 32) || '/message.eml'),
 ('email-raw','emails/2026/11/' || repeat('ee', 32) || '/message.eml'),
 ('email-raw','emails/att/' || repeat('c3', 32) || '.pdf'),
 ('reports','cases/43200000-0000-4000-8000-00000000000b/upload.pdf'),
 ('reports','43200000-0000-4000-8000-00000000000b/43600000-0000-4000-8000-0000000000b9/extra.pdf'),
 ('reports','43200000-0000-4000-8000-00000000000a/43600000-0000-4000-8000-0000000000a2/scan.pdf'),
 ('reports','cases/43200000-0000-4000-8000-00000000000c/u.pdf'),
 ('reports','cases/43200000-0000-4000-8000-00000000000a/draft.pdf');

create function pg_temp.sees(p_bucket text, p_name text) returns boolean language sql as $f$
  select exists (select 1 from storage.objects where bucket_id = p_bucket and name = p_name);
$f$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
begin
  execute p_sql; return 'ran';
exception when others then return sqlstate;
end $f$;
grant execute on function pg_temp.sees(text, text), pg_temp.try(text) to authenticated;

-- =====================================================================
-- [1-6] catalog: grants, policies, default privileges, helpers
-- =====================================================================
select is((select coalesce(array_agg(t || ':' || p order by t, p), '{}')
             from unnest(array['cases','emails','email_attachments','intake_extractions','reports','report_files','report_annexures']) t,
                  unnest(array['insert','update','delete']) p
            where has_table_privilege('authenticated', 'public.' || t, p) or has_table_privilege('anon', 'public.' || t, p)),
    '{}'::text[], 'authenticated / anon hold no INSERT, UPDATE or DELETE on cases, intake and report tables');
select is((select coalesce(array_agg(tablename || '.' || policyname order by 1), '{}') from pg_policies
            where schemaname = 'public' and cmd <> 'SELECT'
              and tablename in ('cases','emails','email_attachments','intake_extractions','reports','report_files','report_annexures')),
    '{}'::text[], 'only SELECT policies remain on those tables');
select is((select count(*)::int from information_schema.role_table_grants
            where table_schema = 'public' and grantee in ('authenticated', 'anon') and privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES')),
    0, 'no TRUNCATE / TRIGGER / REFERENCES for authenticated or anon on any public table (SEC-DB-6)');
create table public.t41_probe (id int);
select ok(not has_table_privilege('authenticated', 'public.t41_probe', 'truncate')
          and not has_table_privilege('authenticated', 'public.t41_probe', 'trigger')
          and not has_table_privilege('authenticated', 'public.t41_probe', 'references'),
    'a new public table does not grant TRUNCATE / TRIGGER / REFERENCES to authenticated (default privileges)');
select is((select count(*)::int from pg_proc
            where oid in ('private.can_read_email_object(text)'::regprocedure, 'private.can_access_report_object(text)'::regprocedure,
                          'private.report_is_locked(uuid)'::regprocedure, 'private.report_object_locked(text)'::regprocedure,
                          'private.locked_reports_guard()'::regprocedure)
              and prosecdef and 'search_path=""' = any (proconfig)),
    5, 'storage / lock helpers are security definer with an empty search_path');
select ok(not has_function_privilege('anon', 'private.report_is_locked(uuid)', 'execute')
          and not has_function_privilege('anon', 'private.report_object_locked(text)', 'execute')
          and not has_function_privilege('anon', 'private.email_raw_path_ok(text, uuid, text, boolean)', 'execute')
          and not has_function_privilege('anon', 'private.email_attachment_path_ok(text, uuid, text)', 'execute')
          and not has_function_privilege('anon', 'private.report_object_in_case(text, uuid)', 'execute'),
    'anon cannot call the new helpers');

-- =====================================================================
-- [7-17] direct writes refused for every staff role; reads unchanged
-- =====================================================================
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select throws_ok($$update public.cases set status = 'cancelled' where id = '43200000-0000-4000-8000-00000000000a'$$, '42501', null, 'orchestrator: no direct case status change');
select throws_ok($$insert into public.emails (gmail_message_id, from_address, received_at) values ('<sf43-forged@x>', 'claims@sf43.test', now())$$, '42501', null, 'orchestrator: no forged intake email');
select throws_ok($$delete from public.intake_extractions where id = '43700000-0000-4000-8000-0000000000af'$$, '42501', null, 'orchestrator: no extraction delete');
select throws_ok($$update public.email_attachments set sha256 = repeat('00', 32) where id = '43500000-0000-4000-8000-0000000000a3'$$, '42501', null, 'orchestrator: no attachment edit');
select throws_ok($$insert into public.reports (case_id, version, storage_path, uploaded_by) values ('43200000-0000-4000-8000-00000000000a', 9, 'cases/43200000-0000-4000-8000-00000000000a/x.pdf', auth.uid())$$, '42501', null, 'orchestrator: no direct report version');
select throws_ok($$update public.report_files set storage_path = 'x' where report_id = '43600000-0000-4000-8000-0000000000c1'$$, '42501', null, 'orchestrator: no report file edit');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select throws_ok($$update public.cases set due_at = now() + interval '1 year' where id = '43200000-0000-4000-8000-00000000000a'$$, '42501', null, 'admin: no direct due date change');
select throws_ok($$delete from public.emails where id = '43400000-0000-4000-8000-0000000000aa'$$, '42501', null, 'admin: no intake email delete');
select throws_ok($$insert into public.report_annexures (report_id, evidence_id, position) select '43600000-0000-4000-8000-0000000000a2', id, 1 from public.evidence where sha256 = repeat('b0', 32)$$, '42501', null, 'admin: no direct annexure');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select throws_ok($$update public.cases set orchestrator_id = auth.uid() where id = '43200000-0000-4000-8000-00000000000a'$$, '42501', null, 'office: no direct workflow column change');
select ok(exists (select 1 from public.cases where id = '43200000-0000-4000-8000-00000000000a')
          and exists (select 1 from public.emails where id = '43400000-0000-4000-8000-0000000000aa')
          and exists (select 1 from public.email_attachments where email_id = '43400000-0000-4000-8000-0000000000aa')
          and exists (select 1 from public.intake_extractions where id = '43700000-0000-4000-8000-0000000000ae')
          and exists (select 1 from public.reports where id = '43600000-0000-4000-8000-0000000000a2')
          and exists (select 1 from public.report_files where report_id = '43600000-0000-4000-8000-0000000000c1'),
    'office reads of own case, shared queue and own reports are unchanged');

-- =====================================================================
-- [18-25] storage helpers bound to the row (rows written by a trusted writer, read as office A)
-- =====================================================================
select ok(not pg_temp.sees('email-raw', 'emails/43400000-0000-4000-8000-00000000000b/raw.eml'),
    'an unlinked email whose raw path names another email''s object does not open it');
select ok(not pg_temp.sees('email-raw', 'emails/43400000-0000-4000-8000-00000000000b/claim.pdf'),
    'an attachment / evidence row naming B''s attachment object does not open it');
select ok(not pg_temp.sees('email-raw', 'emails/att/' || repeat('b2', 32) || '.pdf'),
    'a content-addressed attachment path must match the row''s own sha256');
select ok(not pg_temp.sees('email-raw', 'emails/2026/11/' || repeat('ee', 32) || '/message.eml'),
    'a raw path must carry the row''s own raw_sha256');
select ok(pg_temp.sees('email-raw', 'emails/2026/11/' || repeat('ab', 32) || '/message.eml')
          and pg_temp.sees('email-raw', 'emails/2026/11/' || repeat('ac', 32) || '/message.eml')
          and pg_temp.sees('email-raw', 'emails/att/' || repeat('c3', 32) || '.pdf'),
    'office still reads queue mail stored by intake (raw, failed raw, attachment)');
select ok(not pg_temp.sees('reports', 'cases/43200000-0000-4000-8000-00000000000b/upload.pdf'),
    'a report row on A naming B''s uploaded object does not open it');
select ok(not pg_temp.sees('reports', '43200000-0000-4000-8000-00000000000b/43600000-0000-4000-8000-0000000000b9/extra.pdf'),
    'a report_files row on A naming B''s object does not open it');
select ok(pg_temp.sees('reports', '43200000-0000-4000-8000-00000000000a/43600000-0000-4000-8000-0000000000a2/scan.pdf'),
    'a report row whose path is under its own case still opens');

-- =====================================================================
-- [26-34] evidence keys bound to the case (SEC-API-2)
-- =====================================================================
select throws_ok($$select public.post_thread_message('43200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'media', null, null, null,
                   jsonb_build_array(jsonb_build_object('evidence_type', 'document', 'capture_source', 'email_attachment', 'mime_type', 'application/pdf',
                     'size_bytes', 1, 'sha256', repeat('d0', 32),
                     'storage_path', 'cases/43200000-0000-4000-8000-00000000000a/files/' || repeat('d0', 32) || '.pdf')))$$,
    '42501', 'Email attachments are recorded by intake only', 'staff cannot record a file as an email attachment');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by)
                   values ('43200000-0000-4000-8000-00000000000a', 'document', 'web_upload', 'supabase',
                           'emails/43400000-0000-4000-8000-00000000000b/x1.pdf', 'application/pdf', 1, repeat('d2', 32), auth.uid())$$,
    '42501', 'Uploaded files are stored on R2', 'staff cannot point evidence at Supabase Storage');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
                   values ('43200000-0000-4000-8000-00000000000a', 'photo', 'web_upload',
                           'cases/43200000-0000-4000-8000-00000000000b/files/' || repeat('d3', 32) || '.jpg', 'image/jpeg', 1, repeat('d3', 32), auth.uid())$$,
    '23514', null, 'staff cannot record another case''s R2 key');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by, email_attachment_id)
                   values ('43200000-0000-4000-8000-00000000000a', 'photo', 'web_upload',
                           'cases/43200000-0000-4000-8000-00000000000a/files/' || repeat('d4', 32) || '.jpg', 'image/jpeg', 1, repeat('d4', 32), auth.uid(),
                           '43500000-0000-4000-8000-0000000000a3')$$,
    '42501', 'Email attachments are recorded by intake only', 'staff cannot link evidence to an email attachment');
select lives_ok($$select public.post_thread_message('43200000-0000-4000-8000-00000000000a', gen_random_uuid(), 'media', null, null, null,
                  jsonb_build_array(jsonb_build_object('evidence_type', 'photo', 'capture_source', 'web_upload', 'mime_type', 'image/jpeg',
                    'size_bytes', 10, 'sha256', repeat('d1', 32),
                    'storage_path', 'cases/43200000-0000-4000-8000-00000000000a/files/' || repeat('d1', 32) || '.jpg')))$$,
    'staff upload into the thread (post_thread_message, web_upload on R2) still works');
select is((select count(*)::int from public.evidence where case_id = '43200000-0000-4000-8000-00000000000a' and sha256 = repeat('d1', 32)),
    1, 'the uploaded file is recorded');
reset role;
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256)
                   values ('43200000-0000-4000-8000-00000000000a', 'photo', 'email_attachment',
                           'cases/43200000-0000-4000-8000-00000000000b/tasks/43300000-0000-4000-8000-00000000000a/' || repeat('d5', 32) || '.jpg',
                           'image/jpeg', 1, repeat('d5', 32))$$,
    '23514', 'Evidence storage_path must be under cases/{case_id}/', 'even a trusted writer cannot record another case''s R2 key');
select throws_ok($$insert into public.evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, email_attachment_id)
                   values ('43200000-0000-4000-8000-00000000000a', 'document', 'email_attachment', 'supabase', 'emails/att/' || repeat('b2', 32) || '.pdf',
                           'application/pdf', 1, repeat('d6', 32), '43500000-0000-4000-8000-0000000000a3')$$,
    '23514', null, 'an attachment-linked file must be that attachment''s object');
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select throws_ok($$insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by)
                   values ('43200000-0000-4000-8000-00000000000a', '43300000-0000-4000-8000-00000000000a', 'photo', 'camera', 'supabase',
                           'emails/43400000-0000-4000-8000-00000000000b/claim.pdf', 'image/jpeg', 1, repeat('d7', 32), auth.uid())$$,
    '42501', 'Uploaded files are stored on R2', 'a field operator cannot point evidence at Supabase Storage');

-- =====================================================================
-- [35-46] locked report versions (SEC-DB-3)
-- =====================================================================
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$insert into public.report_approvals (case_id, report_id) values ('43200000-0000-4000-8000-00000000000c', '43600000-0000-4000-8000-0000000000c1')$$,
    'office requests approval of an uploaded version');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select lives_ok($$update public.report_approvals set decision = 'approved' where report_id = '43600000-0000-4000-8000-0000000000c1'$$,
    'the orchestrator approves it');
select lives_ok($$select public.approve_own_report('43600000-0000-4000-8000-0000000000d1')$$, 'approve_own_report still works (one step)');
reset role;
select throws_ok($$update public.reports set storage_path = 'cases/43200000-0000-4000-8000-00000000000c/swapped.pdf' where id = '43600000-0000-4000-8000-0000000000c1'$$,
    '42501', null, 'the file of an approved version cannot be swapped, even by a trusted writer');
select throws_ok($$delete from public.reports where id = '43600000-0000-4000-8000-0000000000c1'$$, '42501', null, 'an approved version cannot be deleted');
select throws_ok($$insert into public.report_files (report_id, format, storage_path) values ('43600000-0000-4000-8000-0000000000c1', 'pdf', 'cases/43200000-0000-4000-8000-00000000000c/new.pdf')$$,
    '42501', null, 'no file can be added to an approved version');
select throws_ok($$update public.report_files set storage_path = 'cases/43200000-0000-4000-8000-00000000000c/other.docx' where report_id = '43600000-0000-4000-8000-0000000000c1'$$,
    '42501', null, 'no file of an approved version can be changed');
select throws_ok($$delete from public.reports where id = '43600000-0000-4000-8000-0000000000d1'$$, '42501', null, 'a version approved in one step cannot be deleted');
select is((select confdeltype::text from pg_constraint where conname = 'report_approvals_report_id_fkey'), 'r', 'approval rows no longer cascade with their version');
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select pg_temp.try($$update storage.objects set metadata = '{"sf43":"locked"}' where bucket_id = 'reports' and name = 'cases/43200000-0000-4000-8000-00000000000c/u.pdf'$$);
select pg_temp.try($$update storage.objects set metadata = '{"sf43":"draft"}' where bucket_id = 'reports' and name = 'cases/43200000-0000-4000-8000-00000000000a/draft.pdf'$$);
reset role;
select is((select count(*)::int from storage.objects where metadata @> '{"sf43":"locked"}'), 0, 'the object of an approved version cannot be overwritten');
select is((select count(*)::int from storage.objects where metadata @> '{"sf43":"draft"}'), 1, 'other objects of the own case still can');
select lives_ok($$delete from public.reports where id = '43600000-0000-4000-8000-0000000000a2'$$, 'a version without approval or submission is not locked');

-- =====================================================================
-- [47-54] the RPCs that replace the direct writes still work
-- =====================================================================
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$select public.reopen_case('43200000-0000-4000-8000-00000000000e', 'Insurer asked for more')$$, 'reopen_case still works');
select is((select status::text from public.cases where id = '43200000-0000-4000-8000-00000000000e'), 'office_review', 'the case is back in office review');
select isnt((select public.confirm_intake('43700000-0000-4000-8000-0000000000ae', (select id from t_tpl), '{"insurer_claim_no":"SF43-X"}')), null::uuid,
    'confirm_intake still creates the case');
select lives_ok($$select public.reject_intake('43700000-0000-4000-8000-0000000000af', 'Duplicate mail')$$, 'reject_intake still works');
select isnt((select r.case_id from public.create_case_direct((select id from t_tpl), '{"insurer_claim_no":"SF43-D"}') r), null::uuid,
    'create_case_direct still works');
reset role;
select is((select x.status::text || '/' || (e.case_id is not null) from public.intake_extractions x join public.emails e on e.id = x.email_id
            where x.id = '43700000-0000-4000-8000-0000000000ae'), 'confirmed/true', 'confirmation linked the email and the extraction');
select is((select status::text from public.intake_extractions where id = '43700000-0000-4000-8000-0000000000af'), 'rejected', 'rejection recorded');
select is((select office_owner_id from public.cases where insurer_claim_no = 'SF43-D'), '43000000-0000-4000-8000-0000000000b1'::uuid,
    'the direct case is owned by its creator');

-- =====================================================================
-- [55-58] operator tags carry a category only (SEC-DB-7)
-- =====================================================================
set local role authenticated;
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
insert into public.evidence (case_id, task_id, evidence_type, capture_source, storage_path, mime_type, size_bytes, sha256, captured_by)
values ('43200000-0000-4000-8000-00000000000a', '43300000-0000-4000-8000-00000000000a', 'photo', 'camera',
        'cases/43200000-0000-4000-8000-00000000000a/tasks/43300000-0000-4000-8000-00000000000a/' || repeat('f9', 32) || '.jpg',
        'image/jpeg', 1, repeat('f9', 32), auth.uid());
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source)
                   select id, '43a00000-0000-4000-8000-000000000001', 0.5, 'operator' from public.evidence where sha256 = repeat('f9', 32)$$,
    '42501', null, 'an operator tag cannot carry a confidence other than 1');
select lives_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source)
                  select id, '43a00000-0000-4000-8000-000000000001', 1, 'operator' from public.evidence where sha256 = repeat('f9', 32)$$,
    'a plain operator tag is still accepted');
set local request.jwt.claims to '{"sub":"43000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, model)
                   select id, '43a00000-0000-4000-8000-000000000001', 1, 'operator', 'claude-x' from public.evidence where sha256 = repeat('d1', 32)$$,
    '42501', null, 'staff cannot record an operator tag with a model');
select lives_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, description)
                  select id, '43a00000-0000-4000-8000-000000000001', 1, 'human', 'Front bumper' from public.evidence where sha256 = repeat('d1', 32)$$,
    'staff human labels keep their description');

select * from finish();
rollback;
