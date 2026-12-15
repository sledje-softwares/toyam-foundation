-- =====================================================================
-- D92 (2026-12-15): office staff add files to a case from their computer
--
-- Until now evidence came from the field app and from insurer mails only. Office staff (D44 scope: the case's office
-- owner, orchestrators, admins) now add photos, PDFs, Word / Excel files, audio and video in the office web app.
-- The tables already allowed it (capture_source 'web_upload', key cases/{case_id}/files/{sha256}.{ext}); this adds
-- the two calls the app needs. No table, policy or trigger changes.
--
--   1. office_upload_target(case, sha256[]): may the caller add files to this case, and which of these files does it
--      already hold? Asked by the edge function `evidence-upload` (case scope) before it signs R2 PUTs.
--   2. post_office_files(case, client_message_id, items, visibility, category, note): records the uploaded files in
--      one step: one thread message of the sender ('staff' = office only (D32), 'all' = the operators on the case see
--      it too), one evidence row per new file, the chosen category as a human label, the photo copies (512 / 1024 px)
--      and a video's poster frame (512 px) the browser made. Copies go in with the file, so the label job that the
--      insert queues always finds them. All or nothing.
--   Rules kept: evidence stays immutable; one file per (case_id, sha256): a file the case already holds is skipped
--   and named in the answer (rule 6); idempotent on client_message_id; server times from the database (rule 3).
--   Closed and cancelled cases take no files. A submitted case does (filing a late paper changes no report version).
-- =====================================================================

-- Scope check shared by both calls.
create or replace function private.require_office_upload(p_case_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_status public.case_status;
begin
    if not public.is_staff() then
        raise exception 'Only office staff can add files to a case' using errcode = '42501';
    end if;
    select c.status into v_status from public.cases c where c.id = p_case_id;
    -- a missing case and someone else's case look the same (D44)
    if not found or not private.can_manage_case(p_case_id) then
        raise exception 'You can add files only to your own cases' using errcode = '42501';
    end if;
    if v_status in ('closed', 'cancelled') then
        raise exception 'This case is closed or cancelled, so it takes no new files' using errcode = '55000';
    end if;
end $$;
revoke all on function private.require_office_upload(uuid) from public, anon, authenticated;

create or replace function public.office_upload_target(p_case_id uuid, p_sha256 text[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if p_sha256 is null or cardinality(p_sha256) not between 1 and 30
       or exists (select 1 from unnest(p_sha256) s where s is null or s !~ '^[0-9a-f]{64}$') then
        raise exception 'sha256 must be 1-30 values of 64 lower-case hex characters' using errcode = '22023';
    end if;
    perform private.require_office_upload(p_case_id);
    return jsonb_build_object(
        'case_id', p_case_id,
        'stored_sha256', coalesce((select jsonb_agg(e.sha256) from public.evidence e
                                    where e.case_id = p_case_id and e.sha256 = any (p_sha256)), '[]'::jsonb));
end $$;
comment on function public.office_upload_target(uuid, text[]) is
    'D92: staff in scope (D44): which of these files the case already holds. Refuses others, closed and cancelled cases.';

-- What an office file is recorded as, from its type; null = not accepted. Same list as OFFICE_MIME_EXT in
-- supabase/functions/_shared/evidence-upload/office.ts.
create or replace function private.office_file_type(p_mime text) returns public.evidence_type
language sql immutable set search_path = '' as $$
    select case
        when p_mime in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif') then 'photo'
        when p_mime in ('video/mp4', 'video/3gpp', 'video/quicktime', 'video/webm') then 'video'
        when p_mime in ('audio/mp4', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/opus', 'audio/amr', 'audio/3gpp',
                        'audio/webm') then 'audio'
        when p_mime in ('application/pdf', 'application/msword', 'application/vnd.ms-excel',
                        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') then 'document'
    end::public.evidence_type;
$$;
revoke all on function private.office_file_type(text) from public, anon, authenticated;

-- p_items: 1-30 of {sha256, mime_type, size_bytes, storage_path, original_filename, device_captured_at,
--   capture_time_source ('exif' | 'file'), latitude, longitude,
--   media: {duration_ms, width, height} (video only, optional),
--   copies: [{width, sha256, size_bytes, storage_path, pixel_width, pixel_height}] (photo 512 / 1024, video 512)}
-- Returns {message_id (null when every file was already there), added: [evidence ids], already_there: [sha256]}.
create or replace function public.post_office_files(
    p_case_id uuid, p_client_message_id uuid, p_items jsonb, p_visibility text,
    p_category_id uuid default null, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid   uuid := (select auth.uid());
    v_note  text := nullif(btrim(coalesce(p_note, '')), '');
    v_msg   public.case_messages;
    v_id    uuid;
    v_item  jsonb;
    v_copy  jsonb;
    v_media jsonb;
    v_type  public.evidence_type;
    v_ev    uuid;
    v_added uuid[] := '{}';
    v_dup   text[] := '{}';
    v_new   boolean;
begin
    perform private.require_office_upload(p_case_id);
    if p_client_message_id is null then
        raise exception 'client_message_id is required' using errcode = '22023';
    end if;
    if p_visibility is null or p_visibility not in ('staff', 'all') then
        raise exception 'visibility must be staff or all' using errcode = '22023';
    end if;
    if char_length(v_note) > 500 then
        raise exception 'A note can be at most 500 characters' using errcode = '22023';
    end if;
    if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 30 then
        raise exception 'Add 1 to 30 files at a time' using errcode = '22023';
    end if;
    if p_category_id is not null
       and not exists (select 1 from public.evidence_categories c where c.id = p_category_id and c.is_active) then
        raise exception 'This category is not in use' using errcode = '22023';
    end if;
    for v_item in select * from jsonb_array_elements(p_items) loop
        if jsonb_typeof(v_item) <> 'object' or coalesce(v_item ->> 'sha256', '') !~ '^[0-9a-f]{64}$' then
            raise exception 'Each file needs a sha256' using errcode = '22023';
        end if;
        if private.office_file_type(v_item ->> 'mime_type') is null then
            raise exception 'This file type cannot be added' using errcode = '22023';
        end if;
        if not private.json_int_between(v_item -> 'size_bytes', 1, 314572800) then
            raise exception 'size_bytes must be 1 byte to 300 MB' using errcode = '22023';
        end if;
    end loop;

    -- one writer per case: "already there" is decided once, for the message and for the files
    perform pg_advisory_xact_lock(hashtextextended('post_office_files:' || p_case_id::text, 0));

    select * into v_msg from public.case_messages m where m.client_message_id = p_client_message_id;
    if found then                                                     -- retry of a stored upload
        if v_msg.sender_id is distinct from v_uid or v_msg.case_id <> p_case_id then
            raise exception 'client_message_id is already used' using errcode = '42501';
        end if;
        return jsonb_build_object(
            'message_id', v_msg.id,
            'added', coalesce((select jsonb_agg(e.id) from public.evidence e where e.message_id = v_msg.id), '[]'::jsonb),
            'already_there', '[]'::jsonb);
    end if;

    select exists (select 1 from jsonb_array_elements(p_items) i
                    where not exists (select 1 from public.evidence e
                                       where e.case_id = p_case_id and e.sha256 = i ->> 'sha256')) into v_new;
    if v_new then
        insert into public.case_messages (case_id, sender_id, kind, body, client_message_id, visibility)
        values (p_case_id, v_uid, 'media', v_note, p_client_message_id, p_visibility)
        returning id into v_id;
    end if;

    for v_item in select * from jsonb_array_elements(p_items) loop
        v_ev   := null;
        v_type := private.office_file_type(v_item ->> 'mime_type');
        -- the browser knows length and size of a video; the rest of the D74 object follows from the file itself
        v_media := case when v_type = 'video' and jsonb_typeof(v_item -> 'media') = 'object' then jsonb_build_object(
            'duration_ms', v_item -> 'media' -> 'duration_ms', 'width', v_item -> 'media' -> 'width',
            'height', v_item -> 'media' -> 'height', 'recorded_at', null, 'original_sha256', v_item ->> 'sha256',
            'original_size_bytes', v_item -> 'size_bytes', 'original_mime', v_item ->> 'mime_type', 'transcoded', false) end;
        if v_new then
            insert into public.evidence (case_id, message_id, evidence_type, capture_source, storage_backend,
                                         storage_path, mime_type, size_bytes, sha256, captured_by, original_filename,
                                         device_captured_at, capture_time_source, latitude, longitude, media_info)
            values (p_case_id, v_id, v_type, 'web_upload', 'r2',
                    v_item ->> 'storage_path', v_item ->> 'mime_type', (v_item ->> 'size_bytes')::bigint,
                    v_item ->> 'sha256', v_uid, left(nullif(btrim(v_item ->> 'original_filename'), ''), 255),
                    (nullif(v_item ->> 'device_captured_at', ''))::timestamptz,
                    case when v_item ->> 'capture_time_source' in ('exif', 'file') then v_item ->> 'capture_time_source' end,
                    (v_item ->> 'latitude')::double precision, (v_item ->> 'longitude')::double precision, v_media)
            on conflict (case_id, sha256) where sha256 is not null do nothing
            returning id into v_ev;
        end if;
        if v_ev is null then
            v_dup := v_dup || (v_item ->> 'sha256');
            continue;
        end if;
        v_added := v_added || v_ev;

        if p_category_id is not null then
            insert into public.evidence_labels (evidence_id, category_id, confidence, source, created_by)
            values (v_ev, p_category_id, 1, 'human', v_uid);
        end if;
        -- path, width per type and immutability: private.evidence_derivatives_guard()
        for v_copy in select * from jsonb_array_elements(
                          case when jsonb_typeof(v_item -> 'copies') = 'array' then v_item -> 'copies' else '[]'::jsonb end) loop
            if coalesce((v_copy ->> 'width')::int, 0) not in (512, 1024) then
                raise exception 'A copy is 512 or 1024 px wide' using errcode = '22023';
            end if;
            insert into public.evidence_derivatives (evidence_id, width, storage_path, sha256, size_bytes, pixel_width, pixel_height)
            values (v_ev, (v_copy ->> 'width')::int, v_copy ->> 'storage_path', v_copy ->> 'sha256',
                    (v_copy ->> 'size_bytes')::bigint, (v_copy ->> 'pixel_width')::int, (v_copy ->> 'pixel_height')::int);
        end loop;
    end loop;

    if cardinality(v_added) > 0 then
        insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
        values (v_uid, 'OFFICE_FILES_ADDED', 'cases', p_case_id, null,
                jsonb_build_object('evidence_ids', to_jsonb(v_added), 'message_id', v_id, 'visibility', p_visibility));
    end if;
    return jsonb_build_object('message_id', v_id, 'added', to_jsonb(v_added), 'already_there', to_jsonb(v_dup));
end $$;
comment on function public.post_office_files(uuid, uuid, jsonb, text, uuid, text) is
    'D92: office staff in scope (D44) record files they uploaded from their computer: one message (staff only or '
    'visible to the operators), the evidence rows (web_upload), label and copies. Idempotent on client_message_id.';

revoke all on function public.office_upload_target(uuid, text[]),
    public.post_office_files(uuid, uuid, jsonb, text, uuid, text) from public, anon;
grant execute on function public.office_upload_target(uuid, text[]),
    public.post_office_files(uuid, uuid, jsonb, text, uuid, text) to authenticated;
