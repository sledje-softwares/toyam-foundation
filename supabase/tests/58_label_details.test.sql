-- D78 (20261204000000): evidence_labels.details, the important details the labeller read from a file
-- ([{kind, value, label}], 1..20 items, value <= 200 chars or <= 1000 for handwritten_note, label <= 60 and
-- required for `other`, <= 16000 bytes). Shape enforced by a check; only on llm rows (guard); immutable.
-- record_llm_labels stores the cleaned details on the first row of the answer (and of the superseded answer),
-- dropping invalid items instead of failing; nothing valid -> null. Staff in scope read them; field operators
-- read them for their files through v_field_evidence_labels (last column), active labels only.
-- Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','58500000-0000-4000-8000-0000000000b1','authenticated','authenticated','ld-off@example.com',null,'{"role":"office","full_name":"LD Office"}','{}'),
 ('00000000-0000-0000-0000-000000000000','58500000-0000-4000-8000-0000000000b2','authenticated','authenticated','ld-off2@example.com',null,'{"role":"office","full_name":"LD Office Two"}','{}'),
 ('00000000-0000-0000-0000-000000000000','58500000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919870005801','{"role":"field","full_name":"LD Field One"}','{}'),
 ('00000000-0000-0000-0000-000000000000','58500000-0000-4000-8000-0000000000f2','authenticated','authenticated',null,'919870005802','{"role":"field","full_name":"LD Field Two"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('58600000-0000-4000-8000-000000000001', 'LD Insurer', 'LDI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, office_owner_id)
values ('58700000-0000-4000-8000-000000000001', '58600000-0000-4000-8000-000000000001', 'LD-1', 'motor', '58500000-0000-4000-8000-0000000000b1');
insert into public.tasks (id, case_id, title, assignee_id)
values ('58800000-0000-4000-8000-000000000001', '58700000-0000-4000-8000-000000000001', 'Spot visit', '58500000-0000-4000-8000-0000000000f1');
insert into public.evidence_categories (id, code, name)
values ('58a00000-0000-4000-8000-000000000001', 'ld_vehicle', 'LD vehicle'),
       ('58a00000-0000-4000-8000-000000000002', 'ld_other', 'LD other');

create temp table t_files (k text primary key, v jsonb) on commit drop;
insert into t_files
select k, jsonb_build_object('evidence_type', 'photo', 'capture_source', 'camera', 'sha256', sha, 'mime_type', 'image/jpeg',
          'size_bytes', 1000, 'device_captured_at', now() - interval '1 minute',
          'storage_path', 'cases/58700000-0000-4000-8000-000000000001/tasks/58800000-0000-4000-8000-000000000001/' || sha || '.jpg')
  from (values ('p1', repeat('f1', 32)), ('p2', repeat('f2', 32)), ('p3', repeat('f3', 32))) f (k, sha);
grant select on t_files to authenticated;
create temp table t_out (k text primary key, v uuid) on commit drop;
grant all on t_out to authenticated;

set local role authenticated;
set local request.jwt.claims to '{"sub":"58500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select lives_ok($$select public.post_thread_message('58700000-0000-4000-8000-000000000001', '58900000-0000-4000-8000-000000000001',
       'media', 'Spot photos', '58800000-0000-4000-8000-000000000001', null, (select jsonb_agg(v order by k) from t_files))$$,
    '[1] the operator posts three photos');
reset role; reset request.jwt.claims;
insert into t_out select 'e' || right(e.sha256, 1), e.id from public.evidence e
 where e.sha256 in (repeat('f1', 32), repeat('f2', 32), repeat('f3', 32));

-- direct llm row with the given details (as the table owner, like the pipeline's writer)
create function pg_temp.ins(p jsonb) returns void language sql as $$
    insert into public.evidence_labels (evidence_id, category_id, confidence, source, pipeline_version, details)
    values ((select v from t_out where k = 'e3'), '58a00000-0000-4000-8000-000000000002', 0.5, 'llm', 'x', p);
$$;
-- details of the active first-row (details-bearing) label of a file
create function pg_temp.active_details(p_k text) returns jsonb language sql as $$
    select l.details from public.evidence_labels l
     where l.evidence_id = (select v from t_out where k = p_k) and l.is_active and l.details is not null;
$$;
create function pg_temp.answer(p_details jsonb) returns jsonb language sql as $$
    select jsonb_build_object('pipeline_version', 'v1', 'model', 'anthropic/claude-haiku-5-5',
                              'labels', jsonb_build_array(jsonb_build_object('code', 'ld_vehicle', 'confidence', 0.9)),
                              'needs_detail', false, 'description', 'A car', 'details', p_details);
$$;

-- [2-5] columns
select has_column('public', 'evidence_labels', 'details', '[2] evidence_labels has a details column');
select col_type_is('public', 'evidence_labels', 'details', 'jsonb', '[3] ... of type jsonb');
select has_column('public', 'v_field_evidence_labels', 'details', '[4] the field view has a details column');
select is((select column_name::text from information_schema.columns
            where table_schema = 'public' and table_name = 'v_field_evidence_labels'
              and ordinal_position = (select ordinal_position + 1 from information_schema.columns
                                       where table_schema = 'public' and table_name = 'v_field_evidence_labels' and column_name = 'transcript_en')),
    'details', '[5] ... appended after transcript_en (old clients keep working; D84 appends its columns after it)');

-- [6-18] shape check
select lives_ok($$select pg_temp.ins(jsonb_build_array(
        jsonb_build_object('kind', 'registration_no', 'value', 'MH12AB1234', 'label', null),
        jsonb_build_object('kind', 'aadhaar_no', 'value', '1234 5678 9012'),
        jsonb_build_object('kind', 'handwritten_note', 'value', repeat('अ', 1000), 'label', 'Note on the bill'),
        jsonb_build_object('kind', 'other', 'value', 'Blue', 'label', 'Paint colour')))$$,
    '[6] valid details (null / absent label, a 1000-character handwritten note, other with a label) are accepted');
select throws_ok($$select pg_temp.ins((select jsonb_agg(jsonb_build_object('kind', 'amount', 'value', g::text)) from generate_series(1, 21) g))$$,
    '23514', null::text, '[7] more than 20 items violate the check');
select throws_ok($$select pg_temp.ins('[{"kind":"colour","value":"blue"}]')$$, '23514', null::text, '[8] an unknown kind violates the check');
select throws_ok($$select pg_temp.ins(jsonb_build_array(jsonb_build_object('kind', 'chassis_no', 'value', repeat('A', 201))))$$,
    '23514', null::text, '[9] a value over 200 characters violates the check');
select throws_ok($$select pg_temp.ins(jsonb_build_array(jsonb_build_object('kind', 'handwritten_note', 'value', repeat('a', 1001))))$$,
    '23514', null::text, '[10] a handwritten note over 1000 characters violates the check');
select throws_ok($$select pg_temp.ins('[{"kind":"other","value":"Blue"}]')$$, '23514', null::text, '[11] other without a label violates the check');
select throws_ok($$select pg_temp.ins('[{"kind":"other","value":"Blue","label":"  "}]')$$, '23514', null::text, '[12] other with a blank label violates the check');
select throws_ok($$select pg_temp.ins('[{"kind":"amount","value":"100","note":"x"}]')$$, '23514', null::text, '[13] an extra key violates the check');
select throws_ok($$select pg_temp.ins('[]')$$, '23514', null::text, '[14] an empty array violates the check (null instead)');
select throws_ok($$select pg_temp.ins('{"kind":"amount","value":"100"}')$$, '23514', null::text, '[15] an object instead of an array violates the check');
select throws_ok($$select pg_temp.ins('[{"kind":"amount","value":"  "}]')$$, '23514', null::text, '[16] a blank value violates the check');
select throws_ok($$select pg_temp.ins('[{"kind":"amount","value":100}]')$$, '23514', null::text, '[17] a non-string value violates the check');
select throws_ok($$select pg_temp.ins((select jsonb_agg(jsonb_build_object('kind', 'handwritten_note', 'value', repeat('अ', 1000))) from generate_series(1, 6) g))$$,
    '23514', null::text, '[18] details over 16000 bytes violate the check');
select throws_ok($$select pg_temp.ins(jsonb_build_array(jsonb_build_object('kind', 'pan_no', 'value', 'ABCDE1234F', 'label', repeat('l', 61))))$$,
    '23514', null::text, '[19] a label over 60 characters violates the check');

-- [20] guard: only llm rows carry details
select throws_ok($$insert into public.evidence_labels (evidence_id, category_id, confidence, source, details)
                   values ((select v from t_out where k = 'e3'), '58a00000-0000-4000-8000-000000000002', 1, 'human',
                           '[{"kind":"amount","value":"100"}]')$$,
    '42501', 'Only labeller answers carry details', '[20] a non-LLM label cannot carry details');

-- [21-25] writer: details on the first row of the answer; the superseded answer keeps its own
select is(public.record_llm_labels((select v from t_out where k = 'e1'),
    jsonb_build_object('pipeline_version', 'v1+esc', 'model', 'anthropic/claude-sonnet-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ld_vehicle', 'confidence', 0.95),
                                                   jsonb_build_object('code', 'ld_other', 'confidence', 0.2)),
                       'needs_detail', false, 'description', 'Front of a car at the spot.',
                       'details', jsonb_build_array(
                           jsonb_build_object('kind', 'registration_no', 'value', 'MH12AB1234'),
                           jsonb_build_object('kind', 'stamp_datetime', 'value', '12/11/2026 10:42', 'label', 'Camera stamp'),
                           jsonb_build_object('kind', 'handwritten_note', 'value', E'गाड़ी यहीं खड़ी थी'))),
    jsonb_build_object('pipeline_version', 'v1', 'model', 'anthropic/claude-haiku-5-5',
                       'labels', jsonb_build_array(jsonb_build_object('code', 'ld_vehicle', 'confidence', 0.4)),
                       'needs_detail', true, 'details', '[{"kind":"registration_no","value":"MH12AB1284"}]'::jsonb)) ->> 'labels', '2',
    '[21] the worker stores an answer with details and a superseded answer with its own');
select is(pg_temp.active_details('e1'),
    jsonb_build_array(jsonb_build_object('kind', 'registration_no', 'value', 'MH12AB1234', 'label', null),
                      jsonb_build_object('kind', 'stamp_datetime', 'value', '12/11/2026 10:42', 'label', 'Camera stamp'),
                      jsonb_build_object('kind', 'handwritten_note', 'value', E'गाड़ी यहीं खड़ी थी', 'label', null)),
    '[22] the details are stored in order, each with a label key, the note verbatim');
select is((select count(*)::int from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and is_active
            and details is not null), 1, '[23] only the first row of the answer carries them');
select is((select c.code from public.evidence_labels l join public.evidence_categories c on c.id = l.category_id
            where l.evidence_id = (select v from t_out where k = 'e1') and l.is_active and l.details is not null),
    'ld_vehicle', '[24] ... the row of the first label');
select is((select details from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1') and not is_active),
    '[{"kind":"registration_no","value":"MH12AB1284","label":null}]'::jsonb, '[25] the superseded answer keeps its own details');

-- [26-32] bad details never fail the label write: invalid items dropped, nothing valid -> null
select is(public.record_llm_labels((select v from t_out where k = 'e2'), pg_temp.answer(jsonb_build_array(
        jsonb_build_object('kind', ' Chassis_No ', 'value', '  MA3EWDE1S00123456  '),
        jsonb_build_object('kind', 'colour', 'value', 'blue'),
        jsonb_build_object('kind', 'engine_no', 'value', repeat('9', 201)),
        jsonb_build_object('kind', 'other', 'value', 'Blue'),
        jsonb_build_object('kind', 'odometer_km', 'value', 45231, 'label', repeat('o', 70), 'extra', true),
        jsonb_build_object('kind', 'amount', 'value', null),
        'a string item'::text,
        jsonb_build_object('kind', 'phone_no', 'value', '98765 43210', 'label', '  ')))) ->> 'labels', '1',
    '[26] an answer with partly invalid details is stored');
select is(pg_temp.active_details('e2'),
    jsonb_build_array(jsonb_build_object('kind', 'chassis_no', 'value', 'MA3EWDE1S00123456', 'label', null),
                      jsonb_build_object('kind', 'odometer_km', 'value', '45231', 'label', repeat('o', 60)),
                      jsonb_build_object('kind', 'phone_no', 'value', '98765 43210', 'label', null)),
    '[27] ... keeping only the valid items (kind normalised, value trimmed, number as text, label cut to 60, extra keys gone)');
select is(public.record_llm_labels((select v from t_out where k = 'e2'),
        pg_temp.answer((select jsonb_agg(jsonb_build_object('kind', 'document_no', 'value', 'D' || g)) from generate_series(1, 25) g))) ->> 'labels', '1',
    '[28] an answer with 25 details is stored');
select is(jsonb_array_length(pg_temp.active_details('e2')) || '|' || (pg_temp.active_details('e2') -> 19 ->> 'value'), '20|D20',
    '[29] ... keeping the first 20');
select is(public.record_llm_labels((select v from t_out where k = 'e2'),
        pg_temp.answer((select jsonb_agg(jsonb_build_object('kind', 'handwritten_note', 'value', repeat('अ', 1000))) from generate_series(1, 7) g))) ->> 'labels', '1',
    '[30] an answer whose details exceed 16000 bytes is stored');
select is(jsonb_array_length(pg_temp.active_details('e2')), 5, '[31] ... keeping the items that fit (5 notes of 3000 bytes)');
select is((select count(*)::int from public.evidence_labels l
            where l.evidence_id = (select v from t_out where k = 'e2') and l.is_active
              and l.details is null and l.description = 'A car'), 0,
    '[32] the active answer still carries its details on the described row');

-- [33] absent / null / [] / not an array / all invalid -> null, labels still written
create function pg_temp.try(p_answer jsonb) returns text language plpgsql as $$
declare v_labels text;
begin
    v_labels := public.record_llm_labels((select v from t_out where k = 'e3'), p_answer) ->> 'labels';
    return v_labels || ':' || coalesce((select string_agg(coalesce(l.details::text, 'null'), '/')
                                          from public.evidence_labels l
                                         where l.evidence_id = (select v from t_out where k = 'e3') and l.is_active), '-');
end $$;
select is((select string_agg(pg_temp.try(a), ',' order by o)
             from (values (1, pg_temp.answer(null) - 'details'), (2, pg_temp.answer(null)), (3, pg_temp.answer('[]')),
                          (4, pg_temp.answer('"MH12AB1234"')), (5, pg_temp.answer('{"kind":"amount","value":"1"}')),
                          (6, pg_temp.answer('[{"kind":"x","value":"1"},{"kind":"other","value":"y"}]'))) v (o, a)),
    '1:null,1:null,1:null,1:null,1:null,1:null',
    '[33] absent, null, empty, non-array or all-invalid details store the labels with null details');

-- [34] immutable
select throws_ok($$update public.evidence_labels set details = '[{"kind":"amount","value":"1"}]'
                    where evidence_id = (select v from t_out where k = 'e1') and details is not null and is_active$$,
    '42501', 'Labels can only be deactivated', '[34] stored details cannot be changed');

-- [35-36] staff: case owner reads them, another office employee does not
set local role authenticated;
set local request.jwt.claims to '{"sub":"58500000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select details -> 0 ->> 'value' from public.evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and is_active and details is not null), 'MH12AB1234', '[35] the case owner reads the details');
set local request.jwt.claims to '{"sub":"58500000-0000-4000-8000-0000000000b2","role":"authenticated"}';
select is((select count(*)::int from public.evidence_labels where details is not null), 0,
    '[36] an office employee who does not own the case reads no details');

-- [37-39] field: the operator reads them for his file, active answer only; another operator nothing
set local request.jwt.claims to '{"sub":"58500000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is((select details -> 2 ->> 'value' from public.v_field_evidence_labels where evidence_id = (select v from t_out where k = 'e1')
            and category_code = 'ld_vehicle'), E'गाड़ी यहीं खड़ी थी', '[37] the operator reads the details of his photo');
select is((select count(*)::int from public.v_field_evidence_labels where details::text like '%MH12AB1284%'), 0,
    '[38] the superseded answer''s details are not shown');
set local request.jwt.claims to '{"sub":"58500000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select is((select count(*)::int from public.v_field_evidence_labels where details is not null), 0,
    '[39] an operator without a task on the case reads no details');
reset role; reset request.jwt.claims;

-- [40] protections
select ok((select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.v_field_evidence_labels'::regclass)
          and not has_table_privilege('anon', 'public.v_field_evidence_labels', 'select')
          and not has_function_privilege('anon', 'private.file_active_labels(uuid)', 'execute')
          and not has_function_privilege('authenticated', 'private.clean_label_details(jsonb)', 'execute')
          and not has_function_privilege('authenticated', 'public.record_llm_labels(uuid, jsonb, jsonb)', 'execute'),
    '[40] the view runs with the caller''s rights; anon reads neither view nor helper; only the service role writes');

select * from finish();
rollback;
