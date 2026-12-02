-- =====================================================================
-- Pipeline runner wake-up (2026-12-03)
--
-- The processing pipeline runs as the edge function `pipeline-run` (verify_jwt false; it authenticates the
-- caller by the header `x-pipeline-secret`). The database wakes it; nothing polls from outside.
--
--   1. Extensions: pg_net (async HTTP from SQL; its objects live in schema `net`) and pg_cron (schema `cron`).
--   2. private.pipeline_wake_state: one row holding last_wake_at (debounce). RLS on, no policies, no grants.
--   3. private.wake_pipeline(): POSTs `{}` to the function, with the header x-pipeline-secret. Order of checks,
--      each a cheap early return:
--        a. work: a `queued` job with run_after <= now() (ix_processing_jobs_queue) or a `running` job (stale
--           recovery; ix_processing_jobs_running);
--        b. secrets: Vault names `pipeline_run_url` and `pipeline_run_secret`; either missing / empty -> no-op
--           (local stack and tests). Checked BEFORE the debounce slot, so a missing secret never consumes it;
--        c. debounce: at most one HTTP call per 10 s. The state row is taken with FOR UPDATE SKIP LOCKED: a
--           concurrent caller never waits, it just skips (the holder's request is sent when the holder commits,
--           and the runner then claims every due job, including the skipper's). clock_timestamp(), not now().
--      Everything runs inside BEGIN ... EXCEPTION WHEN OTHERS: a failure is a WARNING (never with the secret)
--      and never fails the caller's insert / update. The exception rolls back the debounce update too, so a
--      failed wake leaves the slot free. A wake whose transaction rolls back is lost with it; the sweep (6)
--      covers that. pg_net queues the request in the caller's transaction and sends it after commit.
--      Executable by nobody but its owner (trigger functions below and pg_cron run as postgres).
--   4. Triggers on public.processing_jobs, statement level:
--        - AFTER INSERT: always wake (new jobs; wake_pipeline still checks for work);
--        - AFTER UPDATE (transition table new_rows): wake only when an updated row is `queued` and due now
--          (job handed back for an immediate retry, D74 video frame re-queue, release_processing_job). The
--          runner's claim (-> running) and completion do not wake.
--   5. public.release_processing_job(job, reason): service role only. The runner hands back a job it claimed
--      but could not finish (function deadline, shutdown): queued again now with attempts unchanged (the claim
--      already counted the attempt, so a job that always overruns ends after max_attempts), or `failed` when
--      attempts >= max_attempts. Not running -> 22023.
--   6. pg_cron job `pipeline-sweep` every 5 minutes: select private.wake_pipeline() (jobs whose backoff ended,
--      stale `running` jobs, lost wakes).
--
-- One-time hosted steps (NOT run by this migration; values never go into git):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/pipeline-run', 'pipeline_run_url');
--   select vault.create_secret('<same value as the function secret PIPELINE_SECRET>', 'pipeline_run_secret');
-- Rotate: set the new PIPELINE_SECRET on the function, then
--   select vault.update_secret((select id from vault.secrets where name = 'pipeline_run_secret'), '<new value>');
-- (same for the URL). Until both secrets exist, wake_pipeline() does nothing.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Extensions
-- ---------------------------------------------------------------------
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- running-job check of wake_pipeline() (already created by 20261128100000_performance; kept idempotent)
create index if not exists ix_processing_jobs_running on public.processing_jobs (locked_at) where status = 'running';

-- ---------------------------------------------------------------------
-- 2. Debounce state
-- ---------------------------------------------------------------------
create table private.pipeline_wake_state (
    id           smallint primary key default 1 check (id = 1),
    last_wake_at timestamptz
);
insert into private.pipeline_wake_state (id, last_wake_at) values (1, null);
alter table private.pipeline_wake_state enable row level security;
revoke all on table private.pipeline_wake_state from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Wake the runner
-- ---------------------------------------------------------------------
create or replace function private.wake_pipeline() returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_url    text;
    v_secret text;
begin
    begin
        -- a. only when there is work
        if not exists (select 1 from public.processing_jobs where status = 'queued' and run_after <= now())
           and not exists (select 1 from public.processing_jobs where status = 'running') then
            return;
        end if;

        -- b. configured? (missing secret: no-op, debounce slot untouched)
        select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'pipeline_run_url' limit 1;
        select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'pipeline_run_secret' limit 1;
        if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
            return;
        end if;

        -- c. debounce: one call per 10 s; never wait for a concurrent caller
        perform 1 from private.pipeline_wake_state
         where id = 1 and (last_wake_at is null or last_wake_at < clock_timestamp() - interval '10 seconds')
           for update skip locked;
        if not found then
            return;
        end if;
        update private.pipeline_wake_state set last_wake_at = clock_timestamp() where id = 1;

        perform net.http_post(
            url := v_url,
            body := '{}'::jsonb,
            headers := jsonb_build_object('content-type', 'application/json', 'x-pipeline-secret', v_secret),
            timeout_milliseconds := 5000);
    exception when others then
        raise warning 'wake_pipeline: %', sqlerrm;
    end;
end $$;
revoke all on function private.wake_pipeline() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Triggers on processing_jobs
-- ---------------------------------------------------------------------
create or replace function private.processing_jobs_wake() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    perform private.wake_pipeline();
    return null;
end $$;
revoke all on function private.processing_jobs_wake() from public, anon, authenticated;

create or replace function private.processing_jobs_wake_on_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if exists (select 1 from new_rows where status = 'queued' and run_after <= now()) then
        perform private.wake_pipeline();
    end if;
    return null;
end $$;
revoke all on function private.processing_jobs_wake_on_update() from public, anon, authenticated;

create trigger trg_processing_jobs_wake_insert after insert on public.processing_jobs
    for each statement execute function private.processing_jobs_wake();
create trigger trg_processing_jobs_wake_update after update on public.processing_jobs
    referencing new table as new_rows
    for each statement execute function private.processing_jobs_wake_on_update();

-- ---------------------------------------------------------------------
-- 5. Runner API: hand back a claimed job (service role only)
-- ---------------------------------------------------------------------
create or replace function public.release_processing_job(p_job_id bigint, p_reason text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.processing_jobs;
begin
    select * into v from public.processing_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' then
        raise exception 'Job % is not running', p_job_id using errcode = '22023';
    end if;
    if v.attempts >= v.max_attempts then
        update public.processing_jobs
           set status = 'failed', last_error = left(coalesce(p_reason, 'released'), 500),
               finished_at = now(), locked_at = null
         where id = p_job_id;
        return 'failed';
    end if;
    update public.processing_jobs
       set status = 'queued', run_after = now(), locked_at = null, locked_by = null,
           last_error = left(p_reason, 500)
     where id = p_job_id;
    return 'queued';
end $$;
revoke all on function public.release_processing_job(bigint, text) from public, anon, authenticated;
grant execute on function public.release_processing_job(bigint, text) to service_role;

-- ---------------------------------------------------------------------
-- 6. Sweep every 5 minutes (idempotent registration)
-- ---------------------------------------------------------------------
select cron.unschedule(jobid) from cron.job where jobname = 'pipeline-sweep';
select cron.schedule('pipeline-sweep', '*/5 * * * *', $$select private.wake_pipeline()$$);
