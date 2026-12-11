-- =====================================================================
-- D86 (2026-12-10), part 2 of 2: recordings in parts, crop marks, cut files, erase after 2 days
-- (amends rule 2 and, for cut files, rule 3; spec docs/23-recordings.md §1, §3, §4)
--
--   1. evidence.recording_id / recording_part / recording_duration_ms: the recorder's session id, the part number
--      (1, 2, ...) and the part's length. Set at insert only (evidence_guard freezes every column outside its
--      mutable list). All three null or all set (table check); recording files are audio / video, captured with
--      capture_source `camera` (parts) or `recording_cut` (cut files, recording_part = crop number).
--      Duration: a dedicated column, not media_info. media_info is video-only with the full D74 shape (table
--      check evidence_media_info_check), and audio parts have no `media` object at all; the recorder knows each
--      part's exact length, so every part item carries `duration_ms` (for a video part, media.duration_ms is used
--      when duration_ms is absent). The timeline of a recording is its parts laid end to end by part number.
--      Items (post_thread_message, private.post_field_files): `recording_id` (UUID text), `recording_part`
--      (1..10000), `duration_ms` (1..3600000); checked by private.check_items_recording (22023 before anything
--      is stored). Cross-row rules in the insert trigger private.evidence_recording_insert (all writers): one
--      recording = one uploader, one task, one case, one file type; part numbers unique per recording
--      (ux_evidence_recording_part), crop numbers unique (ux_evidence_recording_cut). Signed-in writers can never
--      insert server-made files (`recording_cut`, and `compiled_pdf`, which the staff insert policy allowed).
--   2. "In use" (spec §3 "hidden at once"): evidence.cropped_out_at, a state column like D80's deleted_at, so
--      every reader filters one more column instead of recomputing crop overlap:
--        - set by the recording_crops insert trigger for every part entirely outside every crop of the save,
--          cleared for parts inside at least one crop (partly cut parts stay in use: players seek);
--        - set at insert for a part that arrives after a crop save (its number is beyond every crop: parts must
--          be complete 1..n when a crop is saved);
--        - set for every part by the erase (a cropped recording ends as exactly its crop files).
--      Written only under the `app.recording_crop` / `app.recording_erase` settings (evidence_guard).
--      Rule for every reader from now on: a file is in use when
--          withdrawn_at is null and deleted_at is null and cropped_out_at is null
--      (an erased part always has cropped_out_at set: table check). Redefined here with the extra filter:
--      p_evidence_field_r (other operators), v_case_checklist, private.task_upload_count,
--      private.evidence_is_removed, private.report_annexures_validate, private.report_file_placement,
--      public.prepare_report_version (annexure_files), private.video_label_wanted, public.ocr_wanted,
--      public.add_evidence_comment. Left alone because they only accept photos (a recording file is never a
--      photo, table check): private.report_photo_choice_rows, public.create_report_version,
--      public.set_report_photo_choices, private.compiled_pdf_source_problem. Staff RLS is unchanged (staff read
--      the row: audit trail; the apps leave it out), the uploader keeps reading their own rows (as D80).
--      Queued processing jobs of a part that becomes cropped out are skipped (`cropped_out`), and queued again
--      when a later save includes the part; a part stored cropped out gets its jobs as skipped.
--   3. Erase state: evidence.content_erased_at / content_erased_reason ('operator_crop'), set once, only by
--      public.erase_recording_parts (service role). The row, hash, size, times and uploader stay (audit).
--      The R2 objects are deleted by the runner after the call (evidence-view must answer `gone`).
--      Q32 (open): the erase does NOT clear the AI text (labels, transcripts, details, OCR) of erased parts.
--   4. public.recording_crops: append-only, one row per save (the current list is the latest row, `seq`);
--      crops [{start_ms, end_ms, name, checklist_item_id}] validated by private.recording_crops_problem
--      (1-20, sorted, no overlap (touching allowed), each 1 s - 10 min, inside the recording, name <= 80 or null,
--      item of the recording's task or null) in the insert guard, so every writer is checked. RLS: staff in D44
--      scope, the operator who made it. Written by public.set_recording_crops only.
--   5. public.set_recording_crops(recording_id, crops, client_crop_id): field operator, own recording, task
--      open or inside the D43 late window (private.field_upload_allowed with the recording's first capture
--      time), case not closed / cancelled, not after the cut job started. Idempotent on client_crop_id.
--      Errors: SQLSTATE P0001, message "code: text", hint = code (see the function).
--   6. public.recording_cut_jobs: one row per recording (unique recording_id), pointing at the latest save
--      (crop_id). A save sets status `waiting`, due_at = save + 48 h (app_settings recording_cut_delay_hours);
--      a newer save replaces crop_id / due_at of a waiting, queued or failed (no file recorded) job. pg_cron
--      `recording-cut-queue` (hourly) moves due jobs to `queued` and wakes the runner; wake_pipeline() also
--      sees queued / running cut jobs. RLS: the operator reads their own, staff in scope read. No writes.
--   7. Runner API (service role only): claim_recording_cut_jobs, recording_cut_context,
--      release_recording_cut_job, record_recording_cut_file (one crop file = new evidence, atomically),
--      erase_recording_parts (every crop file stored, else crop_files_missing), complete_recording_cut_job
--      (done after the erase; failed with back-off; final failure notifies orchestrators / admins).
--      public.retry_recording_cut_job: orchestrator / admin "try again" on a failed job.
-- Pinned by supabase/tests/66_recordings.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns on evidence
-- ---------------------------------------------------------------------
alter table public.evidence
    add column recording_id          uuid,
    add column recording_part        int,
    add column recording_duration_ms int,
    add column cropped_out_at        timestamptz,
    add column content_erased_at     timestamptz,
    add column content_erased_reason text;

alter table public.evidence add constraint evidence_recording_check check (
    (recording_id is null) = (recording_part is null)
    and (recording_id is null) = (recording_duration_ms is null)
    and (recording_id is null
         or (evidence_type in ('audio', 'video') and capture_source in ('camera', 'recording_cut')
             and recording_part between 1 and 10000 and recording_duration_ms between 1 and 3600000))
    and (capture_source <> 'recording_cut' or recording_id is not null));
alter table public.evidence add constraint evidence_cropped_out_check check (
    cropped_out_at is null or (recording_id is not null and capture_source <> 'recording_cut'));
alter table public.evidence add constraint evidence_content_erased_check check (
    (content_erased_at is null) = (content_erased_reason is null)
    and (content_erased_reason is null or content_erased_reason = 'operator_crop')
    and (content_erased_at is null or cropped_out_at is not null));

create unique index ux_evidence_recording_part on public.evidence (recording_id, recording_part)
    where recording_id is not null and capture_source <> 'recording_cut';
create unique index ux_evidence_recording_cut on public.evidence (recording_id, recording_part)
    where capture_source = 'recording_cut';

comment on column public.evidence.recording_id is
    'D86: the recording this file belongs to (the phone''s session id): parts (camera) and the crop files cut from '
    'them (recording_cut). Set at insert only.';
comment on column public.evidence.recording_part is
    'D86: part number 1, 2, ... of a recorded part; crop number for a recording_cut file. Set at insert only.';
comment on column public.evidence.recording_duration_ms is
    'D86: length of the part (as recorded by the phone) or of the cut file. The recording timeline is the parts '
    'laid end to end by part number. Set at insert only.';
comment on column public.evidence.cropped_out_at is
    'D86: set while a recording part lies outside every crop of the latest crop save, and for every part once the '
    'recording is erased. Such a file is not in use. Written by the recording_crops trigger / the erase only.';
comment on column public.evidence.content_erased_at is
    'D86: the part''s content (R2 object, copies, poster frame) was erased after its recording was cut. Set once by '
    'erase_recording_parts(). The row stays as the audit trail.';
comment on column public.evidence.content_erased_reason is 'D86: why the content was erased: operator_crop';

-- ---------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------
-- Duration of a part item: duration_ms, else (video) media.duration_ms. Null when neither is a whole number
-- from 1 to 3600000.
create or replace function private.item_recording_duration(p_item jsonb) returns int
language sql immutable set search_path = '' as $$
    select case
        when p_item is null or jsonb_typeof(p_item) <> 'object'
             or coalesce(jsonb_typeof(p_item -> 'recording_id'), 'null') = 'null' then null
        when private.json_int_between(p_item -> 'duration_ms', 1, 3600000) then (p_item ->> 'duration_ms')::int
        when coalesce(jsonb_typeof(p_item -> 'duration_ms'), 'null') = 'null'
             and p_item ->> 'evidence_type' = 'video' and jsonb_typeof(p_item -> 'media') = 'object'
             and private.json_int_between(p_item -> 'media' -> 'duration_ms', 1, 3600000)
            then (p_item -> 'media' ->> 'duration_ms')::int
        end;
$$;

create or replace function private.item_recording_id(p_item jsonb) returns uuid
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_item) = 'object' and jsonb_typeof(p_item -> 'recording_id') = 'string'
                then (p_item ->> 'recording_id')::uuid end;
$$;

create or replace function private.item_recording_part(p_item jsonb) returns int
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_item) = 'object' and jsonb_typeof(p_item -> 'recording_id') = 'string'
                then (p_item ->> 'recording_part')::int end;
$$;

-- The RPCs' check on p_items: raises 22023 for the first file whose recording keys are not acceptable.
create or replace function private.check_items_recording(p_items jsonb) returns void
language plpgsql immutable set search_path = '' as $$
declare
    v_item jsonb;
    v_i    int;
    v_id   boolean;
    v_part boolean;
begin
    if p_items is null or jsonb_typeof(p_items) <> 'array' then
        return;
    end if;
    for v_item, v_i in select x, o::int from jsonb_array_elements(p_items) with ordinality t (x, o) loop
        continue when jsonb_typeof(v_item) <> 'object';
        v_id   := coalesce(jsonb_typeof(v_item -> 'recording_id'), 'null') <> 'null';
        v_part := coalesce(jsonb_typeof(v_item -> 'recording_part'), 'null') <> 'null';
        continue when not v_id and not v_part;
        if v_id <> v_part then
            raise exception 'File %: recording_id and recording_part are sent together', v_i using errcode = '22023';
        end if;
        if jsonb_typeof(v_item -> 'recording_id') <> 'string'
           or (v_item ->> 'recording_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
            raise exception 'File %: recording_id must be a UUID', v_i using errcode = '22023';
        end if;
        if not private.json_int_between(v_item -> 'recording_part', 1, 10000) then
            raise exception 'File %: recording_part must be a whole number from 1 to 10000', v_i using errcode = '22023';
        end if;
        if coalesce(v_item ->> 'evidence_type', '') not in ('audio', 'video') then
            raise exception 'File %: only audio and video files can be recording parts', v_i using errcode = '22023';
        end if;
        if v_item ->> 'capture_source' is distinct from 'camera' then
            raise exception 'File %: a recording part has capture_source camera', v_i using errcode = '22023';
        end if;
        if coalesce(jsonb_typeof(v_item -> 'duration_ms'), 'null') <> 'null'
           and not private.json_int_between(v_item -> 'duration_ms', 1, 3600000) then
            raise exception 'File %: duration_ms must be a whole number from 1 to 3600000', v_i using errcode = '22023';
        end if;
        if private.item_recording_duration(v_item) is null then
            raise exception 'File %: a recording part needs duration_ms (1 to 3600000)', v_i using errcode = '22023';
        end if;
    end loop;
end $$;

-- post_thread_message runs as the caller (invoker); the helpers run as the inserting role.
revoke all on function private.item_recording_duration(jsonb), private.item_recording_id(jsonb),
    private.item_recording_part(jsonb), private.check_items_recording(jsonb) from public, anon;
grant execute on function private.item_recording_duration(jsonb), private.item_recording_id(jsonb),
    private.item_recording_part(jsonb), private.check_items_recording(jsonb) to authenticated, service_role;

-- The parts of a recording on its timeline (not the cut files): start = sum of the earlier parts' lengths.
create or replace function private.recording_parts(p_recording_id uuid)
returns table (evidence_id uuid, part int, start_ms bigint, duration_ms int)
language sql stable security definer set search_path = '' as $$
    select e.id, e.recording_part,
           coalesce(sum(e.recording_duration_ms) over (order by e.recording_part
                                                       rows between unbounded preceding and 1 preceding), 0)::bigint,
           e.recording_duration_ms
      from public.evidence e
     where e.recording_id = p_recording_id and e.capture_source <> 'recording_cut'
     order by e.recording_part;
$$;
revoke all on function private.recording_parts(uuid) from public, anon, authenticated;

-- One file of the recording (uploader, task, case, type), for the insert trigger (it runs as the signed-in
-- writer, who may not see the other rows under RLS).
create or replace function private.recording_owner(p_recording_id uuid)
returns table (captured_by uuid, task_id uuid, case_id uuid, evidence_type public.evidence_type)
language sql stable security definer set search_path = '' as $$
    select e.captured_by, e.task_id, e.case_id, e.evidence_type
      from public.evidence e where e.recording_id = p_recording_id
     order by e.server_received_at limit 1;
$$;
create or replace function private.recording_has_crops(p_recording_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
    return exists (select 1 from public.recording_crops c where c.recording_id = p_recording_id);  -- table: section 5
end $$;
revoke all on function private.recording_owner(uuid), private.recording_has_crops(uuid) from public, anon;
grant execute on function private.recording_owner(uuid), private.recording_has_crops(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Evidence triggers
-- ---------------------------------------------------------------------
-- Insert (all writers; security invoker so current_user is the writer): server-made files are never inserted
-- by signed-in users; the D86 state starts empty; one recording = one uploader / task / case / type; a part
-- arriving after a crop save is outside every crop (parts were complete 1..n at the save).
create or replace function private.evidence_recording_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
    v record;
begin
    if current_user in ('authenticated', 'anon') and new.capture_source in ('recording_cut', 'compiled_pdf') then
        raise exception 'Files made on the server are recorded by the pipeline only' using errcode = '42501';
    end if;
    new.cropped_out_at        := null;
    new.content_erased_at     := null;
    new.content_erased_reason := null;
    if new.recording_id is null then
        return new;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('recording:' || new.recording_id::text, 0));
    select * into v from private.recording_owner(new.recording_id);
    if found and (v.captured_by, v.task_id, v.case_id, v.evidence_type)
                 is distinct from (new.captured_by, new.task_id, new.case_id, new.evidence_type) then
        raise exception 'This recording belongs to another operator, task or file type' using errcode = '22023';
    end if;
    if new.capture_source <> 'recording_cut' and private.recording_has_crops(new.recording_id) then
        new.cropped_out_at := now();
    end if;
    return new;
end $$;
revoke all on function private.evidence_recording_insert() from public, anon;
grant execute on function private.evidence_recording_insert() to authenticated, service_role;
-- runs after trg_evidence_autoflag (BEFORE triggers fire in name order)
create trigger trg_evidence_recording before insert on public.evidence
    for each row execute function private.evidence_recording_insert();

-- Update guard: as 20261208200000 plus the D86 state columns.
create or replace function public.evidence_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
    c_mutable constant text[] := array['is_flagged','flag_reason','checklist_item_id',
        'archived_at','archive_location','archive_sha256_verified','cloud_purged_at',
        'withdrawn_at','withdrawn_by','relevance','relevance_by','relevance_at',
        'deleted_at','deleted_by',
        'cropped_out_at','content_erased_at','content_erased_reason'];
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
    -- D86: written only by the recording_crops insert trigger (set_recording_crops) and erase_recording_parts
    if new.cropped_out_at is distinct from old.cropped_out_at then
        if coalesce(current_setting('app.recording_crop', true), '') <> 'on'
           and coalesce(current_setting('app.recording_erase', true), '') <> 'on' then
            raise exception 'Use set_recording_crops()' using errcode = '42501';
        end if;
    end if;
    if (new.content_erased_at, new.content_erased_reason) is distinct from (old.content_erased_at, old.content_erased_reason) then
        if old.content_erased_at is not null then
            raise exception 'Recording content can be erased only once' using errcode = '42501';
        end if;
        if coalesce(current_setting('app.recording_erase', true), '') <> 'on' then
            raise exception 'Recording parts are erased by the cut job only' using errcode = '42501';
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
-- 4. post_thread_message / private.post_field_files: recording keys per file (otherwise unchanged from
--    20261208100000_capture_place)
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.post_thread_message(p_case_id uuid, p_client_message_id uuid, p_kind message_kind, p_body text DEFAULT NULL::text, p_task_id uuid DEFAULT NULL::uuid, p_reply_to uuid DEFAULT NULL::uuid, p_items jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    perform private.check_items_recording(p_items);                                 -- D86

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
                                     media_info, capture_place, capture_time_source,
                                     recording_id, recording_part, recording_duration_ms)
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
                private.item_capture_time_source(v_item),
                private.item_recording_id(v_item), private.item_recording_part(v_item),      -- D86
                private.item_recording_duration(v_item))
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
end $function$;

CREATE OR REPLACE FUNCTION private.post_field_files(p_actor uuid, p_mode text, p_device_id uuid, p_case_id uuid, p_client_message_id uuid, p_kind message_kind, p_body text, p_task_id uuid, p_reply_to uuid, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    perform private.check_items_recording(p_items);                                 -- D86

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
                                     media_info, capture_place, capture_time_source,
                                     recording_id, recording_part, recording_duration_ms)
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
                private.item_capture_time_source(v_item),
                private.item_recording_id(v_item), private.item_recording_part(v_item),      -- D86
                private.item_recording_duration(v_item))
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
end $function$;
revoke all on function private.post_field_files(uuid, text, uuid, uuid, uuid, public.message_kind, text, uuid, uuid, jsonb)
    from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Crop saves
-- ---------------------------------------------------------------------
create table public.recording_crops (
    id             uuid primary key default gen_random_uuid(),
    seq            bigint generated always as identity unique,                -- order of saves (latest = max)
    recording_id   uuid not null,
    case_id        uuid not null references public.cases(id),                  -- from the recording's parts
    task_id        uuid not null references public.tasks(id),
    crops          jsonb not null check (jsonb_typeof(crops) = 'array' and jsonb_array_length(crops) between 1 and 20),
    total_ms       bigint not null check (total_ms > 0),                       -- recording length at the save
    kept_ms        bigint not null check (kept_ms > 0),                        -- sum of the crop lengths
    actor_id       uuid not null references public.profiles(id),
    client_crop_id uuid not null unique,                                       -- idempotency key from the phone
    created_at     timestamptz not null default now()
);
create index ix_recording_crops_recording on public.recording_crops (recording_id, seq desc);
create index ix_recording_crops_case on public.recording_crops (case_id);
create index ix_recording_crops_task on public.recording_crops (task_id);
create index ix_recording_crops_actor on public.recording_crops (actor_id);
comment on table public.recording_crops is
    'D86: append-only crop saves of a recording (one row per save; the current crop list is the latest row by seq). '
    'crops = [{start_ms, end_ms, name, checklist_item_id}] on the recording timeline. Written by set_recording_crops().';

-- Null when p_crops is an acceptable crop list for a recording of p_total_ms on task p_task_id, else
-- "code: message". Codes: crops_invalid, crops_count, crops_unsorted, crops_overlap, crop_too_short,
-- crop_too_long, crop_outside_recording, crop_name_too_long, crop_item_not_on_task.
create or replace function private.recording_crops_problem(p_crops jsonb, p_total_ms bigint, p_task_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
    v          jsonb;
    v_i        int;
    v_s        bigint;
    v_e        bigint;
    v_prev_s   bigint := -1;
    v_prev_e   bigint := -1;
    v_unknown  text;
    v_name     text;
begin
    if p_crops is null or jsonb_typeof(p_crops) <> 'array' then
        return 'crops_invalid: crops must be a list';
    end if;
    if jsonb_array_length(p_crops) not between 1 and 20 then
        return 'crops_count: Mark 1 to 20 crops';
    end if;
    for v, v_i in select x, o::int from jsonb_array_elements(p_crops) with ordinality t (x, o) loop
        if jsonb_typeof(v) <> 'object' then
            return format('crops_invalid: Crop %s must be an object', v_i);
        end if;
        select string_agg(k, ', ' order by k) into v_unknown
          from jsonb_object_keys(v) k where k not in ('start_ms', 'end_ms', 'name', 'checklist_item_id');
        if v_unknown is not null then
            return format('crops_invalid: Crop %s has unknown keys: %s', v_i, v_unknown);
        end if;
        if not private.json_int_between(v -> 'start_ms', 0, 86400000) or not private.json_int_between(v -> 'end_ms', 0, 86400000) then
            return format('crops_invalid: Crop %s needs whole-number start_ms and end_ms', v_i);
        end if;
        v_s := (v ->> 'start_ms')::bigint;
        v_e := (v ->> 'end_ms')::bigint;
        if v_e - v_s < 1000 then
            return format('crop_too_short: Crop %s is shorter than 1 second', v_i);
        end if;
        if v_e - v_s > 600000 then
            return format('crop_too_long: Crop %s is longer than 10 minutes', v_i);
        end if;
        if v_e > p_total_ms then
            return format('crop_outside_recording: Crop %s ends after the end of the recording (%s ms)', v_i, p_total_ms);
        end if;
        if v_s < v_prev_s then
            return format('crops_unsorted: Crop %s starts before the crop before it; send the crops in time order', v_i);
        end if;
        if v_s < v_prev_e then
            return format('crops_overlap: Crop %s overlaps the crop before it', v_i);
        end if;
        if coalesce(jsonb_typeof(v -> 'name'), 'null') not in ('null', 'string') then
            return format('crops_invalid: The name of crop %s must be text', v_i);
        end if;
        v_name := btrim(regexp_replace(coalesce(v ->> 'name', ''), '\s+', ' ', 'g'));
        if char_length(v_name) > 80 then
            return format('crop_name_too_long: The name of crop %s is longer than 80 characters', v_i);
        end if;
        if v_name ~ '[[:cntrl:]]' then
            return format('crops_invalid: The name of crop %s contains control characters', v_i);
        end if;
        if coalesce(jsonb_typeof(v -> 'checklist_item_id'), 'null') <> 'null' then
            if jsonb_typeof(v -> 'checklist_item_id') <> 'string'
               or (v ->> 'checklist_item_id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
                return format('crops_invalid: The checklist item of crop %s must be a UUID', v_i);
            end if;
            if not exists (select 1 from public.task_checklist_items c
                            where c.id = (v ->> 'checklist_item_id')::uuid and c.task_id = p_task_id) then
                return format('crop_item_not_on_task: The checklist item of crop %s is not on this task', v_i);
            end if;
        end if;
        v_prev_s := v_s;
        v_prev_e := v_e;
    end loop;
    return null;
end $$;
revoke all on function private.recording_crops_problem(jsonb, bigint, uuid) from public, anon, authenticated;

-- The stored form of a valid list: exactly the four keys, names trimmed (empty -> null), ids lower case.
create or replace function private.normalize_recording_crops(p_crops jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_agg(jsonb_build_object(
               'start_ms', (x ->> 'start_ms')::bigint,
               'end_ms', (x ->> 'end_ms')::bigint,
               'name', nullif(btrim(regexp_replace(coalesce(x ->> 'name', ''), '\s+', ' ', 'g')), ''),
               'checklist_item_id', lower(nullif(x ->> 'checklist_item_id', ''))) order by o)
      from jsonb_array_elements(p_crops) with ordinality t (x, o);
$$;
revoke all on function private.normalize_recording_crops(jsonb) from public, anon, authenticated;

-- Raise a "code: message" problem as P0001 with the code as hint.
create or replace function private.raise_coded(p_problem text) returns void
language plpgsql volatile set search_path = '' as $$
begin
    raise exception '%', p_problem using errcode = 'P0001', hint = split_part(p_problem, ':', 1);
end $$;
revoke all on function private.raise_coded(text) from public, anon, authenticated;

-- Insert guard (every writer): append-only; the recording, its task and length come from its parts; the
-- uploader only; refused once the cut job started or a crop file exists; the crop list is validated and
-- normalised.
create or replace function private.recording_crops_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_n      int;
    v_max    int;
    v_total  bigint;
    v_owner  uuid;
    v_owners int;
    v_task   uuid;
    v_case   uuid;
    v_status text;
    v_why    text;
begin
    if tg_op = 'DELETE' then
        raise exception 'Crop saves cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' then
        raise exception 'Crop saves cannot be edited' using errcode = '42501';
    end if;
    select count(*), max(e.recording_part), sum(e.recording_duration_ms), min(e.captured_by::text)::uuid,
           count(distinct e.captured_by), min(e.task_id::text)::uuid, min(e.case_id::text)::uuid
      into v_n, v_max, v_total, v_owner, v_owners, v_task, v_case
      from public.evidence e
     where e.recording_id = new.recording_id and e.capture_source <> 'recording_cut';
    if v_n = 0 or v_owners <> 1 or v_owner is distinct from new.actor_id or v_task is null then
        perform private.raise_coded('recording_not_found: Recording not found');
    end if;
    if v_max <> v_n then
        perform private.raise_coded(format('recording_incomplete: Parts of this recording are still being sent (%s of %s here)', v_n, v_max));
    end if;
    select j.status into v_status from public.recording_cut_jobs j where j.recording_id = new.recording_id for update;
    if v_status in ('running', 'done')
       or exists (select 1 from public.evidence e where e.recording_id = new.recording_id and e.capture_source = 'recording_cut') then
        perform private.raise_coded('recording_final: The crops of this recording are final');
    end if;
    v_why := private.recording_crops_problem(new.crops, v_total, v_task);
    if v_why is not null then
        perform private.raise_coded(v_why);
    end if;
    new.crops      := private.normalize_recording_crops(new.crops);
    new.case_id    := v_case;
    new.task_id    := v_task;
    new.total_ms   := v_total;
    new.kept_ms    := (select sum((c ->> 'end_ms')::bigint - (c ->> 'start_ms')::bigint) from jsonb_array_elements(new.crops) c);
    new.created_at := now();
    return new;
end $$;
create trigger trg_recording_crops_guard before insert or update or delete on public.recording_crops
    for each row execute function private.recording_crops_guard();

-- After a save: parts outside every crop are hidden (cropped_out_at), parts inside at least one are in use
-- again; their queued jobs are skipped / re-queued; the cut job points at this save, due 48 h later.
create or replace function private.recording_crops_apply() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_out uuid[];
    v_in  uuid[];
begin
    with p as (
        select r.evidence_id,
               exists (select 1 from jsonb_array_elements(new.crops) c
                        where (c ->> 'start_ms')::bigint < r.start_ms + r.duration_ms
                          and (c ->> 'end_ms')::bigint > r.start_ms) as inside
          from private.recording_parts(new.recording_id) r
    )
    select coalesce(array_agg(p.evidence_id) filter (where not p.inside), '{}'),
           coalesce(array_agg(p.evidence_id) filter (where p.inside), '{}')
      into v_out, v_in
      from p;

    perform set_config('app.recording_crop', 'on', true);
    update public.evidence e
       set cropped_out_at = case when e.id = any (v_out) then new.created_at end
     where (e.id = any (v_out) and e.cropped_out_at is null)
        or (e.id = any (v_in) and e.cropped_out_at is not null and e.content_erased_at is null);
    perform set_config('app.recording_crop', 'off', true);

    update public.processing_jobs j
       set status = 'skipped', last_error = 'cropped_out', finished_at = now(), locked_at = null, locked_by = null
     where j.evidence_id = any (v_out) and j.status = 'queued';
    update public.processing_jobs j
       set status = 'queued', attempts = 0, run_after = now(), locked_at = null, locked_by = null,
           last_error = null, started_at = null, finished_at = null
     where j.evidence_id = any (v_in) and j.status = 'skipped' and j.last_error = 'cropped_out';

    insert into public.recording_cut_jobs (recording_id, case_id, task_id, operator_id, crop_id, status, due_at, run_after)
    values (new.recording_id, new.case_id, new.task_id, new.actor_id, new.id, 'waiting',
            new.created_at + make_interval(hours => private.setting_int('recording_cut_delay_hours', 48)),
            new.created_at + make_interval(hours => private.setting_int('recording_cut_delay_hours', 48)))
    on conflict (recording_id) do update
       set crop_id = excluded.crop_id, due_at = excluded.due_at, run_after = excluded.run_after, status = 'waiting',
           attempts = 0, last_error = null, locked_at = null, locked_by = null, started_at = null, finished_at = null,
           updated_at = now()
     where public.recording_cut_jobs.status in ('waiting', 'queued', 'failed');
    return null;
end $$;
create trigger trg_recording_crops_apply after insert on public.recording_crops
    for each row execute function private.recording_crops_apply();
create trigger trg_recording_crops_audit after insert on public.recording_crops
    for each row execute function private.audit_row();
revoke all on function private.recording_crops_guard(), private.recording_crops_apply() from public, anon, authenticated;

alter table public.recording_crops enable row level security;
create policy p_recording_crops_staff_r on public.recording_crops for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
create policy p_recording_crops_field_r on public.recording_crops for select to authenticated
    using ((select public.is_field()) and actor_id = (select auth.uid()));
comment on policy p_recording_crops_staff_r on public.recording_crops is 'D86: office in D44 scope, orchestrator, admin';
comment on policy p_recording_crops_field_r on public.recording_crops is 'D86: the operator who saved the crops';
revoke all on table public.recording_crops from anon, public, authenticated;
grant select on table public.recording_crops to authenticated;
grant select on table public.recording_crops to service_role;

-- ---------------------------------------------------------------------
-- 6. Cut jobs
-- ---------------------------------------------------------------------
create table public.recording_cut_jobs (
    id           uuid primary key default gen_random_uuid(),
    recording_id uuid not null unique,
    case_id      uuid not null references public.cases(id),
    task_id      uuid not null references public.tasks(id),
    operator_id  uuid not null references public.profiles(id),
    crop_id      uuid not null references public.recording_crops(id),      -- the latest save
    status       text not null default 'waiting'
                 check (status in ('waiting', 'queued', 'running', 'done', 'failed')),
    due_at       timestamptz not null,                                      -- latest save + 48 h
    attempts     int not null default 0 check (attempts >= 0),
    max_attempts int not null default 5 check (max_attempts between 1 and 10),
    run_after    timestamptz not null default now(),
    locked_at    timestamptz,
    locked_by    text check (char_length(locked_by) <= 100),
    last_error   text check (char_length(last_error) <= 300),
    erased_at    timestamptz,                                               -- parts marked erased
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    started_at   timestamptz,
    finished_at  timestamptz,
    check ((status = 'done') = (finished_at is not null and erased_at is not null) or status = 'failed')
);
create index ix_recording_cut_jobs_queue on public.recording_cut_jobs (run_after) where status in ('queued', 'running');
create index ix_recording_cut_jobs_waiting on public.recording_cut_jobs (due_at) where status = 'waiting';
create index ix_recording_cut_jobs_case on public.recording_cut_jobs (case_id);
create index ix_recording_cut_jobs_task on public.recording_cut_jobs (task_id);
create index ix_recording_cut_jobs_operator on public.recording_cut_jobs (operator_id);
create index ix_recording_cut_jobs_crop on public.recording_cut_jobs (crop_id);
comment on table public.recording_cut_jobs is
    'D86: one per cropped recording: cut each crop of the latest save into its own file, then erase the parts. '
    'waiting until due_at (latest save + 48 h), queued by the hourly pg_cron job recording-cut-queue, run by '
    'pipeline-run. Written by set_recording_crops() (via its trigger) and the runner RPCs only.';

alter table public.recording_cut_jobs enable row level security;
create policy p_recording_cut_jobs_field_r on public.recording_cut_jobs for select to authenticated
    using ((select public.is_field()) and operator_id = (select auth.uid()));
create policy p_recording_cut_jobs_staff_r on public.recording_cut_jobs for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
comment on policy p_recording_cut_jobs_field_r on public.recording_cut_jobs is 'D86: the operator of the recording';
comment on policy p_recording_cut_jobs_staff_r on public.recording_cut_jobs is 'D86: office in D44 scope, orchestrator, admin';
revoke all on table public.recording_cut_jobs from anon, public, authenticated;
grant select on table public.recording_cut_jobs to authenticated;
grant select, insert, update on table public.recording_cut_jobs to service_role;

-- ---------------------------------------------------------------------
-- 7. Operator RPC
-- ---------------------------------------------------------------------
-- Errors: SQLSTATE P0001, message "code: text", hint = code. Codes: not_field, bad_request, client_crop_id_used,
-- recording_not_found (no such recording, or not the caller's), recording_incomplete (parts not all here yet:
-- retry later), task_closed (task done / reassigned and the late window over), case_closed, recording_final
-- (the cut job started or ran), and the crop list codes of private.recording_crops_problem.
create or replace function public.set_recording_crops(p_recording_id uuid, p_crops jsonb, p_client_crop_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := (select auth.uid());
    v_old   public.recording_crops;
    v_row   public.recording_crops;
    v_task  uuid;
    v_first timestamptz;
    v_n     int;
    v_own   boolean;
    v_due   timestamptz;
begin
    if v_uid is null or private.current_user_role() is distinct from 'field' then
        perform private.raise_coded('not_field: Only field operators can crop their recordings');
    end if;
    if p_recording_id is null or p_client_crop_id is null then
        perform private.raise_coded('bad_request: recording_id and client_crop_id are required');
    end if;
    perform pg_advisory_xact_lock(hashtextextended('recording:' || p_recording_id::text, 0));

    -- retry of a save already stored (offline queue)
    select * into v_old from public.recording_crops c where c.client_crop_id = p_client_crop_id;
    if found then
        if v_old.actor_id is distinct from v_uid or v_old.recording_id is distinct from p_recording_id then
            perform private.raise_coded('client_crop_id_used: client_crop_id is already used');
        end if;
        return jsonb_build_object('crop_id', v_old.id, 'recording_id', v_old.recording_id, 'crops', v_old.crops,
                                  'total_ms', v_old.total_ms, 'kept_ms', v_old.kept_ms, 'created_at', v_old.created_at,
                                  'due_at', (select j.due_at from public.recording_cut_jobs j where j.crop_id = v_old.id),
                                  'replayed', true);
    end if;

    select count(*), bool_and(e.captured_by = v_uid), min(e.task_id::text)::uuid,
           min(coalesce(e.device_captured_at, e.server_received_at))
      into v_n, v_own, v_task, v_first
      from public.evidence e
     where e.recording_id = p_recording_id and e.capture_source <> 'recording_cut';
    -- not found and other operators' recordings look the same (rule 4)
    if v_n = 0 or not v_own then
        perform private.raise_coded('recording_not_found: Recording not found');
    end if;
    if not exists (select 1 from public.tasks t
                    where t.id = v_task and t.assignee_id = v_uid and t.status in ('pending', 'in_progress'))
       and not private.field_upload_allowed(v_task, v_uid, v_first) then                    -- D43 late window
        perform private.raise_coded('task_closed: The task is done; the recording can no longer be cropped');
    end if;
    if exists (select 1 from public.tasks t join public.cases c on c.id = t.case_id
                where t.id = v_task and c.status in ('closed', 'cancelled')) then
        perform private.raise_coded('case_closed: The case is closed');
    end if;

    -- the guard trigger checks the parts, the job state and the crop list
    insert into public.recording_crops (recording_id, case_id, task_id, crops, total_ms, kept_ms, actor_id, client_crop_id)
    select p_recording_id, t.case_id, t.id, p_crops, 1, 1, v_uid, p_client_crop_id
      from public.tasks t where t.id = v_task
    returning * into v_row;

    select j.due_at into v_due from public.recording_cut_jobs j where j.recording_id = p_recording_id;
    return jsonb_build_object('crop_id', v_row.id, 'recording_id', v_row.recording_id, 'crops', v_row.crops,
                              'total_ms', v_row.total_ms, 'kept_ms', v_row.kept_ms, 'created_at', v_row.created_at,
                              'due_at', v_due, 'replayed', false);
end $$;
comment on function public.set_recording_crops(uuid, jsonb, uuid) is
    'D86: a field operator saves the crops of their recording (replaces the previous list until the cut job runs). '
    'Parts outside every crop are hidden at once; the cut + erase is due 48 h after the latest save. '
    'Idempotent on client_crop_id. Errors P0001 "code: text" (hint = code).';
revoke all on function public.set_recording_crops(uuid, jsonb, uuid) from public, anon;
grant execute on function public.set_recording_crops(uuid, jsonb, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Runner API (service role only: EXECUTE granted to service_role)
-- ---------------------------------------------------------------------
create or replace function public.claim_recording_cut_jobs(p_limit int, p_worker text, p_lease_minutes int default 5)
returns setof public.recording_cut_jobs
language sql security definer set search_path = '' as $$
    with c as (
        select j.id from public.recording_cut_jobs j
         where (j.status = 'queued' and j.run_after <= now())
            or (j.status = 'running' and j.locked_at < now() - make_interval(mins => greatest(coalesce(p_lease_minutes, 5), 1)))
         order by j.run_after, j.created_at
         limit least(greatest(coalesce(p_limit, 1), 1), 5)
         for update skip locked
    )
    update public.recording_cut_jobs j
       set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = left(p_worker, 100),
           started_at = coalesce(j.started_at, now()), last_error = null, updated_at = now()
      from c where j.id = c.id
    returning j.*;
$$;

create or replace function private.lock_running_recording_cut_job(p_job_id uuid, p_worker text) returns public.recording_cut_jobs
language plpgsql security definer set search_path = '' as $$
declare v public.recording_cut_jobs;
begin
    select * into v from public.recording_cut_jobs where id = p_job_id for update;
    if not found or v.status <> 'running' or v.locked_by is distinct from left(p_worker, 100) then
        raise exception 'Recording cut job % is not running for this worker', p_job_id using errcode = '22023';
    end if;
    return v;
end $$;
revoke all on function private.lock_running_recording_cut_job(uuid, text) from public, anon, authenticated;

-- The file name of crop n: its name, else REC_<IST date and time of the crop start>_crop<n>; plus the extension.
create or replace function private.recording_cut_filename(p_name text, p_start timestamptz, p_crop_no int,
                                                          p_type public.evidence_type) returns text
language sql immutable set search_path = '' as $$
    select coalesce(nullif(btrim(p_name), ''),
                    'REC_' || coalesce(to_char(p_start at time zone 'Asia/Kolkata', 'YYYYMMDD_HH24MISS'), 'unknown')
                    || '_crop' || p_crop_no)
           || case when p_type = 'video' then '.mp4' else '.m4a' end;
$$;
revoke all on function private.recording_cut_filename(text, timestamptz, int, public.evidence_type) from public, anon, authenticated;

-- Per crop of a job: number, range, name, effective checklist item and category, file name, thread message id,
-- start time, the parts it overlaps (in order) and the file already recorded for it.
create or replace function private.recording_cut_crops(p_job public.recording_cut_jobs)
returns table (crop_no int, start_ms bigint, end_ms bigint, name text, checklist_item_id uuid, category_id uuid,
               category_code text, original_filename text, client_message_id uuid, captured_at timestamptz,
               capture_time_source text, part_ids uuid[], evidence_id uuid, evidence_type public.evidence_type)
language sql stable security definer set search_path = '' as $$
    with cr as (
        select (c.o)::int as crop_no, (c.x ->> 'start_ms')::bigint as s, (c.x ->> 'end_ms')::bigint as e,
               c.x ->> 'name' as name, nullif(c.x ->> 'checklist_item_id', '')::uuid as item
          from public.recording_crops rc, jsonb_array_elements(rc.crops) with ordinality c (x, o)
         where rc.id = p_job.crop_id
    ),
    parts as (
        select r.*, e.checklist_item_id, e.device_captured_at, e.server_received_at, e.capture_time_source, e.evidence_type
          from private.recording_parts(p_job.recording_id) r join public.evidence e on e.id = r.evidence_id
    ),
    first_part as (select * from parts order by part limit 1)
    select cr.crop_no, cr.s, cr.e, cr.name, it.id, it.category_id, k.code,
           private.recording_cut_filename(cr.name, st.at, cr.crop_no, fp.evidence_type),
           md5('recording_cut:' || p_job.recording_id::text || ':' || cr.crop_no)::uuid,
           st.at, st.capture_time_source,
           (select array_agg(p.evidence_id order by p.part) from parts p
             where p.start_ms < cr.e and p.start_ms + p.duration_ms > cr.s),
           (select f.id from public.evidence f
             where f.recording_id = p_job.recording_id and f.capture_source = 'recording_cut' and f.recording_part = cr.crop_no),
           fp.evidence_type
      from cr
      cross join first_part fp
      left join lateral (
          select i.id, i.category_id from public.task_checklist_items i
           where i.task_id = p_job.task_id and i.id = coalesce(
                     (select i2.id from public.task_checklist_items i2 where i2.id = cr.item and i2.task_id = p_job.task_id),
                     fp.checklist_item_id)) it on true
      left join public.evidence_categories k on k.id = it.category_id
      left join lateral (
          select coalesce(p.device_captured_at, p.server_received_at) + make_interval(secs => (cr.s - p.start_ms) / 1000.0) as at,
                 p.capture_time_source
            from parts p where p.start_ms <= cr.s order by p.part desc limit 1) st on true
     order by cr.crop_no;
$$;
revoke all on function private.recording_cut_crops(public.recording_cut_jobs) from public, anon, authenticated;

-- Everything the cutter needs: the job, the crops (see above) and the parts on the timeline with their objects.
create or replace function public.recording_cut_context(p_job_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.recording_cut_jobs;
begin
    select * into v from public.recording_cut_jobs where id = p_job_id;
    if not found then
        raise exception 'Recording cut job not found' using errcode = 'P0002';
    end if;
    return jsonb_build_object(
        'job', jsonb_build_object('id', v.id, 'recording_id', v.recording_id, 'case_id', v.case_id, 'task_id', v.task_id,
                                  'operator_id', v.operator_id, 'crop_id', v.crop_id, 'status', v.status,
                                  'attempts', v.attempts, 'due_at', v.due_at, 'erased_at', v.erased_at),
        'case_status', (select c.status from public.cases c where c.id = v.case_id),
        'crops', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'crop_no', c.crop_no, 'start_ms', c.start_ms, 'end_ms', c.end_ms, 'name', c.name,
                       'checklist_item_id', c.checklist_item_id, 'category_code', c.category_code,
                       'original_filename', c.original_filename, 'client_message_id', c.client_message_id,
                       'evidence_type', c.evidence_type,
                       'storage_dir', 'cases/' || v.case_id || '/tasks/' || v.task_id || '/',
                       'extension', case when c.evidence_type = 'video' then 'mp4' else 'm4a' end,
                       'mime_type', case when c.evidence_type = 'video' then 'video/mp4' else 'audio/mp4' end,
                       'part_ids', to_jsonb(c.part_ids), 'evidence_id', c.evidence_id) order by c.crop_no)
              from private.recording_cut_crops(v) c), '[]'::jsonb),
        'parts', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'evidence_id', e.id, 'part', r.part, 'start_ms', r.start_ms, 'duration_ms', r.duration_ms,
                       'evidence_type', e.evidence_type, 'storage_backend', e.storage_backend,
                       'storage_path', e.storage_path, 'sha256', e.sha256, 'mime_type', e.mime_type,
                       'size_bytes', e.size_bytes, 'media_info', e.media_info,
                       'withdrawn', e.withdrawn_at is not null, 'deleted', e.deleted_at is not null,
                       'cropped_out', e.cropped_out_at is not null, 'erased', e.content_erased_at is not null,
                       'archive_location', e.archive_location,
                       'derivatives', coalesce((select jsonb_agg(jsonb_build_object('width', d.width, 'storage_path', d.storage_path)
                                                                 order by d.width)
                                                  from public.evidence_derivatives d where d.evidence_id = e.id), '[]'::jsonb))
                   order by r.part)
              from private.recording_parts(v.recording_id) r join public.evidence e on e.id = r.evidence_id), '[]'::jsonb));
end $$;

-- Hand a job back before the runner's deadline: queued again at once, the attempt is not charged.
create or replace function public.release_recording_cut_job(p_job_id uuid, p_worker text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.recording_cut_jobs := private.lock_running_recording_cut_job(p_job_id, p_worker);
begin
    update public.recording_cut_jobs
       set status = 'queued', attempts = greatest(v.attempts - 1, 0), locked_at = null, locked_by = null,
           run_after = now(), updated_at = now()
     where id = v.id;
end $$;

-- One crop file, atomically: evidence (recording_cut, the operator's, same task / recording, part = crop number,
-- server SHA-256: exception to rule 3), thread message from the operator (client_message_id = md5 of
-- 'recording_cut:<recording_id>:<crop_no>' as a uuid), evidence_sources -> every part the crop overlaps (page_no =
-- order), operator label from the effective checklist item's category. Replays return the stored file.
-- p_result: {storage_path, sha256, size_bytes, duration_ms, mime_type?, media? (video, D74 shape), builder?}
create or replace function public.record_recording_cut_file(p_job_id uuid, p_worker text, p_crop_no int, p_result jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v      public.recording_cut_jobs := private.lock_running_recording_cut_job(p_job_id, p_worker);
    c      record;
    v_sha  text := p_result ->> 'sha256';
    v_size bigint;
    v_dur  int;
    v_mime text;
    v_ext  text;
    v_msg  uuid;
    v_ev   uuid;
begin
    select * into c from private.recording_cut_crops(v) x where x.crop_no = p_crop_no;
    if not found then
        raise exception 'The crop list has no crop %', p_crop_no using errcode = '22023';
    end if;
    if c.evidence_id is not null then                                     -- retry: already recorded
        return jsonb_build_object('evidence_id', c.evidence_id,
                                  'message_id', (select e.message_id from public.evidence e where e.id = c.evidence_id),
                                  'replayed', true);
    end if;
    if jsonb_typeof(p_result) is distinct from 'object' then
        raise exception 'result must be an object' using errcode = '22023';
    end if;
    if coalesce(v_sha, '') !~ '^[0-9a-f]{64}$' then
        raise exception 'sha256 must be 64 lower-case hex characters' using errcode = '22023';
    end if;
    v_ext  := case when c.evidence_type = 'video' then 'mp4' else 'm4a' end;
    v_mime := case when c.evidence_type = 'video' then 'video/mp4' else 'audio/mp4' end;
    if (p_result ->> 'storage_path') is distinct from ('cases/' || v.case_id || '/tasks/' || v.task_id || '/' || v_sha || '.' || v_ext) then
        raise exception 'storage_path must be cases/{case_id}/tasks/{task_id}/{sha256}.%', v_ext using errcode = '22023';
    end if;
    if coalesce(p_result ->> 'mime_type', v_mime) <> v_mime then
        raise exception 'mime_type must be %', v_mime using errcode = '22023';
    end if;
    if not private.json_int_between(p_result -> 'size_bytes', 1,
                                    case when c.evidence_type = 'video' then 300 else 50 end * 1024 * 1024) then
        raise exception 'size_bytes must be 1 byte to % MB', case when c.evidence_type = 'video' then 300 else 50 end
            using errcode = '22023';
    end if;
    v_size := (p_result ->> 'size_bytes')::bigint;
    -- the crop's length plus keyframe widening at the start (D86: up to ~1 s; allow 10 s)
    if not private.json_int_between(p_result -> 'duration_ms', 1, (c.end_ms - c.start_ms) + 10000) then
        raise exception 'duration_ms must be a whole number from 1 to the crop length plus 10 s' using errcode = '22023';
    end if;
    v_dur := (p_result ->> 'duration_ms')::int;
    if coalesce(jsonb_typeof(p_result -> 'media'), 'null') <> 'null'
       and (c.evidence_type <> 'video' or private.video_media_problem(p_result -> 'media') is not null) then
        raise exception 'media must be a D74 media object of a video: %',
            coalesce(private.video_media_problem(p_result -> 'media'), 'not a video') using errcode = '22023';
    end if;
    if c.part_ids is null or cardinality(c.part_ids) > 50 then
        raise exception 'A crop is cut from 1 to 50 parts' using errcode = '22023';
    end if;

    insert into public.case_messages (case_id, sender_id, kind, body, task_id, client_message_id)
    values (v.case_id, v.operator_id, 'media', null, v.task_id, c.client_message_id)
    returning id into v_msg;

    insert into public.evidence (case_id, task_id, checklist_item_id, message_id, evidence_type, capture_source,
                                 storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by,
                                 original_filename, device_captured_at, capture_time_source, device_info, media_info,
                                 recording_id, recording_part, recording_duration_ms)
    values (v.case_id, v.task_id, c.checklist_item_id, v_msg, c.evidence_type, 'recording_cut', 'r2',
            p_result ->> 'storage_path', v_mime, v_size, v_sha, v.operator_id, c.original_filename,
            c.captured_at, c.capture_time_source,
            jsonb_build_object('recording_cut_job_id', v.id, 'crop_id', v.crop_id, 'crop_no', p_crop_no,
                               'start_ms', c.start_ms, 'end_ms', c.end_ms,
                               'builder', left(coalesce(p_result ->> 'builder', ''), 60)),
            case when jsonb_typeof(p_result -> 'media') = 'object' then p_result -> 'media' end,
            v.recording_id, p_crop_no, v_dur)
    on conflict (case_id, sha256) where sha256 is not null do nothing
    returning id into v_ev;
    if v_ev is null then
        raise exception 'This file is already on the case' using errcode = '23505';
    end if;

    insert into public.evidence_sources (compiled_evidence_id, source_evidence_id, page_no, case_id, variant)
    select v_ev, s.x, s.o::int, v.case_id, 'original'
      from unnest(c.part_ids) with ordinality s (x, o);

    if c.category_id is not null then
        insert into public.evidence_labels (evidence_id, category_id, confidence, source, created_by)
        values (v_ev, c.category_id, 1, 'operator', v.operator_id);
    end if;

    update public.recording_cut_jobs set updated_at = now() where id = v.id;
    return jsonb_build_object('evidence_id', v_ev, 'message_id', v_msg, 'replayed', false);
end $$;

-- After every crop file is stored: mark every part of the recording erased (and not in use), skip their queued
-- jobs, audit RECORDING_CUT_ERASED once. Idempotent; the job stays running. Returns the objects the runner must
-- now delete (original, copies / poster frame, archive copy if any). Q32 open: the AI text of the parts
-- (labels, transcripts, details, OCR) is NOT cleared here.
create or replace function public.erase_recording_parts(p_job_id uuid, p_worker text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v         public.recording_cut_jobs := private.lock_running_recording_cut_job(p_job_id, p_worker);
    v_missing int;
    v_ids     uuid[];
    v_files   jsonb;
begin
    select count(*) filter (where c.evidence_id is null) into v_missing from private.recording_cut_crops(v) c;
    if v_missing is null or v_missing > 0 or not exists (select 1 from private.recording_cut_crops(v)) then
        perform private.raise_coded(format('crop_files_missing: %s crop file(s) of this recording are not stored yet', coalesce(v_missing, 0)));
    end if;

    perform set_config('app.recording_erase', 'on', true);
    with u as (
        update public.evidence e
           set content_erased_at = now(), content_erased_reason = 'operator_crop',
               cropped_out_at = coalesce(e.cropped_out_at, now())
         where e.recording_id = v.recording_id and e.capture_source <> 'recording_cut' and e.content_erased_at is null
        returning e.id
    )
    select coalesce(array_agg(u.id), '{}') into v_ids from u;
    perform set_config('app.recording_erase', 'off', true);

    update public.processing_jobs j
       set status = 'skipped', last_error = 'erased', finished_at = now(), locked_at = null, locked_by = null
     where j.evidence_id = any (v_ids) and j.status = 'queued';

    select coalesce(jsonb_agg(jsonb_build_object('evidence_id', f.id, 'crop_no', f.recording_part, 'sha256', f.sha256)
                              order by f.recording_part), '[]'::jsonb)
      into v_files
      from public.evidence f where f.recording_id = v.recording_id and f.capture_source = 'recording_cut';

    if cardinality(v_ids) > 0 then
        insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
        values (null, 'RECORDING_CUT_ERASED', 'recording_cut_jobs', v.id, null,
                jsonb_build_object('recording_id', v.recording_id, 'case_id', v.case_id, 'task_id', v.task_id,
                                   'operator_id', v.operator_id, 'crop_id', v.crop_id, 'crop_files', v_files,
                                   'parts', (select jsonb_agg(jsonb_build_object('evidence_id', e.id, 'part', e.recording_part,
                                                                                 'sha256', e.sha256, 'size_bytes', e.size_bytes)
                                                              order by e.recording_part)
                                               from public.evidence e where e.id = any (v_ids))));
    end if;
    update public.recording_cut_jobs set erased_at = coalesce(erased_at, now()), updated_at = now() where id = v.id;

    return jsonb_build_object(
        'recording_id', v.recording_id, 'crop_files', v_files,
        'parts', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'evidence_id', e.id, 'part', e.recording_part, 'storage_backend', e.storage_backend,
                       'storage_path', e.storage_path, 'archive_location', e.archive_location,
                       'derivatives', coalesce((select jsonb_agg(d.storage_path order by d.width)
                                                  from public.evidence_derivatives d where d.evidence_id = e.id), '[]'::jsonb))
                   order by e.recording_part)
              from public.evidence e
             where e.recording_id = v.recording_id and e.capture_source <> 'recording_cut'), '[]'::jsonb));
end $$;

-- done (only after erase_recording_parts) or failed (back-off while attempts remain, unless p_final; a final
-- failure notifies orchestrators / admins once).
create or replace function public.complete_recording_cut_job(p_job_id uuid, p_worker text, p_status text,
                                                             p_error text default null, p_final boolean default false)
returns void
language plpgsql security definer set search_path = '' as $$
declare v public.recording_cut_jobs := private.lock_running_recording_cut_job(p_job_id, p_worker);
begin
    if p_status = 'done' then
        if v.erased_at is null then
            perform private.raise_coded('not_erased: Call erase_recording_parts() before marking the job done');
        end if;
        update public.recording_cut_jobs
           set status = 'done', finished_at = now(), locked_at = null, locked_by = null, last_error = null, updated_at = now()
         where id = v.id;
        return;
    end if;
    if p_status is distinct from 'failed' then
        raise exception 'status must be done or failed' using errcode = '22023';
    end if;
    if not coalesce(p_final, false) and v.attempts < v.max_attempts then
        update public.recording_cut_jobs
           set status = 'queued', last_error = left(p_error, 300), locked_at = null, locked_by = null,
               run_after = now() + make_interval(mins => power(2, v.attempts)::int), updated_at = now()
         where id = v.id;
        return;
    end if;
    update public.recording_cut_jobs
       set status = 'failed', last_error = left(p_error, 300), finished_at = now(), locked_at = null, locked_by = null,
           updated_at = now()
     where id = v.id;
    insert into public.notifications (user_id, kind, case_id, title, body, dedupe_key)
    select p.id, 'recording_cut_failed', v.case_id,
           'Recording could not be cut: ' || coalesce((select c.case_ref from public.cases c where c.id = v.case_id), 'case'),
           'The operator''s crops were not applied; nothing was erased. ' || coalesce(left(p_error, 200), ''),
           'recording_cut:' || v.id
      from public.profiles p
     where p.is_active and p.role in ('orchestrator', 'admin')
    on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null do nothing;
end $$;

revoke all on function public.claim_recording_cut_jobs(int, text, int), public.recording_cut_context(uuid),
    public.release_recording_cut_job(uuid, text), public.record_recording_cut_file(uuid, text, int, jsonb),
    public.erase_recording_parts(uuid, text), public.complete_recording_cut_job(uuid, text, text, text, boolean)
    from public, anon, authenticated;
grant execute on function public.claim_recording_cut_jobs(int, text, int), public.recording_cut_context(uuid),
    public.release_recording_cut_job(uuid, text), public.record_recording_cut_file(uuid, text, int, jsonb),
    public.erase_recording_parts(uuid, text), public.complete_recording_cut_job(uuid, text, text, text, boolean)
    to service_role;

-- Orchestrator / admin "Try again" on a failed cut job: queued at once with fresh attempts.
create or replace function public.retry_recording_cut_job(p_job_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.recording_cut_jobs;
begin
    if private.current_user_role() is distinct from 'orchestrator' and private.current_user_role() is distinct from 'admin' then
        raise exception 'Only an orchestrator or an admin can retry a recording cut' using errcode = '42501';
    end if;
    select * into v from public.recording_cut_jobs j where j.id = p_job_id for update;
    if not found then
        raise exception 'Recording cut job not found' using errcode = 'P0002';
    end if;
    if v.status <> 'failed' then
        raise exception 'Only a failed recording cut can be tried again' using errcode = '55000';
    end if;
    update public.recording_cut_jobs
       set status = 'queued', attempts = 0, last_error = null, run_after = now(), finished_at = null,
           locked_at = null, locked_by = null, updated_at = now()
     where id = v.id;
    perform private.wake_compiled_pdf_runner();                                -- wakes pipeline-run; never fails
end $$;
revoke all on function public.retry_recording_cut_job(uuid) from public, anon;
grant execute on function public.retry_recording_cut_job(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 9. Hourly queueing (pg_cron) and the runner wake-up
-- ---------------------------------------------------------------------
create or replace function private.queue_due_recording_cuts() returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
    update public.recording_cut_jobs
       set status = 'queued', run_after = now(), updated_at = now()
     where status = 'waiting' and due_at <= now();
    get diagnostics v_n = row_count;
    if v_n > 0 then
        perform private.wake_compiled_pdf_runner();                            -- wakes pipeline-run; never fails
    end if;
    return v_n;
end $$;
revoke all on function private.queue_due_recording_cuts() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'recording-cut-queue';
select cron.schedule('recording-cut-queue', '23 * * * *', $$select private.queue_due_recording_cuts()$$);

-- Same as 20261208900000 plus due / running recording cut jobs (D86).
create or replace function private.wake_pipeline() returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_url    text;
    v_secret text;
begin
    begin
        -- a. only when there is work
        if not exists (select 1 from public.processing_jobs where status = 'queued' and run_after <= now())
           and not exists (select 1 from public.processing_jobs where status = 'running')
           and not exists (select 1 from public.compiled_pdf_jobs                                   -- D83
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.email_analysis_jobs                                 -- D77
                            where (status = 'queued' and run_after <= now()) or status = 'running')
           and not exists (select 1 from public.recording_cut_jobs                                  -- D86
                            where (status = 'queued' and run_after <= now()) or status = 'running') then
            return;
        end if;

        -- b. configured? (missing secret: no-op, debounce slot untouched)
        select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'pipeline_run_url' limit 1;
        select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'pipeline_run_secret' limit 1;
        if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
            return;
        end if;

        -- c. debounce: one call per 10 s; never wait for a concurrent caller
        perform 1 from private.pipeline_wake_state
         where id = 1 and (last_wake_at is null or last_wake_at < clock_timestamp() - interval '10 seconds')
           for update skip locked;
        if not found then
            return;
        end if;
        update private.pipeline_wake_state set last_wake_at = clock_timestamp() where id = 1;

        perform net.http_post(
            url := v_url,
            body := '{}'::jsonb,
            headers := jsonb_build_object('content-type', 'application/json', 'x-pipeline-secret', v_secret),
            timeout_milliseconds := 5000);
    exception when others then
        raise warning 'wake_pipeline: %', sqlerrm;
    end;
end $$;
revoke all on function private.wake_pipeline() from public, anon, authenticated;

comment on table public.evidence_sources is
    'D83: pages of a compiled PDF (evidence with capture_source compiled_pdf): which source photo is on which page. '
    'D86: also the parts a recording crop file (capture_source recording_cut) was cut from, page_no = order of the '
    'part in the crop, variant original. The file''s hash is computed on the server; the sources keep their device '
    'hashes, and this list is the integrity link. Insert-only, written by record_compiled_pdf() / '
    'record_recording_cut_file().';

-- ---------------------------------------------------------------------
-- 10. Processing jobs at insert: a part stored cropped out gets its jobs as skipped (otherwise as 20261208510000)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.enqueue_evidence_processing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_stages public.processing_stage[];
begin
    if new.capture_source = 'compiled_pdf' then
        return null;                                          -- D83: pages already labelled; never re-labelled
    end if;
    v_stages := case new.evidence_type
        when 'photo'    then array['ocr', 'label', 'field_suggest']::public.processing_stage[]
        when 'document' then array['text_extract', 'ocr', 'label', 'field_suggest']::public.processing_stage[]
        when 'audio'    then array['label']::public.processing_stage[]
        when 'video'    then array['label']::public.processing_stage[]
        else '{}'::public.processing_stage[] end;
    -- D86: a recording part that arrives after its recording was cropped, outside every crop: the jobs are
    -- stored as skipped (`cropped_out`) so a later crop save that includes the part queues them again
    insert into public.processing_jobs (evidence_id, stage, status, last_error, finished_at)
    select new.id, s,
           case when new.cropped_out_at is null then 'queued' else 'skipped' end::public.job_status,
           case when new.cropped_out_at is not null then 'cropped_out' end,
           case when new.cropped_out_at is not null then now() end
      from unnest(v_stages) s;
    return null;
end $function$;

-- ---------------------------------------------------------------------
-- 11. Readers: a cropped-out (or erased) recording part is not in use
-- ---------------------------------------------------------------------
-- Field: other operators no longer see a cropped-out part; the uploader keeps reading their own rows (as D80).
alter policy p_evidence_field_r on public.evidence
    using ((select public.is_field())
           and (captured_by = (select auth.uid())
                or (message_id is not null and withdrawn_at is null and deleted_at is null and cropped_out_at is null
                    and case_id in (select private.field_case_ids())
                    and exists (select 1 from public.case_messages m where m.id = evidence.message_id and m.visibility = 'all'))));

-- Checklist ticks: as 20261208900000 plus D86.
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
         where e.case_id = t.case_id
           and e.withdrawn_at is null
           and e.deleted_at is null                                                      -- D80
           and e.cropped_out_at is null                                                  -- D86
           and e.relevance <> 'not_relevant'
           and not (e.capture_source = 'email_attachment' and (select public.is_field())) -- D81
           and (e.checklist_item_id = i.id
                or (i.category_id is not null and private.evidence_has_active_label(e.id, i.category_id)))) as evidence_count,
       i.origin,
       i.added_by
  from public.task_checklist_items i
  join public.tasks t on t.id = i.task_id;

-- "Files on the task" for Mark task done: as 20261208900000 plus D86 (a crop file counts, a cut-away part not).
create or replace function private.task_upload_count(p_task_id uuid, p_user_id uuid) returns int
language sql stable security definer set search_path = '' as $$
    select count(*)::int
      from public.evidence e
     where e.task_id = p_task_id and e.captured_by = p_user_id
       and e.withdrawn_at is null and e.deleted_at is null                               -- D80
       and e.cropped_out_at is null;                                                     -- D86
$$;
comment on function private.task_upload_count(uuid, uuid) is
    'D82 + D80 + D86: files the user sent on the task that are still in use (not withdrawn, not deleted by them, '
    'not cut away from a recording).';
revoke all on function private.task_upload_count(uuid, uuid) from public, anon, authenticated;

-- The functions below are the live definitions (20261208200000) with "e.deleted_at is null" extended by
-- "and e.cropped_out_at is null" (evidence_is_removed: "or e.cropped_out_at is not null"; add_evidence_comment:
-- a cropped-out part takes no comments). Otherwise unchanged.

CREATE OR REPLACE FUNCTION private.evidence_is_removed(p_evidence_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select coalesce((select e.withdrawn_at is not null or e.deleted_at is not null or e.cropped_out_at is not null
                       from public.evidence e where e.id = p_evidence_id), true);
$function$;

CREATE OR REPLACE FUNCTION private.report_annexures_validate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    if not exists (select 1 from public.reports r join public.evidence e on e.case_id = r.case_id
                    where r.id = new.report_id and e.id = new.evidence_id
                      and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null and e.relevance <> 'not_relevant') then
        raise exception 'Annexure must be non-withdrawn, non-deleted, relevant evidence of the same case' using errcode = '23514';
    end if;
    return new;
end $function$;

CREATE OR REPLACE FUNCTION private.report_file_placement(p_case_id uuid, p_template_id uuid)
 RETURNS TABLE(evidence_id uuid, section_key text, section_position integer, category_position integer, category_code text, category_name text, label_description text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select distinct on (e.id) e.id, s.key, s.position, sc.position, cat.code, cat.name, nullif(btrim(l.description), '')
      from public.evidence e
      join public.evidence_labels l on l.evidence_id = e.id and l.is_active
      join public.case_template_section_categories sc on sc.category_id = l.category_id
      join public.case_template_sections s on s.id = sc.section_id and s.template_id = p_template_id
      join public.evidence_categories cat on cat.id = l.category_id
     where e.case_id = p_case_id and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null and e.relevance <> 'not_relevant' and e.evidence_type <> 'note'
     order by e.id, s.position, sc.position, (l.description is null), l.created_at desc;
$function$;

CREATE OR REPLACE FUNCTION private.video_label_wanted(p_evidence_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select exists (select 1 from public.evidence e
                    where e.id = p_evidence_id and e.evidence_type = 'video' and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null
                      and exists (select 1 from public.evidence_derivatives d where d.evidence_id = e.id and d.width = 512)
                      and not exists (select 1 from public.evidence_labels l
                                       where l.evidence_id = e.id and l.is_active and l.source in ('llm', 'model')));
$function$;

CREATE OR REPLACE FUNCTION public.ocr_wanted(p_evidence_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select coalesce((
        select e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null and (
                   e.evidence_type = 'document'
                or not exists (select 1 from public.evidence_labels l where l.evidence_id = e.id and l.is_active)
                or exists (select 1 from public.evidence_labels l
                             join public.evidence_categories c on c.id = l.category_id
                            where l.evidence_id = e.id and l.is_active
                              and (c.needs_ocr or coalesce(l.needs_detail, false))))
          from public.evidence e where e.id = p_evidence_id), false);
$function$;

CREATE OR REPLACE FUNCTION public.add_evidence_comment(p_evidence_id uuid, p_body text, p_client_comment_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    if v_ev.cropped_out_at is not null then                                -- D86
        if v_ev.captured_by is distinct from v_uid then
            raise exception 'File not found' using errcode = 'P0002';
        end if;
        raise exception 'This part of the recording was cropped out' using errcode = '55000';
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
end $function$;

CREATE OR REPLACE FUNCTION public.prepare_report_version(p_case_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
             where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null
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
                          where e.case_id = p_case_id and e.evidence_type = 'photo' and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null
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
               and e.withdrawn_at is null and e.deleted_at is null and e.cropped_out_at is null and e.relevance <> 'not_relevant'), '[]'::jsonb));
    return v_result;
end $function$;
