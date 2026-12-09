-- =====================================================================
-- Images and PDFs (2026-12-08/09): reconcile the parallel migrations D80-D84
--
-- The five migrations 20261208200000 (D80 operator delete / office restore), 20261208300000 (D81 insurer files
-- shared with a task), 20261208400000 (D82 task done after an upload), 20261208500000/510000 (D83 compiled PDFs)
-- and 20261208600000 (D84 task intention) were written side by side. Each file stays as written (traceability);
-- this migration redefines the objects where one branch's change has to include another's:
--
--   1. public.v_case_checklist: D80 (a deleted file no longer ticks an item) AND D81 (insurer attachments never
--      count for a field user). 20261208300000 replaced 20261208200000's view and dropped the D80 filter.
--   2. private.task_upload_count(task, user): D82 counts the operator's files on the task; D80 leaves deleted
--      files out (and, by the same rule, withdrawn ones: "a file is in use when withdrawn_at is null and
--      deleted_at is null"). A compiled PDF (D83) is the operator's own file on the task and counts.
--   3. private.compiled_pdf_source_problem(evidence, task, actor): D83's single check gains the D80 reason
--      `deleted` (request_compiled_pdf refuses it; a job whose page was deleted meanwhile skips that page).
--   4. private.wake_pipeline(): D83's version (compiled PDF jobs) plus due / running D77 mail-analysis jobs.
--      Before, a new mail-analysis job only woke the runner when processing_jobs also had work; its per-file
--      label jobs are held while it runs, so it usually waited for the 5-minute sweep.
--
-- Checked and left as they are (see supabase/tests/65_images_pdfs_reconcile.test.sql):
--   - p_evidence_field_shared_r (D81) vs the altered p_evidence_field_r (D80): shared files are insurer
--     attachments (captured_by null), which delete_own_evidence refuses, so they are never deleted.
--   - Compiled PDFs (D83): evidence_guard / evidence_autoflag (D80) accept the insert; captured_by is the
--     requesting operator, so the operator can delete one (D80) and the office restore it; no processing jobs.
--   - create_field_task / save_checklist_template (D84 wrappers) and complete_field_task (D82): no other branch
--     changed those signatures; complete_field_task keeps D82's body.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Checklist ticks: D80 + D81
-- ---------------------------------------------------------------------
create or replace view public.v_case_checklist with (security_invoker = true) as
select i.id as checklist_item_id,
       t.case_id,
       i.task_id,
       i."position",
       i.description,
       i.category_id,
       i.is_mandatory,
       i.status,
       (select count(*) from public.evidence e
         where e.case_id = t.case_id
           and e.withdrawn_at is null
           and e.deleted_at is null                                                      -- D80
           and e.relevance <> 'not_relevant'
           and not (e.capture_source = 'email_attachment' and (select public.is_field())) -- D81
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count,
       i.origin,
       i.added_by
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- ---------------------------------------------------------------------
-- 2. "Files on the task" for Mark task done: D82 + D80
-- ---------------------------------------------------------------------
create or replace function private.task_upload_count(p_task_id uuid, p_user_id uuid) returns int
language sql stable security definer set search_path = '' as $$
    select count(*)::int
      from public.evidence e
     where e.task_id = p_task_id and e.captured_by = p_user_id
       and e.withdrawn_at is null and e.deleted_at is null;                              -- D80
$$;
comment on function private.task_upload_count(uuid, uuid) is
    'D82 + D80: files the user sent on the task that are still in use (not withdrawn, not deleted by them).';
revoke all on function private.task_upload_count(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Pages of a compiled PDF: D83 + D80
-- ---------------------------------------------------------------------
-- Reason codes (null = can be a page):
--   not_found    not the actor's file on this task, not from the phone, not in a thread message
--   not_a_photo  a video, audio or document
--   withdrawn    the message was withdrawn
--   deleted      the operator deleted the photo (D80; the office can restore it)
create or replace function private.compiled_pdf_source_problem(p_evidence_id uuid, p_task_id uuid, p_actor uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v public.evidence;
begin
    select * into v from public.evidence e where e.id = p_evidence_id;
    if not found or v.task_id is distinct from p_task_id or v.captured_by is distinct from p_actor
       or v.message_id is null or v.capture_source not in ('camera', 'gallery', 'share') or v.storage_backend <> 'r2' then
        return 'not_found';
    end if;
    if v.evidence_type <> 'photo' then
        return 'not_a_photo';
    end if;
    if v.withdrawn_at is not null then
        return 'withdrawn';
    end if;
    if v.deleted_at is not null then
        return 'deleted';
    end if;
    return null;
end $$;
revoke all on function private.compiled_pdf_source_problem(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Wake the runner: processing jobs, compiled PDF jobs (D83) and mail-analysis jobs (D77)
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
           and not exists (select 1 from public.processing_jobs where status = 'running')
           and not exists (select 1 from public.compiled_pdf_jobs                                   -- D83
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.email_analysis_jobs                                 -- D77
                            where (status = 'queued' and run_after <= now()) or status = 'running') then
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
