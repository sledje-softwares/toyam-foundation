-- =====================================================================
-- D74 (2026-12-01): videos from the gallery / share
--
-- The field app transcodes a picked video (MP4 H.264/AAC, short edge <= 720 px) before it enters the outbox;
-- the uploaded file's SHA-256 is the evidence hash. Transcoding drops the container metadata, so the phone
-- sends a `media` object with each video file, and it records one poster frame (JPEG, long edge <= 512, from
-- the middle) as the video's 512 px copy. The pipeline labels the video from that frame.
--
--   1. evidence.media_info jsonb: the phone's `media` object, set at insert only (evidence_guard already
--      freezes every column outside its mutable list, so it is immutable like the other core fields); null
--      unless evidence_type = 'video'; shape checked by private.video_media_problem() (also in a table check,
--      for direct inserts under RLS). Insurer email videos and older APKs leave it null.
--      Shape (every key required, no other key; recorded_at may be null):
--        {duration_ms: int 0..86400000, width: int 1..8192, height: int 1..8192,
--         recorded_at: ISO 8601 timestamp with Z or offset | null, original_sha256: 64 lower-case hex,
--         original_size_bytes: int > 0, original_mime: text 1..100, transcoded: boolean}
--   2. post_thread_message() (open task) and private.post_field_files() (late / drain path): each file object
--      may carry `media` (absent or JSON null = none). Present on a non-video file, or of the wrong shape:
--      22023 before anything is stored. Otherwise unchanged.
--   3. Video poster frame: record_device_derivative() and the derivative guard accept a video's copy at width
--      512 only (photos unchanged: 384 / 512 / 1024 / 1600). device_derivative_target() also lists the
--      caller's videos, as {evidence_type: 'video', widths: [...]} (photos stay a plain width list).
--   4. Label queue: videos get a `label` job at insert as before (the pipeline skips it with no_video_frame
--      while there is no frame). When the 512 frame is recorded, the label job is queued again unless one is
--      queued / running or the file already has an active model / llm label (no new row when one exists:
--      unique (evidence_id, stage, pipeline_version)). A label job that finishes `skipped` while the frame
--      already exists (frame recorded while the job ran) goes back to the queue, within max_attempts.
--   5. private.report_file_json(): video files carry `media_info` (annexure_files); other files unchanged.
--   Reads: media_info is a column of evidence, so the thread / evidence selects of the field app and the
--   office (PostgREST under RLS) read it with exactly the rows they already see. No policy changes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Column and shape
-- ---------------------------------------------------------------------
create or replace function private.json_int_between(p jsonb, p_lo numeric, p_hi numeric) returns boolean
language plpgsql immutable set search_path = '' as $$
declare v numeric;
begin
    if p is null or jsonb_typeof(p) <> 'number' then
        return false;
    end if;
    v := (p #>> '{}')::numeric;
    return v = trunc(v) and v between p_lo and p_hi;
end $$;

-- Null when p is a valid D74 media object, otherwise the reason (used in messages and in the table check).
create or replace function private.video_media_problem(p jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
    v_unknown text;
    c_rec constant text := 'media.recorded_at must be an ISO 8601 timestamp with Z or an offset (e.g. 2026-11-30T10:15:30Z), or null';
begin
    if p is null or jsonb_typeof(p) <> 'object' then
        return 'media must be an object';
    end if;
    select string_agg(k, ', ' order by k) into v_unknown
      from jsonb_object_keys(p) k
     where k not in ('duration_ms', 'width', 'height', 'recorded_at', 'original_sha256',
                     'original_size_bytes', 'original_mime', 'transcoded');
    if v_unknown is not null then
        return 'media has unknown keys: ' || v_unknown;
    end if;
    if not private.json_int_between(p -> 'duration_ms', 0, 86400000) then
        return 'media.duration_ms must be an integer from 0 to 86400000';
    end if;
    if not private.json_int_between(p -> 'width', 1, 8192) then
        return 'media.width must be an integer from 1 to 8192';
    end if;
    if not private.json_int_between(p -> 'height', 1, 8192) then
        return 'media.height must be an integer from 1 to 8192';
    end if;
    if not (p ? 'recorded_at') then
        return 'media.recorded_at is required (null when unknown)';
    end if;
    if jsonb_typeof(p -> 'recorded_at') <> 'null' then
        if jsonb_typeof(p -> 'recorded_at') <> 'string'
           or (p ->> 'recorded_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
            return c_rec;
        end if;
        begin
            perform (p ->> 'recorded_at')::timestamptz;
        exception when others then
            return c_rec;
        end;
    end if;
    if jsonb_typeof(p -> 'original_sha256') is distinct from 'string' or (p ->> 'original_sha256') !~ '^[0-9a-f]{64}$' then
        return 'media.original_sha256 must be 64 lower-case hex characters';
    end if;
    if not private.json_int_between(p -> 'original_size_bytes', 1, 9007199254740991) then
        return 'media.original_size_bytes must be a positive integer';
    end if;
    if jsonb_typeof(p -> 'original_mime') is distinct from 'string'
       or btrim(p ->> 'original_mime') = '' or char_length(p ->> 'original_mime') > 100 then
        return 'media.original_mime must be text of 1 to 100 characters';
    end if;
    if jsonb_typeof(p -> 'transcoded') is distinct from 'boolean' then
        return 'media.transcoded must be true or false';
    end if;
    return null;
end $$;

-- The RPCs' check on p_items: raises 22023 for the first file whose `media` is not acceptable.
create or replace function private.check_items_media(p_items jsonb) returns void
language plpgsql immutable set search_path = '' as $$
declare
    v_item jsonb;
    v_i    int;
    v_why  text;
begin
    if p_items is null or jsonb_typeof(p_items) <> 'array' then
        return;
    end if;
    for v_item, v_i in select x, o::int from jsonb_array_elements(p_items) with ordinality t (x, o) loop
        continue when jsonb_typeof(v_item) <> 'object' or coalesce(jsonb_typeof(v_item -> 'media'), 'null') = 'null';
        if v_item ->> 'evidence_type' is distinct from 'video' then
            raise exception 'File %: media is only sent with a video', v_i using errcode = '22023';
        end if;
        v_why := private.video_media_problem(v_item -> 'media');
        if v_why is not null then
            raise exception 'File %: %', v_i, v_why using errcode = '22023';
        end if;
    end loop;
end $$;

-- The value stored for one file object (null unless a video with a media object).
create or replace function private.item_media_info(p_item jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select case when p_item ->> 'evidence_type' = 'video' and jsonb_typeof(p_item -> 'media') = 'object'
                then p_item -> 'media' end;
$$;

-- post_thread_message runs as the caller (invoker) and the table check runs as the inserting role.
revoke all on function private.json_int_between(jsonb, numeric, numeric), private.video_media_problem(jsonb),
    private.check_items_media(jsonb), private.item_media_info(jsonb) from public, anon;
grant execute on function private.json_int_between(jsonb, numeric, numeric), private.video_media_problem(jsonb),
    private.check_items_media(jsonb), private.item_media_info(jsonb) to authenticated, service_role;

alter table public.evidence add column media_info jsonb;
alter table public.evidence add constraint evidence_media_info_check
    check (media_info is null or (evidence_type = 'video' and private.video_media_problem(media_info) is null));
comment on column public.evidence.media_info is
    'D74: what the field app read from a video before transcoding it: {duration_ms, width, height (of the uploaded '
    'file), recorded_at (source creation_time, ISO, or null), original_sha256 / original_size_bytes / original_mime '
    '(the file as picked), transcoded}. Set at insert only (immutable, evidence_guard); videos only; null for insurer '
    'email videos and older APKs. Readable with the evidence row (same RLS).';

-- ---------------------------------------------------------------------
-- 2a. post_thread_message: `media` per file (otherwise unchanged from 20261114500000)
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
                                     media_info)
        values (p_case_id, v_task, nullif(v_item->>'checklist_item_id', '')::uuid, v_msg,
                (v_item->>'evidence_type')::public.evidence_type,
                (v_item->>'capture_source')::public.capture_source,
                v_item->>'storage_path', v_item->>'mime_type', (v_item->>'size_bytes')::bigint,
                v_item->>'sha256', v_uid, v_item->>'original_filename',
                (v_item->>'device_captured_at')::timestamptz,
                (v_item->>'latitude')::double precision, (v_item->>'longitude')::double precision,
                (v_item->>'gps_accuracy_m')::real,
                coalesce(v_item->'device_info', '{}'), coalesce(v_item->'exif', '{}'),
                private.item_media_info(v_item))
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
-- 2b. Late / drained files: `media` per file (otherwise unchanged from 20261114400000)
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
                                     media_info)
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
                private.item_media_info(v_item))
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
-- 3. Video poster frame = the video's 512 px copy
-- ---------------------------------------------------------------------
-- Same as 20261117000000 except videos (width 512 only).
create or replace function private.evidence_derivatives_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_ev public.evidence;
begin
    if tg_op <> 'INSERT' then
        raise exception 'A shrunk copy is recorded once and cannot be changed or deleted' using errcode = '42501';
    end if;
    new.created_at := now();
    select * into v_ev from public.evidence e where e.id = new.evidence_id;
    if v_ev.evidence_type is distinct from 'photo' and v_ev.evidence_type is distinct from 'video' or v_ev.sha256 is null then
        raise exception 'Only images have shrunk copies' using errcode = '22023';
    end if;
    if v_ev.evidence_type = 'video' and new.width <> 512 then
        raise exception 'A video has one poster frame, recorded at width 512' using errcode = '22023';
    end if;
    if new.storage_path <> private.derivative_path(v_ev.case_id, v_ev.sha256, new.width, new.sha256) then
        raise exception 'The shrunk copy must be stored at %', private.derivative_path(v_ev.case_id, v_ev.sha256, new.width, new.sha256)
            using errcode = '22023';
    end if;
    return new;
end $$;
revoke all on function private.evidence_derivatives_guard() from public, anon, authenticated;

-- Same as 20261201000000 except videos (poster frame at width 512 only).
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
    if v_ev.evidence_type = 'video' then
        if p_width <> 512 then
            raise exception 'A video has one poster frame, recorded at width 512' using errcode = '22023';
        end if;
    elsif v_ev.evidence_type <> 'photo' then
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
    'D73 / D74: records a shrunk copy (512 or 1024; 384 / 1600 from older APKs) the field app made of its own photo, '
    'or the poster frame of its own video (width 512 only)';
revoke all on function public.record_device_derivative(uuid, text, int, text, text, bigint, int, int) from public, anon;
grant execute on function public.record_device_derivative(uuid, text, int, text, text, bigint, int, int) to authenticated;

-- Same as 20261117300000 except videos: photos stay a plain list of recorded widths (what deployed
-- evidence-upload versions read); a video is {evidence_type: 'video', widths: [...]}.
create or replace function public.device_derivative_target(p_task_id uuid, p_originals text[])
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    v_uid  uuid := (select auth.uid());
    v_case uuid;
begin
    if p_originals is null or cardinality(p_originals) not between 1 and 30
       or exists (select 1 from unnest(p_originals) s where s is null or s !~ '^[0-9a-f]{64}$') then
        raise exception 'originals must be 1-30 values of 64 lower-case hex characters' using errcode = '22023';
    end if;
    if not public.is_field() then
        raise exception 'Only field operators upload copies made on their phone' using errcode = '42501';
    end if;
    select t.case_id into v_case from public.tasks t
     where t.id = p_task_id
       and (t.assignee_id = v_uid
            or exists (select 1 from public.task_holds h where h.task_id = t.id and h.profile_id = v_uid));
    if v_case is null then
        raise exception 'Task not found' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'case_id', v_case,
        'allowed', private.field_derivative_access(v_case, v_uid),
        'originals', coalesce((
            select jsonb_object_agg(e.sha256, case when e.evidence_type = 'video'
                                                   then jsonb_build_object('evidence_type', 'video', 'widths', w.widths)
                                                   else w.widths end)
              from public.evidence e
              cross join lateral (select coalesce((select jsonb_agg(d.width order by d.width) from public.evidence_derivatives d
                                                    where d.evidence_id = e.id), '[]'::jsonb) as widths) w
             where e.case_id = v_case and e.sha256 = any (p_originals)
               and e.captured_by = v_uid and e.evidence_type in ('photo', 'video') and e.withdrawn_at is null), '{}'::jsonb));
end $$;
revoke all on function public.device_derivative_target(uuid, text[]) from public, anon;
grant execute on function public.device_derivative_target(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Label queue: the frame (re)queues the video's label job
-- ---------------------------------------------------------------------
-- True when a video still wants its label job run from the frame: a 512 copy exists, the file is not
-- withdrawn, and no active model / llm label exists yet.
create or replace function private.video_label_wanted(p_evidence_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.evidence e
                    where e.id = p_evidence_id and e.evidence_type = 'video' and e.withdrawn_at is null
                      and exists (select 1 from public.evidence_derivatives d where d.evidence_id = e.id and d.width = 512)
                      and not exists (select 1 from public.evidence_labels l
                                       where l.evidence_id = e.id and l.is_active and l.source in ('llm', 'model')));
$$;
revoke all on function private.video_label_wanted(uuid) from public, anon, authenticated;

-- Queue the label job of a video whose frame was just recorded: none queued / running -> the latest label
-- job goes back to the queue (fresh attempts); no label job at all -> one is inserted. Idempotent.
create or replace function private.video_frame_requeue_label(p_evidence_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_job bigint;
begin
    if not private.video_label_wanted(p_evidence_id) then
        return;
    end if;
    if exists (select 1 from public.processing_jobs j
                where j.evidence_id = p_evidence_id and j.stage = 'label' and j.status in ('queued', 'running')) then
        return;
    end if;
    select j.id into v_job from public.processing_jobs j
     where j.evidence_id = p_evidence_id and j.stage = 'label' order by j.id desc limit 1 for update;
    if v_job is not null then
        update public.processing_jobs
           set status = 'queued', attempts = 0, run_after = now(), locked_at = null, locked_by = null,
               last_error = null, started_at = null, finished_at = null
         where id = v_job;
    else
        insert into public.processing_jobs (evidence_id, stage) values (p_evidence_id, 'label')
        on conflict (evidence_id, stage, pipeline_version) do nothing;
    end if;
end $$;
revoke all on function private.video_frame_requeue_label(uuid) from public, anon, authenticated;

-- Trigger: must never make the frame's recording fail.
create or replace function private.evidence_derivatives_video_label_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    begin
        perform private.video_frame_requeue_label(new.evidence_id);
    exception when others then
        raise warning 're-queueing the label job of video % failed: %', new.evidence_id, sqlerrm;
    end;
    return null;
end $$;
revoke all on function private.evidence_derivatives_video_label_trg() from public, anon, authenticated;
create trigger trg_evidence_derivatives_video_label after insert on public.evidence_derivatives
    for each row when (new.width = 512)
    execute function private.evidence_derivatives_video_label_trg();

-- Worker API (service role only; create or replace keeps the grants). Same as 20261127300000, plus: a video's
-- label job finishing `skipped` while its frame now exists (recorded while the job ran) goes back to the queue,
-- within max_attempts.
create or replace function public.complete_processing_job(p_job_id bigint, p_status public.job_status,
                                                          p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.processing_jobs;
begin
    select * into v from public.processing_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' then
        raise exception 'Job % is not running', p_job_id using errcode = '22023';
    end if;
    if p_status = 'skipped' and v.stage = 'label' and v.attempts < v.max_attempts
       and private.video_label_wanted(v.evidence_id) then
        update public.processing_jobs
           set status = 'queued', last_error = p_error, locked_at = null, locked_by = null, run_after = now()
         where id = p_job_id;
    elsif p_status = 'failed' and v.attempts < v.max_attempts then
        update public.processing_jobs
           set status = 'queued', last_error = p_error, locked_at = null, locked_by = null,
               run_after = now() + make_interval(mins => power(2, v.attempts)::int)
         where id = p_job_id;
    elsif p_status in ('done', 'failed', 'skipped') then
        update public.processing_jobs
           set status = p_status, last_error = p_error, finished_at = now(), locked_at = null
         where id = p_job_id;
    else
        raise exception 'Final status must be done, failed or skipped' using errcode = '22023';
    end if;
end $$;

-- ---------------------------------------------------------------------
-- 5. Report payload: videos carry media_info (same as 20261117000000 otherwise)
-- ---------------------------------------------------------------------
create or replace function private.report_file_json(e public.evidence) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'evidence_type', e.evidence_type, 'mime_type', e.mime_type, 'original_filename', e.original_filename,
        'capture_source', e.capture_source, 'storage_backend', e.storage_backend, 'storage_path', e.storage_path,
        'sha256', e.sha256, 'size_bytes', e.size_bytes, 'server_received_at', e.server_received_at,
        'device_captured_at', e.device_captured_at, 'latitude', e.latitude, 'longitude', e.longitude,
        'relevance', e.relevance,
        'labels', coalesce((select jsonb_agg(c.code order by c.code) from public.evidence_labels l
                             join public.evidence_categories c on c.id = l.category_id
                            where l.evidence_id = e.id and l.is_active), '[]'::jsonb),
        'derivatives', coalesce((select jsonb_agg(jsonb_build_object(
                                    'width', d.width, 'storage_path', d.storage_path, 'sha256', d.sha256, 'size_bytes', d.size_bytes,
                                    'pixel_width', d.pixel_width, 'pixel_height', d.pixel_height) order by d.width)
                                   from public.evidence_derivatives d where d.evidence_id = e.id), '[]'::jsonb))
        || case when e.evidence_type = 'video' then jsonb_build_object('media_info', e.media_info) else '{}'::jsonb end;
$$;
revoke all on function private.report_file_json(public.evidence) from public, anon, authenticated;
