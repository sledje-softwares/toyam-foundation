-- D75 (20261202000000): evidence_labels.transcript_en, the English translation of a statement transcript.
-- Written by record_llm_labels on the transcript's row (first row of the answer, capped at 12000), only with a
-- transcript, only on llm rows, immutable; staff in scope read it; field operators read it for their files through
-- v_field_evidence_labels (user decision 2026-12-02), active labels only. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','54500000-0000-4000-8000-0000000000b1','authenticated','authenticated','tt-off@example.com',null,'{"role":"office","full_name":"TT Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','54500000-0000-4000-8000-0000000000b2','authenticated','authenticated','tt-off2@example.com',null,'{"role":"office","full_name":"TT Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','54500000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870005401','{"role":"field","full_name":"TT Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','54500000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870005402','{"role":"field","full_name":"TT Field Two"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('54600000-0000-4000-8000-000000000001', 'TT Insurer', 'TTI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('54700000-0000-4000-8000-000000000001', '54600000-0000-4000-8000-000000000001', 'TT-1', 'motor', '54500000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('54800000-0000-4000-8000-000000000001', '54700000-0000-4000-8000-000000000001', 'Statement', '54500000-0000-4000-8000-0000000000f1');
insert into public.evidence_categories (id, code, name)
values ('54a00000-0000-4000-8000-000000000001', 'tt_statement', 'TT statement'),
       ('54a00000-0000-4000-8000-000000000002', 'tt_other', 'TT other');

create temp table t_files (k text primary key, v jsonb) on commit drop;
insert into t_files
select k, jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', sha, 'mime_type', 'image/jpeg',
          'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
          'storage_path', 'cases/54700000-0000-4000-8000-000000000001/tasks/54800000-0000-4000-8000-000000000001/' || sha || '.jpg')
  from (values ('p1', repeat('e1', 32)), ('p2', repeat('e2', 32)), ('p3', repeat('e3', 32))) f (k, sha);
grant select on t_files to authenticated;
create temp table t_out (k text primary key, v uuid) on commit drop;
grant all on t_out to authenticated;

set local role authenticated;
set local request.jwt.claims to '{"sub":"54500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select lives_ok($$select public.post_thread_message('54700000-0000-4000-8000-000000000001', '54900000-0000-4000-8000-000000000001',
       'media', 'Statements', '54800000-0000-4000-8000-000000000001', null, (select jsonb_agg(v order by k) from t_files))$$,
    '[1] the operator posts three statement photos');
reset role; reset request.jwt.claims;
insert into t_out select 'e' || right(e.sha256, 1), e.id from public.evidence e
 where e.sha256 in (repeat('e1', 32), repeat('e2', 32), repeat('e3', 32));

-- [2-3] column
select has_column('public', 'evidence_labels', 'transcript_en', '[2] evidence_labels has a transcript_en column');
select has_column('public', 'v_field_evidence_labels', 'transcript_en', '[3] the field view has a transcript_en column');

-- [4-8] a Hindi statement: transcript kept verbatim, translation on the same row; superseded answer keeps its own
select is(public.record_llm_labels((select v from t_out where k = 'e1'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tt_statement', 'confidence', 0.95),
                                                   jsonb_build_object('code', 'tt_other', 'confidence', 0.2)),
                       'needs_detail', true, 'description', 'Handwritten statement by the insured; transcript below.',
                       'transcript', E'मैं राम कुमार, गाड़ी का मालिक हूँ।',
                       'transcript_en', E'  I, Ram Kumar, am the owner of the vehicle.  '),
    jsonb_build_object('pipeline_version', 'v1', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tt_statement', 'confidence', 0.4)),
                       'needs_detail', true, 'transcript', 'rough text', 'transcript_en', 'rough translation')) ->> 'labels', '2',
    '[4] the worker stores an escalated answer with a transcript and its translation');
select is((select transcript_en from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
            and transcript is not null), 'I, Ram Kumar, am the owner of the vehicle.', '[5] the translation is stored trimmed');
select is((select transcript from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
            and transcript_en is not null), E'मैं राम कुमार, गाड़ी का मालिक हूँ।', '[6] ... beside the untouched Devanagari transcript');
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
            and transcript_en is not null), 1, '[7] only the first row of the answer carries it');
select is((select transcript_en from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and not is_active),
    'rough translation', '[8] the superseded answer keeps its own translation');

-- [9-11] an English transcript has no translation; a translation without a transcript is dropped; over-long is cut
select is(public.record_llm_labels((select v from t_out where k = 'e2'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tt_statement', 'confidence', 0.9)),
                       'needs_detail', true, 'transcript', null, 'transcript_en', 'orphan translation')) ->> 'labels', '1',
    '[9] an answer with a translation but no transcript is accepted');
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e2')
            and transcript_en is not null), 0, '[10] ... and the orphan translation is not stored');
select is(public.record_llm_labels((select v from t_out where k = 'e3'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'tt_statement', 'confidence', 0.9)),
                       'needs_detail', true, 'transcript', 'मैं', 'transcript_en', repeat('a', 13000))) ->> 'labels', '1',
    '[11] an over-long translation is accepted');
select is((select char_length(transcript_en) from public.evidence_labels where evidence_id = (select v from t_out where k = 'e3')
            and transcript_en is not null), 12000, '[12] ... and cut to 12000 characters');

-- [13-16] guard and check
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, transcript, transcript_en)
                   values ((select v from t_out where k = 'e2'), '54a00000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', 't', repeat('a', 12001))$$,
    '23514', null::text, '[13] a translation over 12000 characters violates the check');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, transcript_en)
                   values ((select v from t_out where k = 'e2'), '54a00000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', 'no transcript')$$,
    '42501', 'A translation needs a labeller transcript on the same row', '[14] a translation needs a transcript on its row');
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, transcript_en)
                   values ((select v from t_out where k = 'e2'), '54a00000-0000-4000-8000-000000000002', 1, 'human', 'x')$$,
    '42501', 'A translation needs a labeller transcript on the same row', '[15] a non-LLM label cannot carry a translation');
select throws_ok($$update public.evidence_labels set transcript_en = 'changed'
                    where evidence_id = (select v from t_out where k = 'e1') and transcript_en is not null and is_active$$,
    '42501', 'Labels can only be deactivated', '[16] a stored translation cannot be changed');

-- [17-18] staff: case owner reads it, another office employee does not
set local role authenticated;
set local request.jwt.claims to '{"sub":"54500000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select transcript_en from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
            and transcript_en is not null), 'I, Ram Kumar, am the owner of the vehicle.', '[17] the case owner reads the translation');
set local request.jwt.claims to '{"sub":"54500000-0000-4000-8000-0000000000b2","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels where transcript_en is not null), 0,
    '[18] an office employee who does not own the case reads no translation');

-- [19-22] field: the operator reads it for his file, active answer only; another operator nothing
set local request.jwt.claims to '{"sub":"54500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is((select transcript_en from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'tt_statement'), 'I, Ram Kumar, am the owner of the vehicle.',
    '[19] the operator reads the translation of his statement photo');
select is((select transcript from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'tt_statement'), E'मैं राम कुमार, गाड़ी का मालिक हूँ।', '[20] ... and the original transcript');
select is((select count(*)::int from public.v_field_evidence_labels where transcript_en = 'rough translation'), 0,
    '[21] the superseded answer''s translation is not shown');
set local request.jwt.claims to '{"sub":"54500000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select is((select count(*)::int from public.v_field_evidence_labels where transcript_en is not null), 0,
    '[22] an operator without a task on the case reads no translation');
reset role; reset request.jwt.claims;

-- [23-24] helper and view keep their protections
select ok((select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.v_field_evidence_labels'::regclass),
    '[23] the field view still runs with the caller''s rights');
select ok(not has_table_privilege('anon', 'public.v_field_evidence_labels', 'select')
          and not has_function_privilege('anon', 'private.file_active_labels(uuid)', 'execute'),
    '[24] anon reads neither the view nor the helper');

select * from finish();
rollback;
