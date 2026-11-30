-- P2 WP1: cross-verification storage (20261130300000_crosscheck.sql, D63): name_match_verdicts (set-once,
-- written by report_assist_finish from name_verdicts), crosscheck_acknowledgements + acknowledge_crosscheck()
-- (staff in scope, note 1-500, append-only, audit), RLS (D44 scope; field users nothing). Self-contained; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','46000000-0000-4000-8000-0000000000c1','authenticated','authenticated','cc-orch@example.com',null,'{"role":"orchestrator","full_name":"CC Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','46000000-0000-4000-8000-0000000000b1','authenticated','authenticated','cc-off1@example.com',null,'{"role":"office","full_name":"CC Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','46000000-0000-4000-8000-0000000000b2','authenticated','authenticated','cc-off2@example.com',null,'{"role":"office","full_name":"CC Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','46000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919846000001','{"role":"field","full_name":"CC Field"}','{}');
insert into public.insurers (id, name, code) values ('46100000-0000-4000-8000-000000000001', 'Crosscheck Insurer', 'TCC');
select public.load_case_template('{"insurer_code":"TCC","claim_type":"motor","variant":"od","name":"TCC OD","output_formats":["pdf"],
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","check":{"kind":"claim_no","group":"claim_no"}},
     {"key":"insured_name","label":"Insured","check":{"kind":"name","group":"insured_name"}}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '46100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, '46000000-0000-4000-8000-0000000000b1', v.st::public.case_status
  from (values ('46300000-0000-4000-8000-000000000001', 'TCC-1', 'office_review'), ('46300000-0000-4000-8000-000000000002', 'TCC-2', 'submitted')) v(id, no, st)
  join public.case_templates t on t.insurer_id = '46100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('46400000-0000-4000-8000-000000000001', '46300000-0000-4000-8000-000000000001', 'Visit', '46000000-0000-4000-8000-0000000000f1');
delete from public.assist_limits;
delete from public.assist_limit_config;
set local role service_role;
select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "crosscheck":{"per_user_per_day":100,"per_user_per_minute":50},"name_match":{"per_user_per_day":100,"per_user_per_minute":50},
  "format":{"per_user_per_day":100,"per_user_per_minute":50},"draft":{"per_user_per_minute":2,"per_user_per_day":30}}}');
reset role;

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
create function pg_temp.begin_as(p_key text, p_uid text, p_action text) returns uuid language plpgsql as $$
declare v uuid;
begin
    perform pg_temp.as_user(p_uid);
    v := (public.report_assist_begin('46300000-0000-4000-8000-000000000001', p_action,
                                     case when p_action = 'format' then null end) ->> 'assist_id')::uuid;
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key, v);
    return v;
end $$;
create function pg_temp.finish(p_id uuid, p_result jsonb) returns void language plpgsql as $$
begin
    perform set_config('role', 'service_role', true);
    perform public.report_assist_finish(p_id, p_result);
    perform set_config('role', 'postgres', true);
end $$;

select pg_temp.begin_as('nm1', '46000000-0000-4000-8000-0000000000b1', 'name_match');
select pg_temp.begin_as('nm2', '46000000-0000-4000-8000-0000000000b1', 'name_match');
select pg_temp.begin_as('nm3', '46000000-0000-4000-8000-0000000000b1', 'name_match');
select pg_temp.begin_as('cc1', '46000000-0000-4000-8000-0000000000b1', 'crosscheck');
select pg_temp.begin_as('fmt', '46000000-0000-4000-8000-0000000000b1', 'format');

-- =====================================================================
-- [1-8] Schema, grants
-- =====================================================================
select has_table('public', 'name_match_verdicts', '[1] name_match_verdicts exists');
select has_table('public', 'crosscheck_acknowledgements', '[2] crosscheck_acknowledgements exists');
select ok((select relrowsecurity from pg_class where oid = 'public.name_match_verdicts'::regclass)
      and (select relrowsecurity from pg_class where oid = 'public.crosscheck_acknowledgements'::regclass), '[3] RLS on both');
select ok(not has_table_privilege('authenticated', 'public.name_match_verdicts', 'insert')
      and not has_table_privilege('authenticated', 'public.name_match_verdicts', 'update')
      and not has_table_privilege('authenticated', 'public.name_match_verdicts', 'delete'),
    '[4] no direct writes on name_match_verdicts');
select ok(not has_table_privilege('authenticated', 'public.crosscheck_acknowledgements', 'insert')
      and not has_table_privilege('authenticated', 'public.crosscheck_acknowledgements', 'update')
      and not has_table_privilege('authenticated', 'public.crosscheck_acknowledgements', 'delete'),
    '[5] no direct writes on crosscheck_acknowledgements');
select ok(has_function_privilege('authenticated', 'public.acknowledge_crosscheck(uuid, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.acknowledge_crosscheck(uuid, text, text)', 'execute'),
    '[6] acknowledge_crosscheck: authenticated, not anon');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.acknowledge_crosscheck(uuid, text, text)'::regprocedure),
    '[7] acknowledge_crosscheck is security definer with an empty search_path');
select ok(not has_table_privilege('anon', 'public.crosscheck_acknowledgements', 'select')
      and not has_table_privilege('anon', 'public.name_match_verdicts', 'select'), '[8] anon reads neither');

-- =====================================================================
-- [9-17] Name verdicts through report_assist_finish
-- =====================================================================
select lives_ok($$select pg_temp.finish(pg_temp.id('nm1'), jsonb_build_object('ok', true, 'model', 'claude-haiku-5-5',
                   'name_verdicts', jsonb_build_array(
                       jsonb_build_object('pair_hash', repeat('a', 64), 'verdict', 'same', 'reason', 'Transliteration of the same name'),
                       jsonb_build_object('pair_hash', repeat('b', 64), 'verdict', 'unsure'))))$$,
    '[9] verdicts written by the service role through finish');
select is((select count(*)::int from public.name_match_verdicts where case_id = '46300000-0000-4000-8000-000000000001'), 2, '[10] two verdicts cached');
select is((select verdict || ':' || model from public.name_match_verdicts where pair_hash = repeat('a', 64)), 'same:claude-haiku-5-5', '[11] verdict and model stored');
select lives_ok($$select pg_temp.finish(pg_temp.id('nm2'), jsonb_build_object('ok', true, 'model', 'other',
                   'name_verdicts', jsonb_build_array(jsonb_build_object('pair_hash', repeat('a', 64), 'verdict', 'different'))))$$,
    '[12] a pair already cached is not an error');
select is((select verdict from public.name_match_verdicts where pair_hash = repeat('a', 64)), 'same', '[13] ... and the first verdict stays (set-once)');
select throws_ok($$select pg_temp.finish(pg_temp.id('nm3'), jsonb_build_object('ok', true,
                   'name_verdicts', jsonb_build_array(jsonb_build_object('pair_hash', repeat('c', 64), 'verdict', 'maybe'))))$$,
    '22023', null, '[14] verdict must be same / different / unsure');
select throws_ok($$select pg_temp.finish(pg_temp.id('nm3'), jsonb_build_object('ok', true,
                   'name_verdicts', (select jsonb_agg(jsonb_build_object('pair_hash', lpad(i::text, 64, '0'), 'verdict', 'same')) from generate_series(1, 21) i)))$$,
    '22023', null, '[15] at most 20 verdicts per call');
select throws_ok($$select pg_temp.finish(pg_temp.id('fmt'), jsonb_build_object('ok', true,
                   'name_verdicts', jsonb_build_array(jsonb_build_object('pair_hash', repeat('d', 64), 'verdict', 'same'))))$$,
    '22023', null, '[16] verdicts only on crosscheck / name_match calls');
select lives_ok($$select pg_temp.finish(pg_temp.id('cc1'), jsonb_build_object('ok', true,
                   'name_verdicts', jsonb_build_array(jsonb_build_object('pair_hash', repeat('e', 64), 'verdict', 'different', 'reason', 'Other person'))))$$,
    '[17] verdicts accepted on a crosscheck call');
select throws_ok($$update public.name_match_verdicts set verdict = 'different' where pair_hash = repeat('a', 64)$$,
    '42501', null, '[18] verdicts cannot be changed (even as the owner)');
select throws_ok($$delete from public.name_match_verdicts where pair_hash = repeat('a', 64)$$,
    '42501', null, '[19] verdicts cannot be deleted');

-- =====================================================================
-- [20-31] acknowledge_crosscheck
-- =====================================================================
select pg_temp.as_user('46000000-0000-4000-8000-0000000000b1');
select lives_ok($$insert into t_ids select 'ack1', public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), '  Same vehicle, number typed with a space  ')$$,
    '[20] owner acknowledges a finding');
select is((select note from public.crosscheck_acknowledgements where id = pg_temp.id('ack1')), 'Same vehicle, number typed with a space', '[21] note stored trimmed');
select is((select created_by from public.crosscheck_acknowledgements where id = pg_temp.id('ack1')), '46000000-0000-4000-8000-0000000000b1'::uuid,
    '[22] created_by is the caller');
select throws_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), '   ')$$,
    '22023', null, '[23] empty note refused');
select throws_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), repeat('n', 501))$$,
    '22023', null, '[24] note over 500 characters refused');
select throws_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', 'not-a-fingerprint', 'ok')$$,
    '22023', null, '[25] fingerprint must be 64 hex characters');
select lives_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000002', repeat('f', 64), 'Fine')$$,
    '[26] acknowledging works in any status (the report does not change)');
select lives_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), 'Checked again')$$,
    '[27] a second acknowledgement is appended (history)');
select is((select count(*)::int from public.crosscheck_acknowledgements where case_id = '46300000-0000-4000-8000-000000000001'), 2,
    '[28] owner reads the acknowledgements of their case');
select is((select count(*)::int from public.name_match_verdicts where case_id = '46300000-0000-4000-8000-000000000001'), 3,
    '[29] owner reads the verdict cache of their case');
select throws_ok($$insert into public.crosscheck_acknowledgements (case_id, fingerprint, note, created_by)
                   values ('46300000-0000-4000-8000-000000000001', repeat('9', 64), 'x', '46000000-0000-4000-8000-0000000000b1')$$,
    '42501', null, '[30] no direct insert');
select pg_temp.as_user('46000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), 'Not mine')$$,
    'P0002', null, '[31] office outside the case scope refused');
select is((select count(*)::int from public.crosscheck_acknowledgements), 0, '[32] office outside the scope reads no acknowledgements');
select is((select count(*)::int from public.name_match_verdicts), 0, '[33] office outside the scope reads no verdicts');
select pg_temp.as_user('46000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.acknowledge_crosscheck('46300000-0000-4000-8000-000000000001', repeat('f', 64), 'Field')$$,
    '42501', null, '[34] field user refused');
select is((select count(*)::int from public.crosscheck_acknowledgements), 0, '[35] field user reads no acknowledgements (rule 4)');
select is((select count(*)::int from public.name_match_verdicts), 0, '[36] field user reads no verdicts (rule 4)');
select pg_temp.as_user('46000000-0000-4000-8000-0000000000c1');
select ok((select count(*) from public.crosscheck_acknowledgements where case_id in ('46300000-0000-4000-8000-000000000001', '46300000-0000-4000-8000-000000000002')) = 3,
    '[37] orchestrator reads all acknowledgements');
reset role;
select throws_ok($$update public.crosscheck_acknowledgements set note = 'changed' where id = pg_temp.id('ack1')$$,
    '42501', null, '[38] acknowledgements cannot be edited');
select throws_ok($$delete from public.crosscheck_acknowledgements where id = pg_temp.id('ack1')$$,
    '42501', null, '[39] acknowledgements cannot be deleted');
select is((select count(*)::int from public.audit_log where action = 'CROSSCHECK_ACKNOWLEDGED'
             and new_data ->> 'case_id' in ('46300000-0000-4000-8000-000000000001', '46300000-0000-4000-8000-000000000002')), 3,
    '[40] each acknowledgement is audited');

select * from finish();
rollback;
