-- D77 insurer mail analysis (20261203100000_mail_analysis.sql): one job per (email, case) enqueued by the emails
-- and evidence triggers; per-file label jobs held while it is pending and released / skipped after; runner RPCs
-- are service-role only and check the worker's lease; suggestions are staff-only (D44 scope), insert-only, decision
-- set once; staff add them to tasks through the D57 RPCs or dismiss them. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(78);

-- ---------------------------------------------------------------------
-- Fixture (prefix 57): a1 admin, b1 office (owns C1), b2 office (owns C2), f1 field (tasks on C1).
--   Categories mav_photo (file-name pattern "front view"), mav_doc. Checklist CL1 linked to the template:
--   standard item S1 "Vehicle photos", extra item X2 "FIR copy" (mav_doc).
--   E1 -> C1 with attachments A1 "MAV Front_1234.jpg" (rule-labelled) and A2 "scan.pdf" (no label).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','57000000-0000-4000-8000-0000000000a1','authenticated','authenticated','ma-admin@example.com',null,'{"role":"admin","full_name":"MA Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','57000000-0000-4000-8000-0000000000b1','authenticated','authenticated','ma-off1@example.com',null,'{"role":"office","full_name":"MA Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','57000000-0000-4000-8000-0000000000b2','authenticated','authenticated','ma-off2@example.com',null,'{"role":"office","full_name":"MA Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','57000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919857700001','{"role":"field","full_name":"MA Field"}','{}');
-- jobs of the seed's demo emails are not part of this test
update public.email_analysis_jobs set status = 'done', finished_at = now() where status in ('queued', 'running');
insert into public.insurers (id, name, code, tat_days) values ('57100000-0000-4000-8000-000000000001', 'Mail Insurer', 'MAI', 10);
select public.load_evidence_categories($j$[
 {"code":"mav_photo","name":"MA vehicle photo","filename_patterns":["mav front"]},
 {"code":"mav_doc","name":"MA document","default_evidence_type":"document"}]$j$::jsonb);
select public.load_case_template('{"insurer_code":"MAI","claim_type":"motor","variant":"od","name":"MAI OD","requires_approval":false,"output_formats":["pdf"],
  "sections":[{"key":"insured","title":"Insured","categories":["mav_doc"],"fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","required":true},
                                                                      {"key":"fir_no","label":"FIR number"}]}]}');
insert into public.checklist_templates (id, name, claim_type, insurer_id, is_active) values
 ('57200000-0000-4000-8000-000000000001', 'MAI motor', 'motor', '57100000-0000-4000-8000-000000000001', true);
insert into public.checklist_template_items (id, template_id, position, description, required_evidence_type, is_mandatory, camera_only, category_id, is_extra)
select x.id, '57200000-0000-4000-8000-000000000001', x.pos, x.d, 'photo', x.m, false, c.id, x.extra
  from (values ('57210000-0000-4000-8000-000000000001'::uuid, 1, 'Vehicle photos', true, false, 'mav_photo'),
               ('57210000-0000-4000-8000-000000000002'::uuid, 2, 'FIR copy', false, true, 'mav_doc')) x (id, pos, d, m, extra, code)
  left join public.evidence_categories c on c.code = x.code;
insert into public.case_template_checklists (template_id, checklist_template_id, is_default)
select t.id, '57200000-0000-4000-8000-000000000001', true
  from public.case_templates t join public.insurers i on i.id = t.insurer_id where i.code = 'MAI' and t.is_active;
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select x.id, '57100000-0000-4000-8000-000000000001', x.no, 'motor', t.id, x.owner, 'assigned'
  from public.case_templates t join public.insurers i on i.id = t.insurer_id,
       (values ('57300000-0000-4000-8000-000000000001'::uuid, 'MAI-1', '57000000-0000-4000-8000-0000000000b1'::uuid),
               ('57300000-0000-4000-8000-000000000002'::uuid, 'MAI-2', '57000000-0000-4000-8000-0000000000b2'::uuid)) x (id, no, owner)
 where i.code = 'MAI' and t.is_active;
insert into public.emails (id, gmail_message_id, from_address, subject, body_text, received_at, status)
values ('57600000-0000-4000-8000-000000000001', 'ma-mail-1', 'claims@insurer.example', 'Claim MAI-1', 'Please verify the FIR.', now(), 'processing');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.as_service() returns void language sql as $$
    select set_config('role', 'service_role', true),
           set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true) $$;
-- one email attachment + its evidence row on a case (as intake's add_email_evidence does)
create function pg_temp.attach(p_email uuid, p_case uuid, p_name text, p_n int, p_mime text default 'image/jpeg') returns uuid
language plpgsql as $$
declare v_id uuid := gen_random_uuid(); v_att uuid := gen_random_uuid(); v_sha text := repeat(lpad(p_n::text, 2, '0'), 32);
begin
    insert into public.email_attachments (id, email_id, filename, mime_type, storage_path, sha256, is_evidence)
    values (v_att, p_email, p_name, p_mime, 'emails/ma/att/' || p_n, v_sha, true);
    insert into public.evidence (id, case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, sha256,
                                 original_filename, email_attachment_id, captured_by)
    values (v_id, p_case, case when p_mime like 'image/%' then 'photo' else 'document' end::public.evidence_type,
            'email_attachment', 'supabase', 'emails/ma/att/' || p_n, p_mime, v_sha, p_name, v_att, null);
    return v_id;
end $$;
create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.label_job(p_ev uuid) returns public.processing_jobs language sql stable security definer set search_path = '' as $$
    select * from public.processing_jobs where evidence_id = p_ev and stage = 'label' order by id desc limit 1 $$;
create function pg_temp.job(p_email text) returns public.email_analysis_jobs language sql stable security definer set search_path = '' as $$
    select * from public.email_analysis_jobs where email_id = p_email::uuid $$;
create function pg_temp.sug(p_like text) returns public.mail_field_suggestions language sql stable security definer set search_path = '' as $$
    select * from public.mail_field_suggestions where action like p_like order by created_at limit 1 $$;
grant execute on function pg_temp.id(text), pg_temp.label_job(uuid), pg_temp.job(text), pg_temp.sug(text) to authenticated, service_role;

insert into t_ids values
 ('A1', pg_temp.attach('57600000-0000-4000-8000-000000000001', '57300000-0000-4000-8000-000000000001', 'MAV Front_1234.jpg', 1)),
 ('A2', pg_temp.attach('57600000-0000-4000-8000-000000000001', '57300000-0000-4000-8000-000000000001', 'scan.pdf', 2, 'application/pdf'));

-- =====================================================================
-- [1-12] Tables, enqueue, label hold
-- =====================================================================
select has_table('public', 'email_analysis_jobs', '[1] email_analysis_jobs exists');
select has_table('public', 'mail_field_suggestions', '[2] mail_field_suggestions exists');
select is((select count(*)::int from public.email_analysis_jobs where email_id = '57600000-0000-4000-8000-000000000001'), 1,
    '[3] the evidence trigger queued one job for the mail and case');
select is((pg_temp.job('57600000-0000-4000-8000-000000000001')).status::text, 'queued', '[4] ... queued');
select is((pg_temp.label_job(pg_temp.id('A2'))).run_after, 'infinity'::timestamptz,
    '[5] the label job of the file without a label is held');
select is((pg_temp.label_job(pg_temp.id('A1'))).status::text, 'skipped', '[6] the rule-labelled file''s label job stays skipped');
update public.emails set case_id = '57300000-0000-4000-8000-000000000001', status = 'processed'
 where id = '57600000-0000-4000-8000-000000000001';
select is((select count(*)::int from public.email_analysis_jobs where email_id = '57600000-0000-4000-8000-000000000001'), 1,
    '[7] linking the email afterwards adds no second job');
insert into public.emails (id, gmail_message_id, from_address, subject, body_text, received_at, status, case_id, is_internal) values
 ('57600000-0000-4000-8000-000000000002', 'ma-mail-2', 'claims@insurer.example', 'Reminder', 'Expedite.', now(), 'processed', '57300000-0000-4000-8000-000000000001', false),
 ('57600000-0000-4000-8000-000000000003', 'ma-mail-3', 'us@firm.example', 'Internal', 'note', now(), 'processed', '57300000-0000-4000-8000-000000000001', true),
 ('57600000-0000-4000-8000-000000000004', 'ma-mail-4', 'claims@insurer.example', 'Ignored', 'x', now(), 'ignored', '57300000-0000-4000-8000-000000000001', false);
select is((select count(*)::int from public.email_analysis_jobs where email_id = '57600000-0000-4000-8000-000000000002'), 1,
    '[8] an insurer email inserted with a case gets a job (no attachments)');
select is((select count(*)::int from public.email_analysis_jobs
            where email_id in ('57600000-0000-4000-8000-000000000003', '57600000-0000-4000-8000-000000000004')), 0,
    '[9] internal and ignored emails get no job');
select ok(public.mail_analysis_pending(pg_temp.id('A2')), '[10] mail_analysis_pending: true while the job is queued');
insert into public.emails (id, gmail_message_id, from_address, subject, body_text, received_at, status)
values ('57600000-0000-4000-8000-000000000005', 'ma-mail-5', 'claims@insurer.example', 'Photos', 'See photos', now(), 'processing');
insert into t_ids values ('A5', pg_temp.attach('57600000-0000-4000-8000-000000000005', '57300000-0000-4000-8000-000000000002', 'img.jpg', 5));
select is((pg_temp.label_job(pg_temp.id('A5'))).run_after, 'infinity'::timestamptz, '[11] E5 file on C2 held too');
select has_function('private', 'wake_mail_runner', '{}'::name[], '[12] guarded wake helper (works without private.wake_pipeline())');
select public.enqueue_reprocessing(array[pg_temp.id('A5')], array['label']::public.processing_stage[], 'v2');
select is((pg_temp.label_job(pg_temp.id('A5'))).run_after, 'infinity'::timestamptz,
    '[12b] a label job queued later for a pending file is held as well');

-- =====================================================================
-- [13-20] Runner RPCs are service-role only; claim and context
-- =====================================================================
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.claim_email_analysis_jobs(5, 'w1')$$, '42501', null, '[13] staff cannot claim jobs');
select throws_ok($$select public.email_analysis_context(1)$$, '42501', null, '[14] staff cannot read the context');
select throws_ok($$select public.record_email_analysis(1, 'w1', '{}')$$, '42501', null, '[15] staff cannot record results');
select throws_ok($$select public.mail_analysis_pending(gen_random_uuid())$$, '42501', null, '[16] staff cannot call mail_analysis_pending');
reset role;
select pg_temp.as_service();
select is((select count(*)::int from public.claim_email_analysis_jobs(10, 'w1')), 3, '[17] the runner claims the three queued jobs');
reset role;
select is((pg_temp.job('57600000-0000-4000-8000-000000000001')).attempts, 1, '[18] attempts counted');
select pg_temp.as_service();
select is(jsonb_array_length(public.email_analysis_context((pg_temp.job('57600000-0000-4000-8000-000000000001')).id) -> 'files'), 2,
    '[19] context lists the two files of the mail');
select is(jsonb_array_length(public.email_analysis_context((pg_temp.job('57600000-0000-4000-8000-000000000001')).id) -> 'checklist'), 2,
    '[20] context lists the standard and extra items of the checklist offered for the case');
reset role;

-- =====================================================================
-- [21-35] record_email_analysis
-- =====================================================================
create function pg_temp.result(p_sent jsonb, p_labels jsonb, p_sugg jsonb) returns jsonb language sql as $$
    select jsonb_build_object('model', 'anthropic/claude-haiku-5-5', 'provider', 'anthropic', 'prompt_version', 'mail-v1',
        'sent', p_sent, 'skipped', '[]'::jsonb, 'labels', p_labels, 'suggestions', p_sugg,
        'usage', '{"input_tokens":1000,"cached_tokens":2000,"cache_write_tokens":0,"output_tokens":300,"cost_usd":0.0003,"latency_ms":900,"ok":true}'::jsonb) $$;
create function pg_temp.lbl(p_ev uuid, p_code text) returns jsonb language sql as $$
    select jsonb_build_object('evidence_id', p_ev, 'result', jsonb_build_object('pipeline_version', 'mail-v1', 'model', 'anthropic/claude-haiku-5-5',
        'labels', jsonb_build_array(jsonb_build_object('code', p_code, 'confidence', 0.9)),
        'fields', '[{"key":"fir_no","confidence":0.8}]'::jsonb, 'needs_detail', true, 'detail_reason', 'FIR number',
        'description', 'Scanned FIR copy.', 'transcript', null)) $$;
grant execute on function pg_temp.result(jsonb, jsonb, jsonb), pg_temp.lbl(uuid, text) to service_role;
select pg_temp.as_service();
select throws_ok(format($$select public.record_email_analysis(%s, 'other-worker', pg_temp.result('[]', '[]', '[]'))$$,
    (pg_temp.job('57600000-0000-4000-8000-000000000001')).id), '22023', null, '[21] another worker cannot record');
select throws_ok(format($$select public.record_email_analysis(%s, 'w1', pg_temp.result(jsonb_build_array(%L::uuid), '[]', '[]'))$$,
    (pg_temp.job('57600000-0000-4000-8000-000000000001')).id, pg_temp.id('A5')), '22023',
    'A file sent is not an attachment of this mail on this case', '[22] a file of another mail is refused');
select throws_ok(format($$select public.record_email_analysis(%s, 'w1', pg_temp.result('[]', '[]',
        '[{"action":"Do it","reason":"because","category_code":"no_such"}]'))$$,
    (pg_temp.job('57600000-0000-4000-8000-000000000001')).id), '22023', 'Unknown category: no_such', '[23] unknown category refused');
select throws_ok(format($$select public.record_email_analysis(%s, 'w1', pg_temp.result('[]', '[]', '[{"action":"x","reason":"because"}]'))$$,
    (pg_temp.job('57600000-0000-4000-8000-000000000001')).id), '22023', null, '[24] too short an action refused');
select is(public.record_email_analysis((pg_temp.job('57600000-0000-4000-8000-000000000001')).id, 'w1', pg_temp.result(
        jsonb_build_array(pg_temp.id('A1'), pg_temp.id('A2')),
        jsonb_build_array(pg_temp.lbl(pg_temp.id('A1'), 'mav_doc'), pg_temp.lbl(pg_temp.id('A2'), 'mav_doc')),
        $j$[{"action":"Photograph the chassis number plate","reason":"Mail: chassis number to be verified","category_code":"mav_photo"},
            {"action":"photograph the  chassis number plate.","reason":"same again"},
            {"action":"Collect FIR copy from Sector 5 police station","reason":"Mail: FIR lodged at Sector 5 PS","duplicate_of_item_id":"57210000-0000-4000-8000-000000000002"},
            {"action":"Take vehicle photos from all sides","reason":"Standard","duplicate_of_item_id":"57210000-0000-4000-8000-000000000001"},
            {"action":"Take the driver's statement about the time of the accident","reason":"Mail: time of loss disputed"}]$j$::jsonb)),
    '{"labelled": 1, "suggestions": 4}'::jsonb, '[25] one file labelled (the rule-labelled one is left alone), four suggestions (one duplicate dropped)');
reset role;
select is((select string_agg(c.code || '/' || l.source, ',' order by l.source) from public.evidence_labels l
             join public.evidence_categories c on c.id = l.category_id where l.evidence_id = pg_temp.id('A1') and l.is_active),
    'mav_photo/filename_rule', '[26] rule label kept, no LLM label on the rule-labelled file');
select is((select l.model from public.evidence_labels l where l.evidence_id = pg_temp.id('A2') and l.is_active and l.source = 'llm'),
    'anthropic/claude-haiku-5-5', '[27] the unlabelled file has the LLM label with its model');
select is((select l.description from public.evidence_labels l where l.evidence_id = pg_temp.id('A2') and l.is_active),
    'Scanned FIR copy.', '[28] description stored');
select is((select count(*)::int from public.evidence_field_matches m where m.evidence_id = pg_temp.id('A2')), 1, '[29] field match stored');
select is((pg_temp.label_job(pg_temp.id('A2'))).status::text || '/' || (pg_temp.label_job(pg_temp.id('A2'))).last_error,
    'skipped/labelled_by_mail_analysis', '[30] its per-file label job is skipped: no second model call');
select is((select count(*)::int from public.model_calls where feature = 'mail_analysis' and case_id = '57300000-0000-4000-8000-000000000001'), 1,
    '[31] one model_calls row (feature mail_analysis)');
select is((select ok::text || '/' || output_tokens from public.model_calls where feature = 'mail_analysis' and case_id = '57300000-0000-4000-8000-000000000001'),
    'true/300', '[32] ... finished with usage');
select pg_temp.as_service();
select is(public.record_email_analysis((pg_temp.job('57600000-0000-4000-8000-000000000001')).id, 'w1', pg_temp.result('[]', '[]',
        '[{"action":"Photograph the CHASSIS number-plate","reason":"repeated by chunk 2"}]')),
    '{"labelled": 0, "suggestions": 0}'::jsonb, '[33] the same action from a later call is not stored twice');
reset role;
select is((pg_temp.job('57600000-0000-4000-8000-000000000001')).calls, 2, '[34] calls counted');
select is(cardinality((pg_temp.job('57600000-0000-4000-8000-000000000001')).files_labelled), 1, '[35] files_labelled kept');
select pg_temp.as_service();
select is(public.record_email_analysis((pg_temp.job('57600000-0000-4000-8000-000000000001')).id, 'w1',
        jsonb_build_object('model', 'anthropic/claude-haiku-5-5', 'prompt_version', 'mail-v1', 'sent', '[]'::jsonb,
                           'skipped', jsonb_build_array(jsonb_build_object('evidence_id', pg_temp.id('A2'), 'reason', 'download_refused')))),
    '{"labelled": 0, "suggestions": 0}'::jsonb, '[35b] a record without usage notes skipped files only');
reset role;
select is((select j.calls::text || '/' || jsonb_array_length(j.files_skipped) || '/' ||
                  (select count(*) from public.model_calls m where m.feature = 'mail_analysis' and m.case_id = j.case_id)
             from public.email_analysis_jobs j where j.email_id = '57600000-0000-4000-8000-000000000001'),
    '2/1/2', '[35c] ... no model call counted, no usage row (two calls so far)');

-- =====================================================================
-- [36-44] Hand back, complete, release
-- =====================================================================
select pg_temp.as_service();
select lives_ok(format($$select public.release_email_analysis_job(%s, 'w1')$$, (pg_temp.job('57600000-0000-4000-8000-000000000002')).id),
    '[36] a job is handed back before the deadline');
reset role;
select is((pg_temp.job('57600000-0000-4000-8000-000000000002')).status::text || '/' || (pg_temp.job('57600000-0000-4000-8000-000000000002')).attempts,
    'queued/0', '[37] ... queued again, attempt not charged');
select pg_temp.as_service();
select lives_ok(format($$select public.complete_email_analysis_job(%s, 'w1', 'done')$$, (pg_temp.job('57600000-0000-4000-8000-000000000001')).id),
    '[38] job done');
select throws_ok(format($$select public.complete_email_analysis_job(%s, 'w1', 'done')$$, (pg_temp.job('57600000-0000-4000-8000-000000000001')).id),
    '22023', null, '[39] a finished job cannot be completed again');
reset role;
select ok(not public.mail_analysis_pending(pg_temp.id('A2')), '[40] nothing pending once done');
-- E5 (C2): the label stage skipped the file while waiting; the job fails for good -> hold lifted, skipped job re-queued
update public.processing_jobs set status = 'skipped', last_error = 'waiting_for_mail_analysis', run_after = now(), finished_at = now()
 where evidence_id = pg_temp.id('A5') and stage = 'label';
update public.email_analysis_jobs set max_attempts = 1 where email_id = '57600000-0000-4000-8000-000000000005';
select pg_temp.as_service();
select lives_ok(format($$select public.complete_email_analysis_job(%s, 'w1', 'failed', 'HTTP 400')$$, (pg_temp.job('57600000-0000-4000-8000-000000000005')).id),
    '[41] job failed with no attempts left');
reset role;
select is((pg_temp.job('57600000-0000-4000-8000-000000000005')).status::text, 'failed', '[42] ... finished failed');
select is((pg_temp.label_job(pg_temp.id('A5'))).status::text, 'queued', '[43] the file''s label job is back in the queue for the per-file labeller');
select ok((pg_temp.label_job(pg_temp.id('A5'))).run_after <= now(), '[44] ... runnable now');

-- =====================================================================
-- [45-56] RLS and direct writes
-- =====================================================================
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select is((select count(*)::int from public.mail_field_suggestions), 4, '[45] the case owner reads the suggestions');
select is((select count(*)::int from public.email_analysis_jobs), 2, '[46] ... and the job status of their case');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.mail_field_suggestions), 0, '[47] another office user reads none');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.mail_field_suggestions), 0, '[48] a field user reads none');
select is((select count(*)::int from public.email_analysis_jobs), 0, '[49] a field user reads no job');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000a1');
select is((select count(*)::int from public.mail_field_suggestions), 4, '[50] the admin reads them');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.mail_field_suggestions$$, '42501', null, '[51] anon has no access');
reset role;
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.mail_field_suggestions (case_id, email_id, job_id, position, action, reason, dedupe_key, model, prompt_version)
    values ('57300000-0000-4000-8000-000000000001', '57600000-0000-4000-8000-000000000001', 1, 9, 'Made up', 'by staff', md5('x'), 'm', 'p')$$,
    '42501', null, '[52] staff cannot insert suggestions');
select throws_ok($$update public.mail_field_suggestions set decision = 'dismissed'$$, '42501', null, '[53] staff cannot update directly');
select throws_ok($$delete from public.mail_field_suggestions$$, '42501', null, '[54] staff cannot delete');
reset role;
select pg_temp.as_service();
select throws_ok(format($$update public.mail_field_suggestions set action = 'Changed text' where id = %L$$, (pg_temp.sug('Take the driver%')).id),
    '42501', 'Suggestions cannot be edited', '[55] nobody edits a suggestion');
select throws_ok(format($$delete from public.mail_field_suggestions where id = %L$$, (pg_temp.sug('Take the driver%')).id),
    '42501', null, '[56] nobody deletes a suggestion');
reset role;

-- =====================================================================
-- [57-75] Staff decisions
-- =====================================================================
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
insert into t_ids values ('T1', public.create_field_task('57300000-0000-4000-8000-000000000001', '57000000-0000-4000-8000-0000000000f1',
    'Spot visit', null, '57200000-0000-4000-8000-000000000001'));
reset role;
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b2');
select throws_ok(format($$select public.dismiss_mail_suggestion(%L)$$, (pg_temp.sug('Take the driver%')).id), 'P0002', null,
    '[57] another office user cannot decide');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000f1');
select throws_ok(format($$select public.dismiss_mail_suggestion(%L)$$, (pg_temp.sug('Take the driver%')).id), '42501', null,
    '[58] a field user cannot decide');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
insert into t_ids values ('I1', public.add_mail_suggestion_to_task((pg_temp.sug('Photograph the chassis%')).id, pg_temp.id('T1')));
reset role;
select is((select i.origin || '/' || i.description || '/' || i.is_mandatory from public.task_checklist_items i where i.id = pg_temp.id('I1')),
    'office/Photograph the chassis number plate/false', '[59] added as a custom, optional item with the suggested text');
select is((select c.code from public.task_checklist_items i join public.evidence_categories c on c.id = i.category_id where i.id = pg_temp.id('I1')),
    'mav_photo', '[60] ... with the suggested category');
select is((pg_temp.sug('Photograph the chassis%')).decision || '/' || (pg_temp.sug('Photograph the chassis%')).task_id::text
          || '/' || (pg_temp.sug('Photograph the chassis%')).checklist_item_id::text || '/' || (pg_temp.sug('Photograph the chassis%')).decided_by::text,
    'added/' || pg_temp.id('T1') || '/' || pg_temp.id('I1') || '/57000000-0000-4000-8000-0000000000b1', '[61] decision recorded with task, item and who');
select ok((pg_temp.sug('Photograph the chassis%')).decided_at is not null, '[62] ... and when');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select throws_ok(format($$select public.add_mail_suggestion_to_task(%L, %L)$$, (pg_temp.sug('Photograph the chassis%')).id, pg_temp.id('T1')),
    '55000', 'This suggestion was already added', '[63] a decided suggestion cannot be added again');
select throws_ok(format($$select public.dismiss_mail_suggestion(%L)$$, (pg_temp.sug('Photograph the chassis%')).id),
    '55000', null, '[64] ... nor dismissed');
select throws_ok(format($$select public.add_mail_suggestion_to_task(%L, %L)$$, (pg_temp.sug('Take vehicle photos%')).id, pg_temp.id('T1')),
    '22023', 'This item is already on the task', '[65] a duplicate of a standard item already on the task is refused');
insert into t_ids values ('I2', public.add_mail_suggestion_to_task((pg_temp.sug('Collect FIR%')).id, pg_temp.id('T1'), null, null, false));
reset role;
select is((select i.origin || '/' || i.source_template_item_id::text from public.task_checklist_items i where i.id = pg_temp.id('I2')),
    'extra/57210000-0000-4000-8000-000000000002', '[66] a duplicate of an extra item adds that extra item');
select is((select count(*)::int from public.case_messages m where m.case_id = '57300000-0000-4000-8000-000000000001'
             and m.body like 'Checklist updated for "Spot visit": added%'), 2, '[67] each addition posts the usual checklist message');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select lives_ok(format($$select public.dismiss_mail_suggestion(%L)$$, (pg_temp.sug('Take vehicle photos%')).id), '[68] dismiss');
reset role;
select is((pg_temp.sug('Take vehicle photos%')).decision, 'dismissed', '[69] ... recorded');
select pg_temp.as_service();
select throws_ok(format($$update public.mail_field_suggestions set decision = 'added', task_id = %L where id = %L$$,
    pg_temp.id('T1'), (pg_temp.sug('Take vehicle photos%')).id), '55000', null, '[70] the decision is set once, also for the service role');
reset role;
-- link after create_field_task(p_items)
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
insert into t_ids values ('T2', public.create_field_task('57300000-0000-4000-8000-000000000001', '57000000-0000-4000-8000-0000000000f1',
    'Statement visit', null, null, 'initial', null, null, null, null,
    '[{"description":"Take the driver''s statement about the time of the accident","is_mandatory":false}]'::jsonb));
reset role;
insert into t_ids select 'I3', i.id from public.task_checklist_items i where i.task_id = pg_temp.id('T2');
select pg_temp.as_user('57000000-0000-4000-8000-0000000000b1');
select throws_ok(format($$select public.link_mail_suggestions(%L, jsonb_build_array(jsonb_build_object('suggestion_id', %L, 'checklist_item_id', %L)))$$,
    pg_temp.id('T2'), (pg_temp.sug('Take the driver%')).id, pg_temp.id('I1')), '22023',
    'The checklist item is not one you added to this task', '[71] an item of another task cannot be linked');
select throws_ok(format($$select public.link_mail_suggestions(%L, '{}'::jsonb)$$, pg_temp.id('T2')),
    '22023', null, '[72] bad links argument refused');
select is(public.link_mail_suggestions(pg_temp.id('T2'), jsonb_build_array(jsonb_build_object(
    'suggestion_id', (pg_temp.sug('Take the driver%')).id, 'checklist_item_id', pg_temp.id('I3')))), 1, '[73] linked');
reset role;
select is((pg_temp.sug('Take the driver%')).checklist_item_id, pg_temp.id('I3'), '[74] ... to the new task''s item');
-- the operator sees the added item as a normal checklist item
select pg_temp.as_user('57000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.task_checklist_items i where i.id in (pg_temp.id('I1'), pg_temp.id('I2'), pg_temp.id('I3'))), 3,
    '[75] the field operator sees the added items on their tasks');
reset role;

select * from finish();
rollback;
