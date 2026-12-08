-- D82: an operator can mark a task done only after at least one of their files on it has reached the server.
--   A. private.task_upload_count(task_id, user_id): the one place that counts "files on the task". Today every
--      evidence row captured by the user on the task counts; the operator-delete feature (20261208200000) extends
--      this function to leave out deleted files. Callers: complete_field_task (field callers), my_task_upload_count.
--   B. complete_field_task redefined (same signature, same behaviour otherwise): a field caller with a count of 0
--      gets P0001 "no_files_on_task: ...". Missing mandatory checklist items still never block. Office completion
--      needs no upload.
--   C. public.my_task_upload_count(task_id): the field app's hint ("Send at least one photo first").
create or replace function private.task_upload_count(p_task_id uuid, p_user_id uuid) returns int
language sql stable security definer set search_path = '' as $$
    select count(*)::int from public.evidence e where e.task_id = p_task_id and e.captured_by = p_user_id;
$$;
revoke all on function private.task_upload_count(uuid, uuid) from public, anon, authenticated;

create or replace function public.my_task_upload_count(p_task_id uuid) returns int
language sql stable security definer set search_path = '' as $$
    select private.task_upload_count(p_task_id, (select auth.uid()));
$$;
revoke all on function public.my_task_upload_count(uuid) from public, anon;
grant execute on function public.my_task_upload_count(uuid) to authenticated, service_role;

create or replace function public.complete_field_task(p_task_id uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := (select auth.uid());
    v_field boolean := public.is_field();
    v_note  text := nullif(btrim(coalesce(p_note, '')), '');
    v       public.tasks;
    v_case  public.cases;
    v_name  text;
    v_req   int;
    v_done  int;
begin
    if not v_field and not public.is_staff() then
        raise exception 'Only the assigned operator or office staff can mark field work complete' using errcode = '42501';
    end if;
    if char_length(v_note) > 1000 then
        raise exception 'Keep the note under 1000 characters' using errcode = '22023';
    end if;
    select * into v from public.tasks t where t.id = p_task_id for update;
    if not found then
        raise exception 'Task not found' using errcode = 'P0002';
    end if;
    if v_field then
        if v.assignee_id is distinct from v_uid then
            raise exception 'You can mark only your own field work complete' using errcode = '42501';
        end if;
    elsif not private.can_manage_case(v.case_id) then
        raise exception 'You can change field tasks only on your own cases' using errcode = '42501';
    end if;
    if v.status not in ('pending', 'in_progress') then
        raise exception 'This task is % and can no longer be changed', v.status using errcode = '22023';
    end if;
    select * into v_case from public.cases c where c.id = v.case_id;
    if v_case.status in ('submitted', 'closed', 'cancelled') then
        raise exception '%', case
            when v_field then 'This case is no longer open for field work. Ask the office.'
            when v_case.status = 'submitted' then 'This case was submitted, so its field work cannot be marked complete. Cancel left-over work instead'
            else 'This case is closed or cancelled, so its field work cannot be marked complete' end
            using errcode = '22023';
    end if;

    if v_field and private.task_upload_count(v.id, v_uid) < 1 then
        raise exception 'no_files_on_task: Send at least one photo or file before marking this task done' using errcode = 'P0001';
    end if;

    -- triggers: completed_at = server time; thread event + owner notified; last open task moves the case to
    -- office review; the hold ends now and the D43 late-upload window starts
    update public.tasks t set status = 'completed' where t.id = v.id;

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    if v_note is not null then
        if v_field then
            perform private.post_system_message(v.case_id,
                'Note from ' || coalesce(v_name, 'the operator') || ' on completing "' || v.title || '": ' || v_note, v.id);
        else
            perform private.post_system_message(v.case_id,
                'Note on completing "' || v.title || '" (' || coalesce(v_name, 'staff') || '): ' || v_note,
                v.id, 'system', null, 'staff');
        end if;
    end if;

    -- required checklist items not collected: tell the office (same "done" as v_case_checklist / the web)
    select count(*)::int,
           count(*) filter (where k.status <> 'pending' or coalesce(k.evidence_count, 0) > 0)::int
      into v_req, v_done
      from public.v_case_checklist k
     where k.task_id = v.id and k.is_mandatory;
    if v_req > 0 and v_done < v_req then
        perform private.post_system_message(v.case_id,
            'Task completed by ' || coalesce(v_name, case when v_field then 'the operator' else 'staff' end)
            || ' with ' || v_done || ' of ' || v_req || ' required checklist items collected',
            v.id, 'system', null, 'staff');
    end if;

    if not v_field and v.assignee_id is not null then
        perform private.notify(v.assignee_id, 'task_completed', v.case_id,
            coalesce(v_case.case_ref, '') || ': field work marked complete by the office', v.title,
            'task_completed_by_office:' || v.id);
    end if;

    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (v_uid, 'TASK_COMPLETED', 'tasks', v.id,
            jsonb_build_object('status', v.status, 'assignee_id', v.assignee_id),
            jsonb_build_object('status', 'completed', 'by', case when v_field then 'operator' else 'office' end,
                               'note', v_note));
end $$;
revoke all on function public.complete_field_task(uuid, text) from public, anon;
grant execute on function public.complete_field_task(uuid, text) to authenticated, service_role;
