-- Pipeline runner wake-up (20261203000000_pipeline_runner.sql): pg_net / pg_cron installed; private.wake_pipeline()
-- POSTs to the Vault URL with x-pipeline-secret only when there is work and both secrets exist, at most once per
-- 10 s, and never fails the caller; statement-level triggers on processing_jobs (insert: always; update: only a
-- queued-and-due row); release_processing_job (service role); pg_cron sweep every 5 minutes.
-- Self-contained; rolled back (vault secrets and net.http_request_queue rows included).
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

-- ---------------------------------------------------------------------
-- Fixture (prefix 56): f1 field user, one case, one note evidence (notes get no jobs; jobs inserted directly).
-- ---------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data)
values ('00000000-0000-0000-0000-000000000000','56000000-0000-4000-8000-0000000000f1','authenticated','authenticated',
        null,'919856000001','{"role":"field","full_name":"PR Field 1"}','{}');
insert into public.insurers (id, name, code, tat_days) values ('56100000-0000-4000-8000-000000000001', 'Runner Insurer', 'PRI', 10);
insert into public.cases (id, insurer_id, insurer_claim_no, claim_type)
values ('56300000-0000-4000-8000-000000000001', '56100000-0000-4000-8000-000000000001', 'PR-1', 'motor');
insert into public.evidence (id, case_id, evidence_type, capture_source, note_text, captured_by)
values ('56500000-0000-4000-8000-000000000001', '56300000-0000-4000-8000-000000000001', 'note', 'camera',
        'runner fixture', '56000000-0000-4000-8000-0000000000f1');

-- Other jobs (seed / earlier rows) set aside, so the work check sees only this file's jobs; no secrets yet.
update public.processing_jobs set status = 'done' where status in ('queued', 'running');
delete from vault.secrets where name in ('pipeline_run_url', 'pipeline_run_secret');
update private.pipeline_wake_state set last_wake_at = null where id = 1;

create function pg_temp.as_user(p_uid text) returns void language sql as $$
    select set_config('role', 'authenticated', true),
           set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $$;
-- one label job of the fixture evidence (pipeline version v56-n keeps them unique)
create function pg_temp.job(p_n int) returns bigint language sql as $$
    insert into public.processing_jobs (evidence_id, stage, pipeline_version)
    values ('56500000-0000-4000-8000-000000000001', 'label', 'v56-' || p_n) returning id $$;
create function pg_temp.job_id(p_n int) returns bigint language sql as $$
    select id from public.processing_jobs where evidence_id = '56500000-0000-4000-8000-000000000001' and pipeline_version = 'v56-' || p_n $$;
-- wake requests queued in this transaction for the test URL
create function pg_temp.reqs() returns int language sql as $$
    select count(*)::int from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run' $$;
-- free the debounce slot
create function pg_temp.undebounce() returns void language sql as $$
    update private.pipeline_wake_state set last_wake_at = clock_timestamp() - interval '1 minute' where id = 1 $$;

-- =====================================================================
-- [1-10] Catalog
-- =====================================================================
select ok(exists (select 1 from pg_extension where extname = 'pg_net'), '[1] pg_net installed');
select ok(exists (select 1 from pg_extension where extname = 'pg_cron'), '[2] pg_cron installed');
select is((select prorettype::regtype::text from pg_proc where oid = 'private.wake_pipeline()'::regprocedure), 'void',
    '[3] private.wake_pipeline() exists and returns void');
select ok((select prosecdef from pg_proc where oid = 'private.wake_pipeline()'::regprocedure), '[4] ... security definer');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid = 'private.wake_pipeline()'::regprocedure),
    '[5] ... search_path empty');
-- tgtype bits: 1 row, 2 before, 4 insert, 16 update, 64 instead
select is((select tgtype::int & (1 | 2 | 4 | 16 | 64) from pg_trigger
            where tgrelid = 'public.processing_jobs'::regclass and tgname = 'trg_processing_jobs_wake_insert'), 4,
    '[6] wake trigger: AFTER INSERT FOR EACH STATEMENT');
select is((select tgtype::int & (1 | 2 | 4 | 16 | 64) from pg_trigger
            where tgrelid = 'public.processing_jobs'::regclass and tgname = 'trg_processing_jobs_wake_update'), 16,
    '[7] wake trigger: AFTER UPDATE FOR EACH STATEMENT');
select is((select tgnewtable::text from pg_trigger
            where tgrelid = 'public.processing_jobs'::regclass and tgname = 'trg_processing_jobs_wake_update'), 'new_rows',
    '[8] ... with the transition table new_rows');
select ok((select relrowsecurity from pg_class where oid = 'private.pipeline_wake_state'::regclass)
      and (select count(*) = 1 from private.pipeline_wake_state), '[9] wake state: one row, RLS on');
select ok(exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'ix_processing_jobs_running'),
    '[10] running-job index exists');

-- =====================================================================
-- [11-13] No secrets: inserts work, no request, debounce slot untouched
-- =====================================================================
select lives_ok($$select pg_temp.job(1)$$, '[11] job inserted without secrets');
select is(pg_temp.reqs(), 0, '[12] no request without secrets');
select is((select last_wake_at from private.pipeline_wake_state), null, '[13] debounce slot not consumed');

-- =====================================================================
-- [14-21] With secrets: one request, debounced
-- =====================================================================
select lives_ok($$select vault.create_secret('http://127.0.0.1:9/functions/v1/pipeline-run', 'pipeline_run_url'),
                         vault.create_secret('test-secret-56', 'pipeline_run_secret')$$, '[14] secrets created');
select pg_temp.job(2);
select is(pg_temp.reqs(), 1, '[15] the next insert queues one request');
select is((select method::text || ' ' || url || ' ' || (headers ->> 'x-pipeline-secret') || ' '
                  || (headers ->> 'content-type') || ' ' || convert_from(body, 'UTF8') || ' ' || timeout_milliseconds
             from net.http_request_queue where url = 'http://127.0.0.1:9/functions/v1/pipeline-run'),
    'POST http://127.0.0.1:9/functions/v1/pipeline-run test-secret-56 application/json {} 5000',
    '[16] POST to the URL with x-pipeline-secret, JSON {}, 5 s timeout');
select ok((select last_wake_at > clock_timestamp() - interval '1 minute' from private.pipeline_wake_state),
    '[17] last_wake_at recorded');
select lives_ok($$do $d$ begin for i in 3..42 loop perform pg_temp.job(i); end loop; end $d$ $$,
    '[18] a burst of 40 inserts');
select is(pg_temp.reqs(), 1, '[19] ... still one request (debounced)');
select pg_temp.undebounce();
select pg_temp.job(43);
select is(pg_temp.reqs(), 2, '[20] after 10 s a new insert queues a second request');
select pg_temp.undebounce();
insert into public.processing_jobs (evidence_id, stage, pipeline_version)
values ('56500000-0000-4000-8000-000000000001', 'label', 'v56-44'), ('56500000-0000-4000-8000-000000000001', 'label', 'v56-45');
select is(pg_temp.reqs(), 3, '[21] a multi-row insert queues one request');

-- =====================================================================
-- [22-25] UPDATE trigger: only a queued-and-due row wakes
-- =====================================================================
select pg_temp.undebounce();
update public.processing_jobs set status = 'running', attempts = attempts + 1, locked_at = now(), locked_by = 'w56'
 where id = pg_temp.job_id(1);
select is(pg_temp.reqs(), 3, '[22] claim (-> running) does not wake');
update public.processing_jobs set status = 'queued', run_after = now() + interval '2 minutes', locked_at = null, locked_by = null
 where id = pg_temp.job_id(1);
select is(pg_temp.reqs(), 3, '[23] back to the queue with a backoff does not wake');
update public.processing_jobs set run_after = now() where id = pg_temp.job_id(1);
select is(pg_temp.reqs(), 4, '[24] queued and due now wakes');
update public.processing_jobs set last_error = 'x' where id = pg_temp.job_id(99);
select is(pg_temp.reqs(), 4, '[25] an update of no row does not wake');

-- =====================================================================
-- [26-35] release_processing_job
-- =====================================================================
update public.processing_jobs set status = 'running', attempts = 2, locked_at = now(), locked_by = 'w56',
       started_at = now(), run_after = now() - interval '1 hour'
 where id = pg_temp.job_id(2);
select pg_temp.undebounce();
select is(public.release_processing_job(pg_temp.job_id(2), 'deadline'), 'queued', '[26] running job released -> queued');
select is((select status::text || '/' || attempts || '/' || coalesce(locked_by, '-') || '/' || coalesce(locked_at::text, '-')
                  || '/' || last_error from public.processing_jobs where id = pg_temp.job_id(2)),
    'queued/2/-/-/deadline', '[27] attempts unchanged, lock cleared, reason kept');
select ok((select run_after <= now() and run_after > now() - interval '1 minute' from public.processing_jobs where id = pg_temp.job_id(2)),
    '[28] run_after = now');
select is(pg_temp.reqs(), 5, '[29] the released job wakes the runner');
update public.processing_jobs set status = 'running', attempts = 1, locked_at = now(), locked_by = 'w56'
 where id = pg_temp.job_id(3);
select public.release_processing_job(pg_temp.job_id(3), repeat('r', 600));
select is((select length(last_error) from public.processing_jobs where id = pg_temp.job_id(3)), 500, '[30] reason cut to 500');
update public.processing_jobs set status = 'running', attempts = 5, max_attempts = 5, locked_at = now(), locked_by = 'w56'
 where id = pg_temp.job_id(4);
select is(public.release_processing_job(pg_temp.job_id(4)), 'failed', '[31] at max_attempts -> failed');
select is((select status::text || '/' || attempts || '/' || (finished_at is not null) || '/' || (locked_at is null) || '/' || last_error
             from public.processing_jobs where id = pg_temp.job_id(4)),
    'failed/5/true/true/released', '[32] failed: finished_at set, lock cleared, reason defaults to released');
select throws_ok($$select public.release_processing_job(pg_temp.job_id(5))$$, '22023',
    format('Job %s is not running', pg_temp.job_id(5)), '[33] a queued job cannot be released');
select throws_ok($$select public.release_processing_job(pg_temp.job_id(4))$$, '22023', null, '[34] a failed job cannot be released');
select throws_ok($$select public.release_processing_job(-56)$$, '22023', null, '[35] an unknown job cannot be released');

-- =====================================================================
-- [36-39] Work check
-- =====================================================================
update public.processing_jobs set status = 'done' where status in ('queued', 'running');
-- other job sources wake the runner too (D83 compiled PDFs, D77 mail analysis: 20261208900000)
update public.compiled_pdf_jobs set status = 'done' where status in ('queued', 'running');
update public.email_analysis_jobs set status = 'done' where status in ('queued', 'running');
select pg_temp.undebounce();
select private.wake_pipeline();
select is(pg_temp.reqs(), 5, '[36] no queued / running job: no request');
select ok((select last_wake_at < clock_timestamp() - interval '50 seconds' from private.pipeline_wake_state),
    '[37] ... and the debounce slot is not consumed');
update public.processing_jobs set status = 'queued', run_after = now() + interval '1 hour' where id = pg_temp.job_id(6);
select private.wake_pipeline();
select is(pg_temp.reqs(), 5, '[38] a queued job not yet due: no request');
update public.processing_jobs set status = 'running', locked_at = now() - interval '1 hour', locked_by = 'w56'
 where id = pg_temp.job_id(7);
select private.wake_pipeline();
select is(pg_temp.reqs(), 6, '[39] a running job (stale recovery): request');

-- =====================================================================
-- [40-42] A failing wake never breaks the caller
-- =====================================================================
update private.pipeline_wake_state set last_wake_at = null where id = 1;
alter table private.pipeline_wake_state add constraint t56_fail check (last_wake_at is null);
select lives_ok($$select pg_temp.job(46)$$, '[40] insert succeeds while the wake fails');
select is(pg_temp.reqs(), 6, '[41] ... no request, slot left free');
alter table private.pipeline_wake_state drop constraint t56_fail;
select ok((select prosrc ~* 'exception\s+when\s+others' and prosrc !~* 'warning[^;]*v_secret'
             from pg_proc where oid = 'private.wake_pipeline()'::regprocedure),
    '[42] wake_pipeline catches every error and never logs the secret');

-- =====================================================================
-- [43-50] Privileges
-- =====================================================================
select ok(not has_function_privilege('anon', 'private.wake_pipeline()', 'execute'), '[43] anon cannot wake');
select ok(not has_function_privilege('authenticated', 'private.wake_pipeline()', 'execute'), '[44] authenticated cannot wake');
select ok(not has_function_privilege('authenticated', 'private.processing_jobs_wake()', 'execute')
      and not has_function_privilege('authenticated', 'private.processing_jobs_wake_on_update()', 'execute'),
    '[45] trigger functions closed to authenticated');
select ok(not has_table_privilege('authenticated', 'private.pipeline_wake_state', 'select, update'),
    '[46] wake state closed to authenticated');
select pg_temp.as_user('56000000-0000-4000-8000-0000000000f1');
select throws_ok($$select private.wake_pipeline()$$, '42501', null, '[47] a field user cannot call wake_pipeline');
reset role;
select ok(not has_function_privilege('anon', 'public.release_processing_job(bigint, text)', 'execute'),
    '[48] anon cannot release jobs');
select ok(not has_function_privilege('authenticated', 'public.release_processing_job(bigint, text)', 'execute'),
    '[49] authenticated cannot release jobs');
select ok(has_function_privilege('service_role', 'public.release_processing_job(bigint, text)', 'execute'),
    '[50] service_role can release jobs');

-- =====================================================================
-- [51-52] pg_cron sweep
-- =====================================================================
select is((select count(*)::int from cron.job where jobname = 'pipeline-sweep'), 1, '[51] one pipeline-sweep job');
select ok((select schedule = '*/5 * * * *' and command ~ 'private\.wake_pipeline\(\)' from cron.job where jobname = 'pipeline-sweep'),
    '[52] every 5 minutes, calls private.wake_pipeline()');

select * from finish();
rollback;
