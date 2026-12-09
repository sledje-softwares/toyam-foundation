-- =====================================================================
-- D81 Insurer mail files shared with the operator of a field task (2026-12-08)
--
-- Amends rule 4: a field operator sees the insurer mail attachments (evidence with capture_source
-- 'email_attachment') that the office chose for one of their tasks, and nothing else of the mail: never the
-- email row, its text or headers, its other attachments, extractions or OCR text. For a shared file the
-- operator sees what they see of their own files: the evidence row, its copies, its active labels with the AI
-- description, categories, transcript and AI-read details (v_field_evidence_labels, D54 / D56 / D78).
--
--   1. task_shared_files: one row per (task, file) share; append-only history. Sharing again after an unshare
--      adds a new row. Only unshared_at / unshared_by are set, once; rows are never deleted.
--   2. private.field_shared_evidence_ids(): the files shared with the caller through a task they hold that is
--      not cancelled. A reassigned task moves its shares to the new operator (the share belongs to the task);
--      the previous operator loses them at once (their D43 late-upload hold does not need insurer files).
--      A completed task keeps its shares readable (the case stays under Completed on the phone).
--   3. Field read policy on evidence (own policy, OR-ed with p_evidence_field_r) and on Storage bucket
--      email-raw (attachment objects of shared files only, never the raw mail). Copies, labels view, processing
--      state and comments follow from evidence RLS as before.
--   4. v_case_checklist: a field user's evidence_count leaves insurer attachments out, so a shared file never
--      ticks the operator's checklist (as before D81, when they could not see them).
--   5. share_task_files() / unshare_task_files(): staff in D44 scope; share only to an open task, only images
--      and PDFs of insurer mails of the task's case; audit rows TASK_FILES_SHARED / TASK_FILES_UNSHARED.
-- Pinned by supabase/tests/61_task_shared_files.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.task_shared_files (
    id           uuid primary key default gen_random_uuid(),
    task_id      uuid not null references public.tasks(id),
    case_id      uuid not null references public.cases(id),
    evidence_id  uuid not null references public.evidence(id),
    shared_by    uuid references public.profiles(id) on delete set null,
    shared_at    timestamptz not null default now(),
    unshared_by  uuid references public.profiles(id) on delete set null,
    unshared_at  timestamptz,
    check (unshared_by is null or unshared_at is not null)
);
create unique index ux_task_shared_files_active on public.task_shared_files (task_id, evidence_id) where unshared_at is null;
create index ix_task_shared_files_evidence on public.task_shared_files (evidence_id) where unshared_at is null;
create index ix_task_shared_files_case on public.task_shared_files (case_id, shared_at);
comment on table public.task_shared_files is
    'D81: insurer mail attachments the office shared with the operator of a field task (Case info on the phone). '
    'Append-only history: written only by share_task_files() / unshare_task_files(); unshared_at set once; never deleted.';
comment on column public.task_shared_files.unshared_at is 'D81: set once when the office stops sharing; the operator no longer sees the file.';

-- Insert by the RPCs only; afterwards only the unshare columns, once; never deleted (also for the service role).
create or replace function private.task_shared_files_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Shared file records cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
        new.shared_at := now();
        if new.unshared_at is not null or new.unshared_by is not null then
            raise exception 'A new share is not unshared' using errcode = '22023';
        end if;
        return new;
    end if;
    if old.unshared_at is not null then
        raise exception 'This file was already unshared' using errcode = '55000';
    end if;
    if (to_jsonb(new) - array['unshared_at', 'unshared_by']) is distinct from (to_jsonb(old) - array['unshared_at', 'unshared_by']) then
        raise exception 'Shared file records cannot be edited' using errcode = '42501';
    end if;
    if new.unshared_at is not null then
        new.unshared_at := now();
    end if;
    return new;
end $$;
create trigger trg_task_shared_files_guard before insert or update or delete on public.task_shared_files
    for each row execute function private.task_shared_files_guard();
revoke all on function private.task_shared_files_guard() from public, anon, authenticated;

alter table public.task_shared_files enable row level security;
create policy p_task_shared_files_staff_r on public.task_shared_files for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
comment on policy p_task_shared_files_staff_r on public.task_shared_files is
    'D81: office in D44 scope, orchestrator, admin. Field users read the shared evidence rows, not this table.';
revoke all on table public.task_shared_files from anon, public, authenticated;
grant select on table public.task_shared_files to authenticated;
grant select on table public.task_shared_files to service_role;

-- ---------------------------------------------------------------------
-- 2. Field helpers
-- ---------------------------------------------------------------------
-- Files shared with the caller: active share, task held by the caller and not cancelled, file not withdrawn.
create or replace function private.field_shared_evidence_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
    select s.evidence_id
      from public.task_shared_files s
      join public.tasks t on t.id = s.task_id and t.case_id = s.case_id
     where s.unshared_at is null
       and t.assignee_id = (select auth.uid())
       and t.status <> 'cancelled';
$$;
comment on function private.field_shared_evidence_ids() is
    'D81: evidence ids shared with the calling field user through a task they hold (not cancelled).';

create or replace function private.field_can_see_shared_evidence(p_evidence_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.current_user_role() = 'field', false)
       and exists (select 1 from private.field_shared_evidence_ids() x (id) where x.id = p_evidence_id);
$$;
comment on function private.field_can_see_shared_evidence(uuid) is 'D81: is this file shared with the calling field user?';

-- Storage object name of a shared insurer attachment (bucket email-raw): the evidence row and its attachment row
-- name the same object, the path has the attachment's shape (never the raw mail), and the file is shared.
create or replace function private.field_can_read_shared_object(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.current_user_role() = 'field', false)
       and exists (select 1
                     from public.evidence ev
                     join public.email_attachments a on a.id = ev.email_attachment_id
                    where ev.storage_backend = 'supabase' and ev.capture_source = 'email_attachment'
                      and ev.withdrawn_at is null
                      and ev.storage_path = p_name and a.storage_path = p_name
                      and private.email_attachment_path_ok(p_name, a.email_id, a.sha256)
                      and ev.id in (select private.field_shared_evidence_ids()));
$$;
comment on function private.field_can_read_shared_object(text) is
    'D81: may the calling field user read this email-raw object (an attachment shared with them)?';

revoke all on function private.field_shared_evidence_ids(), private.field_can_see_shared_evidence(uuid),
    private.field_can_read_shared_object(text) from public, anon;
grant execute on function private.field_shared_evidence_ids(), private.field_can_see_shared_evidence(uuid),
    private.field_can_read_shared_object(text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Read policies (new ones; existing policies unchanged)
-- ---------------------------------------------------------------------
create policy p_evidence_field_shared_r on public.evidence for select to authenticated
    using ((select public.is_field())
           and capture_source = 'email_attachment'
           and withdrawn_at is null
           and id in (select private.field_shared_evidence_ids()));
comment on policy p_evidence_field_shared_r on public.evidence is
    'D81: insurer attachments the office shared with this operator through one of their tasks (not cancelled)';

create policy email_raw_field_shared_select on storage.objects for select to authenticated
    using (bucket_id = 'email-raw' and (select public.is_field()) and private.field_can_read_shared_object(name));

-- ---------------------------------------------------------------------
-- 4. v_case_checklist: shared insurer files do not count for a field user (as 20261129100000 otherwise)
-- ---------------------------------------------------------------------
create or replace view public.v_case_checklist with (security_invoker = true) as
select i.id as checklist_item_id, t.case_id, i.task_id, i.position, i.description, i.category_id,
       i.is_mandatory, i.status,
       (select count(*) from public.evidence e
         where e.case_id = t.case_id and e.withdrawn_at is null and e.relevance <> 'not_relevant'
           and not (e.capture_source = 'email_attachment' and (select public.is_field()))
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count,
       i.origin, i.added_by
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- ---------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------
-- Is this evidence row a file of an insurer mail that may be shared (image or PDF, not withdrawn)?
create or replace function private.shareable_insurer_file(p_ev public.evidence) returns boolean
language sql immutable set search_path = '' as $$
    select p_ev.capture_source = 'email_attachment'
       and p_ev.email_attachment_id is not null
       and p_ev.withdrawn_at is null
       and p_ev.storage_path is not null
       and (p_ev.mime_type = 'application/pdf'
            or (p_ev.mime_type like 'image/%' and p_ev.mime_type <> 'image/svg+xml'));
$$;
revoke all on function private.shareable_insurer_file(public.evidence) from public, anon;
grant execute on function private.shareable_insurer_file(public.evidence) to authenticated, service_role;

-- Share insurer files with an open task's operator. Ids already shared with the task are skipped.
-- Returns the number of files newly shared.
create or replace function public.share_task_files(p_task_id uuid, p_evidence_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare
    v      public.tasks := private.lock_manageable_task(p_task_id);  -- staff, D44 scope, task pending / in progress
    v_ids  uuid[];
    v_ev   public.evidence;
    v_new  uuid[] := '{}';
    v_id   uuid;
begin
    select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_evidence_ids, '{}')) x where x is not null;
    if cardinality(v_ids) = 0 then
        raise exception 'Choose at least one file to share' using errcode = '22023';
    end if;
    if cardinality(v_ids) > 50 then
        raise exception 'At most 50 files can be shared at a time' using errcode = '22023';
    end if;
    foreach v_id in array v_ids loop
        select * into v_ev from public.evidence e where e.id = v_id;
        if v_ev.id is null or v_ev.case_id is distinct from v.case_id then
            raise exception 'File not found on this case' using errcode = 'P0002';
        end if;
        if not private.shareable_insurer_file(v_ev) then
            raise exception 'Only images and PDFs from the insurer''s mails can be shared with the operator' using errcode = '22023';
        end if;
        if not exists (select 1 from public.task_shared_files s
                        where s.task_id = v.id and s.evidence_id = v_id and s.unshared_at is null) then
            insert into public.task_shared_files (task_id, case_id, evidence_id, shared_by)
            values (v.id, v.case_id, v_id, (select auth.uid()));
            v_new := v_new || v_id;
        end if;
    end loop;
    if cardinality(v_new) > 0 then
        insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
        values ((select auth.uid()), 'TASK_FILES_SHARED', 'tasks', v.id, null,
                jsonb_build_object('evidence_ids', to_jsonb(v_new), 'assignee_id', v.assignee_id));
    end if;
    return cardinality(v_new);
end $$;
comment on function public.share_task_files(uuid, uuid[]) is
    'D81: staff (D44 scope) share insurer mail images / PDFs of the case with the operator of an open field task';

-- Stop sharing. Any task status (a completed task keeps its shares until unshared). Returns the number unshared.
create or replace function public.unshare_task_files(p_task_id uuid, p_evidence_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare
    v     public.tasks;
    v_ids uuid[];
    v_n   int;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can change shared files' using errcode = '42501';
    end if;
    select * into v from public.tasks t where t.id = p_task_id for update;
    if not found then
        raise exception 'Task not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(v.case_id) then
        raise exception 'You can change field tasks only on your own cases' using errcode = '42501';
    end if;
    select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_evidence_ids, '{}')) x where x is not null;
    if cardinality(v_ids) = 0 then
        raise exception 'Choose at least one file' using errcode = '22023';
    end if;
    with u as (
        update public.task_shared_files s set unshared_at = now(), unshared_by = (select auth.uid())
         where s.task_id = v.id and s.unshared_at is null and s.evidence_id = any (v_ids)
        returning s.evidence_id)
    select array_agg(evidence_id) into v_ids from u;
    v_n := coalesce(cardinality(v_ids), 0);
    if v_n > 0 then
        insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
        values ((select auth.uid()), 'TASK_FILES_UNSHARED', 'tasks', v.id, null,
                jsonb_build_object('evidence_ids', to_jsonb(v_ids), 'assignee_id', v.assignee_id));
    end if;
    return v_n;
end $$;
comment on function public.unshare_task_files(uuid, uuid[]) is
    'D81: staff (D44 scope) stop sharing insurer files with a task''s operator (history kept)';

revoke execute on function public.share_task_files(uuid, uuid[]), public.unshare_task_files(uuid, uuid[]) from public, anon;
grant execute on function public.share_task_files(uuid, uuid[]), public.unshare_task_files(uuid, uuid[]) to authenticated, service_role;
