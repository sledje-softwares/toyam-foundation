-- P2 WP1 (docs/17 "Database changes", D60, D63, D68): template attributes for text assist and the AI draft.
--
--   1. case_template_fields: assist_mode (format | none; format only on long_text), draft_enabled (D68
--      `draft: false`), text_shape / text_markup (derived from the report layout by the loader, long_text
--      only), check_kind / check_group (D63 cross-verification).
--   2. case_templates: judgement (D68 outcomes, null = no AI draft) and draft_prompt (required with judgement).
--   3. Backfill of the versions loaded before this migration: long_text -> format, paragraphs.
--   4. load_case_template() reads `assist`, `draft`, `check`, `text_shape`, `text_markup`, `judgement` and
--      `draft_prompt` (missing keys -> defaults, docs/09) and re-checks every `sets` key / value against the
--      fields of the version it loads. `assist: draft` is refused with the D68 message, as in the TS loader.
--
-- Rule 8: these values come from config/templates/ through the loader; loaded rows are never edited by hand.

-- ---------------------------------------------------------------------
-- 1. Field attributes
-- ---------------------------------------------------------------------
alter table public.case_template_fields
    add column assist_mode   text    not null default 'none',
    add column draft_enabled boolean not null default true,
    add column text_shape    text,
    add column text_markup   boolean not null default false,
    add column check_kind    text,
    add column check_group   text;

alter table public.case_template_fields
    add constraint case_template_fields_assist_mode_check check (assist_mode in ('format', 'none')),
    add constraint case_template_fields_assist_long_text_check check (assist_mode = 'none' or field_type = 'long_text'),
    add constraint case_template_fields_text_shape_check check (
        text_shape is null
        or (field_type = 'long_text'
            and text_shape in ('paragraphs', 'ordered_list', 'bullet_list', 'lines', 'sections', 'merged_cell'))),
    add constraint case_template_fields_check_kind_check check (
        check_kind is null
        or check_kind in ('date', 'datetime', 'amount', 'reg_no', 'chassis_no', 'engine_no', 'policy_no', 'claim_no', 'name')),
    add constraint case_template_fields_check_kind_type_check check (
        check_kind is null or check_kind not in ('date', 'datetime') or field_type in ('date', 'datetime', 'text')),
    add constraint case_template_fields_check_group_check check (
        check_group is null or (check_kind is not null and check_group ~ '^[a-z][a-z0-9_]{1,40}$'));

comment on column public.case_template_fields.assist_mode is
    'D60: format = the field has the Format action (long_text only); none = no text assist. From the YAML `assist`';
comment on column public.case_template_fields.draft_enabled is
    'D68: false = the field is left out of the AI draft output (sent as read-only context). From the YAML `draft: false`';
comment on column public.case_template_fields.text_shape is
    'Long text only: shape the report layout prints (paragraphs, ordered_list, bullet_list, lines, sections, merged_cell); derived by the loader';
comment on column public.case_template_fields.text_markup is
    'Long text only: true where the layout allows **bold** markup; derived by the loader';
comment on column public.case_template_fields.check_kind is 'D63: cross-verification kind (YAML `check.kind`)';
comment on column public.case_template_fields.check_group is 'D63: fields of one group must agree (YAML `check.group`)';

create index ix_case_template_fields_check_group on public.case_template_fields (template_id, check_group)
    where check_group is not null;

-- ---------------------------------------------------------------------
-- 2. Template judgement and draft prompt (D68)
-- ---------------------------------------------------------------------
alter table public.case_templates
    add column judgement    jsonb,
    add column draft_prompt text;

alter table public.case_templates
    add constraint case_templates_judgement_check check (
        judgement is null
        or (jsonb_typeof(judgement) = 'object'
            and jsonb_typeof(judgement -> 'outcomes') = 'array'
            and jsonb_array_length(judgement -> 'outcomes') between 2 and 6)),
    add constraint case_templates_draft_prompt_check check (
        draft_prompt is null or char_length(btrim(draft_prompt)) between 1 and 8000),
    add constraint case_templates_judgement_prompt_check check ((judgement is null) = (draft_prompt is null));

comment on column public.case_templates.judgement is
    'D68: {outcomes: [{key, label, sets?}]} the office chooses from before the AI draft; null = the template has no AI draft';
comment on column public.case_templates.draft_prompt is
    'D68: case-type instructions for the whole-report draft (versioned with the template, rule 8)';

-- ---------------------------------------------------------------------
-- 3. Backfill versions loaded before this migration (docs/09 defaults)
-- ---------------------------------------------------------------------
update public.case_template_fields
   set assist_mode = 'format', text_shape = 'paragraphs'
 where field_type = 'long_text';

-- ---------------------------------------------------------------------
-- 4. Value of a judgement `sets` entry valid for a field (docs/09 "Template keys"); '' = valid
-- ---------------------------------------------------------------------
create or replace function private.judgement_value_error(p_type public.template_field_type, p_options jsonb, p_value jsonb)
returns text
language plpgsql immutable set search_path = '' as $$
begin
    if p_value is null or jsonb_typeof(p_value) = 'null' then
        return '';
    end if;
    case p_type
        when 'choice' then
            if jsonb_typeof(p_value) = 'string' and coalesce(p_options, '[]'::jsonb) @> jsonb_build_array(p_value #>> '{}') then
                return '';
            end if;
            return 'must be one of the options';
        when 'multi_choice' then
            if jsonb_typeof(p_value) = 'array'
               and not exists (select 1 from jsonb_array_elements(p_value) x
                                where jsonb_typeof(x) <> 'string' or not (coalesce(p_options, '[]'::jsonb) @> jsonb_build_array(x #>> '{}'))) then
                return '';
            end if;
            return 'must be a list of options';
        when 'boolean' then
            if jsonb_typeof(p_value) = 'string' and (p_value #>> '{}') in ('Yes', 'No') then
                return '';
            end if;
            return 'must be Yes or No';
        when 'text' then
            if jsonb_typeof(p_value) = 'string' and char_length(p_value #>> '{}') <= 4000 then
                return '';
            end if;
            return 'must be text up to 4000 characters';
        when 'long_text' then
            if jsonb_typeof(p_value) = 'string' and char_length(p_value #>> '{}') <= 20000 then
                return '';
            end if;
            return 'must be text up to 20000 characters';
        when 'date' then
            if jsonb_typeof(p_value) = 'string' and (p_value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$' then
                return '';
            end if;
            return 'must be a date yyyy-mm-dd';
        else
            return 'fields of type ' || p_type::text || ' cannot be set by an outcome';
    end case;
end $$;
revoke all on function private.judgement_value_error(public.template_field_type, jsonb, jsonb) from public, anon;
-- load_case_template() is security invoker (admin or service role), so the caller needs execute; pure function
grant execute on function private.judgement_value_error(public.template_field_type, jsonb, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. load_case_template(): attributes, judgement, draft_prompt
-- ---------------------------------------------------------------------
-- Same body as 20261119500000_category_field_map plus: per-field attributes (validated, defaults filled),
-- judgement / draft_prompt (shape checked before the insert, `sets` checked against the inserted fields).
create or replace function public.load_case_template(p_config jsonb, p_source_file text default null,
                                                     p_activate boolean default true)
returns table (template_id uuid, version int, created boolean)
language plpgsql security invoker set search_path = '' as $$
declare
    v_sha        text := encode(extensions.digest(p_config::text, 'sha256'), 'hex');
    v_insurer    uuid;
    v_claim      public.claim_type := (p_config->>'claim_type')::public.claim_type;
    v_variant    text := coalesce(p_config->>'variant', 'general');
    v_existing   uuid;
    v_version    int;
    v_tid        uuid;
    v_sec        jsonb;  v_sec_ord int;  v_sec_id uuid;
    v_fld        jsonb;  v_fld_ord int;
    v_code       text;   v_cat_ord int;  v_cat uuid;
    v_missing    text[] := '{}';
    v_formats    text[];
    v_map        jsonb := p_config->'category_fields';
    v_entry      jsonb;  v_key text;  v_score jsonb;  v_bad boolean;
    -- field attributes
    v_ftype      public.template_field_type;
    v_fkey       text;
    v_assist     text;
    v_draft      boolean;
    v_shape      text;
    v_markup     boolean;
    v_check      jsonb;
    v_ckind      text;
    v_cgroup     text;
    -- judgement
    v_judgement  jsonb := p_config->'judgement';
    v_prompt     text;
    v_outcome    jsonb;  v_out_ord int;
    v_okeys      text[] := '{}';
    v_set_key    text;   v_set_val jsonb;
    v_field      public.case_template_fields;
    v_err        text;
begin
    if not (public.is_admin() or private.is_archive_writer()) then
        raise exception 'Only an admin can load templates' using errcode = '42501';
    end if;
    select i.id into v_insurer from public.insurers i where i.code = p_config->>'insurer_code';
    if v_insurer is null then
        raise exception 'Unknown insurer code %', p_config->>'insurer_code' using errcode = '22023';
    end if;

    select t.id, t.version into v_existing, v_version from public.case_templates t
     where t.insurer_id = v_insurer and t.claim_type = v_claim and t.variant = v_variant and t.config_sha256 = v_sha
     order by t.version desc limit 1;
    if p_config ? 'report_layout' and jsonb_typeof(p_config->'report_layout') not in ('object', 'null') then
        raise exception 'report_layout must be an object' using errcode = '22023';
    end if;

    if v_existing is not null then
        if p_activate then
            update public.case_templates t set is_active = false
             where t.insurer_id = v_insurer and t.claim_type = v_claim and t.variant = v_variant
               and t.is_active and t.id <> v_existing;
            update public.case_templates t set is_active = true where t.id = v_existing;
        end if;
        return query select v_existing, v_version, false;
        return;
    end if;

    -- every category code must exist
    select coalesce(array_agg(distinct c.code), '{}') into v_missing
      from jsonb_array_elements(coalesce(p_config->'sections', '[]')) s,
           jsonb_array_elements_text(coalesce(s->'categories', '[]')) c(code)
     where not exists (select 1 from public.evidence_categories e where e.code = c.code);
    if cardinality(v_missing) > 0 then
        raise exception 'Unknown evidence categories: %', array_to_string(v_missing, ', ') using errcode = '22023';
    end if;

    -- category_fields: {<category code>: {<field key>: score}}; every code and key must exist, 0 < score <= 1
    if v_map is not null and jsonb_typeof(v_map) <> 'null' then
        if jsonb_typeof(v_map) <> 'object' then
            raise exception 'category_fields must be an object' using errcode = '22023';
        end if;
        for v_code, v_entry in select k, v from jsonb_each(v_map) x(k, v) loop
            if not exists (select 1 from public.evidence_categories e where e.code = v_code) then
                raise exception 'category_fields: unknown evidence category %', v_code using errcode = '22023';
            end if;
            if jsonb_typeof(v_entry) <> 'object' then
                raise exception 'category_fields.%: must be an object of field key → score', v_code using errcode = '22023';
            end if;
            for v_key, v_score in select k, v from jsonb_each(v_entry) x(k, v) loop
                if not exists (select 1 from jsonb_array_elements(coalesce(p_config->'sections', '[]')) s,
                                             jsonb_array_elements(coalesce(s->'fields', '[]')) f
                                where f->>'key' = v_key) then
                    raise exception 'category_fields.%: unknown field %', v_code, v_key using errcode = '22023';
                end if;
                v_bad := jsonb_typeof(v_score) <> 'number';
                if not v_bad then
                    v_bad := (v_score::text)::numeric <= 0 or (v_score::text)::numeric > 1;
                end if;
                if v_bad then
                    raise exception 'category_fields.%.%: score must be a number in (0, 1]', v_code, v_key using errcode = '22023';
                end if;
            end loop;
        end loop;
    end if;

    -- judgement / draft_prompt shape (D68); `sets` are checked against the inserted fields below
    if v_judgement is not null and jsonb_typeof(v_judgement) = 'null' then
        v_judgement := null;
    end if;
    if p_config ? 'draft_prompt' and jsonb_typeof(p_config->'draft_prompt') not in ('string', 'null') then
        raise exception 'draft_prompt must be text' using errcode = '22023';
    end if;
    v_prompt := p_config->>'draft_prompt';
    if v_judgement is null then
        if v_prompt is not null then
            raise exception 'draft_prompt is refused without judgement' using errcode = '22023';
        end if;
    else
        if jsonb_typeof(v_judgement) <> 'object' then
            raise exception 'judgement must be {outcomes: [...]}' using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_object_keys(v_judgement) k where k <> 'outcomes') then
            raise exception 'judgement: unknown key %',
                (select string_agg(k, ', ' order by k) from jsonb_object_keys(v_judgement) k where k <> 'outcomes')
                using errcode = '22023';
        end if;
        if v_prompt is null then
            raise exception 'judgement needs a draft_prompt' using errcode = '22023';
        end if;
        if char_length(btrim(v_prompt)) < 1 or char_length(v_prompt) > 8000 then
            raise exception 'draft_prompt must be 1 to 8000 characters' using errcode = '22023';
        end if;
        if jsonb_typeof(v_judgement->'outcomes') is distinct from 'array'
           or jsonb_array_length(v_judgement->'outcomes') not between 2 and 6 then
            raise exception 'judgement.outcomes must be 2 to 6 items' using errcode = '22023';
        end if;
        for v_outcome, v_out_ord in select e, o::int from jsonb_array_elements(v_judgement->'outcomes') with ordinality x(e, o) loop
            if jsonb_typeof(v_outcome) <> 'object' then
                raise exception 'judgement.outcomes[%]: must be {key, label, sets?}', v_out_ord - 1 using errcode = '22023';
            end if;
            if exists (select 1 from jsonb_object_keys(v_outcome) k where k not in ('key', 'label', 'sets')) then
                raise exception 'judgement.outcomes[%]: unknown key %', v_out_ord - 1,
                    (select string_agg(k, ', ' order by k) from jsonb_object_keys(v_outcome) k where k not in ('key', 'label', 'sets'))
                    using errcode = '22023';
            end if;
            if jsonb_typeof(v_outcome->'key') is distinct from 'string' or (v_outcome->>'key') !~ '^[a-z][a-z0-9_]{1,40}$' then
                raise exception 'judgement.outcomes[%]: key must match ^[a-z][a-z0-9_]{1,40}$', v_out_ord - 1 using errcode = '22023';
            end if;
            if (v_outcome->>'key') = any (v_okeys) then
                raise exception 'judgement.outcomes[%]: duplicate key %', v_out_ord - 1, v_outcome->>'key' using errcode = '22023';
            end if;
            v_okeys := v_okeys || (v_outcome->>'key');
            if jsonb_typeof(v_outcome->'label') is distinct from 'string'
               or char_length(v_outcome->>'label') not between 1 and 80 then
                raise exception 'judgement.outcomes[%]: label must be 1 to 80 characters', v_out_ord - 1 using errcode = '22023';
            end if;
            if v_outcome ? 'sets' and jsonb_typeof(v_outcome->'sets') <> 'object' then
                raise exception 'judgement.outcomes[%]: sets must be a map of field key → value', v_out_ord - 1 using errcode = '22023';
            end if;
        end loop;
    end if;

    select coalesce(max(t.version), 0) + 1 into v_version from public.case_templates t
     where t.insurer_id = v_insurer and t.claim_type = v_claim and t.variant = v_variant;
    v_formats := case when jsonb_typeof(p_config->'output_formats') = 'array'
                           and jsonb_array_length(p_config->'output_formats') > 0
                      then array(select jsonb_array_elements_text(p_config->'output_formats'))
                      else '{pdf,docx}'::text[] end;

    insert into public.case_templates (insurer_id, claim_type, variant, name, version, is_active,
                                       requires_approval, output_formats, default_output_format,
                                       docx_template_path, intake_rules, report_email, report_layout,
                                       judgement, draft_prompt,
                                       source_file, config_sha256, created_by)
    values (v_insurer, v_claim, v_variant, p_config->>'name', v_version, false,
            coalesce((p_config->>'requires_approval')::boolean, true), v_formats,
            coalesce(p_config->>'default_output_format', v_formats[1]),
            p_config->>'docx_template_path', coalesce(p_config->'intake_rules', '{}'),
            coalesce(p_config->'report_email', '{}'),
            case when jsonb_typeof(p_config->'report_layout') = 'object' then p_config->'report_layout' end,
            v_judgement, v_prompt,
            p_source_file, v_sha, (select auth.uid()))
    returning id into v_tid;

    for v_sec, v_sec_ord in select e, o::int from jsonb_array_elements(coalesce(p_config->'sections', '[]')) with ordinality x(e, o) loop
        insert into public.case_template_sections (template_id, key, title, position, guidance)
        values (v_tid, v_sec->>'key', v_sec->>'title', v_sec_ord, v_sec->>'guidance')
        returning id into v_sec_id;

        for v_code, v_cat_ord in select c, o::int from jsonb_array_elements_text(coalesce(v_sec->'categories', '[]')) with ordinality x(c, o) loop
            select e.id into v_cat from public.evidence_categories e where e.code = v_code;
            insert into public.case_template_section_categories (section_id, category_id, position)
            values (v_sec_id, v_cat, v_cat_ord);
        end loop;

        for v_fld, v_fld_ord in select e, o::int from jsonb_array_elements(coalesce(v_sec->'fields', '[]')) with ordinality x(e, o) loop
            v_ftype := coalesce((v_fld->>'type')::public.template_field_type, 'text');
            v_fkey  := v_fld->>'key';

            -- assist (D60, D68): format | none; default format for long_text
            if v_fld ? 'assist' and jsonb_typeof(v_fld->'assist') <> 'null' then
                if jsonb_typeof(v_fld->'assist') <> 'string' then
                    raise exception 'Field %: assist must be format or none', v_fkey using errcode = '22023';
                end if;
                v_assist := v_fld->>'assist';
                if v_assist = 'draft' then
                    raise exception 'Field %: assist draft was removed (D68): the whole report is drafted; use draft: false to exclude a field', v_fkey
                        using errcode = '22023';
                end if;
                if v_assist not in ('format', 'none') then
                    raise exception 'Field %: assist must be format or none', v_fkey using errcode = '22023';
                end if;
                if v_assist = 'format' and v_ftype <> 'long_text' then
                    raise exception 'Field %: assist format is only for long_text fields', v_fkey using errcode = '22023';
                end if;
            else
                v_assist := case when v_ftype = 'long_text' then 'format' else 'none' end;
            end if;

            -- draft (D68): only false excludes the field; default drafted
            if v_fld ? 'draft' and jsonb_typeof(v_fld->'draft') <> 'null' then
                if jsonb_typeof(v_fld->'draft') <> 'boolean' then
                    raise exception 'Field %: draft must be true or false', v_fkey using errcode = '22023';
                end if;
                v_draft := (v_fld->>'draft')::boolean;
            else
                v_draft := true;
            end if;

            -- text_shape / text_markup: long_text only (derived by the loader; defaults paragraphs / false)
            if v_ftype = 'long_text' then
                if v_fld ? 'text_shape' and jsonb_typeof(v_fld->'text_shape') <> 'null' then
                    v_shape := v_fld->>'text_shape';
                    if jsonb_typeof(v_fld->'text_shape') <> 'string'
                       or v_shape not in ('paragraphs', 'ordered_list', 'bullet_list', 'lines', 'sections', 'merged_cell') then
                        raise exception 'Field %: unknown text_shape %', v_fkey, v_fld->>'text_shape' using errcode = '22023';
                    end if;
                else
                    v_shape := 'paragraphs';
                end if;
                if v_fld ? 'text_markup' and jsonb_typeof(v_fld->'text_markup') <> 'null' then
                    if jsonb_typeof(v_fld->'text_markup') <> 'boolean' then
                        raise exception 'Field %: text_markup must be true or false', v_fkey using errcode = '22023';
                    end if;
                    v_markup := (v_fld->>'text_markup')::boolean;
                else
                    v_markup := false;
                end if;
            else
                v_shape := null;
                v_markup := false;
            end if;

            -- check (D63): {kind, group?}
            v_ckind := null; v_cgroup := null;
            v_check := v_fld->'check';
            if v_check is not null and jsonb_typeof(v_check) <> 'null' then
                if jsonb_typeof(v_check) <> 'object' then
                    raise exception 'Field %: check must be {kind, group?}', v_fkey using errcode = '22023';
                end if;
                if exists (select 1 from jsonb_object_keys(v_check) k where k not in ('kind', 'group')) then
                    raise exception 'Field %: check has an unknown key', v_fkey using errcode = '22023';
                end if;
                v_ckind := v_check->>'kind';
                if jsonb_typeof(v_check->'kind') is distinct from 'string'
                   or v_ckind not in ('date', 'datetime', 'amount', 'reg_no', 'chassis_no', 'engine_no', 'policy_no', 'claim_no', 'name') then
                    raise exception 'Field %: unknown check kind %', v_fkey, coalesce(v_check->>'kind', 'null') using errcode = '22023';
                end if;
                if v_ckind in ('date', 'datetime') and v_ftype not in ('date', 'datetime', 'text') then
                    raise exception 'Field %: check kind % needs a date, datetime or text field', v_fkey, v_ckind using errcode = '22023';
                end if;
                if v_check ? 'group' and jsonb_typeof(v_check->'group') <> 'null' then
                    v_cgroup := v_check->>'group';
                    if jsonb_typeof(v_check->'group') <> 'string' or v_cgroup !~ '^[a-z][a-z0-9_]{1,40}$' then
                        raise exception 'Field %: check group must match ^[a-z][a-z0-9_]{1,40}$', v_fkey using errcode = '22023';
                    end if;
                end if;
            end if;

            insert into public.case_template_fields (template_id, section_id, key, label, field_type, source,
                                                     is_required, options, extract, help_text, position,
                                                     assist_mode, draft_enabled, text_shape, text_markup,
                                                     check_kind, check_group)
            values (v_tid, v_sec_id, v_fkey, v_fld->>'label', v_ftype,
                    coalesce((v_fld->>'source')::public.template_field_source, 'office'),
                    coalesce((v_fld->>'required')::boolean, false),
                    coalesce(v_fld->'options', '[]'), coalesce(v_fld->'extract', '{}'),
                    v_fld->>'help', v_fld_ord,
                    v_assist, v_draft, v_shape, v_markup, v_ckind, v_cgroup);
        end loop;
    end loop;

    -- judgement `sets`: keys are fields of this version, drafted, values valid for the field type
    if v_judgement is not null then
        for v_outcome, v_out_ord in select e, o::int from jsonb_array_elements(v_judgement->'outcomes') with ordinality x(e, o) loop
            for v_set_key, v_set_val in select k, v from jsonb_each(coalesce(v_outcome->'sets', '{}'::jsonb)) x(k, v) loop
                select * into v_field from public.case_template_fields f where f.template_id = v_tid and f.key = v_set_key;
                if not found then
                    raise exception 'judgement.outcomes[%]: sets names unknown field %', v_out_ord - 1, v_set_key using errcode = '22023';
                end if;
                if not v_field.draft_enabled then
                    raise exception 'judgement.outcomes[%]: sets field % may not be draft: false', v_out_ord - 1, v_set_key using errcode = '22023';
                end if;
                v_err := private.judgement_value_error(v_field.field_type, v_field.options, v_set_val);
                if v_err <> '' then
                    raise exception 'judgement.outcomes[%]: sets % %', v_out_ord - 1, v_set_key, v_err using errcode = '22023';
                end if;
            end loop;
        end loop;
    end if;

    -- category → field map (validated above)
    if jsonb_typeof(v_map) = 'object' then
        insert into public.case_template_category_fields (template_id, category_id, field_id, score)
        select v_tid, ec.id, f.id, (m.score::text)::real
          from jsonb_each(v_map) c(code, fields)
          cross join lateral jsonb_each(c.fields) m(key, score)
          join public.evidence_categories ec on ec.code = c.code
          join public.case_template_fields f on f.template_id = v_tid and f.key = m.key;
    end if;

    -- field checklists linked by name (in-use checklists of this insurer or all insurers)
    insert into public.case_template_checklists (template_id, checklist_template_id, is_default)
    select v_tid, ct.id, coalesce((c->>'default')::boolean, false)
      from jsonb_array_elements(coalesce(p_config->'checklists', '[]')) c
      join lateral (select t.id from public.checklist_templates t
                     where lower(t.name) = lower(c->>'name') and t.is_active
                       and (t.insurer_id = v_insurer or t.insurer_id is null)
                     order by (t.insurer_id is not null) desc limit 1) ct on true;

    if p_activate then
        update public.case_templates t set is_active = false
         where t.insurer_id = v_insurer and t.claim_type = v_claim and t.variant = v_variant and t.is_active;
        update public.case_templates t set is_active = true where t.id = v_tid;
    end if;
    return query select v_tid, v_version, true;
end $$;

comment on function public.load_case_template(jsonb, text, boolean) is
    'Loads one template version from config JSON (report_layout D51, category_fields gap 26, field assist / draft / check / '
    'text shape D60-D63, judgement + draft_prompt D68); identical config is a no-op';
