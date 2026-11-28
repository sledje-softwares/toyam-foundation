-- Security fixes from the 2026-11-28 negative testing (docs/15-security-findings/A-db-rls.md, B-live-api.md).
--
-- 1. SEC-DB-4 / SEC-DB-5 / SEC-API-3 / SEC-API-4: staff keep SELECT (D44 scope unchanged) on cases, emails,
--    email_attachments, intake_extractions, reports, report_files and report_annexures, and lose every direct
--    INSERT / UPDATE / DELETE. All writes go through the existing security-definer RPCs (reassign_case,
--    close_case, reopen_case, confirm_intake, reject_intake, create_case_direct, create_report_version,
--    record_manual_submission, record_submission_ack, request_intake_retry, save_case_field_values,
--    approve_own_report, request_report_send, retry_auto_assign) and the service-role intake.
--    No web / field / edge-function caller wrote these tables with a user JWT.
-- 2. SEC-DB-1 / SEC-DB-2 / SEC-API-1: the storage helpers bind an object to the row's own identity, not to any
--    path a row happens to store: raw mail under emails/{email_id}/ or emails/YYYY/MM/{raw_sha256}/,
--    attachments under emails/{email_id}/ or emails/att/{sha256}.{ext}, report objects under the row's case.
-- 3. SEC-API-2: evidence_validate binds every R2 key to the row's case; signed-in callers (PostgREST and the
--    invoker RPC post_thread_message) may only record R2 files at the upload scheme of their case, never an
--    email attachment, a Supabase Storage path or an attachment link.
-- 4. SEC-DB-3: a report version with an approval, submission or send is locked: no change of its storage path,
--    files or annexures, no delete (any caller); its objects in the reports bucket cannot be overwritten;
--    report_approvals.report_id no longer cascades.
-- 5. SEC-DB-6: authenticated / anon lose TRUNCATE, TRIGGER, REFERENCES on public tables (also for new tables).
-- 6. SEC-DB-7: operator tags cannot carry a description, a model or a confidence other than 1.

-- ---------------------------------------------------------------------------------------------------------
-- 1. Staff writes only through RPCs
-- ---------------------------------------------------------------------------------------------------------
drop policy p_cases_staff on public.cases;
create policy p_cases_staff on public.cases for select to authenticated
    using ((select private.sees_all_cases()) or id in (select private.office_case_ids()));

drop policy p_emails_staff on public.emails;
create policy p_emails_staff on public.emails for select to authenticated
    using ((select private.sees_all_cases())
           or ((select public.is_staff()) and (case_id is null or case_id in (select private.office_case_ids()))));

drop policy p_attach_staff on public.email_attachments;
create policy p_attach_staff on public.email_attachments for select to authenticated
    using ((select private.sees_all_cases()) or ((select public.is_staff()) and private.can_manage_email(email_id)));

drop policy p_extract_staff on public.intake_extractions;
create policy p_extract_staff on public.intake_extractions for select to authenticated
    using ((select private.sees_all_cases())
           or ((select public.is_staff()) and (case_id is null or case_id in (select private.office_case_ids()))));

drop policy p_reports_staff on public.reports;
create policy p_reports_staff on public.reports for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));

drop policy p_rfiles_staff on public.report_files;
create policy p_rfiles_staff on public.report_files for select to authenticated
    using ((select private.sees_all_cases())
           or ((select private.current_user_role()) = 'office' and private.can_manage_report(report_id)));

drop policy p_rannex_staff on public.report_annexures;
create policy p_rannex_staff on public.report_annexures for select to authenticated
    using ((select private.sees_all_cases())
           or ((select private.current_user_role()) = 'office' and private.can_manage_report(report_id)));

-- without the grant a direct write fails loudly (42501) instead of matching no row
revoke insert, update, delete on public.cases, public.emails, public.email_attachments, public.intake_extractions,
       public.reports, public.report_files, public.report_annexures from authenticated, anon;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Storage helpers bound to the row
-- ---------------------------------------------------------------------------------------------------------
-- Raw mail object of an email row: emails/{email_id}/… (seed, older rows) or the intake scheme
-- emails/YYYY/MM/{raw_sha256}/… . A failed record carries no raw_sha256 yet; its path is still the intake
-- scheme (written by intake_record_failure only).
create or replace function private.email_raw_path_ok(p_name text, p_email_id uuid, p_raw_sha256 text, p_failed boolean)
returns boolean language sql immutable set search_path = '' as $$
    select p_name is not null and p_name !~ '(^|/)\.\.(/|$)'
       and (starts_with(p_name, 'emails/' || p_email_id::text || '/')
            or (p_name ~ '^emails/[0-9]{4}/[0-9]{2}/[0-9a-f]{64}/[^/]+$'
                and (split_part(p_name, '/', 4) = p_raw_sha256
                     or (p_raw_sha256 is null and p_failed))));
$$;

-- Attachment object: emails/{email_id}/… or the content-addressed intake scheme emails/att/{sha256}[.ext]
create or replace function private.email_attachment_path_ok(p_name text, p_email_id uuid, p_sha256 text)
returns boolean language sql immutable set search_path = '' as $$
    select p_name is not null and p_name !~ '(^|/)\.\.(/|$)'
       and (starts_with(p_name, 'emails/' || p_email_id::text || '/')
            or (p_sha256 ~ '^[0-9a-f]{64}$' and p_name ~ ('^emails/att/' || p_sha256 || '(\.[a-z0-9]{1,8})?$')));
$$;

revoke execute on function private.email_raw_path_ok(text, uuid, text, boolean),
                           private.email_attachment_path_ok(text, uuid, text) from public, anon;
grant execute on function private.email_raw_path_ok(text, uuid, text, boolean),
                          private.email_attachment_path_ok(text, uuid, text) to authenticated, service_role;

create or replace function private.can_read_email_object(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case private.current_user_role()
    when 'admin' then true
    when 'orchestrator' then true
    when 'office' then
         exists (select 1 from public.emails e
                  where e.raw_storage_path = p_name
                    and private.email_raw_path_ok(p_name, e.id, e.raw_sha256, e.status::text = 'failed')
                    and private.can_manage_intake(e.case_id))
      or exists (select 1 from public.email_attachments a join public.emails e on e.id = a.email_id
                  where a.storage_path = p_name
                    and private.email_attachment_path_ok(p_name, a.email_id, a.sha256)
                    and private.can_manage_intake(e.case_id))
      or exists (select 1 from public.evidence ev
                   join public.email_attachments a on a.id = ev.email_attachment_id
                   join public.emails e on e.id = a.email_id and e.case_id = ev.case_id   -- the mail of this case
                  where ev.storage_backend = 'supabase' and ev.capture_source = 'email_attachment'
                    and ev.storage_path = p_name and a.storage_path = p_name
                    and private.email_attachment_path_ok(p_name, a.email_id, a.sha256)
                    and private.can_manage_case(ev.case_id))
    else false end
$$;

-- a report object belongs to a case through its first path segment(s): {case_id}/… or cases/{case_id}/…
create or replace function private.report_object_in_case(p_name text, p_case_id uuid)
returns boolean language sql immutable set search_path = '' as $$
    select p_name is not null and p_case_id is not null and p_name !~ '(^|/)\.\.(/|$)'
       and (starts_with(p_name, p_case_id::text || '/') or starts_with(p_name, 'cases/' || p_case_id::text || '/'));
$$;
revoke execute on function private.report_object_in_case(text, uuid) from public, anon;
grant execute on function private.report_object_in_case(text, uuid) to authenticated, service_role;

create or replace function private.can_access_report_object(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case private.current_user_role()
    when 'admin' then true
    when 'orchestrator' then true
    when 'office' then
         (split_part(p_name, '/', 1) = 'cases'
          and split_part(p_name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          and split_part(p_name, '/', 3) <> ''
          and p_name !~ '(^|/)\.\.(/|$)'
          and private.can_manage_case(split_part(p_name, '/', 2)::uuid))
      or coalesce(private.can_manage_case(private.generated_report_object_case(p_name)), false)
      or exists (select 1 from public.reports r
                  where r.storage_path = p_name and private.report_object_in_case(p_name, r.case_id)
                    and private.can_manage_case(r.case_id))
      or exists (select 1 from public.report_files f join public.reports r on r.id = f.report_id
                  where f.storage_path = p_name and private.report_object_in_case(p_name, r.case_id)
                    and private.can_manage_case(r.case_id))
    else false end
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Locked report versions (approval / submission / send)
-- ---------------------------------------------------------------------------------------------------------
create or replace function private.report_is_locked(p_report_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select p_report_id is not null
       and (exists (select 1 from public.report_approvals a where a.report_id = p_report_id)
            or exists (select 1 from public.submissions s where s.report_id = p_report_id)
            or exists (select 1 from public.report_sends s where s.report_id = p_report_id));
$$;

create or replace function private.report_object_locked(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.reports r where r.storage_path = p_name and private.report_is_locked(r.id))
        or exists (select 1 from public.report_files f where f.storage_path = p_name and private.report_is_locked(f.report_id));
$$;

revoke execute on function private.report_is_locked(uuid), private.report_object_locked(text) from public, anon;
grant execute on function private.report_is_locked(uuid), private.report_object_locked(text) to authenticated, service_role;

create or replace function private.locked_reports_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if tg_table_name = 'reports' then
        if private.report_is_locked(old.id)
           and (tg_op = 'DELETE'
                or (new.id, new.case_id, new.version, new.storage_path, new.origin, new.field_values, new.values_token,
                    new.template_id, new.template_version)
                   is distinct from
                   (old.id, old.case_id, old.version, old.storage_path, old.origin, old.field_values, old.values_token,
                    old.template_id, old.template_version)) then
            raise exception 'A report version that was sent for approval or submitted cannot be changed or deleted'
                using errcode = '42501';
        end if;
        return coalesce(new, old);
    end if;
    -- report_files / report_annexures
    if (tg_op <> 'INSERT' and private.report_is_locked(old.report_id))
       or (tg_op <> 'DELETE' and private.report_is_locked(new.report_id)) then
        raise exception 'The files of a report version that was sent for approval or submitted cannot be changed'
            using errcode = '42501';
    end if;
    return coalesce(new, old);
end $$;
revoke execute on function private.locked_reports_guard() from public, anon, authenticated;

create trigger trg_reports_locked_guard before update or delete on public.reports
    for each row execute function private.locked_reports_guard();
create trigger trg_report_files_locked_guard before insert or update or delete on public.report_files
    for each row execute function private.locked_reports_guard();
create trigger trg_report_annexures_locked_guard before insert or update or delete on public.report_annexures
    for each row execute function private.locked_reports_guard();

alter table public.report_approvals drop constraint report_approvals_report_id_fkey,
    add constraint report_approvals_report_id_fkey foreign key (report_id) references public.reports (id) on delete restrict;

-- objects of a locked version cannot be overwritten (upsert) in the reports bucket
drop policy reports_staff_update on storage.objects;
create policy reports_staff_update on storage.objects for update to authenticated
    using (bucket_id = 'reports' and private.can_access_report_object(name)
           and private.generated_report_object_case(name) is null and not private.report_object_locked(name))
    with check (bucket_id = 'reports' and private.can_access_report_object(name)
                and private.generated_report_object_case(name) is null and not private.report_object_locked(name));

-- ---------------------------------------------------------------------------------------------------------
-- 3. Evidence keys bound to the case (SEC-API-2)
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.evidence_validate()
returns trigger language plpgsql set search_path = '' as $$
declare
    v_task_case uuid; v_item_task uuid; v_msg record; v_att_path text;
    -- PostgREST and invoker RPCs (post_thread_message) run as the signed-in role; definer RPCs, intake and
    -- the service role are trusted writers
    v_signed_in boolean := current_user in ('authenticated', 'anon');
begin
    if new.task_id is not null then
        select t.case_id into v_task_case from public.tasks t where t.id = new.task_id;
        if v_task_case is distinct from new.case_id then
            raise exception 'Evidence task does not belong to the case' using errcode = '23514';
        end if;
    end if;
    if new.checklist_item_id is not null then
        select c.task_id into v_item_task from public.task_checklist_items c where c.id = new.checklist_item_id;
        if new.task_id is null or v_item_task is distinct from new.task_id then
            raise exception 'Evidence checklist item does not belong to the task' using errcode = '23514';
        end if;
    end if;
    if new.message_id is not null then
        select m.case_id, m.sender_id into v_msg from public.case_messages m where m.id = new.message_id;
        if v_msg.case_id is distinct from new.case_id or v_msg.sender_id is distinct from new.captured_by then
            raise exception 'Evidence message must be in the same case and sent by the uploader' using errcode = '23514';
        end if;
    end if;

    if v_signed_in then
        if new.capture_source = 'email_attachment' or new.email_attachment_id is not null then
            raise exception 'Email attachments are recorded by intake only' using errcode = '42501';
        end if;
        if new.storage_backend is distinct from 'r2' then
            raise exception 'Uploaded files are stored on R2' using errcode = '42501';
        end if;
        if new.storage_path is null or new.sha256 is null then
            raise exception 'An uploaded file needs a storage_path and a sha256' using errcode = '23514';
        end if;
    end if;

    if new.storage_path is not null and new.storage_backend = 'r2' then
        -- every R2 key belongs to the row's case, whoever writes it
        if not starts_with(new.storage_path, 'cases/' || new.case_id::text || '/') or new.storage_path ~ '(^|/)\.\.(/|$)' then
            raise exception 'Evidence storage_path must be under cases/{case_id}/' using errcode = '23514';
        end if;
        -- upload conventions: task evidence and case-level staff files (always for signed-in writers)
        if new.task_id is not null and (v_signed_in or new.capture_source in ('camera', 'gallery', 'share', 'web_upload'))
           and new.storage_path !~ ('^cases/' || new.case_id::text || '/tasks/' || new.task_id::text
                                    || '/' || coalesce(new.sha256, '-') || '\.[a-z0-9]{1,8}$') then
            raise exception 'Evidence storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.{ext}'
                using errcode = '23514';
        end if;
        if new.task_id is null and (v_signed_in or new.capture_source in ('camera', 'gallery', 'share', 'web_upload'))
           and new.storage_path !~ ('^cases/' || new.case_id::text || '/files/' || coalesce(new.sha256, '-') || '\.[a-z0-9]{1,8}$') then
            raise exception 'Case-level evidence storage_path must be cases/{case_id}/files/{sha256}.{ext}'
                using errcode = '23514';
        end if;
    end if;

    -- a Supabase Storage file linked to an attachment is that attachment's object
    if new.storage_backend = 'supabase' and new.email_attachment_id is not null then
        select a.storage_path into v_att_path from public.email_attachments a where a.id = new.email_attachment_id;
        if v_att_path is distinct from new.storage_path then
            raise exception 'Evidence storage_path must be the email attachment''s object' using errcode = '23514';
        end if;
    end if;
    return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- 5. SEC-DB-6: no TRUNCATE / TRIGGER / REFERENCES for API roles
-- ---------------------------------------------------------------------------------------------------------
revoke truncate, trigger, references on all tables in schema public from authenticated, anon;
alter default privileges for role postgres in schema public revoke truncate, trigger, references on tables from authenticated, anon;

-- ---------------------------------------------------------------------------------------------------------
-- 6. SEC-DB-7: operator tags carry a category only
-- ---------------------------------------------------------------------------------------------------------
create or replace function private.evidence_labels_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        new.created_at := now();
        if new.transcript is not null and new.source <> 'llm' then
            raise exception 'Only labeller answers carry a transcript' using errcode = '42501';
        end if;
        if new.source = 'operator'
           and (new.description is not null or new.model is not null or coalesce(new.confidence, 1) <> 1) then
            raise exception 'An operator tag carries a category only (no description, model or confidence)'
                using errcode = '42501';
        end if;
        if coalesce(current_setting('app.filename_rule', true), '') = 'on' and new.source = 'filename_rule' then
            new.created_by := null;
            return new;
        end if;
        new.created_by := coalesce((select auth.uid()), new.created_by);
        if public.is_field() and new.source <> 'operator' then
            raise exception 'Field users can only add operator tags' using errcode = '42501';
        end if;
        if public.is_staff() and new.source not in ('human', 'operator') then
            raise exception 'Staff labels are recorded as human labels' using errcode = '42501';
        end if;
        return new;
    end if;
    -- updates: only deactivation
    if (to_jsonb(new) - 'is_active') is distinct from (to_jsonb(old) - 'is_active') or new.is_active then
        raise exception 'Labels can only be deactivated' using errcode = '42501';
    end if;
    return new;
end $$;
