-- P2 WP1: provenance of accepted AI text (20261130200000_assist_value_source.sql, D62): save_case_field_values
-- with p_assist (format ids): llm on an exact match, office + edited on a different value, a later plain save
-- keeps the assist entry, refused ids (foreign, other field / user / case, expired, running, failed), refs copied
-- from the usage row, 3-argument callers unchanged. Draft ids: 48_report_drafts. Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(36);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','45000000-0000-4000-8000-0000000000c1','authenticated','authenticated','av-orch@example.com',null,'{"role":"orchestrator","full_name":"AV Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','45000000-0000-4000-8000-0000000000b1','authenticated','authenticated','av-off1@example.com',null,'{"role":"office","full_name":"AV Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','45000000-0000-4000-8000-0000000000b2','authenticated','authenticated','av-off2@example.com',null,'{"role":"office","full_name":"AV Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','45000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919845000001','{"role":"field","full_name":"AV Field"}','{}');
insert into public.insurers (id, name, code) values ('45100000-0000-4000-8000-000000000001', 'Assist Value Insurer', 'TAV');
select public.load_case_template('{"insurer_code":"TAV","claim_type":"motor","variant":"od","name":"TAV OD","output_formats":["pdf"],
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"},
     {"key":"story","label":"Story","type":"long_text"},{"key":"other","label":"Other","type":"long_text"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '45100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, '45000000-0000-4000-8000-0000000000b1', 'office_review'
  from (values ('45300000-0000-4000-8000-000000000001', 'TAV-1'), ('45300000-0000-4000-8000-000000000002', 'TAV-2')) v(id, no)
  join public.case_templates t on t.insurer_id = '45100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('45400000-0000-4000-8000-000000000001', '45300000-0000-4000-8000-000000000001', 'Visit', '45000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by) values
 ('45800000-0000-4000-8000-000000000001', '45300000-0000-4000-8000-000000000001', 'photo', 'web_upload',
  'cases/45300000-0000-4000-8000-000000000001/files/' || repeat('1', 64) || '.jpg', 'image/jpeg', repeat('1', 64), '45000000-0000-4000-8000-0000000000b1');

-- limits loaded here (not from the seed)
delete from public.assist_limits;
delete from public.assist_limit_config;
set local role service_role;
select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":50,"per_user_per_day":400},"draft":{"per_user_per_minute":2,"per_user_per_day":30},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":10,"per_user_per_day":1000}}}');
reset role;

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
-- begin as p_uid, finish as the service role with the hash of p_output; returns the assist id
create function pg_temp.fmt(p_key text, p_uid text, p_case text, p_field text, p_output text, p_ok boolean default true) returns uuid
language plpgsql as $$
declare v uuid;
begin
    perform pg_temp.as_user(p_uid);
    v := (public.report_assist_begin(p_case::uuid, 'format', p_field) ->> 'assist_id')::uuid;
    perform set_config('role', 'service_role', true);
    if p_output is not null then
        perform public.report_assist_finish(v, jsonb_build_object('ok', p_ok, 'model', 'claude-haiku-5-5',
            'output_sha256', encode(extensions.digest(p_output, 'sha256'), 'hex'),
            'evidence_refs', case when p_case = '45300000-0000-4000-8000-000000000001'
                                  then '["45800000-0000-4000-8000-000000000001"]'::jsonb else '[]'::jsonb end));
    end if;
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key, v);
    return v;
end $$;
create function pg_temp.val(p_case text, p_key text) returns public.case_field_values language sql security definer set search_path = '' as $$
    select v.* from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
     where v.case_id = p_case::uuid and f.key = p_key $$;

select pg_temp.fmt('f_story', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'story', 'Formatted text.');
select pg_temp.fmt('f_story2', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'story', 'Second text.');
select pg_temp.fmt('f_other', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'other', 'Other text.');
select pg_temp.fmt('f_orch', '45000000-0000-4000-8000-0000000000c1', '45300000-0000-4000-8000-000000000001', 'story', 'Orch text.');
select pg_temp.fmt('f_case2', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000002', 'story', 'Case two.');
select pg_temp.fmt('f_running', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'story', null);
select pg_temp.fmt('f_failed', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'story', 'Failed.', false);
select pg_temp.fmt('f_old', '45000000-0000-4000-8000-0000000000b1', '45300000-0000-4000-8000-000000000001', 'story', 'Old text.');
set local session_replication_role = replica;
update public.model_calls set created_at = now() - interval '25 hours' where id = pg_temp.id('f_old');
set local session_replication_role = origin;

-- =====================================================================
-- [1-6] Signatures
-- =====================================================================
select has_function('public', 'save_case_field_values', array['uuid', 'jsonb', 'jsonb', 'jsonb'], '[1] 4-argument save_case_field_values');
select has_function('public', 'save_case_field_values', array['uuid', 'jsonb', 'jsonb'], '[2] 3-argument wrapper for existing callers');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'save_case_field_values'), 2, '[3] exactly two overloads');
select is((select pronargdefaults::int from pg_proc where oid = 'public.save_case_field_values(uuid, jsonb, jsonb, jsonb)'::regprocedure), 0,
    '[4] p_assist has no default (a 3-argument call is never ambiguous)');
select ok((select prosecdef from pg_proc where oid = 'public.save_case_field_values(uuid, jsonb, jsonb, jsonb)'::regprocedure)
      and (select proconfig @> array['search_path=""'] from pg_proc where oid = 'public.save_case_field_values(uuid, jsonb, jsonb, jsonb)'::regprocedure),
    '[5] security definer, empty search_path');
select ok(not has_function_privilege('anon', 'public.save_case_field_values(uuid, jsonb, jsonb, jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.save_case_field_values(uuid, jsonb, jsonb)', 'execute'),
    '[6] anon cannot save');

-- =====================================================================
-- [7-10] 3-argument callers unchanged
-- =====================================================================
select pg_temp.as_user('45000000-0000-4000-8000-0000000000b1');
select is(public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"other":"Typed by hand"}', '{"other":null}') -> 'saved',
    '["other"]'::jsonb, '[7] 3-argument positional call saves');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'other')).source::text, 'office', '[8] ... as office');
select is(public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"other":"Changed"}', '{"other":"Stale"}') -> 'conflicts' -> 'other' ->> 'value',
    'Typed by hand', '[9] 3-argument call keeps the conflict check');
select is(public.save_case_field_values(p_case_id => '45300000-0000-4000-8000-000000000001', p_values => '{"other":"Named"}',
                                        p_expected => '{"other":"Typed by hand"}') -> 'saved',
    '["other"]'::jsonb, '[10] named 3-argument call (as PostgREST sends it) saves');

-- =====================================================================
-- [11-19] Format id: llm on exact match, edited otherwise, kept on a plain save
-- =====================================================================
select is(public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"  Formatted text.\r\n"}', '{"story":null}',
                                        jsonb_build_object('story', pg_temp.id('f_story'))) -> 'saved',
    '["story"]'::jsonb, '[11] saved with an assist id');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source::text, 'llm', '[12] equal to the model output -> llm');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist',
    jsonb_build_object('id', pg_temp.id('f_story'), 'action', 'format', 'model', 'claude-haiku-5-5',
                       'refs', '["45800000-0000-4000-8000-000000000001"]'::jsonb, 'edited', false),
    '[13] source_ref.assist: id, action, model, refs from the usage row, edited false');
select lives_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Second text, edited."}',
                   '{"story":"Formatted text."}', jsonb_build_object('story', pg_temp.id('f_story2')))$$,
    '[14] saved a different value with an assist id');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source::text, 'office', '[15] different value -> office');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' ->> 'edited', 'true', '[16] ... edited true');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' ->> 'id', pg_temp.id('f_story2')::text,
    '[17] ... with the id of the call used');
select lives_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Plain edit later"}',
                   '{"story":"Second text, edited."}')$$, '[18] a later plain save');
select ok((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' ->> 'edited' = 'true'
      and (pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' ->> 'id' = pg_temp.id('f_story2')::text
      and (pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source::text = 'office',
    '[19] the plain save keeps the assist entry, edited');

-- =====================================================================
-- [20-30] Refused ids
-- =====================================================================
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"x"}', '{"story":"Plain edit later"}',
                   '{"story":"45999999-0000-4000-8000-000000000001"}')$$,
    '22023', 'Unknown assist reference', '[20] unknown id refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Other text."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_other')))$$,
    '22023', 'Unknown assist reference', '[21] id of another field refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Orch text."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_orch')))$$,
    '22023', 'Unknown assist reference', '[22] id of another user refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Case two."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_case2')))$$,
    '22023', 'Unknown assist reference', '[23] id of another case refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Old text."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_old')))$$,
    '22023', 'Unknown assist reference', '[24] id older than 24 h refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"x"}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_running')))$$,
    '22023', 'Unknown assist reference', '[25] id of an unfinished call refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Failed."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_failed')))$$,
    '22023', 'Unknown assist reference', '[26] id of a failed call refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"x"}', '{"story":"Plain edit later"}',
                   '{"story":"not-a-uuid"}')$$,
    '22023', 'Unknown assist reference', '[27] a malformed id refused');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"x"}', '{"story":"Plain edit later"}',
                   '["45999999-0000-4000-8000-000000000001"]')$$,
    '22023', null, '[28] p_assist must be an object');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).value, 'Plain edit later', '[29] refused saves wrote nothing');
select lives_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"other":"Unrelated"}', '{"other":"Named"}',
                   jsonb_build_object('story', pg_temp.id('f_story')))$$,
    '[30] assist entries for keys not saved are ignored');

-- =====================================================================
-- [31-36] Scope and the field user
-- =====================================================================
select pg_temp.as_user('45000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Formatted text."}', '{"story":"Plain edit later"}',
                   jsonb_build_object('story', pg_temp.id('f_story')))$$,
    '42501', null, '[31] office outside the case scope refused');
select pg_temp.as_user('45000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"x"}', '{"story":"Plain edit later"}', null)$$,
    '42501', null, '[32] field user refused');
select is((select count(*)::int from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
            where v.case_id = '45300000-0000-4000-8000-000000000001' and f.key = 'story'), 0,
    '[33] field user does not read office report values');
select pg_temp.as_user('45000000-0000-4000-8000-0000000000c1');
select is(public.save_case_field_values('45300000-0000-4000-8000-000000000001', '{"story":"Orch text."}', '{"story":"Plain edit later"}',
                                        jsonb_build_object('story', pg_temp.id('f_orch'))) -> 'saved',
    '["story"]'::jsonb, '[34] orchestrator saves with their own format id');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source::text, 'llm', '[35] ... as llm');
select is((pg_temp.val('45300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' -> 'refs',
    '["45800000-0000-4000-8000-000000000001"]'::jsonb, '[36] refs are the usage row''s, never the browser''s');
reset role;

select * from finish();
rollback;
