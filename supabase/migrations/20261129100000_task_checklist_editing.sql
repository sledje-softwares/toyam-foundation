-- =====================================================================
-- D57. Task checklist editing (2026-11-29)
--
--   1. checklist_template_items.is_extra: extra (less often used) items per checklist. Offered unticked
--      when assigning; never copied by apply_checklist_template() (which keeps copying every standard
--      item for callers that pass no selection). save_checklist_template() reads "is_extra" per item:
--      1-50 standard items (at least one) and 0-50 extra items; positions stay one sequence.
--   2. task_checklist_items.origin ('template' | 'extra' | 'office' | 'field'), added_by, client_item_id
--      (field idempotency). Existing rows are 'template'.
--   3. create_field_task(..., p_items jsonb default null): null = old behaviour (standard items of the
--      checklist); an array = exactly these items in this order (standard / extra items of the chosen
--      checklist, possibly edited, and custom items). Now security definer (it inserts checklist items,
--      which staff can no longer insert directly); the caller checks are unchanged.
--   4. Office edits on an open task: add_task_checklist_item, update_task_checklist_item,
--      remove_task_checklist_item. Field: add_field_checklist_item (idempotent on p_client_item_id),
--      remove_field_checklist_item (own items only). Each posts a thread message the operator sees and
--      writes audit_log (TASK_CHECKLIST_ITEM_ADDED / _UPDATED / _REMOVED).
--   5. Staff lose direct INSERT / DELETE on task_checklist_items (policy split: p_checklist_staff_r
--      SELECT, p_checklist_staff UPDATE). Direct UPDATE (staff and field) is limited to the columns
--      status, note, completed_at by column privileges; checklist_field_guard is unchanged.
--   6. v_case_checklist gains origin and added_by (appended).
-- Pinned by supabase/tests/42_task_checklist_editing.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1-2. Columns
-- ---------------------------------------------------------------------
alter table public.checklist_template_items add column is_extra boolean not null default false;
comment on column public.checklist_template_items.is_extra is
    'D57: extra item, offered unticked when assigning a task; never copied by apply_checklist_template().';

alter table public.task_checklist_items
    add column origin text not null default 'template'
        constraint tci_origin_check check (origin in ('template', 'extra', 'office', 'field')),
    add column added_by uuid references public.profiles(id) on delete set null,
    add column client_item_id uuid constraint tci_client_item_id_key unique,
    add constraint tci_client_item_field check (client_item_id is null or origin = 'field');
comment on column public.task_checklist_items.origin is
    'D57: template = standard item copied, extra = extra item chosen, office = custom item by staff, field = added by the operator.';
comment on column public.task_checklist_items.added_by is 'D57: who added the item (null for rows copied before 20261129100000).';
comment on column public.task_checklist_items.client_item_id is 'D57: idempotency key of a field-added item.';
create index ix_checklist_added_by on public.task_checklist_items (added_by) where added_by is not null;

-- ---------------------------------------------------------------------
-- 1. Standard items only
-- ---------------------------------------------------------------------
create or replace function public.apply_checklist_template(p_task_id uuid, p_template_id uuid)
returns int language sql set search_path = '' as $$
    with ins as (
        insert into public.task_checklist_items
            (task_id, source_template_item_id, position, description,
             required_evidence_type, is_mandatory, camera_only, category_id, origin, added_by)
        select p_task_id, i.id, i.position, i.description,
               i.required_evidence_type, i.is_mandatory, i.camera_only, i.category_id, 'template', (select auth.uid())
        from public.checklist_template_items i
        where i.template_id = p_template_id and not i.is_extra
        order by i.position
        returning 1
    )
    select count(*)::int from ins;
$$;
-- internal: create_field_task (definer) and seed / service jobs. Signed-in callers cannot insert items anyway.
revoke execute on function public.apply_checklist_template(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.apply_checklist_template(uuid, uuid) to service_role;

-- Checklist editor save: same contract as 20261114300000 plus optional item "is_extra" (default false)
create or replace function public.save_checklist_template(
    p_template_id uuid, p_expected_version int, p_name text, p_claim_type public.claim_type,
    p_insurer_id uuid, p_items jsonb)
returns table (id uuid, version int)
language plpgsql security invoker set search_path = '' as $$
declare
    v_id uuid := p_template_id;
    v_version int;
    v_std int;
    v_ext int;
    v_item jsonb;
    v_ord int;
    v_item_id uuid;
    v_cat uuid;
    v_extra boolean;
begin
    if not public.is_admin() then
        raise exception 'Only an active admin can save checklists' using errcode = '42501';
    end if;
    if p_name is null or char_length(btrim(p_name)) not between 3 and 80 then
        raise exception 'Checklist name must be 3-80 characters' using errcode = '22023';
    end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' then
        raise exception 'Items must be a JSON array' using errcode = '22023';
    end if;
    select count(*) filter (where not coalesce((e->>'is_extra')::boolean, false))::int,
           count(*) filter (where coalesce((e->>'is_extra')::boolean, false))::int
      into v_std, v_ext
      from jsonb_array_elements(p_items) e;
    if v_std not between 1 and 50 then
        raise exception 'A checklist needs 1 to 50 standard items' using errcode = '22023';
    end if;
    if v_ext > 50 then
        raise exception 'A checklist can have at most 50 extra items' using errcode = '22023';
    end if;

    if v_id is null then
        insert into public.checklist_templates (name, claim_type, insurer_id, is_active)
        values (btrim(p_name), p_claim_type, p_insurer_id, false)
        returning checklist_templates.id, checklist_templates.version into v_id, v_version;
    else
        select t.version into v_version from public.checklist_templates t where t.id = v_id for update;
        if not found then
            raise exception 'Checklist not found' using errcode = 'P0002';
        end if;
        if v_version is distinct from p_expected_version then
            raise exception 'This checklist was changed by someone else (version % now, expected %)',
                v_version, p_expected_version using errcode = '40001';
        end if;
        update public.checklist_templates t
           set name = btrim(p_name), claim_type = p_claim_type, insurer_id = p_insurer_id,
               version = t.version + 1
         where t.id = v_id
        returning t.version into v_version;

        delete from public.checklist_template_items i
         where i.template_id = v_id
           and i.id not in (select (e->>'id')::uuid from jsonb_array_elements(p_items) e
                             where e->>'id' is not null);
        update public.checklist_template_items i set position = i.position + 100000
         where i.template_id = v_id;
    end if;

    for v_item, v_ord in select e, o::int from jsonb_array_elements(p_items) with ordinality as x(e, o) loop
        v_item_id := nullif(v_item->>'id', '')::uuid;
        v_cat     := nullif(v_item->>'category_id', '')::uuid;
        v_extra   := coalesce((v_item->>'is_extra')::boolean, false);
        if v_item_id is not null then
            update public.checklist_template_items i
               set position = v_ord,
                   description = btrim(v_item->>'description'),
                   required_evidence_type = coalesce((v_item->>'required_evidence_type')::public.evidence_type, 'photo'),
                   is_mandatory = coalesce((v_item->>'is_mandatory')::boolean, true),
                   camera_only = coalesce((v_item->>'camera_only')::boolean, false),
                   category_id = v_cat,
                   is_extra = v_extra
             where i.id = v_item_id and i.template_id = v_id;
            if not found then
                raise exception 'Item % does not belong to this checklist', v_item_id using errcode = '22023';
            end if;
        else
            insert into public.checklist_template_items
                (template_id, position, description, required_evidence_type, is_mandatory, camera_only, category_id, is_extra)
            values (v_id, v_ord, btrim(v_item->>'description'),
                    coalesce((v_item->>'required_evidence_type')::public.evidence_type, 'photo'),
                    coalesce((v_item->>'is_mandatory')::boolean, true),
                    coalesce((v_item->>'camera_only')::boolean, false),
                    v_cat, v_extra);
        end if;
    end loop;

    return query select v_id, v_version;
end $$;

-- ---------------------------------------------------------------------
-- Shared helpers (private)
-- ---------------------------------------------------------------------
-- Description of a task checklist item: 3-200 characters after trimming.
create or replace function private.checklist_item_text(p_text text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := btrim(coalesce(p_text, ''));
begin
    if char_length(v) not between 3 and 200 then
        raise exception 'A checklist item needs a description of 3 to 200 characters' using errcode = '22023';
    end if;
    return v;
end $$;

-- Evidence category for a new or changed item: null, or an existing category that is in use.
create or replace function private.require_active_category(p_category_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
    if p_category_id is not null
       and not exists (select 1 from public.evidence_categories c where c.id = p_category_id and c.is_active) then
        raise exception 'Choose an evidence category that is in use' using errcode = '22023';
    end if;
end $$;

-- Staff: lock an open task they may manage, on a case that still takes field work.
create or replace function private.lock_task_for_checklist_edit(p_task_id uuid) returns public.tasks
language plpgsql security definer set search_path = '' as $$
declare
    v        public.tasks := private.lock_manageable_task(p_task_id);
    v_status public.case_status;
begin
    select c.status into v_status from public.cases c where c.id = v.case_id;
    if v_status = 'submitted' then
        raise exception '%', private.submitted_case_message() using errcode = '22023';
    end if;
    if v_status in ('closed', 'cancelled') then
        raise exception 'This case is closed or cancelled, so it takes no new field work' using errcode = '22023';
    end if;
    return v;
end $$;

-- Field: lock an open task assigned to the (active) caller, on a case that still takes field work.
create or replace function private.lock_own_field_task(p_task_id uuid) returns public.tasks
language plpgsql security definer set search_path = '' as $$
declare
    v        public.tasks;
    v_status public.case_status;
begin
    if not public.is_field() then
        raise exception 'Only the assigned field operator can do this' using errcode = '42501';
    end if;
    select * into v from public.tasks t where t.id = p_task_id for update;
    if not found or v.assignee_id is distinct from (select auth.uid()) then
        -- a task of someone else reads as missing (the caller cannot see it)
        raise exception 'Task not found' using errcode = 'P0002';
    end if;
    if v.status not in ('pending', 'in_progress') then
        raise exception 'This task is % and can no longer be changed', v.status using errcode = '22023';
    end if;
    select c.status into v_status from public.cases c where c.id = v.case_id;
    if v_status in ('submitted', 'closed', 'cancelled') then
        raise exception 'This case is no longer open for field work. Ask the office.' using errcode = '22023';
    end if;
    return v;
end $$;

-- Has the item files or a tick? Linked evidence (any, also withdrawn), a status other than pending, or a
-- label match as counted by v_case_checklist (case file, not withdrawn, not marked not relevant).
create or replace function private.checklist_item_in_use(p_item_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.evidence e where e.checklist_item_id = p_item_id)
        or exists (select 1 from public.task_checklist_items i where i.id = p_item_id and i.status <> 'pending')
        or exists (select 1 from public.v_case_checklist k where k.checklist_item_id = p_item_id and k.evidence_count > 0);
$$;

create or replace function private.checklist_item_phrase(p_description text, p_mandatory boolean) returns text
language sql immutable set search_path = '' as $$
    select '"' || p_description || '"' || case when p_mandatory then ' (required)' else '' end;
$$;

revoke all on function private.checklist_item_text(text), private.require_active_category(uuid),
    private.lock_task_for_checklist_edit(uuid), private.lock_own_field_task(uuid),
    private.checklist_item_in_use(uuid), private.checklist_item_phrase(text, boolean)
    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. create_field_task with the item selection (p_items last, defaulted; old calls keep working)
-- ---------------------------------------------------------------------
drop function public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text);
-- p_items: null = the checklist's standard items; otherwise an array (0-60) of
--   {"source_item_id": uuid|null, "description": text, "category_id": uuid|null, "is_mandatory": bool}
-- in task order. A source item must belong to p_checklist_template_id (standard -> origin template,
-- extra -> origin extra); its evidence type and camera-only flag come from the checklist, description /
-- category / required from the entry (a missing key keeps the checklist's value). No source = custom
-- item (origin office): description 3-200, category null or in use, photo, not camera-only.
create function public.create_field_task(
    p_case_id uuid, p_assignee_id uuid, p_title text, p_instructions text default null,
    p_checklist_template_id uuid default null, p_kind public.task_kind default 'initial',
    p_due_at timestamptz default null, p_location_text text default null, p_parent_task_id uuid default null,
    p_reason text default null, p_items jsonb default null)
returns uuid
-- security definer: checklist items are inserted here (staff have no INSERT on task_checklist_items);
-- every caller check below reads auth.uid(), as under the invoker version.
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := (select auth.uid());
    v_task   uuid;
    v_status public.case_status;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
    v_entry  jsonb;
    v_ord    int;
    v_src_id uuid;
    v_src    public.checklist_template_items;
    v_seen   uuid[] := '{}';
    v_cat    uuid;
    v_desc   text;
    v_mand   boolean;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can assign field work' using errcode = '42501';
    end if;
    if not private.can_manage_case(p_case_id) then
        raise exception 'You can assign field work only on your own cases' using errcode = '42501';
    end if;
    select c.status into v_status from public.cases c where c.id = p_case_id;
    if not found then
        raise exception 'Case not found' using errcode = 'P0002';
    end if;
    if v_status in ('closed', 'cancelled') then
        raise exception 'This case is closed or cancelled, so it takes no new field work' using errcode = '22023';
    end if;
    if v_status = 'submitted' then
        raise exception '%', private.submitted_case_message() using errcode = '22023';
    end if;
    if not exists (select 1 from public.profiles p where p.id = p_assignee_id and p.is_active and p.role = 'field') then
        raise exception 'Assignee must be an active field operator' using errcode = '22023';
    end if;
    if p_title is null or char_length(btrim(p_title)) < 3 then
        raise exception 'A task title is required' using errcode = '22023';
    end if;
    if p_parent_task_id is not null
       and not exists (select 1 from public.tasks t where t.id = p_parent_task_id and t.case_id = p_case_id) then
        raise exception 'The earlier task must belong to the same case' using errcode = '22023';
    end if;
    if p_checklist_template_id is not null and not private.checklist_offered_for_case(p_case_id, p_checklist_template_id) then
        raise exception 'Choose a checklist that is in use for this case' using errcode = '22023';
    end if;
    if v_reason is not null and char_length(v_reason) not between 3 and 500 then
        raise exception 'The reason must be 3 to 500 characters' using errcode = '22023';
    end if;
    if p_items is not null then
        if jsonb_typeof(p_items) <> 'array' then
            raise exception 'Checklist items must be a JSON array' using errcode = '22023';
        end if;
        if jsonb_array_length(p_items) > 60 then
            raise exception 'A task can have at most 60 checklist items' using errcode = '22023';
        end if;
    end if;

    insert into public.tasks (case_id, kind, parent_task_id, title, instructions, reason, assignee_id, due_at,
                              location_text, created_by)
    values (p_case_id, p_kind, p_parent_task_id, btrim(p_title), p_instructions, v_reason, p_assignee_id, p_due_at,
            p_location_text, v_uid)
    returning id into v_task;

    if p_items is null then
        if p_checklist_template_id is not null then
            perform public.apply_checklist_template(v_task, p_checklist_template_id);
        end if;
        return v_task;
    end if;

    for v_entry, v_ord in select e, o::int from jsonb_array_elements(p_items) with ordinality as x(e, o) loop
        if jsonb_typeof(v_entry) <> 'object' then
            raise exception 'Checklist item % is not an object', v_ord using errcode = '22023';
        end if;
        v_src_id := nullif(v_entry->>'source_item_id', '')::uuid;
        if v_src_id is not null then
            select * into v_src from public.checklist_template_items i
             where i.id = v_src_id and i.template_id = p_checklist_template_id;
            if not found then
                raise exception 'Checklist item % is not part of the chosen checklist', v_ord using errcode = '22023';
            end if;
            if v_src_id = any (v_seen) then
                raise exception 'Checklist item "%" is listed twice', v_src.description using errcode = '22023';
            end if;
            v_seen := v_seen || v_src_id;
            v_desc := private.checklist_item_text(case when v_entry ? 'description' then v_entry->>'description'
                                                       else v_src.description end);
            v_cat  := case when v_entry ? 'category_id' then nullif(v_entry->>'category_id', '')::uuid
                           else v_src.category_id end;
            if v_cat is distinct from v_src.category_id then
                perform private.require_active_category(v_cat);
            end if;
            v_mand := coalesce((v_entry->>'is_mandatory')::boolean, v_src.is_mandatory);
            insert into public.task_checklist_items
                (task_id, source_template_item_id, position, description, required_evidence_type, is_mandatory,
                 camera_only, category_id, origin, added_by)
            values (v_task, v_src.id, v_ord, v_desc, v_src.required_evidence_type, v_mand, v_src.camera_only, v_cat,
                    case when v_src.is_extra then 'extra' else 'template' end, v_uid);
        else
            v_desc := private.checklist_item_text(v_entry->>'description');
            v_cat  := nullif(v_entry->>'category_id', '')::uuid;
            perform private.require_active_category(v_cat);
            v_mand := coalesce((v_entry->>'is_mandatory')::boolean, true);
            insert into public.task_checklist_items
                (task_id, position, description, required_evidence_type, is_mandatory, camera_only, category_id,
                 origin, added_by)
            values (v_task, v_ord, v_desc, 'photo', v_mand, false, v_cat, 'office', v_uid);
        end if;
    end loop;
    return v_task;
end $$;

-- ---------------------------------------------------------------------
-- 4a. Office edits on an open task
-- ---------------------------------------------------------------------
-- Appends an item. p_source_item_id: a standard or extra item of a checklist offered for the case (origin
-- template / extra; evidence type and camera-only from it; blank description / null category fall back to
-- the checklist's); otherwise a custom item (origin office).
create or replace function public.add_task_checklist_item(
    p_task_id uuid, p_description text, p_category_id uuid default null, p_is_mandatory boolean default true,
    p_source_item_id uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v      public.tasks := private.lock_task_for_checklist_edit(p_task_id);
    v_src  public.checklist_template_items;
    v_desc text;
    v_cat  uuid := p_category_id;
    v_mand boolean := coalesce(p_is_mandatory, true);
    v_pos  int;
    v_id   uuid;
begin
    if (select count(*) from public.task_checklist_items i where i.task_id = v.id) >= 60 then
        raise exception 'A task can have at most 60 checklist items' using errcode = '22023';
    end if;
    if p_source_item_id is not null then
        select * into v_src from public.checklist_template_items i where i.id = p_source_item_id;
        if not found or not private.checklist_offered_for_case(v.case_id, v_src.template_id) then
            raise exception 'Choose an item of a checklist that is in use for this case' using errcode = '22023';
        end if;
        if exists (select 1 from public.task_checklist_items i
                    where i.task_id = v.id and i.source_template_item_id = v_src.id) then
            raise exception 'This item is already on the task' using errcode = '22023';
        end if;
        v_desc := private.checklist_item_text(coalesce(nullif(btrim(coalesce(p_description, '')), ''), v_src.description));
        v_cat  := coalesce(p_category_id, v_src.category_id);
        if v_cat is distinct from v_src.category_id then
            perform private.require_active_category(v_cat);
        end if;
    else
        v_desc := private.checklist_item_text(p_description);
        perform private.require_active_category(v_cat);
    end if;

    select coalesce(max(i.position), 0) + 1 into v_pos from public.task_checklist_items i where i.task_id = v.id;
    insert into public.task_checklist_items
        (task_id, source_template_item_id, position, description, required_evidence_type, is_mandatory, camera_only,
         category_id, origin, added_by)
    values (v.id, v_src.id, v_pos, v_desc, coalesce(v_src.required_evidence_type, 'photo'), v_mand,
            coalesce(v_src.camera_only, false), v_cat,
            case when v_src.id is null then 'office' when v_src.is_extra then 'extra' else 'template' end,
            (select auth.uid()))
    returning id into v_id;

    perform private.post_system_message(v.case_id,
        'Checklist updated for "' || v.title || '": added ' || private.checklist_item_phrase(v_desc, v_mand), v.id);
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    select (select auth.uid()), 'TASK_CHECKLIST_ITEM_ADDED', 'task_checklist_items', i.id, null,
           jsonb_build_object('task_id', i.task_id, 'description', i.description, 'category_id', i.category_id,
                              'is_mandatory', i.is_mandatory, 'origin', i.origin,
                              'source_template_item_id', i.source_template_item_id)
      from public.task_checklist_items i where i.id = v_id;
    return v_id;
end $$;

-- Replaces description, category (null clears) and required flag of any item on an open task, including
-- items added by the operator. Nothing changed: no message, no audit row.
create or replace function public.update_task_checklist_item(
    p_item_id uuid, p_description text, p_category_id uuid, p_is_mandatory boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_task_id uuid;
    v         public.tasks;
    v_old     public.task_checklist_items;
    v_desc    text;
    v_parts   text[] := '{}';
begin
    if not public.is_staff() then
        raise exception 'Only office staff can change field tasks' using errcode = '42501';
    end if;
    select i.task_id into v_task_id from public.task_checklist_items i where i.id = p_item_id;
    if not found then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    v := private.lock_task_for_checklist_edit(v_task_id);
    select * into v_old from public.task_checklist_items i where i.id = p_item_id for update;
    if not found then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    v_desc := private.checklist_item_text(p_description);
    if p_is_mandatory is null then
        raise exception 'Say whether the item is required' using errcode = '22023';
    end if;
    if p_category_id is distinct from v_old.category_id then
        perform private.require_active_category(p_category_id);
    end if;
    if (v_desc, p_category_id, p_is_mandatory) is not distinct from
       (v_old.description, v_old.category_id, v_old.is_mandatory) then
        return;
    end if;

    update public.task_checklist_items i
       set description = v_desc, category_id = p_category_id, is_mandatory = p_is_mandatory
     where i.id = v_old.id;

    if p_is_mandatory is distinct from v_old.is_mandatory then
        v_parts := v_parts || case when p_is_mandatory then 'now required' else 'now optional' end;
    end if;
    if p_category_id is distinct from v_old.category_id then
        v_parts := v_parts || 'evidence category changed'::text;
    end if;
    perform private.post_system_message(v.case_id,
        'Checklist updated for "' || v.title || '": changed "' || v_old.description || '"'
        || case when v_desc is distinct from v_old.description then ' to "' || v_desc || '"' else '' end
        || case when cardinality(v_parts) > 0 then ' (' || array_to_string(v_parts, ', ') || ')' else '' end,
        v.id);
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), 'TASK_CHECKLIST_ITEM_UPDATED', 'task_checklist_items', v_old.id,
            jsonb_build_object('task_id', v_old.task_id, 'description', v_old.description,
                               'category_id', v_old.category_id, 'is_mandatory', v_old.is_mandatory),
            jsonb_build_object('task_id', v_old.task_id, 'description', v_desc,
                               'category_id', p_category_id, 'is_mandatory', p_is_mandatory));
end $$;

-- Removes an item that has no files and no tick (hard delete).
create or replace function public.remove_task_checklist_item(p_item_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_task_id uuid;
    v         public.tasks;
    v_old     public.task_checklist_items;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can change field tasks' using errcode = '42501';
    end if;
    select i.task_id into v_task_id from public.task_checklist_items i where i.id = p_item_id;
    if not found then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    v := private.lock_task_for_checklist_edit(v_task_id);
    select * into v_old from public.task_checklist_items i where i.id = p_item_id for update;
    if not found then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    if private.checklist_item_in_use(v_old.id) then
        raise exception 'This item already has files; it cannot be removed' using errcode = '22023';
    end if;

    delete from public.task_checklist_items i where i.id = v_old.id;

    perform private.post_system_message(v.case_id,
        'Checklist updated for "' || v.title || '": removed "' || v_old.description || '"', v.id);
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), 'TASK_CHECKLIST_ITEM_REMOVED', 'task_checklist_items', v_old.id,
            jsonb_build_object('task_id', v_old.task_id, 'description', v_old.description,
                               'category_id', v_old.category_id, 'is_mandatory', v_old.is_mandatory,
                               'origin', v_old.origin, 'added_by', v_old.added_by),
            null);
end $$;

-- ---------------------------------------------------------------------
-- 4b. Field operator's own items
-- ---------------------------------------------------------------------
-- Optional item (no category, origin field) on the caller's open task; max 20 field items per task.
-- Idempotent: the same p_client_item_id by the same caller returns the existing id (also after the task
-- closed); used by anyone else, or for another task, it is refused.
create or replace function public.add_field_checklist_item(p_task_id uuid, p_description text, p_client_item_id uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v      public.tasks;
    v_prev public.task_checklist_items;
    v_desc text;
    v_pos  int;
    v_id   uuid;
    v_name text;
    v_ref  text;
begin
    if not public.is_field() then
        raise exception 'Only the assigned field operator can do this' using errcode = '42501';
    end if;
    if p_client_item_id is null then
        raise exception 'client_item_id is required' using errcode = '22023';
    end if;
    select * into v_prev from public.task_checklist_items i where i.client_item_id = p_client_item_id;
    if found then
        if v_prev.added_by is distinct from v_uid or v_prev.task_id is distinct from p_task_id then
            raise exception 'This item id is already used' using errcode = '23505';
        end if;
        return v_prev.id;
    end if;

    v := private.lock_own_field_task(p_task_id);
    v_desc := private.checklist_item_text(p_description);
    -- a replay that raced the first call (the task lock serialises them)
    select i.id into v_id from public.task_checklist_items i
     where i.client_item_id = p_client_item_id and i.added_by = v_uid and i.task_id = v.id;
    if found then
        return v_id;
    end if;
    if (select count(*) from public.task_checklist_items i where i.task_id = v.id and i.origin = 'field') >= 20 then
        raise exception 'You can add at most 20 items to one task' using errcode = '22023';
    end if;
    if (select count(*) from public.task_checklist_items i where i.task_id = v.id) >= 60 then
        raise exception 'A task can have at most 60 checklist items' using errcode = '22023';
    end if;

    select coalesce(max(i.position), 0) + 1 into v_pos from public.task_checklist_items i where i.task_id = v.id;
    insert into public.task_checklist_items
        (task_id, position, description, required_evidence_type, is_mandatory, camera_only, category_id,
         origin, added_by, client_item_id)
    values (v.id, v_pos, v_desc, 'photo', false, false, null, 'field', v_uid, p_client_item_id)
    returning id into v_id;

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    select c.case_ref into v_ref from public.cases c where c.id = v.case_id;
    perform private.post_system_message(v.case_id,
        coalesce(v_name, 'The operator') || ' added a checklist item to "' || v.title || '": "' || v_desc || '"', v.id);
    perform private.notify_case_owner_of_task(v.case_id, 'task_checklist_item_added',
        coalesce(v_ref, '') || ': checklist item added by ' || coalesce(v_name, 'the operator'),
        v.title || ' — ' || v_desc, 'task_checklist_item_added:' || v_id);
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (v_uid, 'TASK_CHECKLIST_ITEM_ADDED', 'task_checklist_items', v_id, null,
            jsonb_build_object('task_id', v.id, 'description', v_desc, 'category_id', null, 'is_mandatory', false,
                               'origin', 'field', 'client_item_id', p_client_item_id));
    return v_id;
end $$;

-- Removes an item the caller added (origin field) while it has no files and no tick.
create or replace function public.remove_field_checklist_item(p_item_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_old  public.task_checklist_items;
    v      public.tasks;
    v_name text;
begin
    if not public.is_field() then
        raise exception 'Only the assigned field operator can do this' using errcode = '42501';
    end if;
    select * into v_old from public.task_checklist_items i where i.id = p_item_id;
    if not found or not exists (select 1 from public.tasks t where t.id = v_old.task_id and t.assignee_id = v_uid) then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    if v_old.origin <> 'field' or v_old.added_by is distinct from v_uid then
        raise exception 'You can remove only items you added' using errcode = '42501';
    end if;
    v := private.lock_own_field_task(v_old.task_id);
    select * into v_old from public.task_checklist_items i where i.id = p_item_id for update;
    if not found then
        raise exception 'Checklist item not found' using errcode = 'P0002';
    end if;
    if private.checklist_item_in_use(v_old.id) then
        raise exception 'This item already has files; it cannot be removed' using errcode = '22023';
    end if;

    delete from public.task_checklist_items i where i.id = v_old.id;

    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    perform private.post_system_message(v.case_id,
        coalesce(v_name, 'The operator') || ' removed a checklist item from "' || v.title || '": "' || v_old.description || '"',
        v.id);
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (v_uid, 'TASK_CHECKLIST_ITEM_REMOVED', 'task_checklist_items', v_old.id,
            jsonb_build_object('task_id', v_old.task_id, 'description', v_old.description, 'origin', v_old.origin,
                               'added_by', v_old.added_by, 'client_item_id', v_old.client_item_id),
            null);
end $$;

-- ---------------------------------------------------------------------
-- 5. Staff: SELECT + UPDATE only; direct UPDATE limited to status / note / completed_at
-- ---------------------------------------------------------------------
-- p_checklist_staff keeps its name as the UPDATE policy (same expression as 20261128100000).
drop policy p_checklist_staff on public.task_checklist_items;
create policy p_checklist_staff_r on public.task_checklist_items for select to authenticated
    using ((select private.sees_all_cases())
           or ((select private.current_user_role()) = 'office' and private.can_manage_task(task_id)));
create policy p_checklist_staff on public.task_checklist_items for update to authenticated
    using ((select private.sees_all_cases())
           or ((select private.current_user_role()) = 'office' and private.can_manage_task(task_id)))
    with check ((select private.sees_all_cases())
                or ((select private.current_user_role()) = 'office' and private.can_manage_task(task_id)));

-- without the grant a direct write fails loudly (42501) instead of matching no row
revoke insert, update, delete on public.task_checklist_items from authenticated, anon;
grant update (status, note, completed_at) on public.task_checklist_items to authenticated;

-- ---------------------------------------------------------------------
-- 6. v_case_checklist: origin, added_by appended (otherwise as 20261128300000)
-- ---------------------------------------------------------------------
create or replace view public.v_case_checklist with (security_invoker = true) as
select i.id as checklist_item_id, t.case_id, i.task_id, i.position, i.description, i.category_id,
       i.is_mandatory, i.status,
       (select count(*) from public.evidence e
         where e.case_id = t.case_id and e.withdrawn_at is null and e.relevance <> 'not_relevant'
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count,
       i.origin, i.added_by
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
revoke execute on function
    public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb),
    public.add_task_checklist_item(uuid, text, uuid, boolean, uuid),
    public.update_task_checklist_item(uuid, text, uuid, boolean),
    public.remove_task_checklist_item(uuid),
    public.add_field_checklist_item(uuid, text, uuid),
    public.remove_field_checklist_item(uuid)
from public, anon;
grant execute on function
    public.create_field_task(uuid, uuid, text, text, uuid, public.task_kind, timestamptz, text, uuid, text, jsonb),
    public.add_task_checklist_item(uuid, text, uuid, boolean, uuid),
    public.update_task_checklist_item(uuid, text, uuid, boolean),
    public.remove_task_checklist_item(uuid),
    public.add_field_checklist_item(uuid, text, uuid),
    public.remove_field_checklist_item(uuid)
to authenticated, service_role;
