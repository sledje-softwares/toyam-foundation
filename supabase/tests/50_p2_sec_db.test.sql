-- P2 WP7a: security review of the Phase 2 database (docs/15-security-findings/G-phase2-db.md).
-- Negative tests for the findings fixed in 20261130800000_p2_sec_db_fixes.sql (SEC-P2DB-1 … 6) and for what held up:
-- definer functions pin search_path, service-role functions closed to clients, anon / field users get nothing,
-- an office user out of scope is refused by every Phase 2 RPC and every report_assist_begin action, limits count
-- failed calls, cannot be cleared by the user, hold across users of one case, role overrides apply, provenance ids
-- are bound to their user / case, audit rows carry no judgement notes. Self-contained (limits loaded here); rolled back.
-- Concurrency of report_assist_begin (per-user advisory lock) was checked with two sessions (G-phase2-db.md).
begin;
create extension if not exists pgtap with schema extensions;
select plan(73);

-- ---------------------------------------------------------------------
-- Fixture (prefix 50): c1, c2 orchestrators; b1 office (owns K1-K5); b2 office (owns K9); f1 field (task on K1).
-- Template TSD: main (status choice, flags multi_choice, story long_text with Format), vehicle [sd_vehicle],
-- driver [sd_dl]; judgement recommended {status: Recommended, flags: [a, b]}, repudiate {status: Repudiate}.
-- E1, E2, E3 photos on K1; E9 photo on K9.
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','50000000-0000-4000-8000-0000000000c1','authenticated','authenticated','sd-orch1@example.com',null,'{"role":"orchestrator","full_name":"SD Orch 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','50000000-0000-4000-8000-0000000000c2','authenticated','authenticated','sd-orch2@example.com',null,'{"role":"orchestrator","full_name":"SD Orch 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','50000000-0000-4000-8000-0000000000b1','authenticated','authenticated','sd-off1@example.com',null,'{"role":"office","full_name":"SD Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','50000000-0000-4000-8000-0000000000b2','authenticated','authenticated','sd-off2@example.com',null,'{"role":"office","full_name":"SD Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','50000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919850000001','{"role":"field","full_name":"SD Field"}','{}');
insert into public.insurers (id, name, code) values ('50100000-0000-4000-8000-000000000001', 'Sec Draft Insurer', 'TSD');
insert into public.evidence_categories (id, code, name) values
 ('50900000-0000-4000-8000-000000000001', 'sd_vehicle', 'Vehicle photo'),
 ('50900000-0000-4000-8000-000000000002', 'sd_dl', 'Driving licence');
select public.load_case_template('{"insurer_code":"TSD","claim_type":"motor","variant":"od","name":"TSD OD","output_formats":["pdf"],
  "judgement":{"outcomes":[{"key":"recommended","label":"Recommended","sets":{"status":"Recommended","flags":["a","b"]}},
                           {"key":"repudiate","label":"Repudiation","sets":{"status":"Repudiate"}}]},
  "draft_prompt":"Write the report.",
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false},
       {"key":"status","label":"Status","type":"choice","options":["Recommended","Repudiate"]},
       {"key":"flags","label":"Flags","type":"multi_choice","options":["a","b","c"]},
       {"key":"story","label":"Story","type":"long_text"}]},
     {"key":"vehicle","title":"Vehicle","categories":["sd_vehicle"],"fields":[{"key":"odometer","label":"Odometer","type":"number"}]},
     {"key":"driver","title":"Driver","categories":["sd_dl"],"fields":[{"key":"driver_name","label":"Driver"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select ('50300000-0000-4000-8000-00000000000' || v.n)::uuid, '50100000-0000-4000-8000-000000000001', 'TSD-' || v.n, 'motor', t.id,
       v.owner::uuid, 'office_review'
  from (values ('1', '50000000-0000-4000-8000-0000000000b1'), ('2', '50000000-0000-4000-8000-0000000000b1'),
               ('3', '50000000-0000-4000-8000-0000000000b1'), ('4', '50000000-0000-4000-8000-0000000000b1'),
               ('5', '50000000-0000-4000-8000-0000000000b1'), ('9', '50000000-0000-4000-8000-0000000000b2')) v(n, owner)
  join public.case_templates t on t.insurer_id = '50100000-0000-4000-8000-000000000001' and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('50400000-0000-4000-8000-000000000001', '50300000-0000-4000-8000-000000000001', 'Visit', '50000000-0000-4000-8000-0000000000f1');
insert into public.evidence (id, case_id, evidence_type, capture_source, storage_path, mime_type, sha256, captured_by)
select ('50800000-0000-4000-8000-00000000000' || x.n)::uuid, x.cid::uuid, 'photo', 'web_upload',
       'cases/' || x.cid || '/files/' || repeat(x.n, 64) || '.jpg', 'image/jpeg', repeat(x.n, 64), '50000000-0000-4000-8000-0000000000b1'
  from (values ('1', '50300000-0000-4000-8000-000000000001'), ('2', '50300000-0000-4000-8000-000000000001'),
               ('3', '50300000-0000-4000-8000-000000000001'), ('9', '50300000-0000-4000-8000-000000000009')) x(n, cid);
delete from public.assist_limits;
delete from public.assist_limit_config;
set local role service_role;
select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":5,"per_user_per_day":5,"per_case_per_day":4,"role_overrides":{"office":{"per_user_per_day":3}}},
  "draft":{"per_user_per_minute":20,"per_user_per_day":30,"per_case_per_day":10},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":100,"per_user_per_day":1000}}}');
reset role;

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated, service_role;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.k(p int) returns uuid language sql immutable as $$ select ('50300000-0000-4000-8000-00000000000' || p)::uuid $$;
create function pg_temp.e(p int) returns text language sql immutable as $$ select '50800000-0000-4000-8000-00000000000' || p $$;
create function pg_temp.as_user(p text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', '50000000-0000-4000-8000-0000000000' || p, 'role', 'authenticated')::text, true) $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
    execute p_sql;
    return 'ok';
exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    return v_state || '|' || v_msg || '|' || coalesce(v_detail, '');
end $$;
grant execute on function pg_temp.err(text) to authenticated, service_role;
create function pg_temp.svc(p_sql text) returns text language plpgsql as $$
declare v text;
begin
    perform set_config('role', 'service_role', true);
    v := pg_temp.err(p_sql);
    perform set_config('role', 'postgres', true);
    return v;
end $$;
create function pg_temp.h(p text) returns text language sql immutable as $$ select encode(extensions.digest(coalesce(p, ''), 'sha256'), 'hex') $$;
-- begin as user p_user; stores assist id (and draft id) under p_key
create function pg_temp.begin(p_key text, p_user text, p_case int, p_action text, p_field text default null, p_j uuid default null)
returns jsonb language plpgsql as $$
declare v jsonb;
begin
    perform pg_temp.as_user(p_user);
    v := public.report_assist_begin(pg_temp.k(p_case), p_action, p_field, p_j);
    perform set_config('role', 'postgres', true);
    insert into t_ids values (p_key, (v->>'assist_id')::uuid);
    if v ? 'draft_id' then insert into t_ids values (p_key || '_d', (v->>'draft_id')::uuid); end if;
    return v;
end $$;
-- a done draft result from {key: value} (hashes computed from the values unless p_hashes is given) and a photo plan
create function pg_temp.done(p_fields jsonb, p_photos jsonb default '[]', p_hashes jsonb default null) returns jsonb language sql as $$
  select jsonb_build_object('ok', true, 'provider', 'stub', 'model', 'claude-haiku-5-5', 'prompt_version', 'd1', 'cost_usd', 0.001,
    'draft', jsonb_build_object('status', 'done',
      'output', jsonb_build_object(
          'fields', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'value', v, 'kind', 'fill', 'supported', true, 'refs', '[]'::jsonb)), '[]')
                       from jsonb_each_text(p_fields) x(k, v)),
          'photos', p_photos, 'gaps', '[]'::jsonb, 'dropped', '[]'::jsonb),
      'output_hashes', coalesce(p_hashes, (select coalesce(jsonb_object_agg(k, pg_temp.h(v)), '{}') from jsonb_each_text(p_fields) x(k, v))))) $$;
create function pg_temp.drow(p_id uuid) returns public.report_drafts language sql security definer set search_path = '' as $$
    select * from public.report_drafts where id = p_id $$;
create function pg_temp.ph(p_list int[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('evidence_id', pg_temp.e(n), 'position', o)), '[]'::jsonb)
    from unnest(p_list) with ordinality x(n, o) $$;

-- =====================================================================
-- [1-8] Catalog: definer functions, grants (held up; SEC-P2DB-5)
-- =====================================================================
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private') and p.prosecdef
              and p.proname ~ '(assist|judgement|draft|crosscheck|photo_choice|save_case_field_values|prepare_report_version|report_values_token|model_calls|name_match)'
              and not coalesce(p.proconfig @> array['search_path=""'], false)), 0,
    '[1] every Phase 2 security-definer function pins search_path = ''''');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private')
              and p.proname ~ '(assist|judgement|draft|crosscheck|photo_choice|save_case_field_values|prepare_report_version|report_values_token|model_calls|name_match)'
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))), 0,
    '[2] no Phase 2 function is executable by anon or PUBLIC');
select ok(not has_function_privilege('authenticated', 'public.report_assist_finish(uuid, jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public.report_draft_mark_running(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.load_assist_limits(jsonb)', 'execute'),
    '[3] service-role functions are closed to authenticated');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname <> 'judgement_value_error'
              and p.proname ~ '(assist|judgement|draft|crosscheck|photo_choice|report_values_token|model_calls|name_match)'
              and has_function_privilege('authenticated', p.oid, 'execute')), 0,
    '[4] private Phase 2 helpers are not executable by authenticated (judgement_value_error is pure)');
select is((select count(*)::int from unnest(array['public.case_judgements', 'public.crosscheck_acknowledgements', 'public.name_match_verdicts',
                                                   'public.report_drafts', 'public.report_photo_choices']) t,
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) pr
            where has_table_privilege('service_role', t, pr)), 0,
    '[5] SEC-P2DB-5: service_role writes the append-only tables only through the RPCs (no direct DML / TRUNCATE)');
select ok(not has_table_privilege('service_role', 'public.model_calls', 'TRUNCATE')
      and not has_table_privilege('service_role', 'public.model_calls', 'DELETE')
      and has_table_privilege('service_role', 'public.model_calls', 'INSERT'),
    '[6] SEC-P2DB-5: model_calls: service_role cannot delete / truncate (insert kept for the pipeline, 6.10)');
select is((select count(*)::int from unnest(array['public.model_calls', 'public.assist_limits', 'public.assist_limit_config', 'public.case_judgements',
                                                   'public.crosscheck_acknowledgements', 'public.name_match_verdicts',
                                                   'public.report_drafts', 'public.report_photo_choices']) t,
                  unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) pr
            where has_table_privilege('anon', t, pr)), 0,
    '[7] anon holds no privilege on the Phase 2 tables');
select is((select count(*)::int from unnest(array['public.model_calls', 'public.assist_limits', 'public.assist_limit_config', 'public.case_judgements',
                                                   'public.crosscheck_acknowledgements', 'public.name_match_verdicts',
                                                   'public.report_drafts', 'public.report_photo_choices']) t,
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) pr
            where has_table_privilege('authenticated', t, pr)), 0,
    '[8] authenticated has no direct write on the Phase 2 tables');

-- =====================================================================
-- [9-14] Provenance ids are bound to their user and case (held up)
-- =====================================================================
select pg_temp.begin('fmt', 'c2', 1, 'format', 'story') ? 'assist_id' as began;
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true,"model":"m","output_sha256":"%s"}')$$,
                             pg_temp.id('fmt'), pg_temp.h('Formatted story'))), 'ok', '[9] format call finished by the service role');
select pg_temp.as_user('c1');
select throws_ok(format($$select public.save_case_field_values(%L, '{"story":"Formatted story"}', '{"story":null}', '{"story":"%s"}')$$,
                        pg_temp.k(1), pg_temp.id('fmt')),
    '22023', 'Unknown assist reference', '[10] another user''s format id is refused');
select pg_temp.as_user('c2');
select throws_ok(format($$select public.save_case_field_values(%L, '{"story":"Formatted story"}', '{"story":null}', '{"story":"%s"}')$$,
                        pg_temp.k(5), pg_temp.id('fmt')),
    '22023', 'Unknown assist reference', '[11] the format id on another case is refused');
select throws_ok(format($$select public.save_case_field_values(%L, '{"status":"Recommended"}', '{"status":null}', '{"status":"%s"}')$$,
                        pg_temp.k(1), pg_temp.id('fmt')),
    '22023', 'Unknown assist reference', '[12] the format id on another field is refused');
select is(public.save_case_field_values(pg_temp.k(1), '{"story":"Formatted story"}', '{"story":null}',
                                        jsonb_build_object('story', pg_temp.id('fmt'))) -> 'saved', '["story"]'::jsonb,
    '[13] the owner of the format id saves with it');
select throws_ok($$update public.model_calls set ok = true$$, '42501', null, '[14] staff cannot touch model_calls rows');
reset role;

-- =====================================================================
-- [15-21] Limits: failed calls count, role override, per case across users (SEC-P2DB-3), IST day
-- =====================================================================
select pg_temp.begin('l1', 'b1', 2, 'format') ? 'assist_id' as began;
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":false,"error_code":"upstream_error"}')$$, pg_temp.id('l1'))),
    'ok', '[15] a failed call is recorded');
select pg_temp.begin('l2', 'b1', 2, 'format') ? 'assist_id' as began;
select pg_temp.begin('l3', 'b1', 2, 'format') ? 'assist_id' as began;
select pg_temp.as_user('b1');
select matches(pg_temp.err($$select public.report_assist_begin(pg_temp.k(2), 'format')$$),
    '^RA429\|rate_limited\|.*"per_user_per_day"', '[16] the failed call counts: office (role override) reaches 3 a day');
select throws_ok($$delete from public.model_calls$$, '42501', null, '[17] the user cannot delete usage rows to reset the count');
reset role;
-- K2 has 3 calls of 4; c1 takes the 4th, c2 is refused by the per-case limit
select pg_temp.begin('l4', 'c1', 2, 'format') ? 'assist_id' as began;
select pg_temp.as_user('c2');
select matches(pg_temp.err($$select public.report_assist_begin(pg_temp.k(2), 'format')$$),
    '^RA429\|rate_limited\|.*"per_case_per_day"', '[18] SEC-P2DB-3: the per-case daily limit counts every user of the case');
reset role;
select pg_temp.begin('l5', 'c1', 1, 'format') ? 'assist_id' as began;
select pg_temp.begin('l6', 'c1', 1, 'format') ? 'assist_id' as began;
select pg_temp.begin('l7', 'c1', 5, 'format') ? 'assist_id' as began;
select pg_temp.begin('l8', 'c1', 5, 'format') ? 'assist_id' as began;
select pg_temp.as_user('c1');
select matches(pg_temp.err($$select public.report_assist_begin(pg_temp.k(5), 'format')$$),
    '^RA429\|rate_limited\|.*"per_user_per_day"', '[19] orchestrator (no override): 5 a day, the 6th refused');
reset role;
select ok(pg_get_functiondef('private.assist_limit_check(uuid, text, uuid)'::regprocedure) ~ 'report_assist_case:',
    '[20] SEC-P2DB-3: the limit check takes a per-case lock when the action has a per-case limit');
select ok(private.assist_day_start() <= now() and private.assist_day_start() > now() - interval '1 day'
      and to_char(private.assist_day_start() at time zone 'Asia/Kolkata', 'HH24:MI:SS') = '00:00:00',
    '[21] the day counts from midnight India time');

-- =====================================================================
-- [22-33] Out-of-scope office (b2 on K1) and field user: refused everywhere
-- =====================================================================
select pg_temp.as_user('b1');
select lives_ok($$select public.record_case_judgement(pg_temp.k(1), 'recommended', 'SECRET-NOTE-50 the vehicle was at the spot')$$,
    '[22] the owner records a judgement on K1');
reset role;
insert into t_ids select 'j1', private.latest_case_judgement(pg_temp.k(1));
select pg_temp.as_user('b2');
select throws_ok($$select public.report_assist_begin(pg_temp.k(1), 'format', 'story')$$, 'P0002', 'not_found', '[23] out of scope: format (field)');
select throws_ok($$select public.report_assist_begin(pg_temp.k(1), 'format')$$, 'P0002', 'not_found', '[24] out of scope: format (box)');
select throws_ok($$select public.report_assist_begin(pg_temp.k(1), 'crosscheck')$$, 'P0002', 'not_found', '[25] out of scope: crosscheck');
select throws_ok($$select public.report_assist_begin(pg_temp.k(1), 'name_match')$$, 'P0002', 'not_found', '[26] out of scope: name_match');
select throws_ok(format($$select public.report_assist_begin(pg_temp.k(1), 'draft', null, %L)$$, pg_temp.id('j1')),
    'P0002', 'not_found', '[27] out of scope: draft (with the right judgement id)');
select throws_ok($$select public.record_case_judgement(pg_temp.k(1), 'repudiate', 'x')$$, '42501', null, '[28] out of scope: record_case_judgement');
select throws_ok(format($$select public.acknowledge_crosscheck(pg_temp.k(1), %L, 'fine')$$, repeat('a', 64)),
    'P0002', null, '[29] out of scope: acknowledge_crosscheck');
select throws_ok($$select public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[1]))$$,
    '42501', null, '[30] out of scope: set_report_photo_choices');
select is((select count(*)::int from public.case_judgements where case_id = pg_temp.k(1)), 0, '[31] out of scope: no judgement rows');
select pg_temp.as_user('f1');
select ok(pg_temp.err($$select public.report_assist_begin(pg_temp.k(1), 'crosscheck')$$) like '42501|forbidden%'
      and pg_temp.err($$select public.record_case_judgement(pg_temp.k(1), 'repudiate', 'x')$$) like '42501|%'
      and pg_temp.err(format($$select public.acknowledge_crosscheck(pg_temp.k(1), %L, 'fine')$$, repeat('a', 64))) like '42501|%'
      and pg_temp.err($$select public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[1]))$$) like '42501|%'
      and pg_temp.err($$select public.save_case_field_values(pg_temp.k(1), '{"story":"x"}', '{"story":"Formatted story"}')$$) like '42501|%',
    '[32] field user (task on K1): every Phase 2 RPC refused (rule 4)');
select is((select count(*)::int from public.model_calls) + (select count(*)::int from public.case_judgements)
          + (select count(*)::int from public.report_drafts) + (select count(*)::int from public.report_photo_choices)
          + (select count(*)::int from public.crosscheck_acknowledgements) + (select count(*)::int from public.name_match_verdicts)
          + (select count(*)::int from public.assist_limits) + (select count(*)::int from public.assist_limit_config), 0,
    '[33] field user reads no Phase 2 row');
reset role;

-- =====================================================================
-- [34-36] Audit rows carry no judgement notes / acknowledgement notes (held up)
-- =====================================================================
select pg_temp.as_user('b1');
select lives_ok(format($$select public.acknowledge_crosscheck(pg_temp.k(1), %L, 'SECRET-ACK-50 checked by phone')$$, repeat('b', 64)),
    '[34] the owner acknowledges a finding');
reset role;
select is((select count(*)::int from public.audit_log where action = 'CASE_JUDGEMENT_RECORDED' and new_data::text like '%SECRET-NOTE-50%'), 0,
    '[35] the judgement audit row has no notes');
select is((select count(*)::int from public.audit_log where action = 'CROSSCHECK_ACKNOWLEDGED' and new_data::text like '%SECRET-ACK-50%'), 0,
    '[36] the acknowledgement audit row has no note');

-- =====================================================================
-- [37-46] SEC-P2DB-1: finish checks output values against hashes and the judgement (multi_choice)
-- =====================================================================
select pg_temp.as_user('b1');
select lives_ok($$select public.record_case_judgement(pg_temp.k(5), 'recommended', 'Genuine claim')$$, '[37] judgement on K5');
reset role;
insert into t_ids select 'j5', private.latest_case_judgement(pg_temp.k(5));
select pg_temp.begin('d5', 'b1', 5, 'draft', null, pg_temp.id('j5')) ? 'draft_id' as began;
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Recommended","flags":"[\"a\",\"b\"]","story":"Shown text"}',
                                     '[]', jsonb_build_object('status', pg_temp.h('Recommended'), 'flags', pg_temp.h('["a","b"]'),
                                                              'story', pg_temp.h('Other text'))))$$, pg_temp.id('d5'))),
    '^22023', '[38] a value whose hash is another text is refused (what the office sees = what provenance accepts)');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Recommended","flags":"[\"a\",\"b\"]","story":"Shown"}',
                                     '[]', jsonb_build_object('status', pg_temp.h('Recommended'), 'flags', pg_temp.h('["a","b"]'))))$$, pg_temp.id('d5'))),
    '^22023', '[39] an output field without a hash is refused');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L,
                   jsonb_set(pg_temp.done('{"status":"Recommended","story":"One"}'), '{draft,output,fields}',
                             (pg_temp.done('{"status":"Recommended","story":"One"}') #> '{draft,output,fields}')
                             || jsonb_build_array(jsonb_build_object('key', 'story', 'value', 'One'))))$$, pg_temp.id('d5'))),
    '^22023', '[40] a field key twice is refused');
select is((pg_temp.drow(pg_temp.id('d5_d'))).status, 'queued', '[41] ... the refused finishes left the draft unchanged');
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Recommended","flags":"[\"a\"]","story":"Text"}'))$$,
                             pg_temp.id('d5'))), 'ok', '[42] a draft whose multi_choice contradicts the judgement is recorded ...');
select is((pg_temp.drow(pg_temp.id('d5_d'))).status || ':' || coalesce((pg_temp.drow(pg_temp.id('d5_d'))).error_code, '-'),
    'failed:contradicts_judgement', '[43] ... as failed contradicts_judgement (rule 5, multi_choice)');
select pg_temp.begin('d5b', 'b1', 5, 'draft', null, pg_temp.id('j5')) ? 'draft_id' as began;
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Recommended","flags":"[\"b\",\"a\"]","story":"Text"}'))$$,
                             pg_temp.id('d5b'))), 'ok', '[44] the fixed options in another order ...');
select is((pg_temp.drow(pg_temp.id('d5b_d'))).status, 'done', '[45] ... are the fixed value (done)');
select pg_temp.begin('d5c', 'b1', 5, 'draft', null, pg_temp.id('j5')) ? 'draft_id' as began;
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Repudiate","story":"Text"}'))$$, pg_temp.id('d5c')))
          || ':' || (pg_temp.drow(pg_temp.id('d5c_d'))).status, 'ok:failed', '[46] a contradicting choice still fails the draft');

-- =====================================================================
-- [47-56] SEC-P2DB-2 / 4: photo plan provenance, output purge on any assist call
-- =====================================================================
select pg_temp.begin('d1', 'b1', 1, 'draft', null, pg_temp.id('j1')) ? 'draft_id' as began;
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, pg_temp.done('{"status":"Recommended","flags":"[\"a\",\"b\"]"}',
                   jsonb_build_array(jsonb_build_object('handle', 'E1', 'evidence_id', pg_temp.e(1), 'section_key', 'vehicle', 'position', 1, 'caption', 'Front'),
                                     jsonb_build_object('handle', 'E2', 'evidence_id', pg_temp.e(2), 'section_key', 'vehicle', 'position', 2, 'caption', 'Rear'))))$$,
                             pg_temp.id('d1'))), 'ok', '[47] draft on K1 with a photo plan (E1, E2 in vehicle)');
select pg_temp.as_user('b1');
select throws_ok(format($$select public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[3]), %L)$$, pg_temp.id('d1_d')),
    '22023', null, '[48] SEC-P2DB-2: a hand-picked photo cannot be saved as the draft''s plan');
select throws_ok(format($$select public.set_report_photo_choices(pg_temp.k(1), 'driver', pg_temp.ph(array[1]), %L)$$, pg_temp.id('d1_d')),
    '22023', null, '[49] SEC-P2DB-2: a planned photo in another section is not the draft''s plan');
select is(public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[2, 1]), pg_temp.id('d1_d')), 2,
    '[50] the draft''s plan (any order, captions changed) is accepted with the draft id');
select is(public.set_report_photo_choices(pg_temp.k(1), 'driver', pg_temp.ph(array[3])), 1, '[51] hand-picked photos without a draft id');
select throws_ok($$select public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[9]))$$,
    '22023', null, '[52] another case''s photo is refused');
reset role;
set local session_replication_role = replica;
update public.report_drafts set finished_at = now() - interval '15 days' where id = pg_temp.id('d1_d');
set local session_replication_role = origin;
select pg_temp.begin('cc', 'b1', 3, 'crosscheck') ? 'assist_id' as began;
select ok((pg_temp.drow(pg_temp.id('d1_d'))).output is null and (pg_temp.drow(pg_temp.id('d1_d'))).output_purged_at is not null
      and (pg_temp.drow(pg_temp.id('d1_d'))).output_hashes ? 'status',
    '[53] SEC-P2DB-4: any assist call (crosscheck on another case) clears draft outputs older than 14 days; hashes stay');
select pg_temp.as_user('b1');
select throws_ok(format($$select public.set_report_photo_choices(pg_temp.k(1), 'vehicle', pg_temp.ph(array[1]), %L)$$, pg_temp.id('d1_d')),
    '22023', 'Draft is out of date', '[54] SEC-P2DB-2: a purged draft is no longer a source');
select pg_temp.as_user('b2');
select is((select count(*)::int from public.report_drafts where case_id = pg_temp.k(1))
          + (select count(*)::int from public.report_photo_choices where case_id = pg_temp.k(1))
          + (select count(*)::int from public.crosscheck_acknowledgements where case_id = pg_temp.k(1)), 0,
    '[55] out of scope: no draft, photo choice or acknowledgement of K1');
select pg_temp.as_user('c1');
select ok((select count(*) from public.report_drafts where case_id = pg_temp.k(1)) = 1
      and (select count(*) from public.report_photo_choices where case_id = pg_temp.k(1)) = 3,
    '[56] an orchestrator reads them');
reset role;

-- =====================================================================
-- [57-64] SEC-P2DB-6: daily caps on judgements and acknowledgements
-- =====================================================================
select pg_temp.as_user('b1');
do $$ begin for i in 1..50 loop perform public.record_case_judgement(pg_temp.k(3), 'recommended', 'Note ' || i); end loop; end $$;
select is((select count(*)::int from public.case_judgements where case_id = pg_temp.k(3)), 50, '[57] 50 judgements on one case in a day');
select throws_ok($$select public.record_case_judgement(pg_temp.k(3), 'repudiate', 'One more')$$, '55000', null,
    '[58] SEC-P2DB-6: the 51st judgement of the day is refused');
select lives_ok($$select public.record_case_judgement(pg_temp.k(4), 'repudiate', 'Other case')$$, '[59] ... other cases are not affected');
do $$ begin for i in 1..199 loop perform public.acknowledge_crosscheck(pg_temp.k(4), encode(extensions.digest(i::text, 'sha256'), 'hex'), 'ok'); end loop; end $$;
select lives_ok(format($$select public.acknowledge_crosscheck(pg_temp.k(4), %L, 'ok')$$, repeat('c', 64)), '[60] the 200th acknowledgement');
select throws_ok(format($$select public.acknowledge_crosscheck(pg_temp.k(4), %L, 'ok')$$, repeat('d', 64)), '55000', null,
    '[61] SEC-P2DB-6: the 201st acknowledgement of the day is refused');
select lives_ok(format($$select public.acknowledge_crosscheck(pg_temp.k(5), %L, 'ok')$$, repeat('d', 64)), '[62] ... other cases are not affected');
reset role;
select throws_ok($$update public.case_judgements set notes = 'x' where case_id = pg_temp.k(3)$$, '42501', null,
    '[63] judgements stay append-only for the table owner');
select throws_ok($$delete from public.crosscheck_acknowledgements where case_id = pg_temp.k(4)$$, '42501', null,
    '[64] acknowledgements stay append-only for the table owner');

-- =====================================================================
-- [65-73] Service-role inputs are still validated (held up)
-- =====================================================================
select pg_temp.as_user('c1');
select throws_ok($$select public.load_assist_limits('{}')$$, '42501', null, '[65] an admin / orchestrator cannot load limits');
reset role;
select matches(pg_temp.svc($$select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":500,"per_user_per_day":400},"draft":{"per_user_per_minute":2,"per_user_per_day":30},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":10,"per_user_per_day":1000}}}')$$),
    '^22023', '[66] load_assist_limits: per minute above per day refused');
select matches(pg_temp.svc($$select public.load_assist_limits('{"version":1,"monthly_budget_usd":100,"alert_at_percent":80,"actions":{
  "format":{"per_user_per_minute":5,"per_user_per_day":400,"role_overrides":{"field":{"per_user_per_day":9}}},"draft":{"per_user_per_minute":2,"per_user_per_day":30},
  "name_match":{"per_user_per_minute":10,"per_user_per_day":200},"crosscheck":{"per_user_per_minute":10,"per_user_per_day":1000}}}')$$),
    '^22023', '[67] load_assist_limits: an override for the field role refused');
select pg_temp.begin('cc2', 'b1', 4, 'crosscheck') ? 'assist_id' as began;
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true,"evidence_refs":["%s"]}')$$, pg_temp.id('cc2'), pg_temp.e(9))),
    '^22023', '[68] report_assist_finish: an evidence ref of another case is refused');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, jsonb_build_object('ok', true, 'name_verdicts',
                   (select jsonb_agg(jsonb_build_object('pair_hash', repeat('a', 64), 'verdict', 'same')) from generate_series(1, 21))))$$, pg_temp.id('cc2'))),
    '^22023', '[69] report_assist_finish: more than 20 name verdicts refused');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true,"name_verdicts":[{"pair_hash":"%s","verdict":"maybe"}]}')$$,
                                  pg_temp.id('cc2'), repeat('a', 64))),
    '^22023', '[70] report_assist_finish: an unknown verdict refused');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true,"input_tokens":-1}')$$, pg_temp.id('cc2'))),
    '^22023', '[71] report_assist_finish: negative counts refused');
select is(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true,"input_tokens":5}')$$, pg_temp.id('cc2'))), 'ok',
    '[72] a valid finish');
select matches(pg_temp.svc(format($$select public.report_assist_finish(%L, '{"ok":true}')$$, pg_temp.id('cc2'))),
    '^55000', '[73] a call is finished once');

select * from finish();
rollback;
