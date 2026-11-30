-- P2 WP1: model usage log and assist limits (20261130100000_model_calls.sql, D65): report_assist_begin()
-- refusals (anon, field, out-of-scope office, locked status, field without Format), limits from assist_limits
-- (load_assist_limits: service role only, validation; per user per IST day with role overrides, per minute; an
-- action without limits is switched off), monthly budget and its alert, report_assist_finish() (service role only,
-- once, refs of the case), RLS (admin reads; office / orchestrator / field read nothing; no direct writes), guard.
-- Self-contained (limits loaded here, not from the seed); rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(90);

-- ---------------------------------------------------------------------
-- Fixture (prefix 44): a1 admin, c1 orchestrator, b1 office (owns C1, C2), b2 office (owns C3), f1 field (task on C1).
-- Template TMC: claim_no (text), story (long_text, format), plain (long_text, assist none).
-- C1 office_review, C2 submitted, C3 office_review (b2). E1 photo on C1, E3 photo on C3.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','44000000-0000-4000-8000-0000000000a1','authenticated','authenticated','mc-admin@example.com',null,'{"role":"admin","full_name":"MC Admin"}','{}'),
 ('00000000-0000-0000-0000-000000000000','44000000-0000-4000-8000-0000000000c1','authenticated','authenticated','mc-orch@example.com',null,'{"role":"orchestrator","full_name":"MC Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','44000000-0000-4000-8000-0000000000b1','authenticated','authenticated','mc-off1@example.com',null,'{"role":"office","full_name":"MC Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','44000000-0000-4000-8000-0000000000b2','authenticated','authenticated','mc-off2@example.com',null,'{"role":"office","full_name":"MC Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','44000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919844000001','{"role":"field","full_name":"MC Field"}','{}');
insert into public.insurers (id, name, code) values ('44100000-0000-4000-8000-000000000001', 'Model Calls Insurer', 'TMC');
select public.load_case_template('{"insurer_code":"TMC","claim_type":"motor","variant":"od","name":"TMC OD","output_formats":["pdf"],
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"},
     {"key":"story","label":"Story","type":"long_text"},{"key":"plain","label":"Plain","type":"long_text","assist":"none"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '44100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, v.owner::uuid, v.st::public.case_status
  from (values ('44300000-0000-4000-8000-000000000001', 'TMC-1', 'office_review', '44000000-0000-4000-8000-0000000000b1'),
               ('44300000-0000-4000-8000-000000000002', 'TMC-2', 'submitted',     '44000000-0000-4000-8000-0000000000b1'),
               ('44300000-0000-4000-8000-000000000003', 'TMC-3', 'office_review', '44000000-0000-4000-8000-0000000000b2')) v(id, no, st, owner)
  join public.case_templates t on t.insurer_id = '44100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('44400000-0000-4000-8000-000000000001', '44300000-0000-4000-8000-000000000001', 'Visit', '44000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
values
 ('44800000-0000-4000-8000-000000000001', '44300000-0000-4000-8000-000000000001', 'photo', 'web_upload',
  'cases/44300000-0000-4000-8000-000000000001/files/' || repeat('1', 64) || '.jpg', 'image/jpeg', repeat('1', 64), '44000000-0000-4000-8000-0000000000b1'),
 ('44800000-0000-4000-8000-000000000003', '44300000-0000-4000-8000-000000000003', 'photo', 'web_upload',
  'cases/44300000-0000-4000-8000-000000000003/files/' || repeat('3', 64) || '.jpg', 'image/jpeg', repeat('3', 64), '44000000-0000-4000-8000-0000000000b2');

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
-- runs a statement and returns 'sqlstate|message|detail' (or 'ok')
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    return v_state || '|' || v_msg || '|' || coalesce(v_detail, '');
end $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
-- old usage rows (triggers off so created_at can be in the past)
create function pg_temp.old_rows(p_user uuid, p_feature text, p_n int, p_age interval, p_cost numeric default 0) returns void
language plpgsql as $$
begin
    set local session_replication_role = replica;
    insert into public.model_calls (feature, case_id, user_id, ok, cost_usd, created_at, finished_at)
    select p_feature, '44300000-0000-4000-8000-000000000001', p_user, true, p_cost, now() - p_age, now() - p_age
      from generate_series(1, p_n);
    set local session_replication_role = origin;
end $$;
create function pg_temp.notes80() returns int language sql security definer set search_path = '' as $$
    select count(*)::int from public.notifications where dedupe_key like 'text_budget_alert:%' $$;

-- limits config used by this file (role override: orchestrators get 800 Format calls a day)
create function pg_temp.limits(p_budget numeric default 20, p_extra jsonb default '{}', p_hard boolean default true) returns jsonb language sql as $$
  select jsonb_build_object('version', 1, 'monthly_budget_usd', p_budget, 'alert_at_percent', 80, 'hard_stop', p_hard,
           'actions', jsonb_build_object(
               'format',     jsonb_build_object('per_user_per_minute', 20, 'per_user_per_day', 400, 'max_input_chars', 8000,
                                                'role_overrides', jsonb_build_object('orchestrator', jsonb_build_object('per_user_per_day', 800))),
               'crosscheck', jsonb_build_object('per_user_per_minute', 50, 'per_user_per_day', 1000),
               'name_match', jsonb_build_object('per_user_per_minute', 10, 'per_user_per_day', 200, 'max_input_chars', 8000),
               'draft',      jsonb_build_object('per_user_per_minute', 2, 'per_user_per_day', 30, 'per_case_per_day', 10, 'max_input_chars', 360000)))
         || p_extra $$;
-- the limits config with one action's object replaced
create function pg_temp.with_action(p_action text, p_val jsonb) returns jsonb language sql as $$
  select jsonb_set(pg_temp.limits(), array['actions', p_action], p_val) $$;
create function pg_temp.load(p_cfg jsonb) returns jsonb language plpgsql as $$
declare v jsonb;
begin
    perform set_config('role', 'service_role', true);
    v := public.load_assist_limits(p_cfg);
    perform set_config('role', 'postgres', true);
    return v;
end $$;
-- the middle of today in India (today's rows, but older than a minute unless it is just after midnight)
create function pg_temp.today_mid() returns interval language sql as $$
  select (now() - (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')) / 2 $$;
-- no limits from the seed: this file loads its own
delete from public.assist_limits;
delete from public.assist_limit_config;

-- =====================================================================
-- [1-9] Schema, grants

-- =====================================================================
select has_table('public', 'model_calls', '[1] model_calls exists');
select ok((select relrowsecurity from pg_class where oid = 'public.model_calls'::regclass), '[2] RLS on model_calls');
select ok(not has_table_privilege('authenticated', 'public.model_calls', 'insert')
      and not has_table_privilege('authenticated', 'public.model_calls', 'update')
      and not has_table_privilege('authenticated', 'public.model_calls', 'delete'),
    '[3] no direct writes for authenticated');
select ok(not has_table_privilege('anon', 'public.model_calls', 'select'), '[4] anon cannot read model_calls');
select ok(not has_function_privilege('authenticated', 'public.report_assist_finish(uuid, jsonb)', 'execute'),
    '[5] report_assist_finish is not executable by authenticated');
select ok(not has_function_privilege('anon', 'public.report_assist_finish(uuid, jsonb)', 'execute')
      and has_function_privilege('service_role', 'public.report_assist_finish(uuid, jsonb)', 'execute'),
    '[6] report_assist_finish: service role only');
select ok(not has_function_privilege('anon', 'public.report_assist_begin(uuid, text, text, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.report_assist_begin(uuid, text, text, uuid)', 'execute'),
    '[7] report_assist_begin: authenticated, not anon');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosecdef and p.proconfig @> array['search_path=""']
              and p.proname in ('report_assist_begin', 'report_assist_finish')), 2,
    '[8] begin / finish are security definer with an empty search_path');
select ok(not exists (select 1 from public.app_settings where key in ('text_assist_budget_hard_stop', 'text_assist_monthly_budget_usd')),
    '[9] the budget and hard stop live in assist_limit_config, not app_settings');

-- =====================================================================
-- [L1-L16] load_assist_limits
-- =====================================================================
select ok(not has_function_privilege('authenticated', 'public.load_assist_limits(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.load_assist_limits(jsonb)', 'execute')
      and has_function_privilege('service_role', 'public.load_assist_limits(jsonb)', 'execute'),
    '[L1] load_assist_limits: service role only');
select ok(not has_table_privilege('authenticated', 'public.assist_limits', 'insert')
      and not has_table_privilege('authenticated', 'public.assist_limits', 'update')
      and not has_table_privilege('service_role', 'public.assist_limits', 'insert')
      and not has_table_privilege('authenticated', 'public.assist_limit_config', 'update'),
    '[L2] nobody writes the limit tables directly');
select is((select count(*)::int from public.app_settings where key like 'text_assist%'), 0, '[L2b] no text-assist app settings');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$),
    '^RA503\|assist_disabled\|', '[L3] no limits loaded: assist is switched off, not unlimited');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000a1');
select throws_ok($$select public.load_assist_limits(pg_temp.limits())$$, '42501', null, '[L4] an admin (authenticated) cannot load limits');
reset role;
select is(pg_temp.load(pg_temp.limits()) ->> 'changed', 'true', '[L5] service role loads the limits');
select is((select count(*)::int from public.assist_limits where role is null) || '/' || (select count(*)::int from public.assist_limits where role is not null),
    '4/1', '[L6] four actions and one role override stored');
select is(pg_temp.load(pg_temp.limits()) ->> 'changed', 'false', '[L7] identical config is a no-op');
select is((select count(*)::int from public.audit_log where action = 'ASSIST_LIMITS_LOADED' and at = now()), 1, '[L8] the load is audited once');
select throws_ok($$select pg_temp.load(pg_temp.limits() || '{"version":2}')$$, '22023', null, '[L9] version must be 1');
select throws_ok($$select pg_temp.load(pg_temp.limits() || '{"monthly_budget":5}')$$, '22023', null, '[L10] unknown top-level key refused');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":10}'))$$,
    '22023', null, '[L11] per_user_per_minute is required');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":0,"per_user_per_minute":1}'))$$,
    '22023', null, '[L12] limits below 1 refused');
select throws_ok($$select pg_temp.load(jsonb_set(pg_temp.limits(), '{actions,summarise}', '{"per_user_per_day":1,"per_user_per_minute":1}'))$$,
    '22023', null, '[L13] unknown action refused');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":10,"per_user_per_minute":5,"role_overrides":{"field":{"per_user_per_day":5}}}'))$$,
    '22023', null, '[L14] override for the field role refused');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":10,"per_user_per_minute":5,"role_overrides":{"office":{"per_user_per_minute":5}}}'))$$,
    '22023', null, '[L15] overrides carry only per_user_per_day');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":10,"per_user_per_minute":11}'))$$,
    '22023', null, '[L16] per_user_per_minute above per_user_per_day refused');
select throws_ok($$select pg_temp.load(pg_temp.limits() #- '{actions,name_match}')$$,
    '22023', null, '[L16b] all four actions are required');
select throws_ok($$select pg_temp.load(pg_temp.with_action('crosscheck', '{"per_user_per_day":10,"per_user_per_minute":5,"max_input_chars":500}'))$$,
    '22023', null, '[L16c] max_input_chars is not used for crosscheck');
select throws_ok($$select pg_temp.load(pg_temp.with_action('format', '{"per_user_per_day":10,"per_user_per_minute":5,"max_input_chars":9000}'))$$,
    '22023', null, '[L16d] max_input_chars above the contract ceiling refused');
select throws_ok($$select pg_temp.load(pg_temp.limits() || '{"hard_stop":"yes"}')$$, '22023', null, '[L16e] hard_stop must be a boolean');
select throws_ok($$select pg_temp.load(pg_temp.limits(0))$$, '22023', null, '[L16f] monthly budget must be above 0');
select is((select per_user_per_day from public.assist_limits where action = 'format' and role is null), 400,
    '[L17] refused loads changed nothing');


-- =====================================================================
-- [10-22] report_assist_begin refusals and happy paths
-- =====================================================================
set local role anon;
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$,
    '42501', null, '[10] anon refused');
reset role;
select pg_temp.as_user('44000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$,
    '42501', 'forbidden', '[11] field user refused (forbidden)');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$,
    '42501', 'forbidden', '[12] field user refused for crosscheck');
select is((select count(*)::int from public.model_calls), 0, '[13] field user reads no usage rows');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b2');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$,
    'P0002', 'not_found', '[14] office outside the case scope refused (not_found)');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select lives_ok($$insert into t_ids select 'fmt1', (public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')->>'assist_id')::uuid$$,
    '[15] owner begins Format on a format field');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'plain')$$,
    '42501', 'not_formattable', '[16] Format refused on an assist: none field');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'insurer_claim_no')$$,
    '42501', 'not_formattable', '[17] Format refused on a text field');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'nope')$$,
    'P0002', 'not_found', '[18] unknown field: not_found');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000002', 'format', 'story')$$,
    '55000', 'report_locked', '[19] Format on a field outside the editable statuses refused');
select lives_ok($$insert into t_ids select 'box', (public.report_assist_begin('44300000-0000-4000-8000-000000000002', 'format', null)->>'assist_id')::uuid$$,
    '[20] the sticky box (no field) works in a locked status');
select throws_ok($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'summarise')$$,
    '22023', 'bad_request', '[21] unknown action refused');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'name_match') -> 'limits' ->> 'per_user_per_day', '200',
    '[21b] name_match (the internal name check) begins with its own limits');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story') -> 'limits' ->> 'max_input_chars', '8000',
    '[21c] begin returns the limits (max_input_chars for the function)');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000002', 'crosscheck') ->> 'names_allowed', 'true',
    '[22] crosscheck begins (any status), names allowed');
select is((select count(*)::int from public.model_calls), 0, '[23] office reads no usage rows (Q23: admin only)');
reset role;
select is((select feature || ':' || field_key || ':' || coalesce(ok::text, 'running') from public.model_calls where id = pg_temp.id('fmt1')),
    'format:story:running', '[24] the begun row records feature, field, running');

-- =====================================================================
-- [25-33] report_assist_finish
-- =====================================================================
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), '{"ok":true}')$$,
    '42501', null, '[25] authenticated cannot finish');
reset role;
set local role service_role;
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'),
                   '{"ok":true,"evidence_refs":["44800000-0000-4000-8000-000000000003"]}')$$,
    '22023', null, '[26] refs of another case refused');
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), '{"ok":true,"input_tokens":-1}')$$,
    '22023', null, '[27] negative token counts refused');
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), '{"ok":true,"draft":{"status":"done"}}')$$,
    '22023', null, '[28] a draft result on a format call refused');
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), '{"input_tokens":5}')$$,
    '22023', null, '[29] ok is required');
select lives_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), jsonb_build_object(
                   'ok', true, 'provider', 'stub', 'model', 'claude-haiku-5-5', 'prompt_version', 'p1',
                   'input_tokens', 1200, 'cached_tokens', 800, 'cache_write_tokens', 0, 'output_tokens', 300,
                   'cost_usd', 0.0004, 'latency_ms', 900, 'redactions', 1, 'output_sha256', repeat('a', 64),
                   'evidence_refs', jsonb_build_array('44800000-0000-4000-8000-000000000001', '44800000-0000-4000-8000-000000000001')))$$,
    '[30] service role finishes a call');
select throws_ok($$select public.report_assist_finish(pg_temp.id('fmt1'), '{"ok":false}')$$,
    '55000', null, '[31] a call is finished once');
reset role;
select is((select ok::text || ':' || model || ':' || input_tokens || ':' || cost_usd::text || ':' || jsonb_array_length(evidence_refs) || ':' || (finished_at is not null)::text
             from public.model_calls where id = pg_temp.id('fmt1')),
    'true:claude-haiku-5-5:1200:0.000400:1:true', '[32] usage recorded (refs de-duplicated)');
select throws_ok($$update public.model_calls set cost_usd = 9 where id = pg_temp.id('fmt1')$$,
    '55000', null, '[33] a finished row cannot change (even as the owner)');
select throws_ok($$delete from public.model_calls where id = pg_temp.id('box')$$,
    '42501', null, '[34] usage rows cannot be deleted');
select throws_ok($$update public.model_calls set user_id = '44000000-0000-4000-8000-0000000000b2' where id = pg_temp.id('box')$$,
    '42501', null, '[35] identity columns cannot change');

-- =====================================================================
-- [36-41] RLS
-- =====================================================================
select pg_temp.as_user('44000000-0000-4000-8000-0000000000a1');
select ok((select count(*) from public.model_calls) >= 3, '[36] admin reads the usage log');
select throws_ok($$insert into public.model_calls (feature, user_id) values ('format', '44000000-0000-4000-8000-0000000000a1')$$,
    '42501', null, '[37] admin cannot insert directly');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000c1');
select is((select count(*)::int from public.model_calls), 0, '[38] orchestrator reads nothing');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.model_calls), 0, '[39] field user reads nothing');
select throws_ok($$update public.model_calls set ok = true$$, '42501', null, '[40] field user cannot update');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select throws_ok($$delete from public.model_calls$$, '42501', null, '[41] office cannot delete');
reset role;

-- =====================================================================
-- [42-52] Limits from assist_limits: per user per IST day (role override), per minute, day rollover
-- =====================================================================
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'format', 400, pg_temp.today_mid());
select pg_temp.as_user('44000000-0000-4000-8000-0000000000a1');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$),
    '^RA429\|rate_limited\|\{.*"limit": "per_user_per_day".*\}$', '[42] 400 Format calls today: rate_limited (per_user_per_day)');
select ok(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$)
          like '%"reset_at": "' || to_char((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata' at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') || '%',
    '[43] ... resets at the next midnight India time');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$), 'ok',
    '[44] limits are per action (crosscheck still allowed)');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000b2', 'format', 399, pg_temp.today_mid());
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b2');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000003', 'format', 'story')$$), 'ok',
    '[45] another user under the limit is not refused (399 + 1)');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000003', 'format', 'story')$$),
    '^RA429\|rate_limited\|.*per_user_per_day', '[46] ... until they reach it');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000c1', 'format', 500, pg_temp.today_mid());
select pg_temp.as_user('44000000-0000-4000-8000-0000000000c1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$), 'ok',
    '[47] role override: an orchestrator gets 800 a day (500 used)');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000c1', 'format', 299, pg_temp.today_mid());
select pg_temp.as_user('44000000-0000-4000-8000-0000000000c1');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$),
    '^RA429\|rate_limited\|.*"limit_value": 800', '[48] ... and is refused at 800');
reset role;
-- b1: 400 calls just before midnight India time (within 24 h, but yesterday)
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000b1', 'format', 400,
    now() - (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') + interval '1 minute');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$), 'ok',
    '[49] day rollover in India time: yesterday''s calls do not count');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000b2', 'name_match', 10, interval '5 seconds');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b2');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000003', 'name_match')$$),
    '^RA429\|rate_limited\|\{.*"limit": "per_user_per_minute".*"retry_after": [0-9]+', '[50] 10 name checks a minute: per_user_per_minute with retry_after');
reset role;
select is((select count(*)::int from public.model_calls where user_id = '44000000-0000-4000-8000-0000000000a1' and feature = 'format'), 400,
    '[51] a refused call adds no usage row');
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b2');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000003', 'crosscheck') ->> 'names_allowed', 'false',
    '[52] crosscheck still runs while name_match is over its limit, without the name check');
reset role;
-- crosscheck calls that used the model (input tokens) count as name checks
set local session_replication_role = replica;
insert into public.model_calls (feature, case_id, user_id, ok, input_tokens, created_at, finished_at)
select 'crosscheck', '44300000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-0000000000c1', true, 500,
       now() - interval '3 seconds', now() - interval '3 seconds' from generate_series(1, 10);
set local session_replication_role = origin;
select pg_temp.as_user('44000000-0000-4000-8000-0000000000c1');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck') ->> 'names_allowed', 'false',
    '[52b] crosscheck calls that ran the name check count against name_match');
reset role;

-- =====================================================================
-- [53-63] Monthly budget (from assist_limit_config)
-- =====================================================================
select pg_temp.load(pg_temp.limits(1));
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'crosscheck', 1, interval '1 second', 0.79);
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$), 'ok', '[53] under 80 %: allowed');
reset role;
select is(pg_temp.notes80(), 0, '[54] under 80 %: no notification');
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'label', 1, interval '1 second', 5);
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$), 'ok',
    '[55] image labelling cost does not count against the text budget');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'draft', 1, interval '1 second', 0.02);
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$), 'ok', '[56] at 81 %: still allowed');
reset role;
select is(pg_temp.notes80(), (select count(*)::int from public.profiles where role = 'admin' and is_active),
    '[57] at alert_at_percent: one notification per active admin');
update public.notifications set read_at = now() where dedupe_key like 'text_budget_alert:%';
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck')$$), 'ok', '[58] allowed again');
reset role;
select is(pg_temp.notes80(), (select count(*)::int from public.profiles where role = 'admin' and is_active),
    '[59] once a month, even after the notification was read');
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'crosscheck', 1, interval '1 second', 0.5);
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select matches(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$),
    '^RA429\|budget_exhausted\|', '[60] at 100 %: Format refused (budget_exhausted)');
select is(public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'crosscheck') ->> 'names_allowed', 'false',
    '[61] at 100 %: crosscheck still runs, without the name check');
reset role;
select pg_temp.load(pg_temp.limits(1, '{}', false));
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$), 'ok',
    '[62] hard stop off: allowed over budget');
reset role;
select pg_temp.old_rows('44000000-0000-4000-8000-0000000000a1', 'crosscheck', 1, interval '40 days', 50);
select pg_temp.load(pg_temp.limits(100));
select pg_temp.as_user('44000000-0000-4000-8000-0000000000b1');
select is(pg_temp.err($$select public.report_assist_begin('44300000-0000-4000-8000-000000000001', 'format', 'story')$$), 'ok',
    '[63] only this month counts (a 40-day-old cost is outside the budget month)');
reset role;
select is((select count(*)::int from public.audit_log where action = 'ASSIST_LIMITS_LOADED' and at = now()), 4, '[64] every changed load is audited');

select * from finish();
rollback;
