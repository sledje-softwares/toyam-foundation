-- P2 WP1: judgement-driven drafts (20261130500000_report_drafts.sql, D68): report_assist_begin('draft') needs a
-- template with judgement, an editable status and the latest judgement id; one queued / running per case, stale
-- rows released, per-case daily limit; report_draft_mark_running / report_assist_finish service role only; finish
-- validates hashes, refs and the judgement (contradiction -> failed); RLS (in-scope staff read, other office / field
-- nothing; no direct writes); save_case_field_values with a draft id; output purge after 14 days keeps hashes.
-- Self-contained (limits loaded here); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(64);

-- ---------------------------------------------------------------------
-- Fixture (prefix 48): c1 orchestrator, b1 office (owns D1, D2, D4, D5, D6), b2 office (owns D3), f1 field (task on D1).
-- Template TRD od with judgement: recommended {status: Recommended, ground: null}, repudiate {status: Repudiate};
-- fields insurer_claim_no (draft: false), status (choice), ground (text), story (long_text). Template TRD plain: none.
-- D1 office_review, D2 submitted, D3 office_review (b2), D4 plain template, D5 / D6 office_review.
-- E1 photo on D1, E3 photo on D3.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','48000000-0000-4000-8000-0000000000c1','authenticated','authenticated','rd-orch@example.com',null,'{"role":"orchestrator","full_name":"RD Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','48000000-0000-4000-8000-0000000000b1','authenticated','authenticated','rd-off1@example.com',null,'{"role":"office","full_name":"RD Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','48000000-0000-4000-8000-0000000000b2','authenticated','authenticated','rd-off2@example.com',null,'{"role":"office","full_name":"RD Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','48000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919848000001','{"role":"field","full_name":"RD Field"}','{}');
insert into public.insurers (id, name, code) values ('48100000-0000-4000-8000-000000000001', 'Draft Insurer', 'TRD');
select public.load_case_template('{"insurer_code":"TRD","claim_type":"motor","variant":"od","name":"TRD OD","output_formats":["pdf"],
  "judgement":{"outcomes":[{"key":"recommended","label":"Recommended","sets":{"status":"Recommended","ground":null}},
                           {"key":"repudiate","label":"Repudiation","sets":{"status":"Repudiate"}}]},
  "draft_prompt":"Write the report.",
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false},
     {"key":"status","label":"Status","type":"choice","options":["Recommended","Repudiate"]},
     {"key":"ground","label":"Ground"},{"key":"story","label":"Story","type":"long_text"}]}]}');
select public.load_case_template('{"insurer_code":"TRD","claim_type":"motor","variant":"plain","name":"TRD plain","output_formats":["pdf"],
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '48100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, v.owner::uuid, v.st::public.case_status
  from (values ('48300000-0000-4000-8000-000000000001', 'TRD-1', 'od',    'office_review', '48000000-0000-4000-8000-0000000000b1'),
               ('48300000-0000-4000-8000-000000000002', 'TRD-2', 'od',    'submitted',     '48000000-0000-4000-8000-0000000000b1'),
               ('48300000-0000-4000-8000-000000000003', 'TRD-3', 'od',    'office_review', '48000000-0000-4000-8000-0000000000b2'),
               ('48300000-0000-4000-8000-000000000004', 'TRD-4', 'plain', 'office_review', '48000000-0000-4000-8000-0000000000b1'),
               ('48300000-0000-4000-8000-000000000005', 'TRD-5', 'od',    'office_review', '48000000-0000-4000-8000-0000000000b1'),
               ('48300000-0000-4000-8000-000000000006', 'TRD-6', 'od',    'office_review', '48000000-0000-4000-8000-0000000000b1')) v(id, no, variant, st, owner)
  join public.case_templates t on t.insurer_id = '48100000-0000-4000-8000-000000000001' and t.variant = v.variant and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('48400000-0000-4000-8000-000000000001', '48300000-0000-4000-8000-000000000001', 'Visit', '48000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by) values
 ('48800000-0000-4000-8000-000000000001', '48300000-0000-4000-8000-000000000001', 'photo', 'web_upload',
  'cases/48300000-0000-4000-8000-000000000001/files/' || repeat('1', 64) || '.jpg', 'image/jpeg', repeat('1', 64), '48000000-0000-4000-8000-0000000000b1'),
 ('48800000-0000-4000-8000-000000000003', '48300000-0000-4000-8000-000000000003', 'photo', 'web_upload',
  'cases/48300000-0000-4000-8000-000000000003/files/' || repeat('3', 64) || '.jpg', 'image/jpeg', repeat('3', 64), '48000000-0000-4000-8000-0000000000b2');
delete from public.assist_limits;
delete from public.assist_limit_config;
set local role service_role;
select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":50,"per_user_per_day":400},"draft":{"per_user_per_minute":20,"per_user_per_day":30,"per_case_per_day":3},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":10,"per_user_per_day":1000}}}');
reset role;

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    return v_state || '|' || v_msg || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(extensions.digest(coalesce(p, ''), 'sha256'), 'hex') $$;
-- judgement as p_uid; stores the id under p_key
create function pg_temp.judge(p_key text, p_uid text, p_case text, p_outcome text) returns uuid language plpgsql as $$
declare v uuid;
begin
    perform pg_temp.as_user(p_uid);
    v := public.record_case_judgement(p_case::uuid, p_outcome, 'Notes for ' || p_outcome);
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key, v);
    return v;
end $$;
-- draft begin as p_uid; stores assist id (p_key || '_a') and draft id (p_key)
create function pg_temp.begin_draft(p_key text, p_uid text, p_case text, p_judgement uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
    perform pg_temp.as_user(p_uid);
    v := public.report_assist_begin(p_case::uuid, 'draft', null, p_judgement);
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key || '_a', (v->>'assist_id')::uuid), (p_key, (v->>'draft_id')::uuid);
    return v;
end $$;
create function pg_temp.svc(p_sql text) returns text language plpgsql as $$
declare v text;
begin
    perform set_config('role', 'service_role', true);
    v := pg_temp.err(p_sql);
    perform set_config('role', 'postgres', true);
    return v;
end $$;
-- a done draft result: story text (with a ref to p_ref when given), status value p_status
create function pg_temp.done(p_story text, p_status text, p_ref text default null) returns jsonb language sql as $$
  select jsonb_build_object('ok', true, 'provider', 'stub', 'model', 'claude-haiku-5-5', 'prompt_version', 'd1', 'cost_usd', 0.007,
    'draft', jsonb_build_object('status', 'done', 'bundle_sha256', repeat('b', 64), 'context', '{"files":1,"truncated":false,"redactions":0}'::jsonb,
      'output', jsonb_build_object(
          'fields', jsonb_build_array(
              jsonb_build_object('key', 'story', 'value', p_story, 'kind', 'fill', 'supported', true,
                                 'refs', case when p_ref is null then '[]'::jsonb
                                              else jsonb_build_array(jsonb_build_object('handle', 'E1', 'evidence_id', p_ref, 'label', 'Vehicle')) end),
              jsonb_build_object('key', 'status', 'value', p_status, 'kind', 'fill', 'supported', true, 'refs', '[]'::jsonb)),
          'photos', '[]'::jsonb, 'gaps', '[]'::jsonb, 'dropped', '[]'::jsonb),
      'output_hashes', jsonb_build_object('story', pg_temp.h(p_story), 'status', pg_temp.h(p_status)))) $$;
create function pg_temp.drow(p_id uuid) returns public.report_drafts language sql security definer set search_path = '' as $$
    select * from public.report_drafts where id = p_id $$;
create function pg_temp.val(p_case text, p_key text) returns public.case_field_values language sql security definer set search_path = '' as $$
    select v.* from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
     where v.case_id = p_case::uuid and f.key = p_key $$;

-- =====================================================================
-- [1-7] Schema, grants
-- =====================================================================
select has_table('public', 'report_drafts', '[1] report_drafts exists');
select ok((select relrowsecurity from pg_class where oid = 'public.report_drafts'::regclass), '[2] RLS on report_drafts');
select ok(not has_table_privilege('authenticated', 'public.report_drafts', 'insert')
      and not has_table_privilege('authenticated', 'public.report_drafts', 'update')
      and not has_table_privilege('authenticated', 'public.report_drafts', 'delete'), '[3] no direct writes for authenticated');
select ok(not has_function_privilege('authenticated', 'public.report_draft_mark_running(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.report_draft_mark_running(uuid)', 'execute')
      and has_function_privilege('service_role', 'public.report_draft_mark_running(uuid)', 'execute'),
    '[4] report_draft_mark_running: service role only');
select ok(not has_function_privilege('authenticated', 'public.report_assist_finish(uuid, jsonb)', 'execute'),
    '[5] report_assist_finish: not authenticated');
select has_index('public', 'report_drafts', 'uq_report_drafts_active', '[6] one queued / running draft per case (partial unique index)');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.report_draft_mark_running(uuid)'::regprocedure),
    '[7] mark_running is security definer with an empty search_path');

-- =====================================================================
-- [8-20] Begin
-- =====================================================================
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000004', 'draft')$$),
    '^RA409\|draft_unavailable\|', '[8] template without judgement: draft_unavailable');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft')$$),
    '^RA409\|judgement_required\|', '[9] no judgement recorded: judgement_required');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000002', 'draft')$$),
    '^55000\|report_locked\|', '[10] submitted case: report_locked');
reset role;
select pg_temp.judge('j1', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000001', 'repudiate');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft')$$),
    '^RA409\|judgement_changed\|', '[11] no judgement id: judgement_changed');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft', null, '48399999-0000-4000-8000-000000000009')$$),
    '^RA409\|judgement_changed\|', '[12] a judgement id that is not the latest: judgement_changed');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000f1');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft', null, pg_temp.id('j1'))$$),
    '^42501\|forbidden\|', '[13] field user refused');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b2');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft', null, pg_temp.id('j1'))$$),
    '^P0002\|not_found\|', '[14] office outside the scope refused');
reset role;
select ok(pg_temp.begin_draft('d1', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000001', pg_temp.id('j1')) ? 'limits',
    '[15] begin returns assist id, draft id and limits');
select is((pg_temp.drow(pg_temp.id('d1'))).status, 'queued', '[16] the draft starts queued');
select ok((pg_temp.drow(pg_temp.id('d1'))).judgement_id = pg_temp.id('j1')
      and (pg_temp.drow(pg_temp.id('d1'))).model_call_id = pg_temp.id('d1_a')
      and (pg_temp.drow(pg_temp.id('d1'))).base_values_token like 'v1:%',
    '[17] draft row: judgement, usage row, base values token');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000c1');
select is(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft', null, pg_temp.id('j1'))$$),
    'RA409|draft_running|{"draft_id": "' || pg_temp.id('d1') || '"}', '[18] a second draft while one runs: draft_running with its id');
select is((select count(*)::int from public.report_drafts where case_id = '48300000-0000-4000-8000-000000000001'), 1,
    '[19] orchestrator reads the draft (in scope)');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.report_drafts), 0, '[20] other office reads no drafts');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.report_drafts), 0, '[21] field user reads no drafts (rule 4)');
reset role;

-- =====================================================================
-- [22-33] Mark running, finish
-- =====================================================================
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.report_draft_mark_running(pg_temp.id('d1'))$$, '42501', null, '[22] authenticated cannot mark running');
select throws_ok($$select public.report_assist_finish(pg_temp.id('d1_a'), pg_temp.done('x', 'Repudiate'))$$, '42501', null, '[23] authenticated cannot finish');
reset role;
select is(pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d1'))$$), 'ok', '[24] service role marks the draft running');
select matches(pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d1'))$$), '^55000', '[25] ... only once');
select matches(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'), pg_temp.done('Story', 'Repudiate', '48800000-0000-4000-8000-000000000003'))$$),
    '^22023', '[26] a ref to another case''s file refused');
select matches(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'),
                   jsonb_set(pg_temp.done('Story', 'Repudiate'), '{draft,output_hashes,insurer_claim_no}', to_jsonb(repeat('c', 64))))$$),
    '^22023', '[27] a hash for a draft: false field refused');
select matches(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'),
                   jsonb_set(pg_temp.done('Story', 'Repudiate'), '{draft,output_hashes,story}', '"nothex"'))$$),
    '^22023', '[28] hashes must be SHA-256 hex');
select matches(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'), pg_temp.done('Story', 'Repudiate') #- '{draft,output}')$$),
    '^22023', '[29] a done draft needs output');
-- D71 (20261130900000): a finished draft pre-fills the EMPTY boxes. D1's story holds office text so [35]-[37] still
-- test accepting a draft value over an existing value; status stays empty and is pre-filled (pre-fill: 51_draft_prefill)
insert into public.case_field_values (case_id, field_id, value, source)
select c.id, f.id, 'Office story', 'office'
  from public.cases c join public.case_template_fields f on f.template_id = c.template_id and f.key = 'story'
 where c.id = '48300000-0000-4000-8000-000000000001';
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'), pg_temp.done(E'The vehicle was not at the spot.', 'Repudiate', '48800000-0000-4000-8000-000000000001'))$$),
    'ok', '[30] service role finishes the draft');
select ok((pg_temp.drow(pg_temp.id('d1'))).status = 'done' and (pg_temp.drow(pg_temp.id('d1'))).output is not null
      and (pg_temp.drow(pg_temp.id('d1'))).output_hashes ->> 'story' = pg_temp.h('The vehicle was not at the spot.')
      and (pg_temp.drow(pg_temp.id('d1'))).finished_at is not null and (pg_temp.drow(pg_temp.id('d1'))).model = 'claude-haiku-5-5'
      and (pg_temp.drow(pg_temp.id('d1'))).bundle_sha256 = repeat('b', 64),
    '[31] done: output, hashes, model, bundle hash, finished');
select is((select cost_usd::text from public.model_calls where id = pg_temp.id('d1_a')), '0.007000', '[32] usage recorded on the model_calls row');
select throws_ok($$update public.report_drafts set status = 'queued' where id = pg_temp.id('d1')$$, '55000', null, '[33] a finished draft cannot change');
select throws_ok($$delete from public.report_drafts where id = pg_temp.id('d1')$$, '42501', null, '[34] drafts cannot be deleted');

-- =====================================================================
-- [35-44] save_case_field_values with a draft id
-- =====================================================================
select pg_temp.as_user('48000000-0000-4000-8000-0000000000c1');
select is(public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"story":"The vehicle was not at the spot."}', '{"story":"Office story"}',
                                        jsonb_build_object('story', pg_temp.id('d1'))) -> 'saved', '["story"]'::jsonb,
    '[35] any staff in scope accepts a draft value (not only the requester)');
select is((pg_temp.val('48300000-0000-4000-8000-000000000001', 'story')).source::text, 'llm', '[36] equal to the draft -> llm');
select is((pg_temp.val('48300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist',
    jsonb_build_object('id', pg_temp.id('d1'), 'action', 'draft', 'model', 'claude-haiku-5-5',
                       'refs', '["48800000-0000-4000-8000-000000000001"]'::jsonb, 'edited', false, 'judgement_id', pg_temp.id('j1')),
    '[37] source_ref.assist: draft, judgement id, refs of that field from the stored output');
select lives_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"status":"Recommended"}', '{"status":"Repudiate"}',
                   jsonb_build_object('status', pg_temp.id('d1')))$$, '[38] a different value with the draft id');
select ok((pg_temp.val('48300000-0000-4000-8000-000000000001', 'status')).source::text = 'office'
      and (pg_temp.val('48300000-0000-4000-8000-000000000001', 'status')).source_ref -> 'assist' ->> 'edited' = 'true',
    '[39] ... office, edited');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"ground":"x"}', '{"ground":null}',
                   jsonb_build_object('ground', pg_temp.id('d1')))$$,
    '22023', 'Unknown assist reference', '[40] a field the draft has no hash for refused');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000003', '{"story":"The vehicle was not at the spot."}', '{"story":null}',
                   jsonb_build_object('story', pg_temp.id('d1')))$$,
    '22023', 'Unknown assist reference', '[41] another case''s draft refused');
reset role;

-- contradiction: D5 recommended, the draft says Repudiate
select pg_temp.judge('j5', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000005', 'recommended');
select pg_temp.begin_draft('d5', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000005', pg_temp.id('j5'));
select pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d5'))$$) = 'ok' as done;
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d5_a'), pg_temp.done('Story', 'Repudiate'))$$), 'ok',
    '[42] a draft contradicting the judgement is recorded ...');
select ok((pg_temp.drow(pg_temp.id('d5'))).status = 'failed' and (pg_temp.drow(pg_temp.id('d5'))).error_code = 'contradicts_judgement'
      and (pg_temp.drow(pg_temp.id('d5'))).output is null,
    '[43] ... as failed contradicts_judgement, without output (rule 5)');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000005', '{"story":"Story"}', '{"story":null}',
                   jsonb_build_object('story', pg_temp.id('d5')))$$,
    '22023', 'Unknown assist reference', '[44] a failed draft cannot be accepted');
reset role;

-- failed by the function (too_large)
select pg_temp.begin_draft('d5b', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000005', pg_temp.id('j5'));
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d5b_a'), '{"ok":false,"error_code":"too_large","draft":{"status":"failed","error_code":"too_large"}}')$$),
    'ok', '[45] a failed run (queued, never started) is recorded');
select is((pg_temp.drow(pg_temp.id('d5b'))).status || ':' || (pg_temp.drow(pg_temp.id('d5b'))).error_code, 'failed:too_large', '[46] failed too_large');

-- a fixed value that matches (recommended: status Recommended, ground empty)
select pg_temp.begin_draft('d5c', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000005', pg_temp.id('j5'));
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d5c_a'),
                   jsonb_set(pg_temp.done('Story', 'Recommended'), '{draft,output_hashes,ground}', to_jsonb(pg_temp.h(''))))$$), 'ok',
    '[47] a draft keeping the fixed values');
select is((pg_temp.drow(pg_temp.id('d5c'))).status, 'done', '[48] ... is done');

-- per-case daily limit (3): D5 has had three drafts today
select pg_temp.as_user('48000000-0000-4000-8000-0000000000c1');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000005', 'draft', null, pg_temp.id('j5'))$$),
    '^RA429\|rate_limited\|.*"limit": "per_case_per_day"', '[49] per_case_per_day counts every user''s drafts of the case');
reset role;

-- =====================================================================
-- [50-55] New judgement: the earlier draft is out of date
-- =====================================================================
select pg_temp.judge('j1b', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000001', 'recommended');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"story":"The vehicle was not at the spot."}',
                   '{"story":"The vehicle was not at the spot."}', jsonb_build_object('story', pg_temp.id('d1')))$$,
    '22023', null, '[50] an out-of-date draft id refuses the save, even for an unchanged value');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"ground":"The vehicle was not at the spot."}',
                   '{"ground":null}', jsonb_build_object('ground', pg_temp.id('d1')))$$,
    '22023', null, '[51] (no hash) still refused');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000001', '{"story":"Again"}',
                   '{"story":"The vehicle was not at the spot."}', jsonb_build_object('story', pg_temp.id('d1')))$$,
    '22023', 'Draft is out of date', '[52] a draft of an older judgement cannot be accepted');
select matches(pg_temp.err($$select public.report_assist_begin('48300000-0000-4000-8000-000000000001', 'draft', null, pg_temp.id('j1'))$$),
    '^RA409\|judgement_changed\|', '[53] begin with the old judgement id: judgement_changed');
reset role;

-- =====================================================================
-- [54-58] Stale rows released; finish after release
-- =====================================================================
select pg_temp.judge('j6', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000006', 'recommended');
select pg_temp.begin_draft('d6', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000006', pg_temp.id('j6'));
set local session_replication_role = replica;
update public.report_drafts set created_at = now() - interval '3 minutes' where id = pg_temp.id('d6');
set local session_replication_role = origin;
select pg_temp.begin_draft('d7', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000006', pg_temp.id('j6'));
select is((pg_temp.drow(pg_temp.id('d6'))).status || ':' || (pg_temp.drow(pg_temp.id('d6'))).error_code, 'failed:timeout',
    '[54] a draft queued > 2 minutes is released as failed timeout');
select is((pg_temp.drow(pg_temp.id('d7'))).status, 'queued', '[55] ... and a new draft starts');
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d6_a'), pg_temp.done('Late', 'Recommended'))$$), 'ok',
    '[56] the late finish of a released draft still records usage');
select ok((pg_temp.drow(pg_temp.id('d6'))).status = 'failed' and (pg_temp.drow(pg_temp.id('d6'))).output is null
      and (select finished_at is not null from public.model_calls where id = pg_temp.id('d6_a')),
    '[57] ... and the draft stays failed');
select pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d7'))$$) = 'ok' as done;
set local session_replication_role = replica;
update public.report_drafts set started_at = now() - interval '11 minutes' where id = pg_temp.id('d7');
set local session_replication_role = origin;
select pg_temp.begin_draft('d8', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000006', pg_temp.id('j6'));
select is((pg_temp.drow(pg_temp.id('d7'))).status || ':' || (pg_temp.drow(pg_temp.id('d7'))).error_code, 'failed:timeout',
    '[58] a draft running > 10 minutes is released');

-- =====================================================================
-- [59-64] Output purge after 14 days
-- =====================================================================
select pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d8'))$$) = 'ok' as done;
select pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d8_a'),
                   jsonb_set(pg_temp.done('Old story', 'Recommended'), '{draft,output_hashes,ground}', to_jsonb(pg_temp.h(''))))$$) = 'ok' as done;
set local session_replication_role = replica;
update public.report_drafts set finished_at = now() - interval '15 days' where id = pg_temp.id('d8');
set local session_replication_role = origin;
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.save_case_field_values('48300000-0000-4000-8000-000000000006', '{"story":"Old story"}',
                   '{"story":null}', jsonb_build_object('story', pg_temp.id('d8')))$$,
    '22023', 'Unknown assist reference', '[59] a draft finished more than 14 days ago cannot be accepted');
reset role;
select pg_temp.begin_draft('d9', '48000000-0000-4000-8000-0000000000b1', '48300000-0000-4000-8000-000000000001', pg_temp.id('j1b'));
select ok((pg_temp.drow(pg_temp.id('d8'))).output is null and (pg_temp.drow(pg_temp.id('d8'))).output_purged_at is not null,
    '[60] the next draft begin purges outputs older than 14 days');
select ok((pg_temp.drow(pg_temp.id('d8'))).output_hashes ->> 'story' = pg_temp.h('Old story'), '[61] ... the hashes stay');
select throws_ok($$update public.report_drafts set output = '{"fields":[]}' where id = pg_temp.id('d8')$$, '55000', null,
    '[62] a purged output cannot be put back');
select pg_temp.as_user('48000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.report_drafts (case_id, judgement_id, template_id, model_call_id, requested_by)
                   values ('48300000-0000-4000-8000-000000000001', pg_temp.id('j1b'), (select template_id from public.cases where id = '48300000-0000-4000-8000-000000000001'),
                           pg_temp.id('d9_a'), '48000000-0000-4000-8000-0000000000b1')$$,
    '42501', null, '[63] no direct insert');
select is((select count(*)::int from public.report_drafts where case_id in ('48300000-0000-4000-8000-000000000001', '48300000-0000-4000-8000-000000000005',
                                                                             '48300000-0000-4000-8000-000000000006')), 8,
    '[64] the owner reads every draft of their cases');
reset role;

select * from finish();
rollback;
