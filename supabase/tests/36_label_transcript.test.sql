-- D56 transcripts (20261128300000): evidence_labels.transcript is written by record_llm_labels (first row,
-- capped at 8000), only on llm rows, immutable; staff in scope read it; field users no longer select
-- evidence_labels and read their files' active labels through v_field_evidence_labels, which carries the
-- description and (since 20261128400000, user decision 2026-11-28) the transcript, never confidence or model;
-- an office relabel hides both from field (active labels only); the field checklist still counts label
-- matches. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(41);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','36500000-0000-4000-8000-0000000000b1','authenticated','authenticated','tr-off@example.com',null,'{"role":"office","full_name":"TR Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','36500000-0000-4000-8000-0000000000b2','authenticated','authenticated','tr-off2@example.com',null,'{"role":"office","full_name":"TR Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','36500000-0000-4000-8000-0000000000c1','authenticated','authenticated','tr-orch@example.com',null,'{"role":"orchestrator","full_name":"TR Orchestrator"}','{}'),
 ('00000000-0000-0000-0000-000000000000','36500000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870003601','{"role":"field","full_name":"TR Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','36500000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870003602','{"role":"field","full_name":"TR Field Two"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('36600000-0000-4000-8000-000000000001', 'TR Insurer', 'TRI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('36700000-0000-4000-8000-000000000001', '36600000-0000-4000-8000-000000000001', 'TR-1', 'motor', '36500000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('36800000-0000-4000-8000-000000000001', '36700000-0000-4000-8000-000000000001', 'Statement', '36500000-0000-4000-8000-0000000000f1');
insert into public.evidence_categories (id, code, name)
values ('36a00000-0000-4000-8000-000000000001', 'tr_statement', 'TR statement'),
       ('36a00000-0000-4000-8000-000000000002', 'tr_other', 'TR other'),
       ('36a00000-0000-4000-8000-000000000003', 'tr_tag', 'TR operator tag');
insert into public.task_checklist_items (id, task_id, position, description, category_id)
values ('36c00000-0000-4000-8000-000000000001', '36800000-0000-4000-8000-000000000001', 1, 'Written statement of the insured',
        '36a00000-0000-4000-8000-000000000001');

create temp table t_files (k text primary key, v jsonb) on commit drop;
insert into t_files
select k, jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', sha, 'mime_type', 'image/jpeg',
          'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute', 'category_code', tag,
          'storage_path', 'cases/36700000-0000-4000-8000-000000000001/tasks/36800000-0000-4000-8000-000000000001/' || sha || '.jpg')
  from (values ('p1', repeat('d1', 32), null), ('p2', repeat('d2', 32), 'tr_tag')) f (k, sha, tag);
grant select on t_files to authenticated;
create temp table t_out (k text primary key, v uuid) on commit drop;
grant all on t_out to authenticated;

-- the operator sends a photo of a handwritten statement, and a tagged photo (operator label)
set local role authenticated;
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select lives_ok($$select public.post_thread_message('36700000-0000-4000-8000-000000000001', '36900000-0000-4000-8000-000000000001',
       'media', 'Statement', '36800000-0000-4000-8000-000000000001', null, (select jsonb_agg(v order by k) from t_files))$$,
    '[1] the operator posts two files, one with an operator tag (plain insert, no select needed)');
reset role; reset request.jwt.claims;
insert into t_out select 'e' || right(e.sha256, 1), e.id from public.evidence e where e.sha256 in (repeat('d1', 32), repeat('d2', 32));

-- [2-4] column and grants
select has_column('public', 'evidence_labels', 'transcript', '[2] evidence_labels has a transcript column');
select ok(not has_function_privilege('authenticated', 'public.record_llm_labels(uuid,jsonb,jsonb)', 'execute'),
    '[3] record_llm_labels stays service-role only');
select ok(not has_table_privilege('anon', 'public.v_field_evidence_labels', 'select'), '[4] anon cannot read v_field_evidence_labels');

-- [5-9] the worker stores an escalated answer with a transcript (first answer superseded)
select is(public.record_llm_labels((select v from t_out where k = 'e1'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tr_statement', 'confidence', 0.95),
                                                   jsonb_build_object('code', 'tr_other', 'confidence', 0.2)),
                       'needs_detail', true, 'detail_reason', 'handwritten statement',
                       'description', 'Handwritten statement by the insured about the accident; transcript below.',
                       'transcript', E'  मैं राम कुमार, गाड़ी का मालिक हूँ।\n\nOn 12 Nov the car was hit at [illegible] chowk.  '),
    jsonb_build_object('pipeline_version', 'v1', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tr_statement', 'confidence', 0.9)),
                       'needs_detail', true, 'description', 'A handwritten page', 'transcript', 'rough low-res text')) ->> 'labels',
    '2', '[5] record_llm_labels stores the escalated answer');
select is((select transcript from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and is_active and category_id = '36a00000-0000-4000-8000-000000000001'),
    E'मैं राम कुमार, गाड़ी का मालिक हूँ।\n\nOn 12 Nov the car was hit at [illegible] chowk.',
    '[6] the transcript is stored trimmed, Devanagari and paragraph breaks kept');
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and is_active and transcript is not null), 1, '[7] only the first row of the answer carries it');
select is((select transcript from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and not is_active and pipeline_version = 'v1'), 'rough low-res text', '[8] the superseded answer keeps its own (inactive)');
select is(public.record_llm_labels((select v from t_out where k = 'e2'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tr_statement', 'confidence', 0.9)),
                       'needs_detail', true, 'transcript', repeat('अ', 9000))) ->> 'labels', '1', '[9] an over-long transcript is accepted');
select is((select char_length(transcript) from public.evidence_labels where evidence_id = (select v from t_out where k = 'e2')
            and is_active and source = 'llm'), 8000, '[10] ... and cut to 8000 characters');

-- [11-14] check and guard
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, transcript)
                   values ((select v from t_out where k = 'e1'), '36a00000-0000-4000-8000-000000000002', 0.5, 'llm', repeat('x', 8001))$$,
    '23514', null::text, '[11] a transcript over 8000 characters violates the check');
select lives_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, transcript)
                  values ((select v from t_out where k = 'e2'), '36a00000-0000-4000-8000-000000000002', 0.5, 'llm', 'vx', repeat('x', 8000))$$,
    '[12] 8000 characters are accepted');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, transcript)
                   values ((select v from t_out where k = 'e1'), '36a00000-0000-4000-8000-000000000002', 1, 'human', 'typed by hand')$$,
    '42501', 'Only labeller answers carry a transcript', '[13] a non-LLM label cannot carry a transcript');
select throws_ok($$update public.evidence_labels set transcript = 'changed'
                    where evidence_id = (select v from t_out where k = 'e1') and transcript is not null and is_active$$,
    '42501', 'Labels can only be deactivated', '[14] a stored transcript cannot be changed');

-- [15-17] office owner and orchestrator read it
set local role authenticated;
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select matches((select transcript from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
              and transcript is not null), '^मैं राम कुमार', '[15] the case owner reads the transcript');
select is((select count(*)::int from public.v_field_evidence_labels), 0, '[16] the field view is empty for staff');
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and transcript is not null),
    2, '[17] the orchestrator reads both transcripts (active and superseded)');
-- [18] another office employee sees nothing (D44)
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000b2","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels where evidence_id in (select v from t_out)), 0,
    '[18] an office employee who does not own the case reads no labels');

-- [19-27] the operator
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels), 0, '[19] field users no longer select evidence_labels (rule 4)');
select is((select count(*)::int from public.evidence_labels where transcript is not null), 0, '[20] ... so no transcript through the table');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')), 2,
    '[21] the field view lists the active labels of the operator''s statement photo');
select is((select description from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'tr_statement'),
    'Handwritten statement by the insured about the accident; transcript below.', '[22] ... with the LLM description');
select is((select category_name from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e2')
            and source = 'operator'), 'TR operator tag', '[23] ... and the operator''s own tag');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'tr_statement'), 1, '[24] the superseded (inactive) first answer is not listed');
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'v_field_evidence_labels'
            and column_name in ('confidence', 'model', 'pipeline_version', 'detail_reason')), 0,
    '[25] the view has no confidence, model, version or detail reason column');
select is((select evidence_count::int from public.v_case_checklist where checklist_item_id = '36c00000-0000-4000-8000-000000000001'), 2,
    '[26] the operator''s checklist still counts files matched by an active label');
select ok((select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.v_field_evidence_labels'::regclass),
    '[27] the field view runs with the caller''s rights (RLS on evidence decides the files)');
-- [33-36] D56 amended: the operator reads the transcript of his file, like the description
select is((select transcript from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'tr_statement'),
    E'मैं राम कुमार, गाड़ी का मालिक हूँ।\n\nOn 12 Nov the car was hit at [illegible] chowk.',
    '[33] the operator reads the transcript of his statement photo through the field view');
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and transcript is not null), 1, '[34] ... on one row only (first row of the answer)');
select is((select count(*)::int from public.v_field_evidence_labels where transcript = 'rough low-res text'), 0,
    '[35] the superseded (inactive) answer''s transcript is not shown');
select is((select transcript from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e2')
            and source = 'operator'), null, '[36] an operator tag has no transcript');
-- [28] another operator without a task sees nothing
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id in (select v from t_out)), 0,
    '[28] an operator without a task on the case sees no labels');
select is((select count(*)::int from public.v_field_evidence_labels where transcript is not null), 0,
    '[37] ... and so no transcript');
-- [38-41] an office relabel deactivates the LLM rows: field loses description and transcript together
-- (active labels only, as the office panels show them); staff keep reading the stored rows
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select lives_ok($$select public.set_evidence_labels((select v from t_out where k = 'e1'), array['36a00000-0000-4000-8000-000000000001'::uuid])$$,
    '[38] the case owner relabels the statement photo');
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is((select count(*)::int from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and (transcript is not null or description is not null)), 0,
    '[39] after an office relabel the operator sees neither description nor transcript');
select is((select source::text from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')),
    'human', '[40] ... only the human label');
set local request.jwt.claims to '{"sub":"36500000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and transcript is not null), 2, '[41] the case owner still reads both stored transcripts (staff unchanged)');
reset role; reset request.jwt.claims;

-- [29-32] helpers
select is((select prosecdef from pg_proc where oid = 'private.file_active_labels(uuid)'::regprocedure), true,
    '[29] file_active_labels is security definer');
select ok((select 'search_path=""' = any (proconfig) from pg_proc where oid = 'private.file_active_labels(uuid)'::regprocedure),
    '[30] file_active_labels pins an empty search_path');
select ok(not has_function_privilege('anon', 'private.file_active_labels(uuid)', 'execute'), '[31] anon cannot call file_active_labels');
select ok(not has_function_privilege('anon', 'private.evidence_has_active_label(uuid,uuid)', 'execute'),
    '[32] anon cannot call evidence_has_active_label');

select * from finish();
rollback;
