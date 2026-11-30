-- P2 WP1 (docs/17 §C5, "Database changes", D68): photos the office chose per report section (from the draft's
-- photo plan or by hand), preferred by prepare_report_version over category placement.
--
--   1. public.report_photo_choices: (case, section, position) and (case, file) unique; written only by
--      set_report_photo_choices(); staff in scope read (D44); field users nothing (rule 4).
--   2. set_report_photo_choices(case, section, photos, draft?): replaces the section's choices ([] clears, so the
--      section returns to category placement). Staff, can_manage_case, editable status, a section of the case
--      template that has categories, photos of the case (type photo, not withdrawn, not not_relevant), positions
--      unique, at most 60; a file chosen in another section is moved. A draft id must be a done draft of this
--      case for the latest judgement. Audit REPORT_PHOTOS_CHOSEN.
--   3. prepare_report_version (and so prepare_report_preview): a section with valid choices gets exactly those
--      photos in position order (caption = choice caption, else label description, else category name;
--      placement "chosen"); other sections keep private.report_file_placement minus chosen files (placement
--      "category"); unplaced_photos lists the photos in neither. For a case WITHOUT choices the output is
--      unchanged (no `placement` key is added).
--   4. private.report_values_token also covers the choices when a case has any; cases without choices keep
--      their token, so versions prepared before this migration are not invalidated.

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.report_photo_choices (
    id          uuid primary key default gen_random_uuid(),
    case_id     uuid not null references public.cases(id),
    section_key text not null check (section_key ~ '^[a-z][a-z0-9_]{0,60}$'),
    position    int  not null check (position between 1 and 1000),
    evidence_id uuid not null references public.evidence(id),
    caption     text check (caption is null or char_length(caption) <= 300),
    draft_id    uuid references public.report_drafts(id),
    chosen_by   uuid not null references public.profiles(id),
    chosen_at   timestamptz not null default now(),
    unique (case_id, section_key, position),
    unique (case_id, evidence_id)
);
create index ix_report_photo_choices_section on public.report_photo_choices (case_id, section_key, position);
comment on table public.report_photo_choices is
    'D68: photos chosen per report section (photo plan or by hand); prepare_report_version prefers them; staff only';

alter table public.report_photo_choices enable row level security;
create policy p_report_photo_choices_staff_r on public.report_photo_choices for select to authenticated
    using ((select private.sees_all_cases()) or case_id in (select private.office_case_ids()));
comment on policy p_report_photo_choices_staff_r on public.report_photo_choices is
    'Staff on cases they may manage (same scope as private.can_manage_case, D44); field users nothing (rule 4)';
revoke all on table public.report_photo_choices from anon, public, authenticated;
grant select on table public.report_photo_choices to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. set_report_photo_choices
-- ---------------------------------------------------------------------
-- p_photos: [{evidence_id, position, caption?}] (0-60). Returns the number of photos chosen for the section.
create or replace function public.set_report_photo_choices(p_case_id uuid, p_section_key text, p_photos jsonb,
                                                           p_draft_id uuid default null)
returns int
language plpgsql security definer set search_path = '' as $$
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
        if v_d.judgement_id is distinct from private.latest_case_judgement(p_case_id) then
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
        if v_ev.withdrawn_at is not null or v_ev.relevance = 'not_relevant' then
            raise exception 'Photo % was withdrawn or marked not relevant', v_p->>'evidence_id' using errcode = '22023';
        end if;
        if jsonb_typeof(v_p->'position') is distinct from 'number' or (v_p->>'position')::numeric < 1
           or (v_p->>'position')::numeric > 1000 or (v_p->>'position')::numeric <> trunc((v_p->>'position')::numeric) then
            raise exception 'Each photo needs a whole-number position of 1 to 1000' using errcode = '22023';
        end if;
        if v_p ? 'caption' and (jsonb_typeof(v_p->'caption') not in ('string', 'null') or char_length(v_p->>'caption') > 300) then
            raise exception 'A caption is text of at most 300 characters' using errcode = '22023';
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
end $$;
comment on function public.set_report_photo_choices(uuid, text, jsonb, uuid) is
    'D68: replaces the chosen photos of one report section ([] returns it to category placement)';
revoke all on function public.set_report_photo_choices(uuid, text, jsonb, uuid) from public, anon;
grant execute on function public.set_report_photo_choices(uuid, text, jsonb, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Valid choices of a case: still a photo of the case, not withdrawn, relevant, section of the template
-- ---------------------------------------------------------------------
create or replace function private.report_photo_choice_rows(p_case_id uuid, p_template_id uuid)
returns table (evidence_id uuid, section_key text, section_position int, choice_position int, caption text)
language sql stable security definer set search_path = '' as $$
    select c.evidence_id, c.section_key, s.position, c.position, c.caption
      from public.report_photo_choices c
      join public.case_template_sections s on s.template_id = p_template_id and s.key = c.section_key
      join public.evidence e on e.id = c.evidence_id and e.case_id = p_case_id
     where c.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null
       and e.relevance <> 'not_relevant';
$$;
revoke all on function private.report_photo_choice_rows(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Values token: + choices when the case has any
-- ---------------------------------------------------------------------
create or replace function private.report_values_token(p_case_id uuid) returns text
language sql stable security definer set search_path = '' as $$
    select 'v1:' || md5(coalesce(c.template_id::text, '-') || '#' || coalesce((
        select string_agg(v.field_id::text || ':' || coalesce(md5(v.value), '-') || ':' || v.source::text || ':'
                          || to_char(v.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'), ',' order by v.field_id)
          from public.case_field_values v where v.case_id = c.id), '')
        || coalesce('#photos:' || (
        select string_agg(p.section_key || ':' || p.position::text || ':' || p.evidence_id::text || ':'
                          || coalesce(md5(p.caption), '-'), ',' order by p.section_key, p.position)
          from public.report_photo_choices p where p.case_id = c.id), ''))
      from public.cases c where c.id = p_case_id;
$$;

-- ---------------------------------------------------------------------
-- 5. prepare_report_version: chosen photos first
-- ---------------------------------------------------------------------
-- Unchanged except `photos` / `unplaced_photos` when the case has choices (see the header).
create or replace function public.prepare_report_version(p_case_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
             where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null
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
                          where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null
                            and e.relevance <> 'not_relevant'
                            and not exists (select 1 from allp a where a.evidence_id = e.id)), '[]'::jsonb)
          into v_photos, v_unplaced;
    end if;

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
               and e.withdrawn_at is null and e.relevance <> 'not_relevant'), '[]'::jsonb));
    return v_result;
end $$;
