-- =====================================================================
-- D79 (2026-12-08, user decision): a location line on every file
--
--   "26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32"  (lat, long · place · capture time in IST)
--
-- shown wherever the AI description of a file is shown (office viewer / tiles / report panel / thread; field file
-- info). The line is built in the apps (supabase/functions/_shared/location/line.ts) from evidence columns:
--
--   1. evidence.capture_place text: the place the phone's geocoder named for the file's coordinates at capture
--      time (Android Geocoder through expo-location, retried before upload when the phone was offline; free, no
--      paid API). Null when unknown (no coordinates, lookup failed, older APKs, insurer files). At most 160
--      characters, no control characters. Set at insert only: evidence_guard already freezes every column that
--      is not in its mutable list, so it is immutable like the other core fields (rule 2).
--   2. evidence.capture_time_source text: where device_captured_at came from: 'shutter' (camera), 'exif' (the
--      file's own EXIF date: gallery / shared / insurer files), 'file' (file modification time), 'received'
--      (no time at all: the phone's clock when picked). Only 'shutter' and 'exif' times are shown. Null on rows
--      from before D79 (camera rows still show their time; picked files do not). Set at insert only.
--   3. latitude / longitude now also carry the GPS of a gallery / shared file's own EXIF (never the phone's
--      position at pick time, D79) and of an insurer attachment's EXIF (below). gps_accuracy_m stays camera only.
--   4. post_thread_message() (open task) and private.post_field_files() (late / drain path): each file object
--      may carry `capture_place` (cleaned: controls -> spaces, trimmed, cut at 160, empty -> null; never refused)
--      and `capture_time_source` (unknown values -> null; 'shutter' only for camera files). Otherwise unchanged
--      from 20261201100000.
--   5. Insurer mail attachments: the intake function reads GPS + DateTimeOriginal from each JPEG attachment and
--      calls record_attachment_location() (service role) before intake_ingest. The row is keyed by the file's
--      SHA-256 (attachments are content-addressed) in private.attachment_locations; a BEFORE INSERT trigger on
--      evidence copies it into latitude / longitude (and device_captured_at + capture_time_source 'exif' when the
--      EXIF had a date) for email_attachment rows. No change to intake_ingest or the evidence linking functions.
--   Reads: plain evidence columns, so the field app (p_evidence_field_r: only files it can see) and the office
--   (D44 scope) read them with the rows they already see. No policy or view changes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
alter table public.evidence add column capture_place text
    constraint evidence_capture_place_check
    check (capture_place is null or (char_length(capture_place) between 1 and 160 and capture_place !~ '[[:cntrl:]]'));
alter table public.evidence add column capture_time_source text
    constraint evidence_capture_time_source_check
    check (capture_time_source is null or capture_time_source in ('shutter', 'exif', 'file', 'received'));
comment on column public.evidence.capture_place is
    'D79: place name the phone''s geocoder gave for latitude / longitude at capture (e.g. "Hazratganj, Lucknow"). '
    'Set at insert only (immutable, evidence_guard); null when unknown, for older APKs and insurer files.';
comment on column public.evidence.capture_time_source is
    'D79: where device_captured_at came from: shutter (camera), exif (the file''s own EXIF date), file (file '
    'modification time), received (none: the phone''s clock when picked). Null before D79. Set at insert only.';
comment on column public.evidence.latitude is
    'Where the file was captured: the phone''s fix at the shutter for camera files; the file''s own EXIF GPS for '
    'gallery / shared files and insurer attachments (D79), never the phone''s position when a file is picked.';

-- ---------------------------------------------------------------------
-- 2. Item helpers (post_thread_message runs as the caller)
-- ---------------------------------------------------------------------
create or replace function private.clean_capture_place(p text) returns text
language sql immutable set search_path = '' as $$
    select nullif(btrim(left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', ' ', 'g'),
                                                  '\s+', ' ', 'g')), 160)), '');
$$;

create or replace function private.item_capture_time_source(p_item jsonb) returns text
language sql immutable set search_path = '' as $$
    select case when p_item ->> 'capture_time_source' in ('exif', 'file', 'received') then p_item ->> 'capture_time_source'
                when p_item ->> 'capture_time_source' = 'shutter' and p_item ->> 'capture_source' = 'camera' then 'shutter'
           end;
$$;

revoke all on function private.clean_capture_place(text), private.item_capture_time_source(jsonb) from public, anon;
grant execute on function private.clean_capture_place(text), private.item_capture_time_source(jsonb)
    to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. post_thread_message (3a) and private.post_field_files (3b, late / drain path): `capture_place` and
--    `capture_time_source` per file; otherwise unchanged from 20261201100000.
-- ---------------------------------------------------------------------
create or replace function public.post_thread_message(
    p_case_id uuid, p_client_message_id uuid, p_kind public.message_kind, p_body text default null,
    p_task_id uuid default null, p_reply_to uuid default null, p_items jsonb default '[]')
returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_msg  uuid;
    v_task uuid := p_task_id;
    v_item jsonb;
    v_ev   uuid;
    v_cat  uuid;
begin
    if p_client_message_id is null then
        raise exception 'client_message_id is required' using errcode = '22023';
    end if;
    select m.id into v_msg from public.case_messages m where m.client_message_id = p_client_message_id;
    if v_msg is not null then
        return v_msg;                                         -- retry of an already stored message
    end if;
    if p_kind not in ('text', 'media', 'voice') then
        raise exception 'Use create_field_task() for requests' using errcode = '22023';
    end if;
    if p_kind = 'text' and nullif(btrim(coalesce(p_body, '')), '') is null then
        raise exception 'A text message needs a body' using errcode = '22023';
    end if;
    if p_kind in ('media', 'voice') and coalesce(jsonb_array_length(p_items), 0) = 0 then
        raise exception 'A media message needs at least one file' using errcode = '22023';
    end if;
    if coalesce(jsonb_array_length(p_items), 0) > 30 then
        raise exception 'At most 30 files per message' using errcode = '22023';
    end if;
    perform private.check_items_media(p_items);                                     -- D74

    if p_kind in ('media', 'voice') and public.is_field() then
        if v_task is null then
            select t.id into v_task from public.tasks t
             where t.case_id = p_case_id and t.assignee_id = v_uid and t.status in ('pending', 'in_progress')
             order by t.created_at desc limit 1;
        elsif not exists (select 1 from public.tasks t where t.id = v_task and t.case_id = p_case_id
                             and t.assignee_id = v_uid and t.status in ('pending', 'in_progress')) then
            -- D43: files captured before the task closed / was reassigned
            return private.post_late_message(p_case_id, p_client_message_id, p_kind, p_body, p_task_id, p_reply_to, p_items);
        end if;
        if v_task is null then
            return private.post_late_message(p_case_id, p_client_message_id, p_kind, p_body, null, p_reply_to, p_items);
        end if;
    end if;

    insert into public.case_messages (case_id, sender_id, kind, body, task_id, reply_to_id, client_message_id)
    values (p_case_id, v_uid, p_kind, nullif(btrim(coalesce(p_body, '')), ''), v_task, p_reply_to, p_client_message_id)
    returning id into v_msg;

    for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
        v_ev := null;
        insert into public.evidence (case_id, task_id, checklist_item_id, message_id, evidence_type, capture_source,
                                     storage_path, mime_type, size_bytes, sha256, captured_by, original_filename,
                                     device_captured_at, latitude, longitude, gps_accuracy_m, device_info, exif,
                                     media_info, capture_place, capture_time_source)
        values (p_case_id, v_task, nullif(v_item->>'checklist_item_id', '')::uuid, v_msg,
                (v_item->>'evidence_type')::public.evidence_type,
                (v_item->>'capture_source')::public.capture_source,
                v_item->>'storage_path', v_item->>'mime_type', (v_item->>'size_bytes')::bigint,
                v_item->>'sha256', v_uid, v_item->>'original_filename',
                (v_item->>'device_captured_at')::timestamptz,
                (v_item->>'latitude')::double precision, (v_item->>'longitude')::double precision,
                (v_item->>'gps_accuracy_m')::real,
                coalesce(v_item->'device_info', '{}'), coalesce(v_item->'exif', '{}'),
                private.item_media_info(v_item),
                private.clean_capture_place(v_item->>'capture_place'),                     -- D79
                private.item_capture_time_source(v_item))
        on conflict (case_id, sha256) where sha256 is not null do nothing   -- already stored: skip (rule 6)
        returning id into v_ev;
        continue when v_ev is null;

        if nullif(v_item->>'category_code', '') is not null then
            select c.id into v_cat from public.evidence_categories c where c.code = v_item->>'category_code' and c.is_active;
            if v_cat is not null then
                insert into public.evidence_labels (evidence_id, category_id, confidence, source)
                values (v_ev, v_cat, 1, 'operator');
            end if;
        end if;
        if jsonb_typeof(v_item->'ocr') = 'object' and nullif(v_item->'ocr'->>'text', '') is not null then
            insert into public.evidence_ocr (evidence_id, page_no, engine, engine_version, lang, text, blocks, mean_confidence)
            values (v_ev, coalesce((v_item->'ocr'->>'page_no')::int, 1), coalesce(v_item->'ocr'->>'engine', 'device'),
                    v_item->'ocr'->>'engine_version', v_item->'ocr'->>'lang', v_item->'ocr'->>'text',
                    coalesce(v_item->'ocr'->'blocks', '[]'), (v_item->'ocr'->>'mean_confidence')::real);
        end if;
    end loop;

    -- first upload starts the field task
    if public.is_field() and v_task is not null then
        update public.tasks t set status = 'in_progress' where t.id = v_task and t.status = 'pending';
    end if;
    return v_msg;
end $$;

-- ---------------------------------------------------------------------
-- 3b. Late / drained files (D74 `media` and D79 keys per file)
-- ---------------------------------------------------------------------
create or replace function private.post_field_files(
    p_actor uuid, p_mode text, p_device_id uuid,
    p_case_id uuid, p_client_message_id uuid, p_kind public.message_kind, p_body text,
    p_task_id uuid, p_reply_to uuid, p_items jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    v_msg    uuid;
    v_sender uuid;
    v_task   uuid := p_task_id;
    v_item   jsonb;
    v_ev     uuid;
    v_cat    uuid;
    v_at     timestamptz;
    v_hold   public.task_holds;
    v_deact  timestamptz;
    v_n      int := coalesce(jsonb_array_length(case when jsonb_typeof(p_items) = 'array' then p_items end), 0);
begin
    if p_mode not in ('late', 'drain') or p_actor is null then
        raise exception 'Invalid mode' using errcode = '22023';
    end if;
    if p_client_message_id is null then
        raise exception 'client_message_id is required' using errcode = '22023';
    end if;
    select m.id, m.sender_id into v_msg, v_sender from public.case_messages m where m.client_message_id = p_client_message_id;
    if v_msg is not null then
        if v_sender is distinct from p_actor then
            raise exception 'client_message_id is already used' using errcode = '42501';
        end if;
        return v_msg;                                         -- retry of an already stored message
    end if;
    if p_kind not in ('media', 'voice') then
        raise exception 'Only files can be sent after the task closed' using errcode = '22023';
    end if;
    if v_n = 0 then
        raise exception 'A media message needs at least one file' using errcode = '22023';
    end if;
    if v_n > 30 then
        raise exception 'At most 30 files per message' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(p_items) i where jsonb_typeof(i) <> 'object') then
        raise exception 'Each file must be an object' using errcode = '22023';
    end if;
    perform private.check_items_media(p_items);                                     -- D74

    -- task: as given, or the actor's most recent hold on this case whose window covers every file
    if v_task is null then
        select h.task_id into v_task
          from public.task_holds h join public.tasks t on t.id = h.task_id
         where t.case_id = p_case_id and h.profile_id = p_actor
           and not exists (select 1 from jsonb_array_elements(p_items) i
                            where not private.field_upload_allowed(h.task_id, p_actor,
                                      (nullif(i->>'device_captured_at', ''))::timestamptz))
         order by h.held_from desc limit 1;
    end if;
    if v_task is null or not exists (select 1 from public.tasks t where t.id = v_task and t.case_id = p_case_id) then
        raise exception 'No task on this case accepts these files' using errcode = '42501', hint = 'upload_window_closed';
    end if;

    for v_item in select * from jsonb_array_elements(p_items) loop
        v_at := (nullif(v_item->>'device_captured_at', ''))::timestamptz;
        if not private.field_upload_allowed(v_task, p_actor, v_at) then
            raise exception 'File captured outside the upload window' using errcode = '42501', hint = 'upload_window_closed';
        end if;
        if coalesce(v_item->>'capture_source', '') not in ('camera', 'gallery', 'share') then
            raise exception 'capture_source must be camera, gallery or share' using errcode = '22023';
        end if;
        if coalesce(v_item->>'evidence_type', '') not in ('photo', 'video', 'audio', 'document') then
            raise exception 'evidence_type must be photo, video, audio or document' using errcode = '22023';
        end if;
        if coalesce(v_item->>'sha256', '') !~ '^[0-9a-f]{64}$'
           or coalesce(v_item->>'storage_path', '') !~ ('^cases/' || p_case_id::text || '/tasks/' || v_task::text
                                                       || '/' || (v_item->>'sha256') || '\.[a-z0-9]{1,8}$') then
            raise exception 'storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.{ext}' using errcode = '22023';
        end if;
    end loop;

    if p_reply_to is not null and not exists (select 1 from public.case_messages m
                                               where m.id = p_reply_to and m.case_id = p_case_id and m.visibility = 'all') then
        raise exception 'Reply must be to a message in this thread' using errcode = '22023';
    end if;

    select * into v_hold from public.task_holds h
     where h.task_id = v_task and h.profile_id = p_actor order by h.held_from desc limit 1;
    select p.deactivated_at into v_deact from public.profiles p where p.id = p_actor;

    insert into public.case_messages (case_id, sender_id, kind, body, task_id, reply_to_id, client_message_id)
    values (p_case_id, p_actor, p_kind, nullif(btrim(coalesce(p_body, '')), ''), v_task, p_reply_to, p_client_message_id)
    returning id into v_msg;

    for v_item in select * from jsonb_array_elements(p_items) loop
        v_ev := null;
        insert into public.evidence (case_id, task_id, checklist_item_id, message_id, evidence_type, capture_source,
                                     storage_path, mime_type, size_bytes, sha256, captured_by, original_filename,
                                     device_captured_at, latitude, longitude, gps_accuracy_m, device_info, exif,
                                     media_info, capture_place, capture_time_source)
        values (p_case_id, v_task,
                (select c.id from public.task_checklist_items c
                  where c.id = nullif(v_item->>'checklist_item_id', '')::uuid and c.task_id = v_task),
                v_msg,
                (v_item->>'evidence_type')::public.evidence_type,
                (v_item->>'capture_source')::public.capture_source,
                v_item->>'storage_path', v_item->>'mime_type', (v_item->>'size_bytes')::bigint,
                v_item->>'sha256', p_actor, v_item->>'original_filename',
                (v_item->>'device_captured_at')::timestamptz,
                (v_item->>'latitude')::double precision, (v_item->>'longitude')::double precision,
                (v_item->>'gps_accuracy_m')::real,
                case when jsonb_typeof(v_item->'device_info') = 'object' then v_item->'device_info' else '{}' end,
                case when jsonb_typeof(v_item->'exif') = 'object' then v_item->'exif' else '{}' end,
                private.item_media_info(v_item),
                private.clean_capture_place(v_item->>'capture_place'),                     -- D79
                private.item_capture_time_source(v_item))
        on conflict (case_id, sha256) where sha256 is not null do nothing
        returning id into v_ev;

        insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
        values (p_actor,
                case when v_ev is null then upper(p_mode) || '_UPLOAD_DUPLICATE'
                     else upper(p_mode) || '_UPLOAD' end,
                'evidence', v_ev, null,
                jsonb_build_object('case_id', p_case_id, 'task_id', v_task, 'message_id', v_msg,
                                   'sha256', v_item->>'sha256', 'device_captured_at', v_item->>'device_captured_at',
                                   'held_from', v_hold.held_from, 'held_until', v_hold.held_until,
                                   'deactivated_at', v_deact, 'device_id', p_device_id));
        continue when v_ev is null;

        if nullif(v_item->>'category_code', '') is not null then
            select c.id into v_cat from public.evidence_categories c where c.code = v_item->>'category_code' and c.is_active;
            if v_cat is not null then
                insert into public.evidence_labels (evidence_id, category_id, confidence, source)
                values (v_ev, v_cat, 1, 'operator');
            end if;
        end if;
        if jsonb_typeof(v_item->'ocr') = 'object' and nullif(v_item->'ocr'->>'text', '') is not null then
            insert into public.evidence_ocr (evidence_id, page_no, engine, engine_version, lang, text, blocks, mean_confidence)
            values (v_ev, coalesce((v_item->'ocr'->>'page_no')::int, 1), coalesce(v_item->'ocr'->>'engine', 'device'),
                    v_item->'ocr'->>'engine_version', v_item->'ocr'->>'lang', v_item->'ocr'->>'text',
                    coalesce(v_item->'ocr'->'blocks', '[]'), (v_item->'ocr'->>'mean_confidence')::real);
        end if;
    end loop;
    return v_msg;
end $$;
revoke all on function private.post_field_files(uuid, text, uuid, uuid, uuid, public.message_kind, text, uuid, uuid, jsonb)
    from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Insurer attachments: EXIF GPS / time read by the intake function, keyed by the file's SHA-256
-- ---------------------------------------------------------------------
create table private.attachment_locations (
    sha256      text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
    latitude    double precision not null check (latitude between -90 and 90),
    longitude   double precision not null check (longitude between -180 and 180),
    taken_at    timestamptz,
    recorded_at timestamptz not null default now(),
    check (not (latitude = 0 and longitude = 0))
);
alter table private.attachment_locations enable row level security;   -- no policies: definer functions only
revoke all on table private.attachment_locations from public, anon, authenticated;
comment on table private.attachment_locations is
    'D79: GPS (and EXIF capture time) of insurer mail attachments, read by the intake function from the file''s own '
    'EXIF. Copied into evidence at insert (trg_evidence_attachment_location). Set once per file hash.';

-- Service role only (the intake function, before intake_ingest). Idempotent: the first answer for a hash stays.
create or replace function public.record_attachment_location(
    p_sha256 text, p_latitude double precision, p_longitude double precision, p_taken_at timestamptz default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
    if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    if p_latitude is null or p_longitude is null or p_latitude not between -90 and 90
       or p_longitude not between -180 and 180 or (p_latitude = 0 and p_longitude = 0)
       or p_latitude = 'NaN'::double precision or p_longitude = 'NaN'::double precision then
        raise exception 'latitude / longitude out of range' using errcode = '22023';
    end if;
    insert into private.attachment_locations (sha256, latitude, longitude, taken_at)
    values (p_sha256, p_latitude, p_longitude,
            case when p_taken_at > timestamptz '2000-01-01' and p_taken_at < now() + interval '1 day' then p_taken_at end)
    on conflict (sha256) do nothing;
    return found;
end $$;
revoke all on function public.record_attachment_location(text, double precision, double precision, timestamptz)
    from public, anon, authenticated;
grant execute on function public.record_attachment_location(text, double precision, double precision, timestamptz)
    to service_role;

-- BEFORE INSERT on evidence: an insurer attachment takes its file's EXIF location (only when the row has none).
create or replace function private.evidence_attachment_location() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v private.attachment_locations;
begin
    if new.capture_source = 'email_attachment' and new.sha256 is not null
       and new.latitude is null and new.longitude is null then
        select * into v from private.attachment_locations l where l.sha256 = new.sha256;
        if found then
            new.latitude := v.latitude;
            new.longitude := v.longitude;
            if v.taken_at is not null and new.device_captured_at is null then
                new.device_captured_at := v.taken_at;
                new.capture_time_source := 'exif';
            end if;
        end if;
    end if;
    return new;
end $$;
revoke all on function private.evidence_attachment_location() from public, anon, authenticated;

create trigger trg_evidence_attachment_location before insert on public.evidence
    for each row execute function private.evidence_attachment_location();
