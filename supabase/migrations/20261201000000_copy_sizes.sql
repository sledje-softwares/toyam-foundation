-- =====================================================================
-- D73 (2026-12-01): shrunk copy sizes 512 / 1024; device OCR and document photos use the original
--
-- The field app's shrunk JPEG copies change from 384 px + 1600 px (long edge) to 512 px (labelling,
-- thumbnails) and 1024 px (vehicle / scene photos in reports, phone viewer). The phone's upload
-- original is already <= 2048 px. Document photos in reports, device OCR and the Sonnet re-check read
-- the original instead of a large copy. Copies already stored (384 / 1600) and APKs already installed
-- (still sending 384 / 1600 copies and device OCR with source_width 1600) keep working.
--
--   1. evidence_derivatives.width and record_device_derivative(): 384, 512, 1024 or 1600.
--   2. evidence_ocr.source_width now means the long edge in pixels of the upright image the phone read
--      (1600 = the old 1600 px copy; a new APK sends the original's long edge, e.g. 2048). Blocks are
--      in that image's pixel coordinates. record_device_ocr() accepts 256..8192 (1600 included);
--      every other rule unchanged.
--   3. prepare_report_version() / prepare_report_preview(): every object in `photos` and
--      `unplaced_photos` carries `category_needs_ocr` (boolean): evidence_categories.needs_ocr of the
--      photo's category_code (its report placement); without a category_code (unplaced photos, a
--      chosen photo outside its category's section) true when any active label's category needs OCR;
--      false for a photo without labels. The report builder embeds the original for those (documents)
--      and the 1024 copy otherwise. Output otherwise unchanged.
--   p_derivatives_field_r / p_derivatives_staff_r do not filter on width: unchanged.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Copy widths
-- ---------------------------------------------------------------------
alter table public.evidence_derivatives drop constraint evidence_derivatives_width_check;
alter table public.evidence_derivatives
    add constraint evidence_derivatives_width_check check (width in (384, 512, 1024, 1600));
comment on table public.evidence_derivatives is
    'D51 / D73: shrunk JPEG copies the field app made of its own photos (512 labelling + thumbnails, 1024 reports + '
    'phone viewer; 384 / 1600 from APKs before D73), stored at '
    'derived/{case_id}/{original_sha256}/w{width}-{copy_sha256}.jpg. Not evidence; set once (no update / delete). '
    'Files without a copy (insurer attachments, a phone that failed to make one) are used as the original.';

-- Same as 20261117000000 except the accepted widths.
create or replace function public.record_device_derivative(
    p_case_id uuid, p_original_sha256 text, p_width int, p_storage_path text, p_sha256 text,
    p_size_bytes bigint, p_pixel_width int, p_pixel_height int)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid uuid := (select auth.uid());
    v_ev  public.evidence;
    v_row public.evidence_derivatives;
    v_new boolean := false;
begin
    if not public.is_field() then
        raise exception 'Only field operators record copies made on their phone' using errcode = '42501';
    end if;
    if p_width is null or p_width not in (384, 512, 1024, 1600) then
        raise exception 'Width must be 512 or 1024 (384 or 1600 from older app versions)' using errcode = '22023';
    end if;
    if p_original_sha256 is null or p_original_sha256 !~ '^[0-9a-f]{64}$'
       or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
        raise exception 'SHA-256 values must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if p_storage_path is null or p_storage_path <> private.derivative_path(p_case_id, p_original_sha256, p_width, p_sha256) then
        raise exception 'The shrunk copy must be stored at %', private.derivative_path(p_case_id, p_original_sha256, p_width, p_sha256)
            using errcode = '22023';
    end if;
    if p_size_bytes <= 0 or p_pixel_width <= 0 or p_pixel_height <= 0 then
        raise exception 'Size and pixel dimensions must be positive' using errcode = '22023';
    end if;
    select * into v_ev from public.evidence e where e.case_id = p_case_id and e.sha256 = p_original_sha256;
    if not found or v_ev.captured_by is distinct from v_uid then
        raise exception 'Photo not found among your uploads on this case' using errcode = 'P0002';
    end if;
    if v_ev.evidence_type <> 'photo' then
        raise exception 'Only images have shrunk copies' using errcode = '22023';
    end if;
    if v_ev.withdrawn_at is not null then
        raise exception 'This photo was withdrawn' using errcode = '55000';
    end if;
    if not private.field_derivative_access(p_case_id, v_uid) then
        raise exception 'You no longer work on this case' using errcode = '42501';
    end if;

    insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
    values (v_ev.id, p_width, p_storage_path, p_sha256, p_size_bytes, p_pixel_width, p_pixel_height)
    on conflict (evidence_id, width) do nothing
    returning * into v_row;
    v_new := found;
    if not v_new then
        select * into v_row from public.evidence_derivatives d where d.evidence_id = v_ev.id and d.width = p_width;
    end if;
    return jsonb_build_object('evidence_id', v_row.evidence_id, 'width', v_row.width, 'storage_path', v_row.storage_path,
                              'sha256', v_row.sha256, 'size_bytes', v_row.size_bytes, 'pixel_width', v_row.pixel_width,
                              'pixel_height', v_row.pixel_height, 'recorded', v_new);
end $$;
comment on function public.record_device_derivative(uuid, text, int, text, text, bigint, int, int) is
    'D73: records a shrunk copy (512 or 1024; 384 / 1600 from older APKs) the field app made of its own photo';
revoke all on function public.record_device_derivative(uuid, text, int, text, text, bigint, int, int) from public, anon;
grant execute on function public.record_device_derivative(uuid, text, int, text, text, bigint, int, int) to authenticated;

-- ---------------------------------------------------------------------
-- 2. Device OCR: source_width = long edge of the image read
-- ---------------------------------------------------------------------
alter table public.evidence_ocr drop constraint evidence_ocr_source_width_check;
alter table public.evidence_ocr
    add constraint evidence_ocr_source_width_check check (source_width is null or source_width between 256 and 8192);
comment on column public.evidence_ocr.source_width is
    'D73: long edge in pixels of the upright image the phone read; blocks are in that image''s pixel coordinates '
    '(1600 = the old 1600 px copy; newer APKs read the original, e.g. 2048). Null = the original / page (server OCR).';
comment on column public.evidence_ocr.summary is
    'Short description of the photo built on the field phone from the operator tag and the first text lines '
    '(no model); applies to the original and its shrunk copies. Stored as read (D55).';

-- Same as 20261127200000 except the source width check.
create or replace function public.record_device_ocr(
    p_case_id uuid, p_original_sha256 text, p_source_width int, p_engine_version text, p_lang text,
    p_text text, p_blocks jsonb, p_mean_confidence real, p_description text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid     uuid := (select auth.uid());
    v_ev      public.evidence;
    v_id      uuid;
    v_current boolean;
    v_skipped int := 0;
    v_blocks  jsonb;
begin
    if not public.is_field() then
        raise exception 'Only field operators record text read on their phone' using errcode = '42501';
    end if;
    if p_original_sha256 is null or p_original_sha256 !~ '^[0-9a-f]{64}$' then
        raise exception 'SHA-256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if p_source_width is null or p_source_width not between 256 and 8192 then
        raise exception 'Source width must be the long edge in pixels of the image read (256 to 8192)' using errcode = '22023';
    end if;
    if p_text is null or char_length(p_text) > 20000 then
        raise exception 'Text must be present and at most 20000 characters' using errcode = '22023';
    end if;
    if p_description is not null and char_length(p_description) > 240 then
        raise exception 'Description must be at most 240 characters' using errcode = '22023';
    end if;
    if char_length(coalesce(p_engine_version, '')) > 100 or char_length(coalesce(p_lang, '')) > 32 then
        raise exception 'Engine version (100) or language (32) too long' using errcode = '22023';
    end if;
    if p_mean_confidence is not null and (p_mean_confidence < 0 or p_mean_confidence > 1 or p_mean_confidence = 'NaN') then
        raise exception 'Mean confidence must be between 0 and 1' using errcode = '22023';
    end if;
    if p_blocks is null or jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) > 2000 then
        raise exception 'Blocks must be an array of at most 2000 entries' using errcode = '22023';
    end if;
    if exists (
        select 1 from jsonb_array_elements(p_blocks) b
         where jsonb_typeof(b) <> 'object'
            or jsonb_typeof(b->'text') is distinct from 'string' or char_length(b->>'text') > 2000
            or jsonb_typeof(b->'bbox') is distinct from 'array' or jsonb_array_length(b->'bbox') <> 4
            or exists (select 1 from jsonb_array_elements(b->'bbox') n where jsonb_typeof(n) <> 'number' or (n #>> '{}')::numeric < 0)
            or (b ? 'conf' and jsonb_typeof(b->'conf') <> 'null'
                and (jsonb_typeof(b->'conf') <> 'number' or (b->>'conf')::numeric not between 0 and 1))
            or jsonb_typeof(b->'line') is distinct from 'number' or (b->>'line')::numeric < 0
            or (b->>'line')::numeric <> trunc((b->>'line')::numeric)) then
        raise exception 'Each block needs {text, bbox:[x,y,w,h] >= 0, conf 0-1 or null, line >= 0}' using errcode = '22023';
    end if;

    select * into v_ev from public.evidence e where e.case_id = p_case_id and e.sha256 = p_original_sha256;
    if not found or v_ev.captured_by is distinct from v_uid then
        raise exception 'Photo not found among your uploads on this case' using errcode = 'P0002';
    end if;
    if v_ev.evidence_type <> 'photo' then
        raise exception 'Only photos are read on the phone' using errcode = '22023';
    end if;
    if v_ev.withdrawn_at is not null then
        raise exception 'This photo was withdrawn' using errcode = '55000';
    end if;
    if not private.field_derivative_access(p_case_id, v_uid) then
        raise exception 'You no longer work on this case' using errcode = '42501';
    end if;

    -- retry: the first recording stands
    select o.id, o.is_current into v_id, v_current from public.evidence_ocr o
     where o.evidence_id = v_ev.id and o.page_no = 1 and o.engine = 'mlkit_device';
    if found then
        return jsonb_build_object('evidence_id', v_ev.id, 'ocr_id', v_id, 'recorded', false, 'is_current', v_current,
                                  'server_ocr_skipped', false);
    end if;

    -- server OCR already read this file (from the original): keep it current, store ours beside it
    v_current := not exists (select 1 from public.evidence_ocr o
                              where o.evidence_id = v_ev.id and o.page_no = 1 and o.is_current and o.engine <> 'mlkit_device');
    select coalesce(jsonb_agg(jsonb_build_object('text', b->>'text', 'bbox', b->'bbox',
                                                 'conf', b->'conf', 'line', (b->>'line')::int) order by i), '[]'::jsonb)
      into v_blocks
      from jsonb_array_elements(p_blocks) with ordinality t (b, i);

    perform set_config('app.device_ocr', 'on', true);
    insert into public.evidence_ocr (evidence_id, page_no, engine, engine_version, lang, text, blocks, mean_confidence,
                                     is_current, created_by, summary, source_width)
    values (v_ev.id, 1, 'mlkit_device', nullif(p_engine_version, ''), nullif(p_lang, ''), p_text,
            v_blocks, p_mean_confidence, v_current, v_uid,
            nullif(btrim(coalesce(p_description, '')), ''), p_source_width)
    on conflict (evidence_id, page_no) where engine = 'mlkit_device' do nothing
    returning id into v_id;
    perform set_config('app.device_ocr', 'off', true);
    if v_id is null then   -- a concurrent retry won
        select o.id, o.is_current into v_id, v_current from public.evidence_ocr o
         where o.evidence_id = v_ev.id and o.page_no = 1 and o.engine = 'mlkit_device';
        return jsonb_build_object('evidence_id', v_ev.id, 'ocr_id', v_id, 'recorded', false, 'is_current', v_current,
                                  'server_ocr_skipped', false);
    end if;

    -- confident text: the server OCR stage has nothing to add (a running job is left to the worker,
    -- which also skips files with a current mlkit_device row)
    if v_current and btrim(p_text) <> ''
       and p_mean_confidence >= private.setting_int('device_ocr_skip_confidence_pct', 70) / 100.0 then
        update public.processing_jobs j
           set status = 'skipped', finished_at = now(), last_error = 'device OCR present', locked_at = null
         where j.evidence_id = v_ev.id and j.stage = 'ocr' and j.status = 'queued';
        get diagnostics v_skipped = row_count;
    end if;

    return jsonb_build_object('evidence_id', v_ev.id, 'ocr_id', v_id, 'recorded', true, 'is_current', v_current,
                              'server_ocr_skipped', v_skipped > 0);
end $$;
revoke all on function public.record_device_ocr(uuid, text, int, text, text, text, jsonb, real, text) from public, anon;
grant execute on function public.record_device_ocr(uuid, text, int, text, text, text, jsonb, real, text) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Report photos: category_needs_ocr
-- ---------------------------------------------------------------------
-- needs_ocr of the given category (the photo's report placement); without one, true when any active
-- label of the file is in a category that needs OCR; false for a file without labels.
create or replace function private.report_photo_needs_ocr(p_evidence_id uuid, p_category_code text) returns boolean
language sql stable security definer set search_path = '' as $$
    select case when p_category_code is not null
                then coalesce((select c.needs_ocr from public.evidence_categories c where c.code = p_category_code), false)
                else exists (select 1 from public.evidence_labels l
                               join public.evidence_categories c on c.id = l.category_id
                              where l.evidence_id = p_evidence_id and l.is_active and c.needs_ocr) end;
$$;
revoke all on function private.report_photo_needs_ocr(uuid, text) from public, anon, authenticated;

-- Adds category_needs_ocr to every photo object of a prepared array, keeping the order.
create or replace function private.report_photos_with_needs_ocr(p_photos jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(x || jsonb_build_object('category_needs_ocr',
                                  private.report_photo_needs_ocr((x ->> 'evidence_id')::uuid, x ->> 'category_code'))
                              order by o), '[]'::jsonb)
      from jsonb_array_elements(coalesce(p_photos, '[]'::jsonb)) with ordinality t (x, o);
$$;
revoke all on function private.report_photos_with_needs_ocr(jsonb) from public, anon, authenticated;

-- Same as 20261130600000 except the two report_photos_with_needs_ocr() calls before the result.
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
               and e.withdrawn_at is null and e.relevance <> 'not_relevant'), '[]'::jsonb));
    return v_result;
end $$;
