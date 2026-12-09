-- D80 (2026-12-08): a field operator deletes a file they sent; office staff can restore it.
--
-- Nothing is erased (rule 2 stays): the evidence row, its labels / OCR / comments and the R2 object are kept.
-- A delete or a restore is an append-only event in public.evidence_removals; the file's current state is
-- copied onto evidence.deleted_at / deleted_by by the event's insert trigger (the only writer, guarded by
-- the `app.evidence_removal` setting in public.evidence_guard), so every reader filters one column.
--
--   1. evidence.deleted_at / deleted_by: current state. Cleared on insert (public.evidence_autoflag),
--      changeable only by the event trigger (public.evidence_guard).
--   2. public.evidence_removals (delete / restore events: actor, server time, optional reason, the phone's
--      client_request_id for offline retries). Append-only (guard trigger). RLS read: staff in D44 scope,
--      a field user their own events. Written only by the two RPCs below.
--   3. public.delete_own_evidence(evidence_id, client_request_id): field operator, any file they sent
--      (captured_by = caller), at any time (no window, also after the task closed). Idempotent on
--      client_request_id and on an already deleted file. Queued processing jobs of the file are skipped
--      with reason `deleted`. Audit EVIDENCE_DELETED_BY_OPERATOR + a staff-only thread note.
--   4. public.restore_evidence(evidence_id, reason): office staff on the case (private.can_manage_evidence,
--      D44), orchestrator / admin. Jobs skipped as `deleted` go back to the queue. Audit EVIDENCE_RESTORED
--      + a staff-only thread note.
--   5. Readers leave deleted files out: the field read policy (other field users; the uploader still reads
--      their own files for the "Deleted by me" list), the checklist view (an item unticks unless another
--      file covers it), report placement / photo choices / prepare + create report version / annexures,
--      OCR and video label wanted, file comments. Staff RLS is unchanged: staff read deleted files (the
--      "Deleted by operator" section); the apps leave them out of the thread, board and report panel.
--
-- Rule for every reader (and for later migrations that add readers): a file is in use when
--     withdrawn_at is null and deleted_at is null
-- (not private.evidence_is_removed(evidence_id) for callers that only hold an id).
-- Pinned by supabase/tests/60_operator_file_delete.test.sql.

-- ---------------------------------------------------------------------
-- 1. Current state on the evidence row
-- ---------------------------------------------------------------------
alter table public.evidence
    add column deleted_at timestamptz,
    add column deleted_by uuid references public.profiles(id);

comment on column public.evidence.deleted_at is
    'D80: set while the operator who sent the file has deleted it (office restore -> null). '
    'Copied from the latest public.evidence_removals event; never written directly.';
comment on column public.evidence.deleted_by is 'D80: the operator who deleted the file (null when not deleted)';

create index ix_evidence_deleted on public.evidence (case_id) where deleted_at is not null;

-- One helper for readers that hold only an id (e.g. counts of an operator's uploads on a task, gap checks).
create or replace function private.evidence_is_removed(p_evidence_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select e.withdrawn_at is not null or e.deleted_at is not null
                       from public.evidence e where e.id = p_evidence_id), true);
$$;
comment on function private.evidence_is_removed(uuid) is
    'D19 + D80: true when the file was withdrawn or deleted by its operator (or does not exist): leave it out.';
revoke all on function private.evidence_is_removed(uuid) from public, anon;
grant execute on function private.evidence_is_removed(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. Events
-- ---------------------------------------------------------------------
create table public.evidence_removals (
    id                uuid primary key default gen_random_uuid(),
    evidence_id       uuid not null references public.evidence(id),
    case_id           uuid not null references public.cases(id),          -- copied from the evidence row
    action            text not null check (action in ('delete', 'restore')),
    actor_id          uuid not null references public.profiles(id),
    reason            text check (reason is null or char_length(reason) between 1 and 500),
    client_request_id uuid unique,                                        -- idempotency key from the phone
    created_at        timestamptz not null default now()
);
create index ix_evidence_removals_evidence on public.evidence_removals (evidence_id, created_at);
create index ix_evidence_removals_case on public.evidence_removals (case_id, created_at);
create index ix_evidence_removals_actor on public.evidence_removals (actor_id);

comment on table public.evidence_removals is
    'D80: append-only delete (field operator, own files) and restore (office staff) events. '
    'The latest event is copied onto evidence.deleted_at / deleted_by.';

create or replace function private.evidence_removals_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'File delete / restore records cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' then
        raise exception 'File delete / restore records cannot be edited' using errcode = '42501';
    end if;
    select e.case_id into new.case_id from public.evidence e where e.id = new.evidence_id;
    if new.case_id is null then
        raise exception 'File not found' using errcode = 'P0002';
    end if;
    new.reason     := nullif(btrim(coalesce(new.reason, '')), '');
    new.created_at := now();
    return new;
end $$;
create trigger trg_evidence_removals_guard before insert or update or delete on public.evidence_removals
    for each row execute function private.evidence_removals_guard();

-- The only writer of evidence.deleted_at / deleted_by.
create or replace function private.evidence_removals_apply() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    perform set_config('app.evidence_removal', 'on', true);
    update public.evidence e
       set deleted_at = case when new.action = 'delete' then new.created_at end,
           deleted_by = case when new.action = 'delete' then new.actor_id end
     where e.id = new.evidence_id;
    perform set_config('app.evidence_removal', 'off', true);
    return null;
end $$;
create trigger trg_evidence_removals_apply after insert on public.evidence_removals
    for each row execute function private.evidence_removals_apply();

create trigger trg_evidence_removals_audit after insert on public.evidence_removals
    for each row execute function private.audit_row();

alter table public.evidence_removals enable row level security;

create policy p_evidence_removals_read on public.evidence_removals for select to authenticated
    using (((select public.is_staff()) and private.can_manage_case(case_id))
           or ((select public.is_field()) and actor_id = (select auth.uid())));

comment on policy p_evidence_removals_read on public.evidence_removals is
    'D80: staff on cases they manage (D44); a field user reads only their own delete events.';

revoke all on table public.evidence_removals from anon, public;
revoke insert, update, delete, truncate, references, trigger on table public.evidence_removals from authenticated;
grant select on table public.evidence_removals to authenticated;
grant all on table public.evidence_removals to service_role;

revoke all on function private.evidence_removals_guard(), private.evidence_removals_apply()
    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Evidence triggers: insert clears the state, the update guard admits the event trigger only
-- ---------------------------------------------------------------------
create or replace function public.evidence_autoflag() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.server_received_at := now();
    new.created_at         := now();
    new.withdrawn_at       := null;
    new.withdrawn_by       := null;
    new.relevance          := 'unreviewed';
    new.relevance_by       := null;
    new.relevance_at       := null;
    new.deleted_at         := null;                                         -- D80
    new.deleted_by         := null;
    return new;
end $$;

create or replace function public.evidence_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
    c_mutable constant text[] := array['is_flagged','flag_reason','checklist_item_id',
        'archived_at','archive_location','archive_sha256_verified','cloud_purged_at',
        'withdrawn_at','withdrawn_by','relevance','relevance_by','relevance_at',
        'deleted_at','deleted_by'];
begin
    if tg_op = 'DELETE' then
        raise exception 'Evidence records cannot be deleted' using errcode = '42501';
    end if;
    if (to_jsonb(new) - c_mutable) is distinct from (to_jsonb(old) - c_mutable) then
        raise exception 'Evidence core fields are immutable' using errcode = '42501';
    end if;
    if new.checklist_item_id is distinct from old.checklist_item_id and new.checklist_item_id is not null then
        raise exception 'Evidence core fields are immutable' using errcode = '42501';
    end if;
    if (new.archived_at, new.archive_location, new.archive_sha256_verified, new.cloud_purged_at)
       is distinct from
       (old.archived_at, old.archive_location, old.archive_sha256_verified, old.cloud_purged_at) then
        if not private.is_archive_writer() then
            raise exception 'Evidence archive fields are written by the archive job only' using errcode = '42501';
        end if;
        if (old.archived_at             is not null and new.archived_at             is distinct from old.archived_at)
        or (old.archive_location        is not null and new.archive_location        is distinct from old.archive_location)
        or (old.archive_sha256_verified is not null and new.archive_sha256_verified is distinct from old.archive_sha256_verified)
        or (old.cloud_purged_at         is not null and new.cloud_purged_at         is distinct from old.cloud_purged_at) then
            raise exception 'Evidence archive fields can be set only once' using errcode = '42501';
        end if;
    end if;
    if (new.withdrawn_at, new.withdrawn_by) is distinct from (old.withdrawn_at, old.withdrawn_by) then
        if old.withdrawn_at is not null then
            raise exception 'Evidence can be withdrawn only once' using errcode = '42501';
        end if;
        if coalesce(current_setting('app.withdrawing', true), '') <> 'on' and not private.is_archive_writer() then
            raise exception 'Use withdraw_message() to withdraw evidence' using errcode = '42501';
        end if;
    end if;
    -- D80: written only by the evidence_removals insert trigger (delete_own_evidence / restore_evidence)
    if (new.deleted_at, new.deleted_by) is distinct from (old.deleted_at, old.deleted_by) then
        if coalesce(current_setting('app.evidence_removal', true), '') <> 'on' then
            raise exception 'Use delete_own_evidence() or restore_evidence()' using errcode = '42501';
        end if;
    end if;
    if (new.relevance, new.relevance_by, new.relevance_at) is distinct from (old.relevance, old.relevance_by, old.relevance_at) then
        if not (public.is_staff() or private.is_archive_writer()) then
            raise exception 'Only office staff can mark relevance' using errcode = '42501';
        end if;
        new.relevance_by := (select auth.uid());
        new.relevance_at := now();
    end if;
    return new;
end $$;

-- ---------------------------------------------------------------------
-- 4. RPCs
-- ---------------------------------------------------------------------
create or replace function private.evidence_kind_text(p_type public.evidence_type) returns text
language sql immutable set search_path = '' as $$
    select case p_type::text when 'photo' then 'a photo' when 'video' then 'a video'
                             when 'audio' then 'a voice note' when 'document' then 'a document'
                             else 'a file' end;
$$;
revoke all on function private.evidence_kind_text(public.evidence_type) from public, anon, authenticated;

create or replace function public.delete_own_evidence(p_evidence_id uuid, p_client_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_ev   public.evidence;
    v_old  public.evidence_removals;
    v_at   timestamptz;
    v_name text;
begin
    if v_uid is null or private.current_user_role() is distinct from 'field' then
        raise exception 'Only field operators can delete the files they sent' using errcode = '42501';
    end if;
    if p_evidence_id is null or p_client_request_id is null then
        raise exception 'evidence_id and client_request_id are required' using errcode = '22023';
    end if;

    -- retry of a request already stored (offline queue)
    select * into v_old from public.evidence_removals r where r.client_request_id = p_client_request_id;
    if found then
        if v_old.actor_id is distinct from v_uid or v_old.evidence_id is distinct from p_evidence_id then
            raise exception 'client_request_id is already used' using errcode = '42501';
        end if;
        return jsonb_build_object('evidence_id', p_evidence_id, 'deleted_at', v_old.created_at, 'replayed', true);
    end if;

    select * into v_ev from public.evidence e where e.id = p_evidence_id for update;
    -- not found, other people's files and insurer attachments all look the same (rule 4)
    if not found or v_ev.captured_by is distinct from v_uid then
        raise exception 'File not found' using errcode = 'P0002';
    end if;
    if v_ev.withdrawn_at is not null then
        raise exception 'This file was withdrawn' using errcode = '55000';
    end if;
    if v_ev.deleted_at is not null then
        return jsonb_build_object('evidence_id', p_evidence_id, 'deleted_at', v_ev.deleted_at, 'replayed', true);
    end if;

    insert into public.evidence_removals (evidence_id, case_id, action, actor_id, client_request_id)
    values (v_ev.id, v_ev.case_id, 'delete', v_uid, p_client_request_id)
    returning created_at into v_at;

    -- not labelled / read going forward (existing labels stay); restore_evidence re-queues these
    update public.processing_jobs j
       set status = 'skipped', last_error = 'deleted', finished_at = now(), locked_at = null, locked_by = null
     where j.evidence_id = v_ev.id and j.status = 'queued';

    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (v_uid, 'EVIDENCE_DELETED_BY_OPERATOR', 'evidence', v_ev.id, null,
            jsonb_build_object('case_id', v_ev.case_id, 'task_id', v_ev.task_id, 'message_id', v_ev.message_id,
                               'sha256', v_ev.sha256, 'client_request_id', p_client_request_id));

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    perform private.post_system_message(v_ev.case_id,
        coalesce(v_name, 'The operator') || ' deleted ' || private.evidence_kind_text(v_ev.evidence_type)
        || ' sent on ' || to_char(v_ev.server_received_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI')
        || '. It is kept under "Deleted by operator" on the Evidence page and can be restored there.',
        v_ev.task_id, 'system', null, 'staff');

    return jsonb_build_object('evidence_id', v_ev.id, 'deleted_at', v_at, 'replayed', false);
end $$;

comment on function public.delete_own_evidence(uuid, uuid) is
    'D80: a field operator deletes a file they sent (any time). Nothing is erased: an evidence_removals event, '
    'evidence.deleted_at set, queued jobs skipped. Idempotent on client_request_id and on an already deleted file.';

create or replace function public.restore_evidence(p_evidence_id uuid, p_reason text default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := (select auth.uid());
    v_ev     public.evidence;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
    v_name   text;
    v_by     text;
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can restore a deleted file' using errcode = '42501';
    end if;
    if char_length(v_reason) > 500 then
        raise exception 'A reason can be at most 500 characters' using errcode = '22023';
    end if;
    select * into v_ev from public.evidence e where e.id = p_evidence_id for update;
    if not found or not private.can_manage_evidence(p_evidence_id) then
        raise exception 'File not found' using errcode = 'P0002';
    end if;
    if v_ev.deleted_at is null then
        return;                                                            -- already restored / never deleted
    end if;

    insert into public.evidence_removals (evidence_id, case_id, action, actor_id, reason)
    values (v_ev.id, v_ev.case_id, 'restore', v_uid, v_reason);

    update public.processing_jobs j
       set status = 'queued', attempts = 0, run_after = now(), locked_at = null, locked_by = null,
           last_error = null, started_at = null, finished_at = null
     where j.evidence_id = v_ev.id and j.status = 'skipped' and j.last_error = 'deleted';

    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (v_uid, 'EVIDENCE_RESTORED', 'evidence', v_ev.id,
            jsonb_build_object('deleted_at', v_ev.deleted_at, 'deleted_by', v_ev.deleted_by),
            jsonb_build_object('case_id', v_ev.case_id, 'reason', v_reason));

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    select p.full_name into v_by from public.profiles p where p.id = v_ev.deleted_by;
    perform private.post_system_message(v_ev.case_id,
        coalesce(v_name, 'Office staff') || ' restored ' || private.evidence_kind_text(v_ev.evidence_type)
        || ' deleted by ' || coalesce(v_by, 'the operator') || coalesce(' (' || v_reason || ')', '') || '.',
        v_ev.task_id, 'system', null, 'staff');
end $$;

comment on function public.restore_evidence(uuid, text) is
    'D80: office staff on the case (D44), orchestrator / admin put a file deleted by its operator back everywhere.';

revoke all on function public.delete_own_evidence(uuid, uuid), public.restore_evidence(uuid, text) from public, anon;
grant execute on function public.delete_own_evidence(uuid, uuid), public.restore_evidence(uuid, text)
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Readers
-- ---------------------------------------------------------------------
-- Field: other operators no longer see a deleted file; the uploader keeps reading it (captured_by branch,
-- the "Deleted by me" list).
alter policy p_evidence_field_r on public.evidence
    using ((select public.is_field())
           and (captured_by = (select auth.uid())
                or (message_id is not null and withdrawn_at is null and deleted_at is null
                    and case_id in (select private.field_case_ids())
                    and exists (select 1 from public.case_messages m where m.id = evidence.message_id and m.visibility = 'all'))));

-- Checklist ticks: a deleted file no longer covers an item (security invoker: the uploader's RLS still shows
-- the file, so the filter is explicit).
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
         where e.case_id = t.case_id and e.withdrawn_at is null and e.deleted_at is null
           and e.relevance <> 'not_relevant'
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count,
       i.origin,
       i.added_by
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- File comments: none on a deleted file (another operator's deleted file looks like no file, rule 4).
-- public.add_evidence_comment: unchanged except the D80 deleted check
create or replace function public.add_evidence_comment(p_evidence_id uuid, p_body text, p_client_comment_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
    v_uid  uuid := (select auth.uid());
    v_body text := btrim(coalesce(p_body, ''));
    v_ev   public.evidence;
    v_vis  text;
    v_old  public.evidence_comments;
    v_id   uuid;
begin
    if not public.is_field() then
        raise exception 'Only field operators can comment on a file' using errcode = '42501';
    end if;
    if p_client_comment_id is null then
        raise exception 'client_comment_id is required' using errcode = '22023';
    end if;

    -- retry of an already stored comment (the outbox may resend after the task closed)
    select * into v_old from public.evidence_comments c where c.client_comment_id = p_client_comment_id;
    if found then
        if v_old.author_id = v_uid and v_old.evidence_id = p_evidence_id then
            return v_old.id;
        end if;
        raise exception 'client_comment_id is already used for another comment' using errcode = '23505';
    end if;

    if v_body = '' then
        raise exception 'A comment needs some text' using errcode = '22023';
    end if;
    if char_length(v_body) > 1000 then
        raise exception 'A comment can be at most 1000 characters' using errcode = '22023';
    end if;

    select * into v_ev from public.evidence e where e.id = p_evidence_id;
    if v_ev.id is not null and v_ev.message_id is not null then
        select m.visibility into v_vis from public.case_messages m where m.id = v_ev.message_id;
    end if;
    -- not found, other operators' cases and staff-only files all look the same (rule 4)
    if v_ev.id is null or not private.field_can_see_case(v_ev.case_id)
       or (v_ev.message_id is not null and v_vis is distinct from 'all') then
        raise exception 'File not found' using errcode = 'P0002';
    end if;
    if v_ev.message_id is null then
        raise exception 'Comments can be added only to files sent in the case thread' using errcode = '22023';
    end if;
    if v_ev.withdrawn_at is not null then
        raise exception 'This file was withdrawn' using errcode = '55000';
    end if;
    if v_ev.deleted_at is not null then                                    -- D80
        if v_ev.captured_by is distinct from v_uid then
            raise exception 'File not found' using errcode = 'P0002';
        end if;
        raise exception 'This file was deleted' using errcode = '55000';
    end if;
    if not private.field_can_post(v_ev.case_id) then
        raise exception 'You have no open task on this case' using errcode = '42501';
    end if;

    -- one writer per file and author at a time (cap)
    perform pg_advisory_xact_lock(hashtextextended('add_evidence_comment:' || p_evidence_id::text || ':' || v_uid::text, 0));
    if (select count(*) from public.evidence_comments c
         where c.evidence_id = p_evidence_id and c.author_id = v_uid) >= 50 then
        raise exception 'At most 50 comments per file' using errcode = '54000';
    end if;

    insert into public.evidence_comments (evidence_id, case_id, author_id, body, client_comment_id)
    values (p_evidence_id, v_ev.case_id, v_uid, v_body, p_client_comment_id)
    on conflict (client_comment_id) do nothing
    returning id into v_id;
    if v_id is null then                                    -- a concurrent retry stored it first
        select * into v_old from public.evidence_comments c where c.client_comment_id = p_client_comment_id;
        if v_old.author_id = v_uid and v_old.evidence_id = p_evidence_id then
            return v_old.id;
        end if;
        raise exception 'client_comment_id is already used for another comment' using errcode = '23505';
    end if;
    return v_id;
end $$;

-- private.report_annexures_validate: unchanged except the D80 deleted_at filter
create or replace function private.report_annexures_validate() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
    if not exists (select 1 from public.reports r join public.evidence e on e.case_id = r.case_id
                    where r.id = new.report_id and e.id = new.evidence_id
                      and e.withdrawn_at is null and e.deleted_at is null and e.relevance <> 'not_relevant') then
        raise exception 'Annexure must be non-withdrawn, non-deleted, relevant evidence of the same case' using errcode = '23514';
    end if;
    return new;
end $$;

-- private.report_file_placement: unchanged except the D80 deleted_at filter
create or replace function private.report_file_placement(p_case_id uuid, p_template_id uuid) RETURNS TABLE(evidence_id uuid, section_key text, section_position integer, category_position integer, category_code text, category_name text, label_description text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
    select distinct on (e.id) e.id, s.key, s.position, sc.position, cat.code, cat.name, nullif(btrim(l.description), '')
      from public.evidence e
      join public.evidence_labels l on l.evidence_id = e.id and l.is_active
      join public.case_template_section_categories sc on sc.category_id = l.category_id
      join public.case_template_sections s on s.id = sc.section_id and s.template_id = p_template_id
      join public.evidence_categories cat on cat.id = l.category_id
     where e.case_id = p_case_id and e.withdrawn_at is null and e.deleted_at is null and e.relevance <> 'not_relevant' and e.evidence_type <> 'note'
     order by e.id, s.position, sc.position, (l.description is null), l.created_at desc;
$$;

-- private.report_photo_choice_rows: unchanged except the D80 deleted_at filter
create or replace function private.report_photo_choice_rows(p_case_id uuid, p_template_id uuid) RETURNS TABLE(evidence_id uuid, section_key text, section_position integer, choice_position integer, caption text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
    select c.evidence_id, c.section_key, s.position, c.position, c.caption
      from public.report_photo_choices c
      join public.case_template_sections s on s.template_id = p_template_id and s.key = c.section_key
      join public.evidence e on e.id = c.evidence_id and e.case_id = p_case_id
     where c.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null and e.deleted_at is null
       and e.relevance <> 'not_relevant';
$$;

-- private.video_label_wanted: unchanged except the D80 deleted_at filter
create or replace function private.video_label_wanted(p_evidence_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
    select exists (select 1 from public.evidence e
                    where e.id = p_evidence_id and e.evidence_type = 'video' and e.withdrawn_at is null and e.deleted_at is null
                      and exists (select 1 from public.evidence_derivatives d where d.evidence_id = e.id and d.width = 512)
                      and not exists (select 1 from public.evidence_labels l
                                       where l.evidence_id = e.id and l.is_active and l.source in ('llm', 'model')));
$$;

-- public.ocr_wanted: unchanged except the D80 deleted_at filter
create or replace function public.ocr_wanted(p_evidence_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
    select coalesce((
        select e.withdrawn_at is null and e.deleted_at is null and (
                   e.evidence_type = 'document'
                or not exists (select 1 from public.evidence_labels l where l.evidence_id = e.id and l.is_active)
                or exists (select 1 from public.evidence_labels l
                             join public.evidence_categories c on c.id = l.category_id
                            where l.evidence_id = e.id and l.is_active
                              and (c.needs_ocr or coalesce(l.needs_detail, false))))
          from public.evidence e where e.id = p_evidence_id), false);
$$;

-- public.prepare_report_version: unchanged except the D80 deleted_at filter
create or replace function public.prepare_report_version(p_case_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
    v_case    public.cases := private.report_generation_case(p_case_id, false);
    v_tpl     public.case_templates;
    v_ins     public.insurers;
    v_latest  public.reports;
    v_result  jsonb;
    v_choices boolean;
    v_photos  jsonb;
    v_unplaced jsonb;
begin
    select * into v_tpl from public.case_templates t where t.id = v_case.template_id;
    select * into v_ins from public.insurers i where i.id = v_case.insurer_id;
    select * into v_latest from public.reports r where r.case_id = p_case_id order by r.version desc limit 1;
    v_choices := exists (select 1 from public.report_photo_choices c where c.case_id = p_case_id);

    if not v_choices then
        -- as before 20261130600000 (byte-for-byte the same output)
        v_photos := coalesce((
            select jsonb_agg(x.j order by x.section_position, x.pos)
              from (select p.section_position,
                           row_number() over (partition by p.section_key
                                              order by p.category_position, e.server_received_at, e.id) as pos,
                           jsonb_build_object(
                               'evidence_id', e.id, 'section_key', p.section_key,
                               'position', row_number() over (partition by p.section_key
                                                              order by p.category_position, e.server_received_at, e.id),
                               'caption', coalesce(p.label_description, p.category_name),
                               'category_code', p.category_code, 'category_name', p.category_name,
                               'label_description', p.label_description) || private.report_file_json(e) as j
                      from private.report_file_placement(p_case_id, v_tpl.id) p
                      join public.evidence e on e.id = p.evidence_id
                     where e.evidence_type = 'photo') x), '[]'::jsonb);
        v_unplaced := coalesce((
            select jsonb_agg(jsonb_build_object('evidence_id', e.id) || private.report_file_json(e)
                             order by e.server_received_at, e.id)
              from public.evidence e
             where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null and e.deleted_at is null
               and e.relevance <> 'not_relevant'
               and not exists (select 1 from private.report_file_placement(p_case_id, v_tpl.id) p where p.evidence_id = e.id)), '[]'::jsonb);
    else
        with ch as (
            select * from private.report_photo_choice_rows(p_case_id, v_tpl.id)
        ),
        pl as (
            select * from private.report_file_placement(p_case_id, v_tpl.id)
        ),
        chosen as (
            select ch.section_position,
                   row_number() over (partition by ch.section_key order by ch.choice_position, ch.evidence_id) as pos,
                   ch.evidence_id, ch.section_key, ch.caption,
                   pl.category_code, pl.category_name, pl.label_description
              from ch left join pl on pl.evidence_id = ch.evidence_id
        ),
        cat as (
            select pl.section_position,
                   row_number() over (partition by pl.section_key
                                      order by pl.category_position, e.server_received_at, e.id) as pos,
                   pl.evidence_id, pl.section_key, pl.category_code, pl.category_name, pl.label_description
              from pl join public.evidence e on e.id = pl.evidence_id
             where e.evidence_type = 'photo'
               and not exists (select 1 from ch where ch.evidence_id = pl.evidence_id)
               and not exists (select 1 from ch where ch.section_key = pl.section_key)
        ),
        allp as (
            select c.section_position, c.pos, jsonb_build_object(
                       'evidence_id', e.id, 'section_key', c.section_key, 'position', c.pos,
                       'caption', coalesce(c.caption, c.label_description, c.category_name),
                       'category_code', c.category_code, 'category_name', c.category_name,
                       'label_description', c.label_description, 'placement', 'chosen') || private.report_file_json(e) as j,
                   e.id as evidence_id
              from chosen c join public.evidence e on e.id = c.evidence_id
            union all
            select c.section_position, c.pos, jsonb_build_object(
                       'evidence_id', e.id, 'section_key', c.section_key, 'position', c.pos,
                       'caption', coalesce(c.label_description, c.category_name),
                       'category_code', c.category_code, 'category_name', c.category_name,
                       'label_description', c.label_description, 'placement', 'category') || private.report_file_json(e),
                   e.id
              from cat c join public.evidence e on e.id = c.evidence_id
        )
        select coalesce((select jsonb_agg(a.j order by a.section_position, a.pos) from allp a), '[]'::jsonb),
               coalesce((select jsonb_agg(jsonb_build_object('evidence_id', e.id) || private.report_file_json(e)
                                          order by e.server_received_at, e.id)
                           from public.evidence e
                          where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null and e.deleted_at is null
                            and e.relevance <> 'not_relevant'
                            and not exists (select 1 from allp a where a.evidence_id = e.id)), '[]'::jsonb)
          into v_photos, v_unplaced;
    end if;

    -- D73: documents are embedded from the original, other photos from the 1024 copy
    v_photos := private.report_photos_with_needs_ocr(v_photos);
    v_unplaced := private.report_photos_with_needs_ocr(v_unplaced);

    v_result := jsonb_build_object(
        'prepared_at', now(),
        'prepared_by', jsonb_build_object('id', (select auth.uid()),
                                          'name', (select p.full_name from public.profiles p where p.id = (select auth.uid()))),
        'case', jsonb_build_object(
            'id', v_case.id, 'case_ref', v_case.case_ref, 'status', v_case.status, 'claim_type', v_case.claim_type,
            'insurer_claim_no', v_case.insurer_claim_no, 'policy_no', v_case.policy_no,
            'claim_amount', v_case.claim_amount, 'incident_date', v_case.incident_date,
            'received_at', v_case.received_at, 'due_at', v_case.due_at, 'created_at', v_case.created_at,
            'insurer', jsonb_build_object('id', v_ins.id, 'code', v_ins.code, 'name', v_ins.name),
            'office_owner', case when v_case.office_owner_id is not null then jsonb_build_object(
                'id', v_case.office_owner_id,
                'name', (select p.full_name from public.profiles p where p.id = v_case.office_owner_id)) end,
            'orchestrator', case when v_case.orchestrator_id is not null then jsonb_build_object(
                'id', v_case.orchestrator_id,
                'name', (select p.full_name from public.profiles p where p.id = v_case.orchestrator_id)) end),
        'template', jsonb_build_object(
            'id', v_tpl.id,
            'key', coalesce(substring(v_tpl.source_file from '([^/]+)\.ya?ml$'),
                            lower(v_ins.code) || '-' || v_tpl.claim_type::text || '-' || v_tpl.variant),
            'name', v_tpl.name, 'version', v_tpl.version, 'variant', v_tpl.variant, 'claim_type', v_tpl.claim_type,
            'requires_approval', v_tpl.requires_approval, 'output_formats', to_jsonb(v_tpl.output_formats),
            'default_output_format', v_tpl.default_output_format, 'docx_template_path', v_tpl.docx_template_path),
        'report_layout', v_tpl.report_layout,
        'values_token', private.report_values_token(p_case_id),
        'next_version', coalesce(v_latest.version, 0) + 1,
        'latest_version', case when v_latest.id is not null then jsonb_build_object(
            'report_id', v_latest.id, 'version', v_latest.version, 'origin', v_latest.origin,
            'created_at', v_latest.created_at, 'values_token', v_latest.values_token) end,
        'sections', coalesce((
            select jsonb_agg(jsonb_build_object(
                'key', s.key, 'title', s.title, 'position', s.position, 'guidance', s.guidance,
                'categories', coalesce((select jsonb_agg(jsonb_build_object('code', c.code, 'name', c.name, 'position', sc.position)
                                                         order by sc.position, c.code)
                                          from public.case_template_section_categories sc
                                          join public.evidence_categories c on c.id = sc.category_id
                                         where sc.section_id = s.id), '[]'::jsonb),
                'fields', coalesce((select jsonb_agg(jsonb_build_object(
                                        'key', f.key, 'label', f.label, 'type', f.field_type, 'required', f.is_required,
                                        'options', f.options, 'help_text', f.help_text, 'position', f.position,
                                        'field_source', f.source,
                                        'value', v.value, 'source', v.source, 'updated_at', v.updated_at)
                                        order by f.position)
                                      from public.case_template_fields f
                                      left join public.case_field_values v on v.case_id = p_case_id and v.field_id = f.id
                                     where f.section_id = s.id), '[]'::jsonb))
                order by s.position)
              from public.case_template_sections s where s.template_id = v_tpl.id), '[]'::jsonb),
        'photos', v_photos,
        'unplaced_photos', v_unplaced,
        'annexure_files', coalesce((
            select jsonb_agg(jsonb_build_object('evidence_id', e.id, 'section_key', p.section_key,
                                                'category_code', p.category_code, 'category_name', p.category_name)
                             || private.report_file_json(e)
                             order by p.section_position nulls last, p.category_position nulls last, e.server_received_at, e.id)
              from public.evidence e
              left join private.report_file_placement(p_case_id, v_tpl.id) p on p.evidence_id = e.id
             where e.case_id = p_case_id and e.evidence_type in ('document', 'audio', 'video')
               and e.withdrawn_at is null and e.deleted_at is null and e.relevance <> 'not_relevant'), '[]'::jsonb));
    return v_result;
end $_$;

-- public.create_report_version: unchanged except the D80 deleted_at filter
create or replace function public.create_report_version(p_case_id uuid, p_report_id uuid, p_values_token text, p_files jsonb, p_photos jsonb, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
    v_uid      uuid := (select auth.uid());
    v_case     public.cases;
    v_tpl      public.case_templates;
    v_existing public.reports;
    v_version  int;
    v_file     jsonb;
    v_photo    jsonb;
    v_formats  text[] := '{}';
    v_path     text;
    v_main     text;
    v_notes    text := nullif(btrim(coalesce(p_notes, '')), '');
    v_snapshot jsonb;
    v_name     text;
    v_ev       public.evidence;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can generate reports' using errcode = '42501';
    end if;
    if p_report_id is null then
        raise exception 'A report id is required' using errcode = '22023';
    end if;
    -- a retry after a lost response: the version is already recorded
    select * into v_existing from public.reports r where r.id = p_report_id;
    if found then
        if v_existing.case_id <> p_case_id or v_existing.origin <> 'generated' or not private.can_manage_case(v_existing.case_id) then
            raise exception 'This report id is already used' using errcode = '23505';
        end if;
        return jsonb_build_object('report_id', v_existing.id, 'version', v_existing.version, 'created', false);
    end if;

    v_case := private.report_generation_case(p_case_id, true);
    select * into v_tpl from public.case_templates t where t.id = v_case.template_id;

    if p_values_token is null or p_values_token is distinct from private.report_values_token(p_case_id) then
        raise exception 'The report values changed since this version was prepared. Generate it again'
            using errcode = 'RV409';
    end if;
    if char_length(v_notes) > 2000 then
        raise exception 'Keep the notes under 2000 characters' using errcode = '22023';
    end if;

    -- files
    if p_files is null or jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) not between 1 and 2 then
        raise exception 'One or two report files (pdf, docx) are required' using errcode = '22023';
    end if;
    for v_file in select * from jsonb_array_elements(p_files) loop
        if jsonb_typeof(v_file) <> 'object' or coalesce(v_file->>'format', '') not in ('pdf', 'docx') then
            raise exception 'Each file needs a format pdf or docx' using errcode = '22023';
        end if;
        if (v_file->>'format') = any (v_formats) then
            raise exception 'Each format can be given once' using errcode = '22023';
        end if;
        if not ((v_file->>'format') = any (v_tpl.output_formats)) then
            raise exception 'Format % is not used by this insurer template', upper(v_file->>'format') using errcode = '22023';
        end if;
        v_path := p_case_id::text || '/' || p_report_id::text || '/report.' || (v_file->>'format');
        if (v_file->>'storage_path') is distinct from v_path then
            raise exception 'The % file must be stored at %', upper(v_file->>'format'), v_path using errcode = '22023';
        end if;
        if coalesce(v_file->>'sha256', '') !~ '^[0-9a-f]{64}$' then
            raise exception 'Each file needs a SHA-256 of 64 lower-case hex characters' using errcode = '22023';
        end if;
        if jsonb_typeof(v_file->'size_bytes') is distinct from 'number' or (v_file->>'size_bytes')::numeric <= 0
           or (v_file->>'size_bytes')::numeric <> trunc((v_file->>'size_bytes')::numeric) then
            raise exception 'Each file needs its size in bytes' using errcode = '22023';
        end if;
        if not exists (select 1 from storage.objects o where o.bucket_id = 'reports' and o.name = v_path
                          and (o.metadata->>'size' is null or (o.metadata->>'size')::bigint = (v_file->>'size_bytes')::bigint)) then
            raise exception 'The % file has not been uploaded (or its size differs)', upper(v_file->>'format') using errcode = '22023';
        end if;
        v_formats := v_formats || (v_file->>'format');
    end loop;
    v_main := p_case_id::text || '/' || p_report_id::text || '/report.' || case when 'pdf' = any (v_formats) then 'pdf' else 'docx' end;

    -- photos
    if p_photos is null then
        p_photos := '[]'::jsonb;
    end if;
    if jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) > 500 then
        raise exception 'Photos must be a list of at most 500 entries' using errcode = '22023';
    end if;
    for v_photo in select * from jsonb_array_elements(p_photos) loop
        if jsonb_typeof(v_photo) <> 'object' or coalesce(v_photo->>'evidence_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'Each photo needs an evidence_id' using errcode = '22023';
        end if;
        select * into v_ev from public.evidence e where e.id = (v_photo->>'evidence_id')::uuid and e.case_id = p_case_id;
        if not found or v_ev.evidence_type not in ('photo', 'document') then
            raise exception 'Photo % is not a file of this case', v_photo->>'evidence_id' using errcode = '22023';
        end if;
        if v_ev.withdrawn_at is not null or v_ev.deleted_at is not null or v_ev.relevance = 'not_relevant' then
            raise exception 'Photo % was withdrawn, deleted by the operator or marked not relevant', v_photo->>'evidence_id' using errcode = '22023';
        end if;
        if not exists (select 1 from public.case_template_sections s
                        where s.template_id = v_tpl.id and s.key = v_photo->>'section_key') then
            raise exception 'Unknown section for photo %', v_photo->>'evidence_id' using errcode = '22023';
        end if;
        if jsonb_typeof(v_photo->'position') is distinct from 'number' or (v_photo->>'position')::numeric < 1
           or (v_photo->>'position')::numeric <> trunc((v_photo->>'position')::numeric) or (v_photo->>'position')::numeric > 10000 then
            raise exception 'Each photo needs a position of 1 or more' using errcode = '22023';
        end if;
        if jsonb_typeof(v_photo->'caption') not in ('string', 'null') or char_length(v_photo->>'caption') > 500 then
            raise exception 'A caption is text of at most 500 characters' using errcode = '22023';
        end if;
    end loop;
    if (select count(*) from jsonb_array_elements(p_photos)) <> (select count(distinct x->>'evidence_id') from jsonb_array_elements(p_photos) x) then
        raise exception 'A photo can appear once in a report' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_array_elements(p_photos))
       <> (select count(distinct (x->>'section_key', (x->>'position')::int)) from jsonb_array_elements(p_photos) x) then
        raise exception 'Photo positions must be unique within a section' using errcode = '22023';
    end if;

    -- snapshot (G2)
    select coalesce(jsonb_object_agg(f.key, jsonb_build_object('value', v.value, 'source', v.source, 'updated_at', v.updated_at)), '{}'::jsonb)
      into v_snapshot
      from public.case_field_values v join public.case_template_fields f on f.id = v.field_id
     where v.case_id = p_case_id;

    select coalesce(max(r.version), 0) + 1 into v_version from public.reports r where r.case_id = p_case_id;
    insert into public.reports (id, case_id, version, status, storage_path, uploaded_by, notes, origin, template_id,
                                template_version, field_values, values_token)
    values (p_report_id, p_case_id, v_version, 'draft', v_main, v_uid, v_notes, 'generated', v_tpl.id, v_tpl.version,
            v_snapshot, p_values_token);

    insert into public.report_files (report_id, format, storage_path, sha256, size_bytes)
    select p_report_id, f->>'format', f->>'storage_path', f->>'sha256', (f->>'size_bytes')::bigint
      from jsonb_array_elements(p_files) f;

    -- report_annexures_validate (unchanged) checks case, withdrawn and relevance again
    insert into public.report_annexures (report_id, evidence_id, section_key, position, caption)
    select p_report_id, (x->>'evidence_id')::uuid, x->>'section_key', (x->>'position')::int,
           nullif(btrim(coalesce(x->>'caption', '')), '')
      from jsonb_array_elements(p_photos) x;

    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_uid, 'REPORT_GENERATED', 'reports', p_report_id,
            jsonb_build_object('case_id', p_case_id, 'version', v_version, 'formats', to_jsonb(v_formats),
                               'photos', jsonb_array_length(p_photos), 'values_token', p_values_token,
                               'template_id', v_tpl.id, 'template_version', v_tpl.version));

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    perform private.post_system_message(p_case_id,
        'Report version ' || v_version || ' generated by ' || coalesce(v_name, 'staff')
        || ' (' || upper(array_to_string(v_formats, ', ')) || ')', null, 'system', null, 'staff');

    return jsonb_build_object('report_id', p_report_id, 'version', v_version, 'created', true);
end $_$;

-- public.set_report_photo_choices: unchanged except the D80 deleted_at filter
create or replace function public.set_report_photo_choices(p_case_id uuid, p_section_key text, p_photos jsonb, p_draft_id uuid DEFAULT NULL::uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
    v_uid  uuid := (select auth.uid());
    v_case public.cases;
    v_d    public.report_drafts;
    v_p    jsonb;
    v_ev   public.evidence;
    v_n    int;
begin
    if v_uid is null or not public.is_staff() then
        raise exception 'Only office staff can choose report photos' using errcode = '42501';
    end if;
    select * into v_case from public.cases c where c.id = p_case_id for update;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'Only the case owner, an orchestrator or an admin can choose report photos' using errcode = '42501';
    end if;
    if not private.report_editable_status(v_case.status) then
        raise exception 'The report is locked in this status, so its photos cannot change' using errcode = '55000';
    end if;
    if v_case.template_id is null then
        raise exception 'This case has no template' using errcode = '22023';
    end if;
    if not exists (select 1 from public.case_template_sections s
                     join public.case_template_section_categories sc on sc.section_id = s.id
                    where s.template_id = v_case.template_id and s.key = p_section_key) then
        raise exception 'Unknown photo section' using errcode = '22023';
    end if;
    if p_draft_id is not null then
        select * into v_d from public.report_drafts d
         where d.id = p_draft_id and d.case_id = p_case_id and d.status = 'done';
        if not found then
            raise exception 'Unknown draft' using errcode = '22023';
        end if;
        if v_d.judgement_id is distinct from private.latest_case_judgement(p_case_id)
           or v_d.output is null or v_d.finished_at < now() - interval '14 days' then
            raise exception 'Draft is out of date' using errcode = '22023';
        end if;
    end if;

    if p_photos is null or jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) > 60 then
        raise exception 'Photos must be a list of at most 60 entries' using errcode = '22023';
    end if;
    for v_p in select * from jsonb_array_elements(p_photos) loop
        if jsonb_typeof(v_p) <> 'object'
           or exists (select 1 from jsonb_object_keys(v_p) k where k not in ('evidence_id', 'position', 'caption'))
           or coalesce(v_p->>'evidence_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            raise exception 'Each photo needs an evidence_id, a position and optionally a caption' using errcode = '22023';
        end if;
        select * into v_ev from public.evidence e where e.id = (v_p->>'evidence_id')::uuid and e.case_id = p_case_id;
        if not found or v_ev.evidence_type <> 'photo' then
            raise exception 'Photo % is not a photo of this case', v_p->>'evidence_id' using errcode = '22023';
        end if;
        if v_ev.withdrawn_at is not null or v_ev.deleted_at is not null or v_ev.relevance = 'not_relevant' then
            raise exception 'Photo % was withdrawn, deleted by the operator or marked not relevant', v_p->>'evidence_id' using errcode = '22023';
        end if;
        if jsonb_typeof(v_p->'position') is distinct from 'number' or (v_p->>'position')::numeric < 1
           or (v_p->>'position')::numeric > 1000 or (v_p->>'position')::numeric <> trunc((v_p->>'position')::numeric) then
            raise exception 'Each photo needs a whole-number position of 1 to 1000' using errcode = '22023';
        end if;
        if v_p ? 'caption' and (jsonb_typeof(v_p->'caption') not in ('string', 'null') or char_length(v_p->>'caption') > 300) then
            raise exception 'A caption is text of at most 300 characters' using errcode = '22023';
        end if;
        -- SEC-P2DB-2: with a draft id, only photos the draft planned for this section
        if p_draft_id is not null and not exists (
               select 1 from jsonb_array_elements(case when jsonb_typeof(v_d.output->'photos') = 'array'
                                                       then v_d.output->'photos' else '[]'::jsonb end) dp
                where dp->>'evidence_id' = v_p->>'evidence_id' and dp->>'section_key' = p_section_key) then
            raise exception 'Photo % is not in the draft''s photo plan for this section; save it without the draft',
                v_p->>'evidence_id' using errcode = '22023';
        end if;
    end loop;
    if (select count(*) from jsonb_array_elements(p_photos)) <> (select count(distinct x->>'evidence_id') from jsonb_array_elements(p_photos) x) then
        raise exception 'A photo can appear once' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_array_elements(p_photos)) <> (select count(distinct (x->>'position')::int) from jsonb_array_elements(p_photos) x) then
        raise exception 'Photo positions must be unique within a section' using errcode = '22023';
    end if;

    -- replace the section; a file chosen in another section moves here
    delete from public.report_photo_choices c
     where c.case_id = p_case_id
       and (c.section_key = p_section_key
            or c.evidence_id in (select (x->>'evidence_id')::uuid from jsonb_array_elements(p_photos) x));
    insert into public.report_photo_choices (case_id, section_key, position, evidence_id, caption, draft_id, chosen_by)
    select p_case_id, p_section_key, (x->>'position')::int, (x->>'evidence_id')::uuid,
           nullif(btrim(coalesce(x->>'caption', '')), ''), p_draft_id, v_uid
      from jsonb_array_elements(p_photos) x;
    get diagnostics v_n = row_count;

    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values (v_uid, 'REPORT_PHOTOS_CHOSEN', 'report_photo_choices', p_case_id,
            jsonb_build_object('case_id', p_case_id, 'section_key', p_section_key, 'photos', v_n,
                               'evidence_ids', (select coalesce(jsonb_agg(x->'evidence_id' order by (x->>'position')::int), '[]'::jsonb)
                                                  from jsonb_array_elements(p_photos) x),
                               'draft_id', p_draft_id));
    return v_n;
end $_$;
