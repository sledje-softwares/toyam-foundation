-- D81 insurer mail files shared with a task's operator (20261208300000_task_shared_files.sql): staff in D44 scope
-- share images / PDFs of the case's insurer mails with an open task; the operator then reads those evidence rows,
-- their labels (description, details) and their Storage objects, never the email, its other attachments, OCR or
-- field matches; unshare, cancel and reassign take the files away; history is append-only; shared files do not
-- count in the operator's checklist. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

-- ---------------------------------------------------------------------
-- Fixture (prefix 61): a1 admin, b1 office (owns C1), b2 office (owns C2), f1 field (T1 on C1), f2 field (T2 on C2).
--   E1 -> C1: A1 photo.jpg, A2 claim.pdf, A3 letter.docx, A4 other.jpg.   E2 -> C2: B1 rc.jpg.
--   A1 has an LLM label (description, details) of category sf_photo and an OCR row; T1 has a checklist item
--   of category sf_photo.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','61000000-0000-4000-8000-0000000000a1','authenticated','authenticated','sf-admin@example.com',null,'{"role":"admin","full_name":"SF Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','61000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sf-off1@example.com',null,'{"role":"office","full_name":"SF Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','61000000-0000-4000-8000-0000000000b2','authenticated','authenticated','sf-off2@example.com',null,'{"role":"office","full_name":"SF Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','61000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919861100001','{"role":"field","full_name":"SF Field 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','61000000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919861100002','{"role":"field","full_name":"SF Field 2"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('61100000-0000-4000-8000-000000000001', 'Share Insurer', 'SFI', 10);
select public.load_evidence_categories($j$[{"code":"sf_photo","name":"SF vehicle photo"}]$j$::jsonb);
select public.load_case_template('{"insurer_code":"SFI","claim_type":"motor","variant":"od","name":"SFI OD","requires_approval":false,"output_formats":["pdf"],
  "sections":[{"key":"insured","title":"Insured","categories":["sf_photo"],"fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","required":true}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select x.id, '61100000-0000-4000-8000-000000000001', x.no, 'motor', t.id, x.owner, 'assigned'
  from public.case_templates t join public.insurers i on i.id = t.insurer_id,
       (values ('61300000-0000-4000-8000-000000000001'::uuid, 'SFI-1', '61000000-0000-4000-8000-0000000000b1'::uuid),
               ('61300000-0000-4000-8000-000000000002'::uuid, 'SFI-2', '61000000-0000-4000-8000-0000000000b2'::uuid)) x (id, no, owner)
 where i.code = 'SFI' and t.is_active;
insert into public.emails (id, gmail_message_id, from_address, subject, body_text, received_at, status, case_id) values
 ('61600000-0000-4000-8000-000000000001', 'sf-mail-1', 'claims@insurer.example', 'Claim SFI-1', 'Secret mail text SFI-1', now(), 'processed', '61300000-0000-4000-8000-000000000001'),
 ('61600000-0000-4000-8000-000000000002', 'sf-mail-2', 'claims@insurer.example', 'Claim SFI-2', 'Secret mail text SFI-2', now(), 'processed', '61300000-0000-4000-8000-000000000002');
insert into public.tasks (id, case_id, title, assignee_id, status) values
 ('61400000-0000-4000-8000-000000000001', '61300000-0000-4000-8000-000000000001', 'Visit garage', '61000000-0000-4000-8000-0000000000f1', 'pending'),
 ('61400000-0000-4000-8000-000000000002', '61300000-0000-4000-8000-000000000002', 'Visit spot',   '61000000-0000-4000-8000-0000000000f2', 'pending');
insert into public.task_checklist_items (id, task_id, position, description, category_id)
select '61410000-0000-4000-8000-000000000001', '61400000-0000-4000-8000-000000000001', 1, 'Vehicle photos', c.id
  from public.evidence_categories c where c.code = 'sf_photo';

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.attach(p_email uuid, p_case uuid, p_name text, p_n int, p_mime text) returns uuid
language plpgsql as $$
declare v_id uuid := gen_random_uuid(); v_att uuid := gen_random_uuid(); v_sha text := repeat(lpad(p_n::text, 2, '0'), 32);
        v_path text := 'emails/' || p_email || '/att-' || p_n;
begin
    insert into public.email_attachments (id, email_id, filename, mime_type, storage_path, sha256, is_evidence)
    values (v_att, p_email, p_name, p_mime, v_path, v_sha, true);
    insert into public.evidence (id, case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, sha256,
                                 original_filename, email_attachment_id, captured_by)
    values (v_id, p_case, case when p_mime like 'image/%' then 'photo' else 'document' end::public.evidence_type,
            'email_attachment', 'supabase', v_path, p_mime, v_sha, p_name, v_att, null);
    insert into storage.objects (bucket_id, name) values ('email-raw', v_path);
    return v_id;
end $$;
create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
grant execute on function pg_temp.id(text) to authenticated;
insert into storage.objects (bucket_id, name) values ('email-raw', 'emails/61600000-0000-4000-8000-000000000001/raw.eml');
insert into t_ids values
 ('A1', pg_temp.attach('61600000-0000-4000-8000-000000000001', '61300000-0000-4000-8000-000000000001', 'photo.jpg', 1, 'image/jpeg')),
 ('A2', pg_temp.attach('61600000-0000-4000-8000-000000000001', '61300000-0000-4000-8000-000000000001', 'claim.pdf', 2, 'application/pdf')),
 ('A3', pg_temp.attach('61600000-0000-4000-8000-000000000001', '61300000-0000-4000-8000-000000000001', 'letter.docx', 3,
                       'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
 ('A4', pg_temp.attach('61600000-0000-4000-8000-000000000001', '61300000-0000-4000-8000-000000000001', 'other.jpg', 4, 'image/jpeg')),
 ('B1', pg_temp.attach('61600000-0000-4000-8000-000000000002', '61300000-0000-4000-8000-000000000002', 'rc.jpg', 5, 'image/jpeg'));
update public.evidence_labels set is_active = false where evidence_id in (select v from t_ids);
insert into public.evidence_labels (evidence_id, category_id, confidence, source, description, model, details)
select pg_temp.id('A1'), c.id, 0.93, 'llm', 'Front of the car at a garage.', 'anthropic/claude-haiku-5-5',
       '[{"kind":"registration_no","value":"MH12AB1234"}]'::jsonb
  from public.evidence_categories c where c.code = 'sf_photo';
insert into public.evidence_ocr (evidence_id, engine, text) values (pg_temp.id('A1'), 'mlkit', 'MH12AB1234 OCR text');

-- =====================================================================
-- [1-6] Schema, grants
-- =====================================================================
select has_table('public', 'task_shared_files', '[1] task_shared_files exists');
select ok(not has_table_privilege('authenticated', 'public.task_shared_files', 'insert')
          and not has_table_privilege('authenticated', 'public.task_shared_files', 'update')
          and not has_table_privilege('authenticated', 'public.task_shared_files', 'delete'),
    '[2] signed-in users cannot write task_shared_files directly');
select ok(not has_table_privilege('anon', 'public.task_shared_files', 'select'), '[3] anon cannot read task_shared_files');
select ok(not has_function_privilege('anon', 'public.share_task_files(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'public.unshare_task_files(uuid, uuid[])', 'execute'),
    '[4] anon cannot call the share RPCs');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('field_shared_evidence_ids', 'field_can_see_shared_evidence', 'field_can_read_shared_object')),
    '[5] field helpers are security definer with an empty search_path');
select policies_are('public', 'task_shared_files', array['p_task_shared_files_staff_r'], '[6] only the staff read policy on task_shared_files');

-- =====================================================================
-- [7-12] Before sharing: the operator sees nothing of the mail
-- =====================================================================
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.evidence where case_id = '61300000-0000-4000-8000-000000000001'), 0, '[7] f1 sees no insurer file before sharing');
select is((select count(*)::int from public.emails), 0, '[8] f1 reads no email');
select is((select count(*)::int from storage.objects where bucket_id = 'email-raw'), 0, '[9] f1 reads no email-raw object');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '61410000-0000-4000-8000-000000000001'), 0,
    '[10] f1''s checklist count is 0');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b1');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '61410000-0000-4000-8000-000000000001'), 1,
    '[11] the office still counts the labelled insurer photo');
select is((select count(*)::int from public.task_shared_files), 0, '[12] no share yet');

-- =====================================================================
-- [13-21] share_task_files: who and what
-- =====================================================================
select throws_ok(format($$select public.share_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('A3')),
    '22023', 'Only images and PDFs from the insurer''s mails can be shared with the operator', '[13] a Word file cannot be shared');
select throws_ok(format($$select public.share_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('B1')),
    'P0002', 'File not found on this case', '[14] a file of another case cannot be shared');
select throws_ok($$select public.share_task_files('61400000-0000-4000-8000-000000000001', '{}')$$, '22023', null, '[15] an empty list is refused');
select is(public.share_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A1'), pg_temp.id('A2'), pg_temp.id('A1')]), 2,
    '[16] the case owner shares the photo and the PDF (repeated id once)');
select is(public.share_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A1')]), 0, '[17] sharing again adds nothing');
select is((select count(*)::int from public.task_shared_files where unshared_at is null), 2, '[18] two active shares');
reset role;
select is((select count(*)::int from public.audit_log where action = 'TASK_FILES_SHARED' and record_id = '61400000-0000-4000-8000-000000000001'), 1,
    '[19] one audit row for the share');
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b2');
select throws_ok(format($$select public.share_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('A4')),
    '42501', null, '[20] an office user outside D44 scope cannot share');
select is((select count(*)::int from public.task_shared_files), 0, '[21] ... nor read the shares of another case');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f1');
select throws_ok(format($$select public.share_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('A4')),
    '42501', null, '[22] an operator cannot share');
select throws_ok(format($$select public.unshare_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('A1')),
    '42501', null, '[23] an operator cannot unshare');

-- =====================================================================
-- [24-35] What the operator sees
-- =====================================================================
select is((select array_agg(original_filename order by original_filename) from public.evidence where case_id = '61300000-0000-4000-8000-000000000001'),
    array['claim.pdf', 'photo.jpg'], '[24] f1 sees exactly the two shared files');
select is((select count(*)::int from public.emails), 0, '[25] f1 still reads no email (text, headers)');
select is((select count(*)::int from public.email_attachments), 0, '[26] f1 reads no email_attachments row');
select is((select count(*)::int from public.evidence_ocr), 0, '[27] f1 reads no OCR text of a shared file');
select is((select count(*)::int from public.evidence_field_matches), 0, '[28] f1 reads no field matches');
select is((select count(*)::int from public.task_shared_files), 0, '[29] f1 does not read the share table');
select is((select description || '|' || (details -> 0 ->> 'value') from public.v_field_evidence_labels where evidence_id = pg_temp.id('A1')),
    'Front of the car at a garage.|MH12AB1234', '[30] f1 sees the AI description and AI-read details of a shared file');
select is((select array_agg(name order by name) from storage.objects where bucket_id = 'email-raw'),
    array['emails/61600000-0000-4000-8000-000000000001/att-1', 'emails/61600000-0000-4000-8000-000000000001/att-2'],
    '[31] f1 reads the Storage objects of the shared files only (not the raw mail, not other attachments)');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '61410000-0000-4000-8000-000000000001'), 0,
    '[32] a shared insurer file does not tick f1''s checklist');
select ok(public.is_field() and private.field_can_see_shared_evidence(pg_temp.id('A1')) and not private.field_can_see_shared_evidence(pg_temp.id('A4')),
    '[33] field_can_see_shared_evidence: shared yes, not shared no');
select throws_ok(format($$select public.add_evidence_comment(%L, 'nice', gen_random_uuid())$$, pg_temp.id('A1')),
    '22023', null, '[34] the operator cannot comment on a shared insurer file (not a thread file)');
update public.evidence set relevance = 'not_relevant' where id = pg_temp.id('A1');
select is((select relevance::text from public.evidence where id = pg_temp.id('A1')), 'unreviewed',
    '[35] the operator cannot change a shared file (no row updated)');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where capture_source = 'email_attachment'), 0, '[36] f2 (another case) sees none of them');
select is((select count(*)::int from storage.objects where bucket_id = 'email-raw'), 0, '[37] ... and no object');
reset role;

-- =====================================================================
-- [38-43] Unshare, history
-- =====================================================================
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b1');
select is(public.unshare_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A2')]), 1, '[38] the owner unshares the PDF');
select is(public.unshare_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A2')]), 0, '[39] unsharing again changes nothing');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f1');
select is((select array_agg(original_filename) from public.evidence where capture_source = 'email_attachment'), array['photo.jpg'],
    '[40] after unsharing f1 sees only the photo');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b1');
select is(public.share_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A2')]), 1, '[41] sharing it again adds a new row');
select is((select count(*)::int from public.task_shared_files where evidence_id = pg_temp.id('A2')), 2, '[42] history kept: two rows for the PDF');
reset role;
select throws_ok(format($$delete from public.task_shared_files where evidence_id = %L$$, pg_temp.id('A2')),
    '42501', 'Shared file records cannot be deleted', '[43] nobody deletes a share record');
select throws_ok(format($$update public.task_shared_files set evidence_id = %L where evidence_id = %L and unshared_at is null$$, pg_temp.id('A4'), pg_temp.id('A2')),
    '42501', 'Shared file records cannot be edited', '[44] nobody edits a share record');
select throws_ok(format($$update public.task_shared_files set unshared_at = now() where evidence_id = %L and unshared_at is not null$$, pg_temp.id('A2')),
    '55000', null, '[45] an unshare is set once');

-- =====================================================================
-- [46-52] Reassign, cancel, completed task
-- =====================================================================
-- reassign T1 to f2: the share follows the task
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b1');
select public.reassign_field_task('61400000-0000-4000-8000-000000000001', '61000000-0000-4000-8000-0000000000f2', 'f1 is on leave');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.evidence where capture_source = 'email_attachment'), 0, '[46] the previous operator loses the shared files at once');
select is((select count(*)::int from storage.objects where bucket_id = 'email-raw'), 0, '[47] ... and their objects');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where case_id = '61300000-0000-4000-8000-000000000001' and capture_source = 'email_attachment'), 2,
    '[48] the new operator sees the task''s shared files');
reset role;
-- completed: still visible; cancelled: hidden
update public.tasks set status = 'completed', completed_at = now() where id = '61400000-0000-4000-8000-000000000001';
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where case_id = '61300000-0000-4000-8000-000000000001' and capture_source = 'email_attachment'), 2,
    '[49] a completed task keeps its shared files readable');
reset role;
select pg_temp.as_user('61000000-0000-4000-8000-0000000000b1');
select throws_ok(format($$select public.share_task_files('61400000-0000-4000-8000-000000000001', array[%L]::uuid[])$$, pg_temp.id('A4')),
    '22023', null, '[50] nothing more can be shared with a completed task');
select is(public.unshare_task_files('61400000-0000-4000-8000-000000000001', array[pg_temp.id('A2')]), 1, '[51] but a file can be unshared from it');
reset role;
update public.tasks set status = 'cancelled' where id = '61400000-0000-4000-8000-000000000001';
select pg_temp.as_user('61000000-0000-4000-8000-0000000000f2');
select is((select count(*)::int from public.evidence where case_id = '61300000-0000-4000-8000-000000000001' and capture_source = 'email_attachment'), 0,
    '[52] a cancelled task''s shared files are hidden');
reset role;

select * from finish();
rollback;
