-- P2 WP1: case judgements (20261130400000_case_judgements.sql, D68): record_case_judgement() happy path and
-- refusals (unknown outcome, notes 0 / 4001, template without judgement, locked status, field user, office
-- outside the scope, anon), append-only, latest wins, RLS (staff in scope; field users nothing). Rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(36);

insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values
 ('00000000-0000-0000-0000-000000000000','47000000-0000-4000-8000-0000000000c1','authenticated','authenticated','cj-orch@example.com',null,'{"role":"orchestrator","full_name":"CJ Orch"}','{}'),
 ('00000000-0000-0000-0000-000000000000','47000000-0000-4000-8000-0000000000b1','authenticated','authenticated','cj-off1@example.com',null,'{"role":"office","full_name":"CJ Office 1"}','{}'),
 ('00000000-0000-0000-0000-000000000000','47000000-0000-4000-8000-0000000000b2','authenticated','authenticated','cj-off2@example.com',null,'{"role":"office","full_name":"CJ Office 2"}','{}'),
 ('00000000-0000-0000-0000-000000000000','47000000-0000-4000-8000-0000000000f1','authenticated','authenticated',null,'919847000001','{"role":"field","full_name":"CJ Field"}','{}');
insert into public.insurers (id, name, code) values ('47100000-0000-4000-8000-000000000001', 'Judgement Insurer', 'TCJ');
select public.load_case_template('{"insurer_code":"TCJ","claim_type":"motor","variant":"od","name":"TCJ OD","output_formats":["pdf"],
  "judgement":{"outcomes":[{"key":"recommended","label":"Recommended","sets":{"status":"Recommended"}},
                           {"key":"repudiate","label":"Repudiation","sets":{"status":"Repudiate"}}]},
  "draft_prompt":"Write the report.",
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake","draft":false},
     {"key":"status","label":"Status","type":"choice","options":["Recommended","Repudiate"]}]}]}');
select public.load_case_template('{"insurer_code":"TCJ","claim_type":"motor","variant":"plain","name":"TCJ plain","output_formats":["pdf"],
  "sections":[{"key":"main","title":"Main","fields":[{"key":"insurer_claim_no","label":"Claim","source":"intake"}]}]}');
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type, template_id, office_owner_id, status)
select v.id::uuid, '47100000-0000-4000-8000-000000000001', v.no, 'motor', t.id, v.owner::uuid, v.st::public.case_status
  from (values ('47300000-0000-4000-8000-000000000001', 'TCJ-1', 'od',    'office_review', '47000000-0000-4000-8000-0000000000b1'),
               ('47300000-0000-4000-8000-000000000002', 'TCJ-2', 'od',    'submitted',     '47000000-0000-4000-8000-0000000000b1'),
               ('47300000-0000-4000-8000-000000000003', 'TCJ-3', 'plain', 'office_review', '47000000-0000-4000-8000-0000000000b1'),
               ('47300000-0000-4000-8000-000000000004', 'TCJ-4', 'od',    'assigned',      '47000000-0000-4000-8000-0000000000b2')) v(id, no, variant, st, owner)
  join public.case_templates t on t.insurer_id = '47100000-0000-4000-8000-000000000001' and t.variant = v.variant and t.is_active;
insert into public.tasks (id, case_id, title, assignee_id) values
 ('47400000-0000-4000-8000-000000000001', '47300000-0000-4000-8000-000000000001', 'Visit', '47000000-0000-4000-8000-0000000000f1');

create temp table t_ids (k text primary key, v uuid) on commit drop;
grant all on t_ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select v from t_ids where k = p $$;
create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;

-- =====================================================================
-- [1-7] Schema, grants
-- =====================================================================
select has_table('public', 'case_judgements', '[1] case_judgements exists');
select ok((select relrowsecurity from pg_class where oid = 'public.case_judgements'::regclass), '[2] RLS on case_judgements');
select ok(not has_table_privilege('authenticated', 'public.case_judgements', 'insert')
      and not has_table_privilege('authenticated', 'public.case_judgements', 'update')
      and not has_table_privilege('authenticated', 'public.case_judgements', 'delete'), '[3] no direct writes');
select ok(has_function_privilege('authenticated', 'public.record_case_judgement(uuid, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.record_case_judgement(uuid, text, text)', 'execute'),
    '[4] record_case_judgement: authenticated, not anon');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.record_case_judgement(uuid, text, text)'::regprocedure),
    '[5] security definer with an empty search_path');
select ok(not has_function_privilege('authenticated', 'private.latest_case_judgement(uuid)', 'execute'),
    '[6] private.latest_case_judgement is internal');
select has_index('public', 'case_judgements', 'ix_case_judgements_case', '[7] index (case_id, created_at desc)');

-- =====================================================================
-- [8-15] Happy path
-- =====================================================================
select pg_temp.as_user('47000000-0000-4000-8000-0000000000b1');
select lives_ok($$insert into t_ids select 'j1', public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'repudiate',
                   E'  Vehicle was not at the spot.\r\nGarage owner contradicts the statement.  ')$$,
    '[8] owner records a judgement');
select is((select outcome_key from public.case_judgements where id = pg_temp.id('j1')), 'repudiate', '[9] outcome stored');
select is((select notes from public.case_judgements where id = pg_temp.id('j1')), E'Vehicle was not at the spot.\nGarage owner contradicts the statement.',
    '[10] notes stored trimmed, CRLF -> LF');
select is((select created_by from public.case_judgements where id = pg_temp.id('j1')), '47000000-0000-4000-8000-0000000000b1'::uuid, '[11] created_by is the caller');
select is((select template_id from public.case_judgements where id = pg_temp.id('j1')),
          (select template_id from public.cases where id = '47300000-0000-4000-8000-000000000001'), '[12] template of the case');
select lives_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', repeat('n', 4000))$$,
    '[13] notes of exactly 4000 characters');
select lives_ok($$insert into t_ids select 'j3', public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', 'Final view')$$,
    '[14] a third judgement (append)');
select is((select count(*)::int from public.case_judgements where case_id = '47300000-0000-4000-8000-000000000001'), 3,
    '[15] owner reads the history');
reset role;
select is(private.latest_case_judgement('47300000-0000-4000-8000-000000000001'), pg_temp.id('j3'), '[16] the latest judgement counts');
select is((select count(*)::int from public.audit_log where action = 'CASE_JUDGEMENT_RECORDED' and record_id = pg_temp.id('j1')
             and new_data ->> 'outcome_key' = 'repudiate' and not (new_data ? 'notes')), 1,
    '[17] audited CASE_JUDGEMENT_RECORDED (without the notes)');

-- =====================================================================
-- [18-27] Refusals
-- =====================================================================
select pg_temp.as_user('47000000-0000-4000-8000-0000000000b1');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'maybe', 'Notes')$$,
    '22023', null, '[18] unknown outcome refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', '   ')$$,
    '22023', null, '[19] empty notes refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', repeat('n', 4001))$$,
    '22023', null, '[20] notes over 4000 characters refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', null)$$,
    '22023', null, '[21] null notes refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000003', 'recommended', 'Notes')$$,
    '22023', null, '[22] template without judgement refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000002', 'recommended', 'Notes')$$,
    '55000', null, '[23] locked status (submitted) refused');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000004', 'recommended', 'Notes')$$,
    '42501', null, '[24] office outside the case scope refused');
select throws_ok($$select public.record_case_judgement('47399999-0000-4000-8000-000000000009', 'recommended', 'Notes')$$,
    'P0002', null, '[25] unknown case');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000f1');
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', 'Field view')$$,
    '42501', null, '[26] field user refused');
reset role;
set local role anon;
select throws_ok($$select public.record_case_judgement('47300000-0000-4000-8000-000000000001', 'recommended', 'Anon')$$,
    '42501', null, '[27] anon refused');
reset role;

-- =====================================================================
-- [28-36] Append-only, RLS
-- =====================================================================
select throws_ok($$update public.case_judgements set outcome_key = 'recommended' where id = pg_temp.id('j1')$$,
    '42501', null, '[28] judgements cannot be edited (even as the owner)');
select throws_ok($$delete from public.case_judgements where id = pg_temp.id('j1')$$,
    '42501', null, '[29] judgements cannot be deleted');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000b1');
select throws_ok($$insert into public.case_judgements (case_id, template_id, outcome_key, notes, created_by)
                   select '47300000-0000-4000-8000-000000000001', template_id, 'recommended', 'x', '47000000-0000-4000-8000-0000000000b1'
                     from public.cases where id = '47300000-0000-4000-8000-000000000001'$$,
    '42501', null, '[30] no direct insert');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.case_judgements where case_id = '47300000-0000-4000-8000-000000000001'), 0,
    '[31] office outside the scope reads nothing');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000f1');
select is((select count(*)::int from public.case_judgements), 0, '[32] field user reads nothing (rule 4)');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000c1');
select is((select count(*)::int from public.case_judgements where case_id = '47300000-0000-4000-8000-000000000001'), 3,
    '[33] orchestrator reads all');
select lives_ok($$insert into t_ids select 'j4', public.record_case_judgement('47300000-0000-4000-8000-000000000004', 'recommended', 'Orchestrator view')$$,
    '[34] orchestrator records on any case (D45)');
select pg_temp.as_user('47000000-0000-4000-8000-0000000000b2');
select is((select count(*)::int from public.case_judgements), 1, '[35] the owner of that case reads it');
reset role;
select is(private.latest_case_judgement('47300000-0000-4000-8000-000000000003'), null, '[36] no judgement -> null');

select * from finish();
rollback;
