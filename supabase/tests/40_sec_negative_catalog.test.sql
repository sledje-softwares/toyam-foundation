-- Security negative tests (agent A, 2026-11-28), part 1: catalog-wide guards.
-- Things that must NOT exist anywhere in the exposed schema: tables without RLS, views that run as
-- their owner, security-definer functions with a mutable search_path or reachable by anon / PUBLIC,
-- service-role entry points reachable by signed-in users, policies that authorise on user-editable
-- metadata or the deprecated auth.role(), UPDATE policies with no SELECT policy beside them.
-- Known gaps are kept as pgTAP TODO tests (SEC-DB-n, docs/15-security-findings/A-db-rls.md).
-- Catalog only; no data. Rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

-- [1] every table in public has RLS
select is(
    (select coalesce(array_agg(c.relname::text order by c.relname), '{}')
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity),
    '{}'::text[],
    'every table in public has RLS enabled');

-- [2] the two RLS-less tables (private.drain_lock / drain_rate) are not reachable by API roles
select ok(not exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'private' and table_name in ('drain_lock', 'drain_rate')
       and grantee in ('anon', 'authenticated', 'PUBLIC')),
    'drain_lock / drain_rate carry no grants to anon, authenticated or PUBLIC');

-- [3] every view in public runs with the caller's rights (views bypass RLS otherwise)
select is(
    (select coalesce(array_agg(c.relname::text order by c.relname), '{}')
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('v', 'm')
        and not coalesce(c.reloptions @> array['security_invoker=true'], false)),
    '{}'::text[],
    'every public view is security_invoker');

-- [4] every security-definer function in public and private pins search_path = ''
select is(
    (select coalesce(array_agg(n.nspname || '.' || p.proname order by 1), '{}')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosecdef
        and not coalesce(p.proconfig @> array['search_path=""'], false)),
    '{}'::text[],
    'every security-definer function sets search_path to empty');

-- [5] no security-definer function in public keeps the default PUBLIC execute grant
select is(
    (select coalesce(array_agg(p.proname::text order by 1), '{}')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef
        and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     where a.grantee = 0 and a.privilege_type = 'EXECUTE')),
    '{}'::text[],
    'no public security-definer function is executable by PUBLIC');

-- [6] anon executes no function of ours in public (citext operator support excluded)
select is(
    (select coalesce(array_agg(p.proname::text order by 1), '{}')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       left join pg_depend d on d.objid = p.oid and d.deptype = 'e'
      where n.nspname = 'public' and d.objid is null
        and has_function_privilege('anon', p.oid, 'execute')),
    '{}'::text[],
    'anon cannot execute any project function in public');

-- [7] anon holds no privilege on any public table or view
select ok(not exists (
    select 1 from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon'),
    'anon has no table / view privileges in public');

-- [8] service-role entry points are not executable by signed-in users
select is(
    (select coalesce(array_agg(p.proname::text order by 1), '{}')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('backfill_category_field_matches', 'backfill_filename_labels', 'claim_intake_retries',
                          'claim_processing_jobs', 'claim_report_send', 'complete_processing_job',
                          'complete_report_send', 'drain_authorize_upload', 'drain_check', 'drain_finish',
                          'drain_post_message', 'drain_report_outbox', 'drain_status', 'enqueue_reprocessing',
                          'escalate_stuck_intake_retries', 'escalate_unattended_cases', 'evidence_purge_candidates',
                          'fail_report_send', 'intake_config', 'intake_ingest', 'intake_record_failure',
                          'intake_retry_failed', 'ocr_wanted', 'record_field_suggestions', 'record_llm_labels')
        and (has_function_privilege('authenticated', p.oid, 'execute')
             or has_function_privilege('anon', p.oid, 'execute'))),
    '{}'::text[],
    'service-role functions (intake, pipeline, sender, drain, archive, escalation) are closed to API roles');

-- [9] the private schema is not usable by anon
select ok(not has_schema_privilege('anon', 'private', 'usage'), 'anon has no usage on schema private');

-- [10] no policy authorises on user-editable metadata, raw JWT claims or auth.role()
select is(
    (select coalesce(array_agg(schemaname || '.' || tablename || '.' || policyname order by 1), '{}')
       from pg_policies
      where schemaname in ('public', 'storage')
        and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~* '(user_metadata|raw_user_meta_data|auth\.jwt\(|auth\.role\(|current_setting\(.request\.jwt)'),
    '{}'::text[],
    'no RLS policy reads user_metadata / raw JWT claims / auth.role()');

-- [11] role helpers read profiles (server-side), never the JWT
select ok(
    (select bool_and(pg_get_functiondef(p.oid) !~* '(user_metadata|raw_user_meta_data|auth\.jwt\(|request\.jwt)')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname, p.proname) in (('private', 'current_user_role'), ('private', 'sees_all_cases'),
                                       ('private', 'can_manage_case'), ('private', 'office_case_ids'),
                                       ('private', 'field_case_ids'), ('public', 'is_staff'),
                                       ('public', 'is_field'), ('public', 'is_admin'))),
    'role / scope helpers never read JWT claims or user metadata');

-- [12] the role from sign-up comes only from app metadata
select ok(pg_get_functiondef('private.app_role_from_meta(jsonb)'::regprocedure) !~* 'user_meta'
          and pg_get_functiondef('private.handle_new_auth_user()'::regprocedure) ~ 'app_role_from_meta\(new\.raw_app_meta_data\)',
    'new profiles take their role from raw_app_meta_data only');

-- [13] every UPDATE policy has a SELECT (or ALL) policy on the same table for the same role
select is(
    (select coalesce(array_agg(u.tablename || '.' || u.policyname order by 1), '{}')
       from pg_policies u
      where u.schemaname in ('public', 'storage') and u.cmd = 'UPDATE'
        and not exists (select 1 from pg_policies s
                         where s.schemaname = u.schemaname and s.tablename = u.tablename
                           and s.cmd in ('SELECT', 'ALL') and s.roles && u.roles)),
    '{}'::text[],
    'no UPDATE policy without a SELECT policy beside it');

-- [14] every UPDATE / ALL policy in public has a WITH CHECK (else rows can be moved out of scope)
select is(
    (select coalesce(array_agg(tablename || '.' || policyname order by 1), '{}')
       from pg_policies
      where schemaname = 'public' and cmd in ('UPDATE', 'ALL') and with_check is null),
    '{}'::text[],
    'every UPDATE / ALL policy in public has WITH CHECK');

-- [15-16] TRUNCATE bypasses RLS and row triggers (evidence_guard, case_messages_guard). PostgREST never
-- issues it, but signed-in users should not hold it on immutable / audit tables (defence in depth).
select todo('SEC-DB-6: authenticated holds TRUNCATE on immutable and audit tables', 2);
select is(
    (select coalesce(array_agg(t order by t), '{}') from unnest(array['evidence', 'case_messages', 'audit_log',
            'emails', 'email_attachments', 'evidence_labels', 'report_approvals', 'case_status_history']) t
      where has_table_privilege('authenticated', 'public.' || t, 'truncate')),
    '{}'::text[],
    'authenticated cannot TRUNCATE evidence, messages, audit, emails, labels, approvals, status history');
select is(
    (select count(*)::int from information_schema.role_table_grants
      where table_schema = 'public' and grantee = 'authenticated' and privilege_type in ('TRUNCATE', 'TRIGGER')),
    0,
    'authenticated holds no TRUNCATE / TRIGGER privilege on any public table');

select * from finish();
rollback;
