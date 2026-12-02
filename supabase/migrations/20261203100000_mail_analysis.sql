-- =====================================================================
-- D77. Insurer mail analysis (2026-12-03)
--
-- One model pass (Claude Haiku 5.5) per insurer email once it is linked to a case: the mail text plus all its
-- attachments together (in calls of at most 20 files), which
--   a. labels the attachments the file-name rule (filename_rule, D25) left without a label, through
--      record_llm_labels() (same answer format and codes as the per-file labeller), and
--   b. proposes field-work action items for the case (staff-only suggestions, rule 5): the office employee adds
--      chosen ones to a field task's checklist (D57 RPCs) or dismisses them.
--
--   1. public.email_analysis_jobs: one job per (email, case); same status / attempts / run_after / lease semantics
--      as processing_jobs. Enqueued by triggers when an insurer email is linked to a case (emails.case_id set,
--      not internal) and when an email attachment becomes case evidence. After enqueueing the runner is woken
--      (private.wake_pipeline(), when that function exists).
--   2. Label hold: while the mail job of a file is queued or running, the file's queued per-file `label` jobs
--      (also ones queued later: BEFORE INSERT trigger on processing_jobs) have run_after = 'infinity' (not
--      claimable; ocr / field_suggest wait behind them as usual). When the mail job labels the file its label jobs
--      are finished `skipped` (labelled_by_mail_analysis); when the mail job ends without labelling it, the hold is
--      lifted (run_after = now()). Database coordination, no timers; the label stage code is unchanged.
--      mail_analysis_pending(evidence) is for diagnostics; a label job a stage skipped with reason
--      waiting_for_mail_analysis is re-queued when the mail job ends without labelling the file.
--   3. public.mail_field_suggestions: insert-only results (action, reason, category, duplicate of a checklist
--      item, model, prompt version, email); decision set once (added to a task / dismissed, by whom, when).
--      RLS: staff in D44 scope read (private.can_manage_case); nobody else; no direct writes.
--   4. Runner RPCs (service role): claim_email_analysis_jobs, email_analysis_context, record_email_analysis
--      (labels + suggestions + model_calls row, atomically per model call), release_email_analysis_job (hand
--      back before the deadline, attempt not charged), complete_email_analysis_job, enqueue_email_analysis,
--      skip_pending_email_analysis, mail_analysis_pending.
--   5. Staff RPCs: add_mail_suggestion_to_task (through add_task_checklist_item, D57), link_mail_suggestions
--      (after create_field_task(p_items)), dismiss_mail_suggestion.
--   6. model_calls.feature gains 'mail_analysis' (not counted in the text-assist budget, which lists its features).
-- No new enum values. Pinned by supabase/tests/57_mail_analysis.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 6. model_calls feature
-- ---------------------------------------------------------------------
alter table public.model_calls drop constraint model_calls_feature_check;
alter table public.model_calls add constraint model_calls_feature_check
    check (feature in ('label', 'format', 'draft', 'name_match', 'crosscheck', 'mail_analysis'));

-- ---------------------------------------------------------------------
-- 1. Jobs
-- ---------------------------------------------------------------------
create table public.email_analysis_jobs (
    id              bigint generated always as identity primary key,
    email_id        uuid not null references public.emails(id),
    case_id         uuid not null references public.cases(id),
    status          public.job_status not null default 'queued',
    attempts        int  not null default 0 check (attempts >= 0),
    max_attempts    int  not null default 5 check (max_attempts between 1 and 20),
    run_after       timestamptz not null default now(),
    locked_at       timestamptz,
    locked_by       text check (char_length(locked_by) <= 100),
    last_error      text check (char_length(last_error) <= 300),
    calls           int  not null default 0 check (calls >= 0),          -- model calls recorded
    files_sent      uuid[] not null default '{}',                        -- files that went to the model
    files_labelled  uuid[] not null default '{}',                        -- files labelled by this job
    files_skipped   jsonb not null default '[]'::jsonb check (jsonb_typeof(files_skipped) = 'array'),  -- [{evidence_id, reason}]
    suggestions     int  not null default 0 check (suggestions >= 0),
    model           text check (char_length(model) <= 120),
    prompt_version  text check (char_length(prompt_version) <= 60),
    started_at      timestamptz,
    finished_at     timestamptz,
    created_at      timestamptz not null default now(),
    unique (email_id, case_id)
);
create index ix_email_analysis_jobs_queue on public.email_analysis_jobs (run_after) where status in ('queued', 'running');
create index ix_email_analysis_jobs_case on public.email_analysis_jobs (case_id);
comment on table public.email_analysis_jobs is
    'D77: one mail analysis per (insurer email, case): one model pass over the mail text and its attachments that labels '
    'files the file-name rule missed and suggests field-work items. Service role only; staff read the status.';

alter table public.email_analysis_jobs enable row level security;
create policy p_email_analysis_jobs_staff_r on public.email_analysis_jobs for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
revoke all on table public.email_analysis_jobs from anon, public, authenticated;
grant select on table public.email_analysis_jobs to authenticated;
grant select, insert, update on table public.email_analysis_jobs to service_role;

-- ---------------------------------------------------------------------
-- 3. Suggestions
-- ---------------------------------------------------------------------
create table public.mail_field_suggestions (
    id                   uuid primary key default gen_random_uuid(),
    case_id              uuid not null references public.cases(id),
    email_id             uuid not null references public.emails(id),
    job_id               bigint not null references public.email_analysis_jobs(id),
    position             int  not null check (position between 1 and 200),
    action               text not null check (char_length(action) between 3 and 200),   -- = checklist item text limits
    reason               text not null check (char_length(reason) between 3 and 500),
    category_id          uuid references public.evidence_categories(id),
    duplicate_of_item_id uuid references public.checklist_template_items(id),
    dedupe_key           text not null check (dedupe_key ~ '^[0-9a-f]{32}$'),
    model                text not null check (char_length(model) between 1 and 120),
    prompt_version       text not null check (char_length(prompt_version) between 1 and 60),
    created_at           timestamptz not null default now(),
    decision             text check (decision in ('added', 'dismissed')),
    decided_by           uuid references public.profiles(id),
    decided_at           timestamptz,
    task_id              uuid references public.tasks(id),
    checklist_item_id    uuid,                 -- the task checklist item it became (no FK: items can be removed)
    check ((decision is null) = (decided_at is null) and (decision is null) = (decided_by is null)),
    check (decision = 'added' or (task_id is null and checklist_item_id is null)),
    check (decision is distinct from 'added' or task_id is not null),
    unique (job_id, dedupe_key)
);
create index ix_mail_field_suggestions_case on public.mail_field_suggestions (case_id, created_at);
comment on table public.mail_field_suggestions is
    'D77: field-work action items suggested by the model from an insurer email (staff only, rule 4 / 5). Inserted only '
    'by record_email_analysis(); never edited; decision (added / dismissed) set once by the office.';
comment on column public.mail_field_suggestions.duplicate_of_item_id is
    'D77: the checklist item (standard or extra) of a checklist offered for the case that the suggestion repeats, per the model';

-- Insert-only, decision set once, never deleted (also for the service role).
create or replace function private.mail_field_suggestions_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Suggestions cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
        new.created_at := now();
        if new.decision is not null or new.decided_by is not null or new.decided_at is not null
           or new.task_id is not null or new.checklist_item_id is not null then
            raise exception 'A new suggestion has no decision' using errcode = '22023';
        end if;
        return new;
    end if;
    if old.decision is not null then
        raise exception 'This suggestion was already decided' using errcode = '55000';
    end if;
    if (to_jsonb(new) - array['decision', 'decided_by', 'decided_at', 'task_id', 'checklist_item_id'])
       is distinct from (to_jsonb(old) - array['decision', 'decided_by', 'decided_at', 'task_id', 'checklist_item_id']) then
        raise exception 'Suggestions cannot be edited' using errcode = '42501';
    end if;
    new.decided_at := now();
    return new;
end $$;
create trigger trg_mail_field_suggestions_guard before insert or update or delete on public.mail_field_suggestions
    for each row execute function private.mail_field_suggestions_guard();
revoke all on function private.mail_field_suggestions_guard() from public, anon, authenticated;

alter table public.mail_field_suggestions enable row level security;
create policy p_mail_field_suggestions_staff_r on public.mail_field_suggestions for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
comment on policy p_mail_field_suggestions_staff_r on public.mail_field_suggestions is
    'D77: office in D44 scope, orchestrator, admin; never field users (rule 4)';
revoke all on table public.mail_field_suggestions from anon, public, authenticated;
grant select on table public.mail_field_suggestions to authenticated;
grant select, insert, update on table public.mail_field_suggestions to service_role;

-- ---------------------------------------------------------------------
-- 2. Enqueue and label hold
-- ---------------------------------------------------------------------
-- Email attachment files of an email on a case.
create or replace function private.mail_job_files(p_email_id uuid, p_case_id uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
    select e.id from public.evidence e join public.email_attachments a on a.id = e.email_attachment_id
     where a.email_id = p_email_id and e.case_id = p_case_id and e.capture_source = 'email_attachment';
$$;

-- Hold the queued per-file label jobs of the job's files that have no active label (idempotent).
create or replace function private.hold_mail_label_jobs(p_email_id uuid, p_case_id uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
    update public.processing_jobs j set run_after = 'infinity'
     where j.stage = 'label' and j.status = 'queued' and j.run_after <> 'infinity'
       and j.evidence_id in (select private.mail_job_files(p_email_id, p_case_id))
       and not exists (select 1 from public.evidence_labels l where l.evidence_id = j.evidence_id and l.is_active);
    get diagnostics v_n = row_count;
    return v_n;
end $$;

-- After the mail job: a file it labelled -> its label job skipped; any other file -> hold lifted, and a label job
-- that the label stage skipped while waiting goes back to the queue (when the file still has no active label).
create or replace function private.release_mail_label_jobs(p_job_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.email_analysis_jobs;
begin
    select * into v from public.email_analysis_jobs where id = p_job_id;
    if not found then return; end if;
    update public.processing_jobs j
       set status = 'skipped', last_error = 'labelled_by_mail_analysis', finished_at = now(), run_after = now()
     where j.stage = 'label' and j.status = 'queued' and j.evidence_id = any (v.files_labelled);
    update public.processing_jobs j set run_after = now()
     where j.stage = 'label' and j.status = 'queued' and j.run_after = 'infinity'
       and j.evidence_id in (select private.mail_job_files(v.email_id, v.case_id))
       and not (j.evidence_id = any (v.files_labelled));
    update public.processing_jobs j
       set status = 'queued', run_after = now(), finished_at = null, locked_at = null, locked_by = null
     where j.stage = 'label' and j.status = 'skipped' and j.last_error = 'waiting_for_mail_analysis'
       and j.evidence_id in (select private.mail_job_files(v.email_id, v.case_id))
       and not exists (select 1 from public.evidence_labels l where l.evidence_id = j.evidence_id and l.is_active);
end $$;

-- Wake the runner when it exists (created by 20261203000000; this migration works without it).
create or replace function private.wake_mail_runner() returns void
language plpgsql security definer set search_path = '' as $$
begin
    if to_regprocedure('private.wake_pipeline()') is not null then
        execute 'select private.wake_pipeline()';
    end if;
exception when others then
    raise warning 'waking the pipeline runner failed: %', sqlerrm;
end $$;

-- Insert the job (once per email and case), hold the label jobs, wake the runner when the job is new.
create or replace function private.enqueue_mail_analysis(p_email_id uuid, p_case_id uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_new boolean := false;
begin
    insert into public.email_analysis_jobs (email_id, case_id) values (p_email_id, p_case_id)
    on conflict (email_id, case_id) do nothing
    returning id into v_id;
    if v_id is not null then
        v_new := true;
    else
        select j.id into v_id from public.email_analysis_jobs j where j.email_id = p_email_id and j.case_id = p_case_id;
    end if;
    if exists (select 1 from public.email_analysis_jobs j where j.id = v_id and j.status in ('queued', 'running')) then
        perform private.hold_mail_label_jobs(p_email_id, p_case_id);
    end if;
    if v_new then
        perform private.wake_mail_runner();
    end if;
    return v_id;
end $$;

-- Trigger on emails: linked to a case (insert with case_id or case_id set later), insurer mail only.
create or replace function private.emails_mail_analysis_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    begin
        if new.case_id is not null and not new.is_internal and new.status <> 'ignored'
           and (tg_op = 'INSERT' or old.case_id is distinct from new.case_id) then
            perform private.enqueue_mail_analysis(new.id, new.case_id);
        end if;
    exception when others then
        raise warning 'mail analysis enqueue for email % failed: %', new.id, sqlerrm;
    end;
    return null;
end $$;
create trigger trg_emails_mail_analysis after insert or update of case_id on public.emails
    for each row execute function private.emails_mail_analysis_trg();

-- Trigger on evidence: an email attachment became case evidence (fires after trg_evidence_enqueue and
-- trg_evidence_filename_label: alphabetical order, so the label job exists and rule labels are in place).
create or replace function private.evidence_mail_analysis_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_email uuid; v_internal boolean;
begin
    begin
        select a.email_id, m.is_internal into v_email, v_internal
          from public.email_attachments a join public.emails m on m.id = a.email_id
         where a.id = new.email_attachment_id;
        if v_email is not null and not coalesce(v_internal, false) then
            perform private.enqueue_mail_analysis(v_email, new.case_id);
        end if;
    exception when others then
        raise warning 'mail analysis enqueue for evidence % failed: %', new.id, sqlerrm;
    end;
    return null;
end $$;
create trigger trg_evidence_mail_analysis after insert on public.evidence
    for each row when (new.capture_source = 'email_attachment' and new.email_attachment_id is not null)
    execute function private.evidence_mail_analysis_trg();

-- A label job queued later for a file whose mail analysis is still pending (e.g. enqueue_reprocessing) is held too.
create or replace function private.processing_jobs_mail_hold_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if exists (select 1 from public.evidence e
                 join public.email_attachments a on a.id = e.email_attachment_id
                 join public.email_analysis_jobs j on j.email_id = a.email_id and j.case_id = e.case_id
                where e.id = new.evidence_id and e.capture_source = 'email_attachment' and j.status in ('queued', 'running'))
       and not exists (select 1 from public.evidence_labels l where l.evidence_id = new.evidence_id and l.is_active) then
        new.run_after := 'infinity';
    end if;
    return new;
end $$;
create trigger trg_processing_jobs_mail_hold before insert on public.processing_jobs
    for each row when (new.stage = 'label' and new.status = 'queued')
    execute function private.processing_jobs_mail_hold_trg();

revoke all on function private.processing_jobs_mail_hold_trg() from public, anon, authenticated;
revoke all on function private.mail_job_files(uuid, uuid), private.hold_mail_label_jobs(uuid, uuid),
    private.release_mail_label_jobs(bigint), private.wake_mail_runner(), private.enqueue_mail_analysis(uuid, uuid),
    private.emails_mail_analysis_trg(), private.evidence_mail_analysis_trg()
    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Runner API (service role only: EXECUTE granted to service_role; a definer cannot test current_user)
-- ---------------------------------------------------------------------
-- Claim queued jobs that are due, and running jobs whose lease ran out (a runner that died).
create or replace function public.claim_email_analysis_jobs(p_limit int, p_worker text, p_lease_minutes int default 15)
returns setof public.email_analysis_jobs
language sql security definer set search_path = '' as $$
    with c as (
        select j.id from public.email_analysis_jobs j
         where (j.status = 'queued' and j.run_after <= now())
            or (j.status = 'running' and j.locked_at < now() - make_interval(mins => greatest(coalesce(p_lease_minutes, 15), 1)))
         order by j.run_after, j.id
         limit least(greatest(coalesce(p_limit, 1), 1), 20)
         for update skip locked
    )
    update public.email_analysis_jobs j
       set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = left(p_worker, 100),
           started_at = coalesce(j.started_at, now()), last_error = null
      from c where j.id = c.id
    returning j.*;
$$;

create or replace function private.lock_running_mail_job(p_job_id bigint, p_worker text) returns public.email_analysis_jobs
language plpgsql security definer set search_path = '' as $$
declare v public.email_analysis_jobs;
begin
    select * into v from public.email_analysis_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' or v.locked_by is distinct from left(p_worker, 100) then
        raise exception 'Mail analysis job % is not running for this worker', p_job_id using errcode = '22023';
    end if;
    return v;
end $$;
revoke all on function private.lock_running_mail_job(bigint, text) from public, anon, authenticated;

-- Hand a job back before the runner's deadline: queued again at once, the attempt is not charged.
create or replace function public.release_email_analysis_job(p_job_id bigint, p_worker text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.email_analysis_jobs := private.lock_running_mail_job(p_job_id, p_worker);
begin
    update public.email_analysis_jobs
       set status = 'queued', attempts = greatest(v.attempts - 1, 0), locked_at = null, locked_by = null, run_after = now()
     where id = v.id;
end $$;

-- Finish: failed -> back to the queue with back-off while attempts remain; done / skipped / final failure ->
-- finished, and the per-file label jobs are released.
create or replace function public.complete_email_analysis_job(p_job_id bigint, p_worker text, p_status public.job_status,
                                                              p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.email_analysis_jobs := private.lock_running_mail_job(p_job_id, p_worker);
begin
    if p_status = 'failed' and v.attempts < v.max_attempts then
        update public.email_analysis_jobs
           set status = 'queued', last_error = left(p_error, 300), locked_at = null, locked_by = null,
               run_after = now() + make_interval(mins => power(2, v.attempts)::int)
         where id = v.id;
        return;
    end if;
    if p_status not in ('done', 'failed', 'skipped') then
        raise exception 'Final status must be done, failed or skipped' using errcode = '22023';
    end if;
    update public.email_analysis_jobs
       set status = p_status, last_error = left(p_error, 300), finished_at = now(), locked_at = null, locked_by = null
     where id = v.id;
    perform private.release_mail_label_jobs(v.id);
end $$;

-- Everything a model call needs, in one read: mail, case, categories, template sections / fields, the checklist
-- items offered for the case (standard and extra, keyed for the model), and the files with their state.
create or replace function public.email_analysis_context(p_job_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.email_analysis_jobs; c public.cases; m public.emails; v_linked boolean;
begin
    select * into v from public.email_analysis_jobs where id = p_job_id;
    if not found then
        raise exception 'Mail analysis job not found' using errcode = 'P0002';
    end if;
    select * into c from public.cases where id = v.case_id;
    select * into m from public.emails where id = v.email_id;
    v_linked := exists (select 1 from public.case_template_checklists l join public.checklist_templates t
                          on t.id = l.checklist_template_id and t.is_active where l.template_id = c.template_id);
    return jsonb_build_object(
        'job', jsonb_build_object('id', v.id, 'email_id', v.email_id, 'case_id', v.case_id, 'calls', v.calls,
                                  'attempts', v.attempts, 'files_sent', to_jsonb(v.files_sent),
                                  'files_skipped', v.files_skipped),
        'case', jsonb_build_object('id', c.id, 'status', c.status, 'claim_type', c.claim_type, 'template_id', c.template_id),
        'email', jsonb_build_object('subject', m.subject, 'body_text', m.body_text, 'received_at', m.received_at,
                                    'from_domain', split_part(m.from_address::text, '@', 2)),
        'categories', coalesce((select jsonb_agg(jsonb_build_object('code', k.code, 'name', k.name, 'description', k.description)
                                                 order by k.code)
                                  from public.evidence_categories k where k.is_active), '[]'::jsonb),
        'sections', coalesce((select jsonb_agg(jsonb_build_object(
                                  'key', s.key, 'title', s.title,
                                  'categories', coalesce((select jsonb_agg(k.code order by sc.position)
                                                            from public.case_template_section_categories sc
                                                            join public.evidence_categories k on k.id = sc.category_id
                                                           where sc.section_id = s.id), '[]'::jsonb),
                                  'fields', coalesce((select jsonb_agg(jsonb_build_object('key', f.key, 'label', f.label, 'help', f.help_text)
                                                                       order by f.position)
                                                        from public.case_template_fields f where f.section_id = s.id), '[]'::jsonb))
                                  order by s.position)
                                from public.case_template_sections s where s.template_id = c.template_id), '[]'::jsonb),
        'checklist', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'description', i.description,
                                                   'is_extra', i.is_extra, 'category_code', k.code) order by t.name, i.position)
                                 from public.checklist_templates t
                                 join public.checklist_template_items i on i.template_id = t.id
                                 left join public.evidence_categories k on k.id = i.category_id
                                where t.is_active and case when v_linked
                                    then exists (select 1 from public.case_template_checklists l
                                                  where l.template_id = c.template_id and l.checklist_template_id = t.id)
                                    else t.claim_type = c.claim_type and (t.insurer_id is null or t.insurer_id = c.insurer_id) end),
                              '[]'::jsonb),
        'files', coalesce((select jsonb_agg(jsonb_build_object(
                                  'evidence_id', e.id, 'evidence_type', e.evidence_type, 'mime_type', e.mime_type,
                                  'size_bytes', e.size_bytes, 'storage_backend', e.storage_backend,
                                  'storage_path', e.storage_path, 'sha256', e.sha256,
                                  'withdrawn', e.withdrawn_at is not null,
                                  'labels', coalesce((select jsonb_agg(k.code order by k.code) from public.evidence_labels l
                                                       join public.evidence_categories k on k.id = l.category_id
                                                      where l.evidence_id = e.id and l.is_active), '[]'::jsonb))
                                  order by e.server_received_at, e.id)
                             from public.evidence e
                            where e.id in (select private.mail_job_files(v.email_id, v.case_id))), '[]'::jsonb));
end $$;

-- One model call's results, atomically: labels of the files the call labelled (record_llm_labels, only for files
-- of this job that still have no active label; their per-file label job is finished `skipped`), the suggestions
-- (deduplicated per job), the files sent / skipped, and one finished model_calls row.
-- p_result: {model, provider, prompt_version, sent: [evidence id], skipped: [{evidence_id, reason}],
--            labels: [{evidence_id, result: <record_llm_labels result>}],
--            suggestions: [{action, reason, category_code|null, duplicate_of_item_id|null}],
--            usage: {input_tokens, cached_tokens, cache_write_tokens, output_tokens, cost_usd, latency_ms, ok, error_code}}
--            (no `usage`: files skipped before any model call; no model_calls row, calls unchanged)
create or replace function public.record_email_analysis(p_job_id bigint, p_worker text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v        public.email_analysis_jobs := private.lock_running_mail_job(p_job_id, p_worker);
    v_files  uuid[] := array(select private.mail_job_files(v.email_id, v.case_id));
    v_model  text := nullif(btrim(coalesce(p_result->>'model', '')), '');
    v_prompt text := nullif(btrim(coalesce(p_result->>'prompt_version', '')), '');
    v_sent   uuid[];
    v_ev     uuid;
    v_item   jsonb;
    v_labelled uuid[] := '{}';
    v_skipped jsonb := '[]'::jsonb;
    v_pos    int;
    v_n      int := 0;
    v_action text;
    v_reason text;
    v_cat    uuid;
    v_dup    uuid;
    v_u      jsonb := coalesce(p_result->'usage', '{}'::jsonb);   -- absent: no model call (skips only)
begin
    if v_model is null or char_length(v_model) > 120 or v_prompt is null or char_length(v_prompt) > 60 then
        raise exception 'model and prompt_version are required' using errcode = '22023';
    end if;
    v_sent := coalesce(array(select jsonb_array_elements_text(coalesce(p_result->'sent', '[]'::jsonb))::uuid), '{}');
    if exists (select 1 from unnest(v_sent) s where not (s = any (v_files))) then
        raise exception 'A file sent is not an attachment of this mail on this case' using errcode = '22023';
    end if;

    -- skipped files (reason: short code)
    for v_item in select x from jsonb_array_elements(coalesce(p_result->'skipped', '[]'::jsonb)) x loop
        v_ev := nullif(v_item->>'evidence_id', '')::uuid;
        if v_ev is null or not (v_ev = any (v_files)) then
            raise exception 'A skipped file is not an attachment of this mail on this case' using errcode = '22023';
        end if;
        if coalesce(v_item->>'reason', '') !~ '^[a-z][a-z0-9_]{1,63}$' then
            raise exception 'Skip reasons are short codes' using errcode = '22023';
        end if;
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('evidence_id', v_ev, 'reason', v_item->>'reason'));
    end loop;

    -- labels: only for files sent in this call that have no active label now (rules first; a person may have
    -- labelled it meanwhile)
    for v_item in select x from jsonb_array_elements(coalesce(p_result->'labels', '[]'::jsonb)) x loop
        v_ev := nullif(v_item->>'evidence_id', '')::uuid;
        if v_ev is null or not (v_ev = any (v_sent)) then
            raise exception 'A labelled file was not sent in this call' using errcode = '22023';
        end if;
        if exists (select 1 from public.evidence_labels l where l.evidence_id = v_ev and l.is_active) then
            continue;
        end if;
        perform public.record_llm_labels(v_ev, v_item->'result', null);
        v_labelled := v_labelled || v_ev;
    end loop;
    if cardinality(v_labelled) > 0 then
        update public.processing_jobs j
           set status = 'skipped', last_error = 'labelled_by_mail_analysis', finished_at = now(), run_after = now()
         where j.stage = 'label' and j.status = 'queued' and j.evidence_id = any (v_labelled);
    end if;

    -- suggestions: same action text (case, spaces and punctuation ignored) once per job
    select coalesce(max(s.position), 0) into v_pos from public.mail_field_suggestions s where s.job_id = v.id;
    for v_item in select x from jsonb_array_elements(coalesce(p_result->'suggestions', '[]'::jsonb)) x loop
        v_action := btrim(regexp_replace(coalesce(v_item->>'action', ''), '\s+', ' ', 'g'));
        v_reason := btrim(regexp_replace(coalesce(v_item->>'reason', ''), '\s+', ' ', 'g'));
        if char_length(v_action) not between 3 and 200 or char_length(v_reason) not between 3 and 500 then
            raise exception 'Suggestion text out of bounds' using errcode = '22023';
        end if;
        v_cat := null;
        if nullif(v_item->>'category_code', '') is not null then
            select k.id into v_cat from public.evidence_categories k where k.code = v_item->>'category_code' and k.is_active;
            if v_cat is null then
                raise exception 'Unknown category: %', v_item->>'category_code' using errcode = '22023';
            end if;
        end if;
        v_dup := nullif(v_item->>'duplicate_of_item_id', '')::uuid;
        if v_dup is not null and not exists (select 1 from public.checklist_template_items i where i.id = v_dup) then
            raise exception 'Unknown checklist item' using errcode = '22023';
        end if;
        insert into public.mail_field_suggestions (case_id, email_id, job_id, position, action, reason, category_id,
                                                   duplicate_of_item_id, dedupe_key, model, prompt_version)
        values (v.case_id, v.email_id, v.id, v_pos + v_n + 1, v_action, v_reason, v_cat, v_dup,
                md5(btrim(regexp_replace(lower(v_action), '[^[:alnum:]]+', ' ', 'g'))), v_model, v_prompt)
        on conflict (job_id, dedupe_key) do nothing;
        if found then v_n := v_n + 1; end if;
    end loop;

    -- a record without `usage` only notes files skipped before any call (no model call, no usage row)
    if p_result ? 'usage' then
    insert into public.model_calls (feature, case_id, user_id, provider, model, prompt_version, input_tokens, cached_tokens,
                                    cache_write_tokens, output_tokens, cost_usd, latency_ms, ok, error_code, evidence_refs,
                                    finished_at)
    values ('mail_analysis', v.case_id, null, left(nullif(p_result->>'provider', ''), 60), v_model, v_prompt,
            (v_u->>'input_tokens')::int, (v_u->>'cached_tokens')::int, (v_u->>'cache_write_tokens')::int,
            (v_u->>'output_tokens')::int, (v_u->>'cost_usd')::numeric, (v_u->>'latency_ms')::int,
            coalesce((v_u->>'ok')::boolean, true), nullif(v_u->>'error_code', ''), to_jsonb(v_sent), now());
    end if;

    update public.email_analysis_jobs
       set calls = calls + case when p_result ? 'usage' then 1 else 0 end,
           files_sent = array(select distinct x from unnest(files_sent || v_sent) x),
           files_labelled = array(select distinct x from unnest(files_labelled || v_labelled) x),
           files_skipped = files_skipped || v_skipped,
           suggestions = suggestions + v_n, model = v_model, prompt_version = v_prompt
     where id = v.id;
    return jsonb_build_object('labelled', cardinality(v_labelled), 'suggestions', v_n);
end $$;

-- Is the file waiting for its mail analysis? (label stage: skip instead of calling the model a second time)
create or replace function public.mail_analysis_pending(p_evidence_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.evidence e
                     join public.email_attachments a on a.id = e.email_attachment_id
                     join public.email_analysis_jobs j on j.email_id = a.email_id and j.case_id = e.case_id
                    where e.id = p_evidence_id and e.capture_source = 'email_attachment'
                      and j.status in ('queued', 'running'));
$$;

-- Operations: analyse an email again later or for the first time (e.g. mails linked before D77). Returns the job id.
create or replace function public.enqueue_email_analysis(p_email_id uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare m public.emails;
begin
    select * into m from public.emails where id = p_email_id;
    if not found or m.case_id is null or m.is_internal then
        raise exception 'Only an insurer email linked to a case can be analysed' using errcode = '22023';
    end if;
    return private.enqueue_mail_analysis(m.id, m.case_id);
end $$;

-- Operations: mail analysis switched off for good while labelling stays on -> finish the pending jobs as skipped
-- and release their files to the per-file labeller.
create or replace function public.skip_pending_email_analysis(p_reason text default 'mail_analysis_off') returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
    for r in select j.id from public.email_analysis_jobs j where j.status = 'queued' for update skip locked loop
        update public.email_analysis_jobs
           set status = 'skipped', last_error = left(coalesce(p_reason, 'mail_analysis_off'), 300), finished_at = now()
         where id = r.id;
        perform private.release_mail_label_jobs(r.id);
        v_n := v_n + 1;
    end loop;
    return v_n;
end $$;

revoke all on function public.claim_email_analysis_jobs(int, text, int), public.release_email_analysis_job(bigint, text),
    public.complete_email_analysis_job(bigint, text, public.job_status, text), public.email_analysis_context(bigint),
    public.record_email_analysis(bigint, text, jsonb), public.mail_analysis_pending(uuid),
    public.enqueue_email_analysis(uuid), public.skip_pending_email_analysis(text)
    from public, anon, authenticated;
grant execute on function public.claim_email_analysis_jobs(int, text, int), public.release_email_analysis_job(bigint, text),
    public.complete_email_analysis_job(bigint, text, public.job_status, text), public.email_analysis_context(bigint),
    public.record_email_analysis(bigint, text, jsonb), public.mail_analysis_pending(uuid),
    public.enqueue_email_analysis(uuid), public.skip_pending_email_analysis(text)
    to service_role;

-- ---------------------------------------------------------------------
-- 5. Staff decisions
-- ---------------------------------------------------------------------
-- Lock an undecided suggestion the caller may manage.
create or replace function private.lock_open_mail_suggestion(p_suggestion_id uuid) returns public.mail_field_suggestions
language plpgsql security definer set search_path = '' as $$
declare s public.mail_field_suggestions;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can act on suggestions' using errcode = '42501';
    end if;
    select * into s from public.mail_field_suggestions x where x.id = p_suggestion_id for update;
    if not found or not private.can_manage_case(s.case_id) then
        raise exception 'Suggestion not found' using errcode = 'P0002';
    end if;
    if s.decision is not null then
        raise exception 'This suggestion was already %', s.decision using errcode = '55000';
    end if;
    return s;
end $$;
revoke all on function private.lock_open_mail_suggestion(uuid) from public, anon, authenticated;

-- Add a suggestion to an open task of the same case as a checklist item (add_task_checklist_item: thread message
-- and audit as for any added item). When it repeats an extra item of a checklist offered for the case that is not
-- on the task yet, that item is added (origin extra); otherwise a custom item (origin office). The office may
-- edit the text and category before adding. Returns the new checklist item id.
create or replace function public.add_mail_suggestion_to_task(
    p_suggestion_id uuid, p_task_id uuid, p_description text default null, p_category_id uuid default null,
    p_is_mandatory boolean default false)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    s      public.mail_field_suggestions := private.lock_open_mail_suggestion(p_suggestion_id);
    v_case uuid;
    v_src  uuid;
    v_item uuid;
begin
    select t.case_id into v_case from public.tasks t where t.id = p_task_id;
    if v_case is distinct from s.case_id then
        raise exception 'Choose a task of the same case' using errcode = '22023';
    end if;
    if s.duplicate_of_item_id is not null then
        if exists (select 1 from public.task_checklist_items i
                    where i.task_id = p_task_id and i.source_template_item_id = s.duplicate_of_item_id) then
            raise exception 'This item is already on the task' using errcode = '22023';
        end if;
        select i.id into v_src from public.checklist_template_items i where i.id = s.duplicate_of_item_id and i.is_extra;
    end if;
    v_item := public.add_task_checklist_item(p_task_id,
        coalesce(nullif(btrim(coalesce(p_description, '')), ''), s.action),
        coalesce(p_category_id, s.category_id), coalesce(p_is_mandatory, false), v_src);
    update public.mail_field_suggestions
       set decision = 'added', decided_by = (select auth.uid()), task_id = p_task_id, checklist_item_id = v_item
     where id = s.id;
    return v_item;
end $$;

-- After create_field_task(p_items): record which items of the new task came from which suggestions.
-- p_links: [{suggestion_id, checklist_item_id}]; each item must be on the task and added by the caller.
create or replace function public.link_mail_suggestions(p_task_id uuid, p_links jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_link jsonb; s public.mail_field_suggestions; v_item uuid; v_n int := 0; v_case uuid;
begin
    if jsonb_typeof(p_links) is distinct from 'array' or jsonb_array_length(p_links) > 60 then
        raise exception 'Links must be an array of at most 60 entries' using errcode = '22023';
    end if;
    select t.case_id into v_case from public.tasks t where t.id = p_task_id;
    for v_link in select x from jsonb_array_elements(p_links) x loop
        s := private.lock_open_mail_suggestion(nullif(v_link->>'suggestion_id', '')::uuid);
        if v_case is distinct from s.case_id then
            raise exception 'Choose a task of the same case' using errcode = '22023';
        end if;
        v_item := nullif(v_link->>'checklist_item_id', '')::uuid;
        if not exists (select 1 from public.task_checklist_items i
                        where i.id = v_item and i.task_id = p_task_id and i.added_by = (select auth.uid())
                          and i.origin in ('office', 'extra')) then
            raise exception 'The checklist item is not one you added to this task' using errcode = '22023';
        end if;
        update public.mail_field_suggestions
           set decision = 'added', decided_by = (select auth.uid()), task_id = p_task_id, checklist_item_id = v_item
         where id = s.id;
        v_n := v_n + 1;
    end loop;
    return v_n;
end $$;

create or replace function public.dismiss_mail_suggestion(p_suggestion_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.mail_field_suggestions := private.lock_open_mail_suggestion(p_suggestion_id);
begin
    update public.mail_field_suggestions set decision = 'dismissed', decided_by = (select auth.uid()) where id = s.id;
end $$;

revoke all on function public.add_mail_suggestion_to_task(uuid, uuid, text, uuid, boolean),
    public.link_mail_suggestions(uuid, jsonb), public.dismiss_mail_suggestion(uuid) from public, anon;
grant execute on function public.add_mail_suggestion_to_task(uuid, uuid, text, uuid, boolean),
    public.link_mail_suggestions(uuid, jsonb), public.dismiss_mail_suggestion(uuid) to authenticated;
