-- P2 WP9: D71 draft pre-fill (20261130900000_draft_prefill.sql): a draft recorded `done` writes its values into the
-- EMPTY boxes only (source llm, assist.reviewed false, updated_by = requester, hash-bound values), office values
-- untouched, a save before the finish wins, an office save after the pre-fill wins over an untouched pre-fill,
-- no pre-fill when the judgement changed or the report is locked; audit rows carry counts / keys, never values;
-- mark_fields_reviewed (scope, status, only unedited AI values, keeps updated_at / the values token);
-- case_unreviewed_ai_fields (RLS); no approval / generate guard reads the reviewed flag.
-- Self-contained (limits loaded here); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(51);

-- ---------------------------------------------------------------------
-- Fixture (prefix 51): c1 orchestrator, b1 office (owns P1-P4), b2 office (owns nothing here), f1 field (task on P1).
-- Template TPF od with judgement: recommended {status: Recommended}, repudiate {status: Repudiate};
-- fields insurer_claim_no (draft: false), status (choice), ground (text), story (long_text), flags (multi_choice a, b).
-- E1 photo on P1. P1 has office text in ground.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','51000000-0000-4000-8000-0000000000c1','authenticated','authenticated','pf-orch@example.com',null,'{"role":"orchestrator","full_name":"PF Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','51000000-0000-4000-8000-0000000000b1','authenticated','authenticated','pf-off1@example.com',null,'{"role":"office","full_name":"PF Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','51000000-0000-4000-8000-0000000000b2','authenticated','authenticated','pf-off2@example.com',null,'{"role":"office","full_name":"PF Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','51000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919851000001','{"role":"field","full_name":"PF Field"}','{}');
insert into public.insurers (id, name, code) values ('51100000-0000-4000-8000-000000000001', 'Prefill Insurer', 'TPF');
select public.load_case_template('{"insurer_code":"TPF","claim_type":"motor","variant":"od","name":"TPF OD","output_formats":["pdf"],
  "judgement":{"outcomes":[{"key":"recommended","label":"Recommended","sets":{"status":"Recommended"}},
                           {"key":"repudiate","label":"Repudiation","sets":{"status":"Repudiate"}}]},
  "draft_prompt":"Write the report.",
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false},
     {"key":"status","label":"Status","type":"choice","options":["Recommended","Repudiate"]},
     {"key":"ground","label":"Ground"},{"key":"story","label":"Story","type":"long_text"},
     {"key":"flags","label":"Flags","type":"multi_choice","options":["a","b"]}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '51100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, '51000000-0000-4000-8000-0000000000b1', 'office_review'
  from (values ('51300000-0000-4000-8000-000000000001', 'TPF-1'), ('51300000-0000-4000-8000-000000000002', 'TPF-2'),
               ('51300000-0000-4000-8000-000000000003', 'TPF-3'), ('51300000-0000-4000-8000-000000000004', 'TPF-4')) v(id, no)
  join public.case_templates t on t.insurer_id = '51100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('51400000-0000-4000-8000-000000000001', '51300000-0000-4000-8000-000000000001', 'Visit', '51000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by) values
 ('51800000-0000-4000-8000-000000000001', '51300000-0000-4000-8000-000000000001', 'photo', 'web_upload',
  'cases/51300000-0000-4000-8000-000000000001/files/' || repeat('5', 64) || '.jpg', 'image/jpeg', repeat('5', 64), '51000000-0000-4000-8000-0000000000b1');
insert into public.case_field_values (case_id, field_id, value, source)
select '51300000-0000-4000-8000-000000000001', f.id, 'Office ground', 'office'
  from public.case_templates t join public.case_template_fields f on f.template_id = t.id and f.key = 'ground'
 where t.insurer_id = '51100000-0000-4000-8000-000000000001' and t.is_active;
delete from public.assist_limits;
delete from public.assist_limit_config;
set local role service_role;
select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":50,"per_user_per_day":400},"draft":{"per_user_per_minute":20,"per_user_per_day":30,"per_case_per_day":5},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":10,"per_user_per_day":1000}}}');
reset role;

create temp table t_ids (k text primary key, v uuid) on commit drop;
create temp table t_txt (k text primary key, v text) on commit drop;
grant all on t_ids, t_txt to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.txt(p text) returns text language sql stable as $$ select v from t_txt where k = p $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    return v_state || '|' || v_msg;
end $$;
-- SHA-256 of the value as the RPCs normalise it (CRLF -> LF, trimmed)
create function pg_temp.h(p text) returns text language sql as $$
    select encode(extensions.digest(btrim(replace(coalesce(p, ''), E'\r\n', E'\n'), E' \t\r\n'), 'sha256'), 'hex') $$;
create function pg_temp.judge(p_key text, p_case text, p_outcome text) returns uuid language plpgsql as $$
declare v uuid;
begin
    perform pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
    v := public.record_case_judgement(p_case::uuid, p_outcome, 'Notes for ' || p_outcome);
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key, v);
    return v;
end $$;
create function pg_temp.begin_draft(p_key text, p_case text, p_judgement uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
    perform pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
    v := public.report_assist_begin(p_case::uuid, 'draft', null, p_judgement);
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key || '_a', (v->>'assist_id')::uuid), (p_key, (v->>'draft_id')::uuid);
    return v;
end $$;
-- as the edge function: service role JWT (no sub)
create function pg_temp.svc(p_sql text) returns text language plpgsql as $$
declare v text;
begin
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    perform set_config('role', 'service_role', true);
    v := pg_temp.err(p_sql);
    perform set_config('role', 'postgres', true);
    return v;
end $$;
-- a done draft result from {key: value}; fields get a ref to p_ref when given
create function pg_temp.done(p_fields jsonb, p_ref text default null) returns jsonb language sql as $$
  select jsonb_build_object('ok', true, 'provider', 'stub', 'model', 'claude-haiku-5-5', 'prompt_version', 'd1', 'cost_usd', 0.001,
    'draft', jsonb_build_object('status', 'done',
      'output', jsonb_build_object(
          'fields', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'value', v, 'kind', 'fill', 'supported', true,
                                    'refs', case when p_ref is null then '[]'::jsonb
                                                 else jsonb_build_array(jsonb_build_object('handle', 'E1', 'evidence_id', p_ref, 'label', 'Vehicle')) end)), '[]')
                       from jsonb_each_text(p_fields) x(k, v)),
          'photos', '[]'::jsonb, 'gaps', '[]'::jsonb, 'dropped', '[]'::jsonb),
      'output_hashes', (select coalesce(jsonb_object_agg(k, pg_temp.h(v)), '{}') from jsonb_each_text(p_fields) x(k, v)))) $$;
create function pg_temp.drow(p_id uuid) returns public.report_drafts language sql security definer set search_path = '' as $$
    select * from public.report_drafts where id = p_id $$;
create function pg_temp.val(p_case text, p_key text) returns public.case_field_values language sql security definer set search_path = '' as $$
    select v.* from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
     where v.case_id = p_case::uuid and f.key = p_key $$;
create function pg_temp.tok(p_case text) returns text language sql security definer set search_path = '' as $$
    select private.report_values_token(p_case::uuid) $$;
create function pg_temp.prefill_audit(p_draft uuid) returns jsonb language sql security definer set search_path = '' as $$
    select coalesce(jsonb_agg(a.new_data), '[]') from public.audit_log a
     where a.action = 'REPORT_DRAFT_PREFILLED' and a.record_id = p_draft $$;
create function pg_temp.unreviewed(p_case text) returns text language sql as $$
    select coalesce(string_agg(field_key, ',' order by field_key), '') from public.case_unreviewed_ai_fields(p_case::uuid) $$;

-- =====================================================================
-- [1-5] Catalog, grants
-- =====================================================================
select has_function('public', 'mark_fields_reviewed', array['uuid', 'text[]'], '[1] mark_fields_reviewed(uuid, text[])');
select has_function('public', 'case_unreviewed_ai_fields', array['uuid'], '[2] case_unreviewed_ai_fields(uuid)');
select ok(has_function_privilege('authenticated', 'public.mark_fields_reviewed(uuid, text[])', 'execute')
      and has_function_privilege('authenticated', 'public.case_unreviewed_ai_fields(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.mark_fields_reviewed(uuid, text[])', 'execute')
      and not has_function_privilege('anon', 'public.case_unreviewed_ai_fields(uuid)', 'execute'),
    '[3] the two RPCs: authenticated yes, anon no');
select ok(not has_function_privilege('authenticated', 'private.report_draft_prefill(uuid)', 'execute')
      and not has_function_privilege('anon', 'private.report_draft_prefill(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'private.is_unreviewed_draft_value(public.field_value_source, jsonb)', 'execute'),
    '[4] the pre-fill and its helpers are internal');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.mark_fields_reviewed(uuid, text[])'::regprocedure)
      and (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'private.report_draft_prefill(uuid)'::regprocedure)
      and (select not prosecdef from pg_proc where oid = 'public.case_unreviewed_ai_fields(uuid)'::regprocedure),
    '[5] definer functions pin search_path; case_unreviewed_ai_fields is security invoker (RLS)');

-- =====================================================================
-- [6-20] P1: pre-fill of the empty boxes
-- =====================================================================
select pg_temp.judge('j1', '51300000-0000-4000-8000-000000000001', 'repudiate');
select pg_temp.begin_draft('d1', '51300000-0000-4000-8000-000000000001', pg_temp.id('j1'));
insert into t_txt values ('tok0', pg_temp.tok('51300000-0000-4000-8000-000000000001'));
select pg_temp.svc($$select public.report_draft_mark_running(pg_temp.id('d1'))$$) = 'ok' as running;
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d1_a'), pg_temp.done(
              jsonb_build_object('status', 'Repudiate', 'ground', 'AI ground', 'story', E'AI story.\r\nSecond line.  ', 'flags', '["a"]'),
              '51800000-0000-4000-8000-000000000001'))$$),
    'ok', '[6] the service role finishes the draft');
select is((pg_temp.drow(pg_temp.id('d1'))).status, 'done', '[7] the draft is done');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).value = E'AI story.\nSecond line.'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source::text = 'llm',
    '[8] empty story pre-filled with the normalised draft value, source llm');
select is((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source_ref,
    jsonb_build_object('assist', jsonb_build_object('id', pg_temp.id('d1'), 'action', 'draft', 'model', 'claude-haiku-5-5',
        'refs', '["51800000-0000-4000-8000-000000000001"]'::jsonb, 'edited', false, 'reviewed', false, 'judgement_id', pg_temp.id('j1'))),
    '[9] provenance {assist: {id, action draft, model, refs, edited false, reviewed false, judgement_id}}');
select is((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).updated_by, '51000000-0000-4000-8000-0000000000b1'::uuid,
    '[10] updated_by is the user who requested the draft');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'status')).value = 'Repudiate'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'flags')).value = '["a"]'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'flags')).source::text = 'llm',
    '[11] status and flags pre-filled');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'ground')).value = 'Office ground'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'ground')).source::text = 'office'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'ground')).source_ref is null,
    '[12] the office value is untouched (the AI value stays a suggestion)');
select is((select count(*)::int from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
            where v.case_id = '51300000-0000-4000-8000-000000000001' and v.source = 'llm'
              and private.assist_value_sha256(v.value) is distinct from (pg_temp.drow(pg_temp.id('d1'))).output_hashes ->> f.key), 0,
    '[13] every pre-filled value is the hash-bound draft value (SEC-P2DB-1)');
select is(pg_temp.prefill_audit(pg_temp.id('d1')),
    jsonb_build_array(jsonb_build_object('case_id', '51300000-0000-4000-8000-000000000001', 'draft_id', pg_temp.id('d1'),
                                         'filled', 3, 'kept', 1, 'skipped', 0)),
    '[14] one REPORT_DRAFT_PREFILLED audit row with counts');
select ok(pg_temp.prefill_audit(pg_temp.id('d1'))::text !~ '(AI story|AI ground|Repudiate|story|ground)',
    '[15] the audit row carries no values and no keys');
select isnt(pg_temp.tok('51300000-0000-4000-8000-000000000001'), pg_temp.txt('tok0'), '[16] the values token changed (open workspaces refresh)');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select is(pg_temp.unreviewed('51300000-0000-4000-8000-000000000001'), 'flags,status,story', '[17] owner: three boxes not reviewed');
select is((select draft_id from public.case_unreviewed_ai_fields('51300000-0000-4000-8000-000000000001') limit 1), pg_temp.id('d1'),
    '[18] ... with the draft id');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b2');
select is(pg_temp.unreviewed('51300000-0000-4000-8000-000000000001'), '', '[19] office outside the scope: nothing (RLS)');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000f1');
select is(pg_temp.unreviewed('51300000-0000-4000-8000-000000000001'), '', '[20] field user: nothing (rule 4)');
reset role;

-- =====================================================================
-- [21-27] P2: races with office saves
-- =====================================================================
select pg_temp.judge('j2', '51300000-0000-4000-8000-000000000002', 'recommended');
select pg_temp.begin_draft('d2', '51300000-0000-4000-8000-000000000002', pg_temp.id('j2'));
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select public.save_case_field_values('51300000-0000-4000-8000-000000000002', '{"story":"Typed by office"}', '{"story":null}') -> 'saved' = '["story"]' as saved;
reset role;
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d2_a'), pg_temp.done(
              '{"status":"Recommended","ground":"AI ground 2","story":"AI story 2","flags":"[\"b\"]"}'))$$), 'ok',
    '[21] draft of P2 finished after the office saved story');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000002', 'story')).value = 'Typed by office'
      and (pg_temp.val('51300000-0000-4000-8000-000000000002', 'story')).source::text = 'office'
      and (pg_temp.prefill_audit(pg_temp.id('d2')) -> 0 ->> 'filled') = '3' and (pg_temp.prefill_audit(pg_temp.id('d2')) -> 0 ->> 'kept') = '1',
    '[22] a value saved between begin and finish is not overwritten (3 filled, 1 kept)');
-- the editor loaded ground empty before the pre-fill landed
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select is(public.save_case_field_values('51300000-0000-4000-8000-000000000002', '{"ground":"Office ground typed"}', '{"ground":null}'),
    '{"saved":["ground"],"conflicts":{}}'::jsonb, '[23] an office save over an untouched pre-fill (loaded empty) wins, no conflict');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000002', 'ground')).source::text = 'office'
      and (pg_temp.val('51300000-0000-4000-8000-000000000002', 'ground')).source_ref is null,
    '[24] ... saved as the office''s own text (no assist entry)');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000c1');
select is(public.mark_fields_reviewed('51300000-0000-4000-8000-000000000002', array['status']), 1, '[25] orchestrator marks status reviewed');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select ok(public.save_case_field_values('51300000-0000-4000-8000-000000000002', '{"status":"Repudiate"}', '{"status":null}') -> 'conflicts' ? 'status',
    '[26] a reviewed pre-fill is a normal value: a save from an empty load is a conflict');
select ok(public.save_case_field_values('51300000-0000-4000-8000-000000000002', '{"flags":null}', '{"flags":null}') -> 'conflicts' ? 'flags',
    '[27] a blank save from an empty load never clears an unseen pre-fill (conflict)');
reset role;

-- =====================================================================
-- [28-33] No pre-fill: judgement changed, report locked
-- =====================================================================
select pg_temp.judge('j3', '51300000-0000-4000-8000-000000000003', 'repudiate');
select pg_temp.begin_draft('d3', '51300000-0000-4000-8000-000000000003', pg_temp.id('j3'));
select pg_temp.judge('j3b', '51300000-0000-4000-8000-000000000003', 'recommended');
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d3_a'), pg_temp.done('{"status":"Repudiate","story":"Old story"}'))$$), 'ok',
    '[28] a draft of an older judgement finishes');
select is((select count(*)::int from public.case_field_values where case_id = '51300000-0000-4000-8000-000000000003'), 0,
    '[29] ... and fills nothing');
select is(pg_temp.prefill_audit(pg_temp.id('d3')) -> 0 ->> 'reason', 'judgement_changed', '[30] ... audited with reason judgement_changed');
select pg_temp.judge('j4', '51300000-0000-4000-8000-000000000004', 'repudiate');
select pg_temp.begin_draft('d4', '51300000-0000-4000-8000-000000000004', pg_temp.id('j4'));
set local session_replication_role = replica;
update public.cases set status = 'orchestrator_review' where id = '51300000-0000-4000-8000-000000000004';
set local session_replication_role = origin;
select is(pg_temp.svc($$select public.report_assist_finish(pg_temp.id('d4_a'), pg_temp.done('{"status":"Repudiate","story":"Locked story"}'))$$), 'ok',
    '[31] a draft finishing after the report was locked');
select ok((select count(*) from public.case_field_values where case_id = '51300000-0000-4000-8000-000000000004') = 0
      and pg_temp.prefill_audit(pg_temp.id('d4')) -> 0 ->> 'reason' = 'report_locked',
    '[32] ... fills nothing (reason report_locked)');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.mark_fields_reviewed('51300000-0000-4000-8000-000000000004', array['story'])$$), '^55000\|',
    '[33] mark_fields_reviewed refused in a locked status');

-- =====================================================================
-- [34-37] mark_fields_reviewed: who and what
-- =====================================================================
select pg_temp.as_user('51000000-0000-4000-8000-0000000000f1');
select matches(pg_temp.err($$select public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array['story'])$$), '^42501\|',
    '[34] field user refused (even with a task on the case)');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b2');
select matches(pg_temp.err($$select public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array['story'])$$), '^42501\|',
    '[35] office outside the scope refused');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array['nope'])$$), '^22023\|',
    '[36] unknown field key refused');
select matches(pg_temp.err($$select public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array[]::text[])$$), '^22023\|',
    '[37] empty key list refused');

-- =====================================================================
-- [38-47] Editing counts as reviewed; the reviewed mark
-- =====================================================================
select is(public.save_case_field_values('51300000-0000-4000-8000-000000000001', '{"status":"Recommended"}', '{"status":"Repudiate"}') -> 'saved',
    '["status"]'::jsonb, '[38] office edits the pre-filled status');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'status')).source::text = 'office'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'status')).source_ref -> 'assist' ->> 'edited' = 'true'
      and pg_temp.unreviewed('51300000-0000-4000-8000-000000000001') = 'flags,story',
    '[39] ... office, assist.edited true, no longer unreviewed');
reset role;
insert into t_txt values ('tok1', pg_temp.tok('51300000-0000-4000-8000-000000000001')),
                         ('story_at', (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).updated_at::text);
select pg_temp.as_user('51000000-0000-4000-8000-0000000000c1');
select is(public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array['story', 'status', 'ground', 'story']), 1,
    '[40] only the unedited AI value is marked (edited status and office ground are not)');
reset role;
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' @>
            jsonb_build_object('id', pg_temp.id('d1'), 'reviewed', true, 'reviewed_by', '51000000-0000-4000-8000-0000000000c1', 'edited', false)
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' ? 'reviewed_at',
    '[41] story: reviewed true, reviewed_by, reviewed_at; the rest of the provenance kept');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source::text = 'llm'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).updated_by = '51000000-0000-4000-8000-0000000000b1'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).updated_at::text = pg_temp.txt('story_at'),
    '[42] the value, its source, updated_by and updated_at stay');
select is(pg_temp.tok('51300000-0000-4000-8000-000000000001'), pg_temp.txt('tok1'), '[43] the values token does not change with a review mark');
select is((pg_temp.val('51300000-0000-4000-8000-000000000001', 'status')).source_ref -> 'assist' ->> 'reviewed', 'false',
    '[44] the edited status is not marked');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select is(public.mark_fields_reviewed('51300000-0000-4000-8000-000000000001', array['story']), 0, '[45] marking again changes nothing');
select is(pg_temp.unreviewed('51300000-0000-4000-8000-000000000001'), 'flags', '[46] only flags remains unreviewed');
reset role;
select is((select jsonb_agg(a.new_data) from public.audit_log a
            where a.action = 'REPORT_FIELDS_REVIEWED' and a.record_id = '51300000-0000-4000-8000-000000000001'),
    jsonb_build_array(jsonb_build_object('case_id', '51300000-0000-4000-8000-000000000001', 'field_keys', '["story"]'::jsonb, 'count', 1)),
    '[47] one REPORT_FIELDS_REVIEWED row with keys only (no values)');

-- =====================================================================
-- [48-51] Unreviewed boxes never block (D71: warning only)
-- =====================================================================
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private')
              and (p.prosrc ~ $re$'reviewed'$re$ or p.prosrc ~ 'is_unreviewed_draft_value')
              and p.proname not in ('report_draft_prefill', 'mark_fields_reviewed', 'case_unreviewed_ai_fields',
                                    'is_unreviewed_draft_value', 'save_case_field_values')), 0,
    '[48] no approval / generate guard reads the reviewed flag');
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select lives_ok($$select public.prepare_report_version('51300000-0000-4000-8000-000000000001')$$,
    '[49] Generate (prepare_report_version) works with an unreviewed box');
reset role;
-- a save of the unchanged value keeps it unreviewed (nothing changes); a plain edit after review keeps reviewed
select pg_temp.as_user('51000000-0000-4000-8000-0000000000b1');
select is(public.save_case_field_values('51300000-0000-4000-8000-000000000001', '{"story":"Edited after review"}',
                                        jsonb_build_object('story', E'AI story.\nSecond line.')) -> 'saved', '["story"]'::jsonb,
    '[50] editing a reviewed pre-fill saves');
select ok((pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source::text = 'office'
      and (pg_temp.val('51300000-0000-4000-8000-000000000001', 'story')).source_ref -> 'assist' @> '{"edited": true, "reviewed": true}',
    '[51] ... as office text, assist edited true (provenance kept)');
reset role;

select * from finish();
rollback;
