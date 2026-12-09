-- =====================================================================
-- D83 (2026-12-08), part 2 of 2: an operator compiles a PDF from photos they sent
--
-- A field operator selects photos they already sent on their task (thread bubbles), names the result ("RC copy",
-- "Claim form"), optionally picks a checklist item of the task, and asks for a PDF. The server, not the phone,
-- builds it (the phone may no longer hold the originals; low-end phones): the pipeline runner (pipeline-run,
-- job source `compiled_pdf`) fetches each page (the original for document categories, else the 1024 px copy,
-- else the original), builds an A4 PDF (one photo per page), uploads it to R2 and records it here as new
-- evidence posted into the thread as a message from the operator. Source photos are untouched (rule 2).
--
--   1. public.compiled_pdf_jobs: one row per request (idempotent on client_request_id, the phone's id; it also
--      becomes the client_message_id of the PDF's thread message, so the phone's "Making PDF…" row and the
--      message are the same row). Same status / attempts / run_after / lease semantics as processing_jobs.
--      RLS: the requesting operator reads their own rows; staff in D44 scope read the case's rows. No writes.
--   2. public.evidence_sources (compiled_evidence_id, source_evidence_id, page_no): the pages of a compiled PDF,
--      insert-only. The PDF's SHA-256 is computed on the server (exception to rule 3, D83): its sources keep
--      their device hashes and this list is the integrity link. RLS: staff in scope; field when they can see
--      the compiled file.
--   3. private.compiled_pdf_source_problem(evidence, task, actor): the one place that says whether a file can be
--      a page (own photo of this task, sent from the phone, not withdrawn). Returns null or a reason code;
--      extend it for later states (e.g. a deleted file) without touching the callers.
--   4. public.request_compiled_pdf(task, evidence ids, title, checklist item, client request id): field operator
--      holding the open task; 1-50 photos; title 3-80 characters. public.retry_compiled_pdf(job): the operator's
--      "Try again" on a failed request.
--   5. Runner RPCs (service role only): claim_compiled_pdf_jobs, compiled_pdf_context, release_compiled_pdf_job,
--      complete_compiled_pdf_job (failure / skip), record_compiled_pdf (success: evidence row with capture_source
--      'compiled_pdf', thread message, evidence_sources, operator label from the checklist item's category, job
--      done; atomically).
--   6. private.enqueue_evidence_processing(): a compiled PDF gets no processing jobs (its pages are already
--      labelled; it is never sent to the AI labeller). Redefined; otherwise unchanged.
--   7. private.wake_pipeline(): also wakes the runner when a compiled PDF job is due or running. Redefined;
--      otherwise unchanged from 20261203000000.
-- Pinned by supabase/tests/63_compiled_pdfs.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Jobs
-- ---------------------------------------------------------------------
create table public.compiled_pdf_jobs (
    id                uuid primary key default gen_random_uuid(),
    client_request_id uuid not null unique,
    case_id           uuid not null references public.cases(id),
    task_id           uuid not null references public.tasks(id),
    requested_by      uuid not null references public.profiles(id),
    title             text not null check (char_length(title) between 3 and 80),
    checklist_item_id uuid,                -- task checklist item chosen (no FK: items can be removed, D57)
    source_ids        uuid[] not null check (cardinality(source_ids) between 1 and 50 and array_position(source_ids, null) is null),
    status            public.job_status not null default 'queued',
    attempts          int  not null default 0 check (attempts >= 0),
    max_attempts      int  not null default 3 check (max_attempts between 1 and 10),
    run_after         timestamptz not null default now(),
    locked_at         timestamptz,
    locked_by         text check (char_length(locked_by) <= 100),
    last_error        text check (char_length(last_error) <= 300),
    evidence_id       uuid references public.evidence(id),        -- the compiled PDF once recorded
    message_id        uuid references public.case_messages(id),
    page_count        int check (page_count between 1 and 50),
    skipped           jsonb not null default '[]'::jsonb check (jsonb_typeof(skipped) = 'array'),  -- [{evidence_id, reason}]
    created_at        timestamptz not null default now(),
    started_at        timestamptz,
    finished_at       timestamptz,
    check ((status = 'done') = (evidence_id is not null))
);
create index ix_compiled_pdf_jobs_queue on public.compiled_pdf_jobs (run_after) where status in ('queued', 'running');
create index ix_compiled_pdf_jobs_case on public.compiled_pdf_jobs (case_id);
create index ix_compiled_pdf_jobs_requester on public.compiled_pdf_jobs (requested_by, created_at);
comment on table public.compiled_pdf_jobs is
    'D83: a field operator''s request to compile a PDF from photos they sent on their task (one photo per page), '
    'built by the pipeline runner. Written by request_compiled_pdf() / retry_compiled_pdf() and the runner RPCs only.';

alter table public.compiled_pdf_jobs enable row level security;
create policy p_compiled_pdf_jobs_field_r on public.compiled_pdf_jobs for select to authenticated
    using ((select public.is_field()) and requested_by = (select auth.uid()));
create policy p_compiled_pdf_jobs_staff_r on public.compiled_pdf_jobs for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
comment on policy p_compiled_pdf_jobs_field_r on public.compiled_pdf_jobs is 'D83: the requesting operator (status of their own requests)';
comment on policy p_compiled_pdf_jobs_staff_r on public.compiled_pdf_jobs is 'D83: office in D44 scope, orchestrator, admin';
revoke all on table public.compiled_pdf_jobs from anon, public, authenticated;
grant select on table public.compiled_pdf_jobs to authenticated;
grant select, insert, update on table public.compiled_pdf_jobs to service_role;

-- ---------------------------------------------------------------------
-- 2. Sources of a compiled PDF
-- ---------------------------------------------------------------------
create table public.evidence_sources (
    compiled_evidence_id uuid not null references public.evidence(id),
    source_evidence_id   uuid not null references public.evidence(id),
    page_no              int  not null check (page_no between 1 and 50),
    case_id              uuid not null references public.cases(id),
    variant              text not null check (variant in ('original', 'w1024', 'w1600')),   -- which bytes the page shows
    created_at           timestamptz not null default now(),
    primary key (compiled_evidence_id, page_no),
    unique (compiled_evidence_id, source_evidence_id),
    check (compiled_evidence_id <> source_evidence_id)
);
create index ix_evidence_sources_source on public.evidence_sources (source_evidence_id);
comment on table public.evidence_sources is
    'D83: pages of a compiled PDF (evidence with capture_source compiled_pdf): which source photo is on which page. '
    'The PDF''s hash is computed on the server; the sources keep their device hashes, and this list is the integrity '
    'link. Insert-only, written by record_compiled_pdf().';

create or replace function private.evidence_sources_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op <> 'INSERT' then
        raise exception 'The pages of a compiled PDF cannot be changed' using errcode = '42501';
    end if;
    new.created_at := now();
    return new;
end $$;
create trigger trg_evidence_sources_guard before insert or update or delete on public.evidence_sources
    for each row execute function private.evidence_sources_guard();
revoke all on function private.evidence_sources_guard() from public, anon, authenticated;

alter table public.evidence_sources enable row level security;
create policy p_evidence_sources_staff_r on public.evidence_sources for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
-- field: the rows of a compiled file the operator can see (evidence RLS applies inside the subquery)
create policy p_evidence_sources_field_r on public.evidence_sources for select to authenticated
    using ((select public.is_field()) and exists (select 1 from public.evidence e where e.id = compiled_evidence_id));
revoke all on table public.evidence_sources from anon, public, authenticated;
grant select on table public.evidence_sources to authenticated;
grant select on table public.evidence_sources to service_role;

-- ---------------------------------------------------------------------
-- 3. Which files can be a page
-- ---------------------------------------------------------------------
-- Null when the file can be a page of a PDF the actor compiles on the task, else a reason code:
--   not_found    no such file, other case / task, not the actor's own file, not sent from the phone
--                (insurer files, staff uploads, compiled PDFs), not in a thread message
--   not_a_photo  a video, audio or document
--   withdrawn    the message was withdrawn
-- Agents adding file states (e.g. a deleted file) extend this function only.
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
    return null;
end $$;
revoke all on function private.compiled_pdf_source_problem(uuid, uuid, uuid) from public, anon, authenticated;

-- Wake the runner (20261203000000); never fails the caller.
create or replace function private.wake_compiled_pdf_runner() returns void
language plpgsql security definer set search_path = '' as $$
begin
    if to_regprocedure('private.wake_pipeline()') is not null then
        execute 'select private.wake_pipeline()';
    end if;
exception when others then
    raise warning 'waking the pipeline runner failed: %', sqlerrm;
end $$;
revoke all on function private.wake_compiled_pdf_runner() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Operator RPCs
-- ---------------------------------------------------------------------
create or replace function public.request_compiled_pdf(
    p_task_id uuid, p_evidence_ids uuid[], p_title text, p_checklist_item_id uuid default null,
    p_client_request_id uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := (select auth.uid());
    v_job   public.compiled_pdf_jobs;
    v_task  public.tasks;
    v_title text;
    v_n     int := coalesce(cardinality(p_evidence_ids), 0);
    v_id    uuid;
    v_i     int;
    v_why   text;
begin
    if v_uid is null or not public.is_field() then
        raise exception 'Only field operators can make a PDF from their photos' using errcode = '42501';
    end if;
    if p_client_request_id is null then
        raise exception 'client_request_id is required' using errcode = '22023';
    end if;
    select * into v_job from public.compiled_pdf_jobs j where j.client_request_id = p_client_request_id;
    if found then
        if v_job.requested_by is distinct from v_uid then
            raise exception 'client_request_id is already used' using errcode = '42501';
        end if;
        return v_job.id;                                     -- retry of a stored request (rule 6)
    end if;
    if exists (select 1 from public.case_messages m where m.client_message_id = p_client_request_id) then
        raise exception 'client_request_id is already used' using errcode = '23505';
    end if;

    v_title := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
    if char_length(v_title) not between 3 and 80 then
        raise exception 'The PDF name must be 3 to 80 characters' using errcode = '22023';
    end if;
    if v_title ~ '[[:cntrl:]]' then
        raise exception 'The PDF name contains control characters' using errcode = '22023';
    end if;
    if v_n not between 1 and 50 then
        raise exception 'Choose 1 to 50 photos' using errcode = '22023';
    end if;
    if array_position(p_evidence_ids, null) is not null then
        raise exception 'A photo id is missing' using errcode = '22023';
    end if;
    if (select count(distinct x) from unnest(p_evidence_ids) x) <> v_n then
        raise exception 'A photo is chosen twice' using errcode = '22023';
    end if;

    select * into v_task from public.tasks t
     where t.id = p_task_id and t.assignee_id = v_uid and t.status in ('pending', 'in_progress');
    if not found then
        raise exception 'You do not hold this task' using errcode = '42501';
    end if;
    if exists (select 1 from public.cases c where c.id = v_task.case_id and c.status in ('closed', 'cancelled')) then
        raise exception 'The case is closed' using errcode = '42501';
    end if;
    if p_checklist_item_id is not null
       and not exists (select 1 from public.task_checklist_items c where c.id = p_checklist_item_id and c.task_id = p_task_id) then
        raise exception 'The checklist item is not on this task' using errcode = '22023';
    end if;

    for v_id, v_i in select x, o::int from unnest(p_evidence_ids) with ordinality t (x, o) loop
        v_why := private.compiled_pdf_source_problem(v_id, p_task_id, v_uid);
        if v_why = 'not_found' then
            raise exception 'Photo % is not one of your photos on this task', v_i using errcode = '42501';
        elsif v_why = 'not_a_photo' then
            raise exception 'Photo % is not a photo', v_i using errcode = '22023';
        elsif v_why = 'withdrawn' then
            raise exception 'Photo % was withdrawn', v_i using errcode = '22023';
        elsif v_why is not null then
            raise exception 'Photo % cannot go into a PDF (%)', v_i, v_why using errcode = '22023';
        end if;
    end loop;

    insert into public.compiled_pdf_jobs (client_request_id, case_id, task_id, requested_by, title, checklist_item_id, source_ids)
    values (p_client_request_id, v_task.case_id, p_task_id, v_uid, v_title, p_checklist_item_id, p_evidence_ids)
    returning * into v_job;
    perform private.wake_compiled_pdf_runner();
    return v_job.id;
end $$;
revoke all on function public.request_compiled_pdf(uuid, uuid[], text, uuid, uuid) from public, anon;
grant execute on function public.request_compiled_pdf(uuid, uuid[], text, uuid, uuid) to authenticated;

-- "Try again" on a request that failed for good: queued again with fresh attempts (still the requester's).
create or replace function public.retry_compiled_pdf(p_job_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.compiled_pdf_jobs;
begin
    select * into v from public.compiled_pdf_jobs j where j.id = p_job_id for update;
    if not found or v.requested_by is distinct from (select auth.uid()) or not public.is_field() then
        raise exception 'Not your PDF request' using errcode = '42501';
    end if;
    if v.status in ('queued', 'running') then
        return;                                               -- already on its way
    end if;
    if v.status <> 'failed' then
        raise exception 'Only a PDF that could not be made can be tried again' using errcode = '55000';
    end if;
    update public.compiled_pdf_jobs
       set status = 'queued', attempts = 0, last_error = null, run_after = now(), finished_at = null,
           locked_at = null, locked_by = null, skipped = '[]'::jsonb
     where id = v.id;
    perform private.wake_compiled_pdf_runner();
end $$;
revoke all on function public.retry_compiled_pdf(uuid) from public, anon;
grant execute on function public.retry_compiled_pdf(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 5. Runner API (service role only: EXECUTE granted to service_role)
-- ---------------------------------------------------------------------
create or replace function public.claim_compiled_pdf_jobs(p_limit int, p_worker text, p_lease_minutes int default 5)
returns setof public.compiled_pdf_jobs
language sql security definer set search_path = '' as $$
    with c as (
        select j.id from public.compiled_pdf_jobs j
         where (j.status = 'queued' and j.run_after <= now())
            or (j.status = 'running' and j.locked_at < now() - make_interval(mins => greatest(coalesce(p_lease_minutes, 5), 1)))
         order by j.run_after, j.created_at
         limit least(greatest(coalesce(p_limit, 1), 1), 10)
         for update skip locked
    )
    update public.compiled_pdf_jobs j
       set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = left(p_worker, 100),
           started_at = coalesce(j.started_at, now()), last_error = null
      from c where j.id = c.id
    returning j.*;
$$;

create or replace function private.lock_running_compiled_pdf_job(p_job_id uuid, p_worker text) returns public.compiled_pdf_jobs
language plpgsql security definer set search_path = '' as $$
declare v public.compiled_pdf_jobs;
begin
    select * into v from public.compiled_pdf_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' or v.locked_by is distinct from left(p_worker, 100) then
        raise exception 'Compiled PDF job % is not running for this worker', p_job_id using errcode = '22023';
    end if;
    return v;
end $$;
revoke all on function private.lock_running_compiled_pdf_job(uuid, text) from public, anon, authenticated;

-- Everything the builder needs: the request and, per page in the chosen order, the file, whether it is a
-- document (original embedded, as D73 reports do), its largest viewer copy and whether it can still be used.
create or replace function public.compiled_pdf_context(p_job_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.compiled_pdf_jobs; v_cat text; v_doc boolean;
begin
    select * into v from public.compiled_pdf_jobs where id = p_job_id;
    if not found then
        raise exception 'Compiled PDF job not found' using errcode = 'P0002';
    end if;
    select k.code, k.needs_ocr into v_cat, v_doc
      from public.task_checklist_items i join public.evidence_categories k on k.id = i.category_id
     where i.id = v.checklist_item_id and i.task_id = v.task_id;
    return jsonb_build_object(
        'job', jsonb_build_object('id', v.id, 'case_id', v.case_id, 'task_id', v.task_id, 'title', v.title,
                                  'requested_by', v.requested_by, 'created_at', v.created_at, 'attempts', v.attempts,
                                  'category_code', v_cat),
        'case_status', (select c.status from public.cases c where c.id = v.case_id),
        'pages', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'page_no', s.o, 'evidence_id', e.id,
                       'problem', private.compiled_pdf_source_problem(s.x, v.task_id, v.requested_by),
                       'storage_backend', e.storage_backend, 'storage_path', e.storage_path, 'sha256', e.sha256,
                       'mime_type', e.mime_type, 'size_bytes', e.size_bytes,
                       'captured_at', e.device_captured_at, 'received_at', e.server_received_at,
                       'document', coalesce(v_doc, false) or private.report_photo_needs_ocr(e.id, null),
                       'copy', (select jsonb_build_object('width', d.width, 'storage_path', d.storage_path,
                                                          'sha256', d.sha256, 'size_bytes', d.size_bytes)
                                  from public.evidence_derivatives d
                                 where d.evidence_id = e.id and d.width in (1024, 1600)
                                 order by d.width limit 1))
                   order by s.o)
              from unnest(v.source_ids) with ordinality s (x, o)
              left join public.evidence e on e.id = s.x), '[]'::jsonb));
end $$;

-- Hand a job back before the runner's deadline: queued again at once, the attempt is not charged.
create or replace function public.release_compiled_pdf_job(p_job_id uuid, p_worker text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.compiled_pdf_jobs := private.lock_running_compiled_pdf_job(p_job_id, p_worker);
begin
    update public.compiled_pdf_jobs
       set status = 'queued', attempts = greatest(v.attempts - 1, 0), locked_at = null, locked_by = null, run_after = now()
     where id = v.id;
end $$;

-- Failure or skip. failed: back to the queue with back-off while attempts remain, unless p_final (a reason that
-- another try cannot fix, e.g. too_large / no_pages); skipped: finished (e.g. the case was closed meanwhile).
create or replace function public.complete_compiled_pdf_job(p_job_id uuid, p_worker text, p_status public.job_status,
                                                            p_error text default null, p_final boolean default false,
                                                            p_skipped jsonb default '[]') returns void
language plpgsql security definer set search_path = '' as $$
declare v public.compiled_pdf_jobs := private.lock_running_compiled_pdf_job(p_job_id, p_worker);
begin
    if p_status not in ('failed', 'skipped') then
        raise exception 'Use record_compiled_pdf() for a made PDF; status must be failed or skipped' using errcode = '22023';
    end if;
    if p_status = 'failed' and not coalesce(p_final, false) and v.attempts < v.max_attempts then
        update public.compiled_pdf_jobs
           set status = 'queued', last_error = left(p_error, 300), locked_at = null, locked_by = null,
               run_after = now() + make_interval(mins => power(2, v.attempts)::int)
         where id = v.id;
        return;
    end if;
    update public.compiled_pdf_jobs
       set status = p_status, last_error = left(p_error, 300), finished_at = now(), locked_at = null, locked_by = null,
           skipped = case when jsonb_typeof(p_skipped) = 'array' then p_skipped else '[]'::jsonb end
     where id = v.id;
end $$;

-- Success, atomically: evidence (compiled_pdf), thread message from the operator, pages, label, job done.
-- p_result: {storage_path, sha256, size_bytes, pages: [{page_no, evidence_id, variant}], skipped: [{evidence_id, reason}]}
create or replace function public.record_compiled_pdf(p_job_id uuid, p_worker text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v       public.compiled_pdf_jobs := private.lock_running_compiled_pdf_job(p_job_id, p_worker);
    v_sha   text := p_result ->> 'sha256';
    v_path  text := p_result ->> 'storage_path';
    v_size  bigint;
    v_pages jsonb := p_result -> 'pages';
    v_n     int;
    v_item  uuid;
    v_cat   uuid;
    v_msg   uuid;
    v_ev    uuid;
begin
    if coalesce(v_sha, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if v_path is distinct from ('cases/' || v.case_id || '/tasks/' || v.task_id || '/' || v_sha || '.pdf') then
        raise exception 'storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.pdf' using errcode = '22023';
    end if;
    begin
        v_size := (p_result ->> 'size_bytes')::bigint;
    exception when others then
        v_size := null;
    end;
    if v_size is null or v_size not between 1 and 25 * 1024 * 1024 then
        raise exception 'size_bytes must be 1 byte to 25 MB' using errcode = '22023';
    end if;
    if jsonb_typeof(v_pages) is distinct from 'array' then
        raise exception 'pages must be an array' using errcode = '22023';
    end if;
    v_n := jsonb_array_length(v_pages);
    if v_n not between 1 and cardinality(v.source_ids) then
        raise exception 'A PDF has 1 to % pages', cardinality(v.source_ids) using errcode = '22023';
    end if;
    -- pages: numbered 1..n in order, each a distinct source of the request, a known variant
    if exists (select 1 from jsonb_array_elements(v_pages) with ordinality p (x, o)
                where jsonb_typeof(x) <> 'object' or (x ->> 'page_no') is distinct from o::text
                   or not (coalesce(x ->> 'evidence_id', '') ~ '^[0-9a-f-]{36}$')
                   or not ((x ->> 'evidence_id')::uuid = any (v.source_ids))
                   or coalesce(x ->> 'variant', '') not in ('original', 'w1024', 'w1600'))
       or (select count(distinct x ->> 'evidence_id') from jsonb_array_elements(v_pages) x) <> v_n then
        raise exception 'pages must list sources of the request as page 1..n' using errcode = '22023';
    end if;

    select i.id, i.category_id into v_item, v_cat
      from public.task_checklist_items i where i.id = v.checklist_item_id and i.task_id = v.task_id;

    insert into public.case_messages (case_id, sender_id, kind, body, task_id, client_message_id)
    values (v.case_id, v.requested_by, 'media', null, v.task_id, v.client_request_id)
    returning id into v_msg;

    insert into public.evidence (case_id, task_id, checklist_item_id, message_id, evidence_type, capture_source,
                                 storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by,
                                 original_filename, device_info)
    values (v.case_id, v.task_id, v_item, v_msg, 'document', 'compiled_pdf', 'r2', v_path, 'application/pdf', v_size,
            v_sha, v.requested_by, v.title || '.pdf',
            jsonb_build_object('compiled_pdf_job_id', v.id, 'pages', v_n, 'builder', left(coalesce(p_result ->> 'builder', ''), 60)))
    on conflict (case_id, sha256) where sha256 is not null do nothing
    returning id into v_ev;
    if v_ev is null then
        -- the same bytes are already on the case (a rebuilt PDF is identical): keep that file, no second message
        raise exception 'This PDF is already on the case' using errcode = '23505';
    end if;

    insert into public.evidence_sources (compiled_evidence_id, source_evidence_id, page_no, case_id, variant)
    select v_ev, (x ->> 'evidence_id')::uuid, (x ->> 'page_no')::int, v.case_id, x ->> 'variant'
      from jsonb_array_elements(v_pages) x;

    if v_cat is not null then
        insert into public.evidence_labels (evidence_id, category_id, confidence, source, created_by)
        values (v_ev, v_cat, 1, 'operator', v.requested_by);
    end if;

    update public.compiled_pdf_jobs
       set status = 'done', evidence_id = v_ev, message_id = v_msg, page_count = v_n, finished_at = now(),
           locked_at = null, locked_by = null, last_error = null,
           skipped = case when jsonb_typeof(p_result -> 'skipped') = 'array' then p_result -> 'skipped' else '[]'::jsonb end
     where id = v.id;
    return jsonb_build_object('evidence_id', v_ev, 'message_id', v_msg, 'page_count', v_n);
end $$;

revoke all on function public.claim_compiled_pdf_jobs(int, text, int), public.compiled_pdf_context(uuid),
    public.release_compiled_pdf_job(uuid, text),
    public.complete_compiled_pdf_job(uuid, text, public.job_status, text, boolean, jsonb),
    public.record_compiled_pdf(uuid, text, jsonb)
    from public, anon, authenticated;
grant execute on function public.claim_compiled_pdf_jobs(int, text, int), public.compiled_pdf_context(uuid),
    public.release_compiled_pdf_job(uuid, text),
    public.complete_compiled_pdf_job(uuid, text, public.job_status, text, boolean, jsonb),
    public.record_compiled_pdf(uuid, text, jsonb)
    to service_role;

-- ---------------------------------------------------------------------
-- 6. No processing jobs for a compiled PDF (same as 20261113000100 otherwise)
-- ---------------------------------------------------------------------
create or replace function private.enqueue_evidence_processing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_stages public.processing_stage[];
begin
    if new.capture_source = 'compiled_pdf' then
        return null;                                          -- D83: pages already labelled; never re-labelled
    end if;
    v_stages := case new.evidence_type
        when 'photo'    then array['ocr', 'label', 'field_suggest']::public.processing_stage[]
        when 'document' then array['text_extract', 'ocr', 'label', 'field_suggest']::public.processing_stage[]
        when 'audio'    then array['label']::public.processing_stage[]
        when 'video'    then array['label']::public.processing_stage[]
        else '{}'::public.processing_stage[] end;
    insert into public.processing_jobs (evidence_id, stage)
    select new.id, s from unnest(v_stages) s;
    return null;
end $$;

-- ---------------------------------------------------------------------
-- 7. Wake the runner for compiled PDF jobs too (same as 20261203000000 otherwise)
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
