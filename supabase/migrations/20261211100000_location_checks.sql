-- =====================================================================
-- D88 (2026-12-11, user decision): location checks against fake-GPS (mock location) apps. Spec: docs/24-location-checks.md
--
--   1. public.evidence_location_checks: one row per camera file whose fix the phone reported as mocked, or that
--      carried a valid signed network token (the location of the phone's internet connection at the moment of the
--      shot, signed by the web Worker's GET /api/geo). Insert-only and immutable, like evidence (rule 2). Read by
--      office staff in D44 scope only: there is NO policy for field operators (the marks are staff-only), and no
--      insert / update / delete grant to API roles: written only by private.record_location_check(), which the
--      posting functions call for each file they store.
--   2. private.verify_geo_token(token): token = b64url(JSON payload) "." b64url(HMAC-SHA256(secret, b64url(payload))),
--      base64url (padding optional), secret in Vault as `geo_token_secret` (same value as the Worker secret
--      GEO_TOKEN_SECRET). Returns the cleaned payload {at, country, region, city, lat, lon, org} or null for a
--      malformed token, a bad signature, no secret, v <> 1 or no time. Never raises.
--   3. post_thread_message() (open task) and private.post_field_files() (late / drain path): each file object may
--      carry `location_mocked` (JSON boolean; only true counts) and `geo_token` (string). A row is written only for a
--      newly stored camera file with latitude / longitude, and only when it is mocked or its token is valid and
--      |token at - device_captured_at| <= 10 minutes. network_distance_km = haversine(file GPS, token lat / lon);
--      network_far = token country present and <> 'IN', or distance > 300 km. A bad token is ignored, never an
--      error that loses the message. Replays (same client_message_id, or a file already stored) write nothing.
--      Otherwise unchanged from 20261210110000_recordings.
--   4. public.case_location_flags(case_id): counts + evidence ids of files in use (withdrawn_at is null and
--      deleted_at is null) with a fake location / a far network location. Security invoker: the table's RLS
--      applies, so an operator gets 0 / {}.
-- Pinned by supabase/tests/68_location_checks.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.evidence_location_checks (
    evidence_id         uuid primary key references public.evidence(id),
    case_id             uuid not null references public.cases(id),               -- copied from the evidence row
    location_mocked     boolean not null default false,                          -- phone: fix came from a mock provider
    network_at          timestamptz,                                             -- token time (Worker clock)
    network_country     text check (network_country is null or network_country ~ '^[A-Z0-9]{2}$'),
    network_region      text check (network_region is null or char_length(network_region) between 1 and 160),
    network_city        text check (network_city is null or char_length(network_city) between 1 and 160),
    network_lat         double precision check (network_lat is null or network_lat between -90 and 90),
    network_lon         double precision check (network_lon is null or network_lon between -180 and 180),
    network_org         text check (network_org is null or char_length(network_org) between 1 and 160),
    network_distance_km numeric check (network_distance_km is null or network_distance_km >= 0),
    network_far         boolean not null default false,
    created_at          timestamptz not null default now(),
    constraint evidence_location_checks_network_check
        check (network_at is not null or (network_country is null and network_region is null and network_city is null
                                          and network_lat is null and network_lon is null and network_org is null
                                          and network_distance_km is null and not network_far)),
    constraint evidence_location_checks_something_check check (location_mocked or network_at is not null)
);
create index ix_evidence_location_checks_case on public.evidence_location_checks (case_id);

comment on table public.evidence_location_checks is
    'D88: fake-GPS (mock location) flag and network cross-check of a camera file. One row per file, insert-only, '
    'immutable. Staff only (no field policy). Written by private.record_location_check() from the posting functions.';
comment on column public.evidence_location_checks.location_mocked is
    'D88: the phone reported that the fix used for the shot came from a mock-location app';
comment on column public.evidence_location_checks.network_distance_km is
    'D88: great-circle distance between the file GPS and the network (IP) location of the token; null when either is unknown';
comment on column public.evidence_location_checks.network_far is
    'D88: token country known and not IN, or network_distance_km > 300. A hint, never proof (IP locations are coarse).';

create or replace function private.evidence_location_checks_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Location checks cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' then
        raise exception 'Location checks cannot be edited' using errcode = '42501';
    end if;
    select e.case_id into new.case_id from public.evidence e where e.id = new.evidence_id;
    if new.case_id is null then
        raise exception 'File not found' using errcode = 'P0002';
    end if;
    new.created_at := now();
    return new;
end $$;
create trigger trg_evidence_location_checks_guard before insert or update or delete on public.evidence_location_checks
    for each row execute function private.evidence_location_checks_guard();
revoke all on function private.evidence_location_checks_guard() from public, anon, authenticated;

alter table public.evidence_location_checks enable row level security;

create policy p_evidence_location_checks_staff_r on public.evidence_location_checks for select to authenticated
    using ((select public.is_staff()) and private.can_manage_case(case_id));
comment on policy p_evidence_location_checks_staff_r on public.evidence_location_checks is
    'D88: office staff on cases they manage (D44), orchestrator / admin all. No policy for field operators.';

revoke all on table public.evidence_location_checks from anon, public;
revoke insert, update, delete, truncate, references, trigger on table public.evidence_location_checks from authenticated;
grant select on table public.evidence_location_checks to authenticated;
grant all on table public.evidence_location_checks to service_role;

-- ---------------------------------------------------------------------
-- 2. Token verification
-- ---------------------------------------------------------------------
-- base64url (with or without padding) -> bytea; raises on bad input (callers catch)
create or replace function private.b64url_decode(p text) returns bytea
language sql immutable strict set search_path = '' as $$
    select decode(rpad(translate(p, '-_', '+/'), ((char_length(p) + 3) / 4) * 4, '='), 'base64');
$$;
revoke all on function private.b64url_decode(text) from public, anon, authenticated;

-- a JSON number or numeric string within [p_min, p_max] -> double; anything else -> null
create or replace function private.json_coord(p jsonb, p_min double precision, p_max double precision)
returns double precision
language sql immutable set search_path = '' as $$
    select case when v between p_min and p_max then v end
      from (select case when jsonb_typeof(p) = 'number' then (p #>> '{}')::double precision
                        when jsonb_typeof(p) = 'string' and btrim(p #>> '{}') ~ '^-?[0-9]{1,3}(\.[0-9]{1,12})?$'
                            then btrim(p #>> '{}')::double precision end as v) x;
$$;
revoke all on function private.json_coord(jsonb, double precision, double precision) from public, anon, authenticated;

-- a JSON string -> trimmed text without control characters, at most 160 characters; else null
create or replace function private.json_short_text(p jsonb) returns text
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p) = 'string' then private.clean_capture_place(p #>> '{}') end;
$$;
revoke all on function private.json_short_text(jsonb) from public, anon, authenticated;

create or replace function private.verify_geo_token(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    v_secret  text;
    v_dot     int;
    v_body    text;
    v_sig     text;
    v_p       jsonb;
    v_at      timestamptz;
    v_lat     double precision;
    v_lon     double precision;
    v_country text;
begin
    if p_token is null or char_length(p_token) > 4096 or p_token !~ '^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$' then
        return null;
    end if;
    select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'geo_token_secret' limit 1;
    if coalesce(v_secret, '') = '' then
        return null;
    end if;
    v_dot  := strpos(p_token, '.');
    v_body := left(p_token, v_dot - 1);
    v_sig  := rtrim(substr(p_token, v_dot + 1), '=');
    -- compare the unpadded base64url text exactly (decoding would also accept variants in the unused low bits)
    if v_sig is distinct from rtrim(translate(encode(extensions.hmac(convert_to(v_body, 'UTF8'), convert_to(v_secret, 'UTF8'),
                                                                     'sha256'), 'base64'), '+/', '-_'), '=') then
        return null;
    end if;
    v_p := convert_from(private.b64url_decode(v_body), 'UTF8')::jsonb;
    if jsonb_typeof(v_p) is distinct from 'object' or v_p -> 'v' is distinct from '1'::jsonb
       or jsonb_typeof(v_p -> 'at') is distinct from 'string' then
        return null;
    end if;
    v_at := (v_p ->> 'at')::timestamptz;
    if v_at is null or not isfinite(v_at) then
        return null;
    end if;
    v_lat := private.json_coord(v_p -> 'lat', -90, 90);
    v_lon := private.json_coord(v_p -> 'lon', -180, 180);
    if v_lat is null or v_lon is null then
        v_lat := null;
        v_lon := null;
    end if;
    v_country := upper(private.json_short_text(v_p -> 'country'));
    if v_country !~ '^[A-Z0-9]{2}$' then
        v_country := null;
    end if;
    return jsonb_build_object('at', v_at, 'country', v_country,
                              'region', private.json_short_text(v_p -> 'region'),
                              'city', private.json_short_text(v_p -> 'city'),
                              'lat', v_lat, 'lon', v_lon,
                              'org', private.json_short_text(v_p -> 'org'));
exception when others then
    return null;                                              -- malformed: ignored, never an error
end $$;
comment on function private.verify_geo_token(text) is
    'D88: the cleaned payload {at, country, region, city, lat, lon, org} of a network token signed with the Vault '
    'secret geo_token_secret (HMAC-SHA256 over the base64url payload), or null (bad format / signature, no secret, v <> 1).';
revoke all on function private.verify_geo_token(text) from public, anon, authenticated;

create or replace function private.haversine_km(p_lat1 double precision, p_lon1 double precision,
                                                p_lat2 double precision, p_lon2 double precision)
returns double precision
language sql immutable strict set search_path = '' as $$
    select 2 * 6371.0088 * asin(least(1, sqrt(
               power(sin(radians(p_lat2 - p_lat1) / 2), 2)
               + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lon2 - p_lon1) / 2), 2))));
$$;
revoke all on function private.haversine_km(double precision, double precision, double precision, double precision)
    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Writer, called by the posting functions for every newly stored file
-- ---------------------------------------------------------------------
-- Acts only on a camera file with GPS that was stored in this transaction (server_received_at = now(), set by
-- evidence_autoflag): a direct call for an older file does nothing. Never raises for a bad token.
create or replace function private.record_location_check(p_evidence_id uuid, p_item jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
    v_ev      public.evidence;
    v_mocked  boolean;
    v_tok     jsonb;
    v_dist    numeric;
begin
    if p_evidence_id is null or jsonb_typeof(p_item) is distinct from 'object' then
        return;
    end if;
    v_mocked := coalesce(p_item -> 'location_mocked' = 'true'::jsonb, false);
    if not v_mocked and jsonb_typeof(p_item -> 'geo_token') is distinct from 'string' then
        return;                                               -- nothing to record (older APKs, gallery files)
    end if;
    select * into v_ev from public.evidence e where e.id = p_evidence_id;
    if not found or v_ev.capture_source <> 'camera' or v_ev.latitude is null or v_ev.longitude is null
       or v_ev.server_received_at is distinct from now() then
        return;
    end if;
    if jsonb_typeof(p_item -> 'geo_token') = 'string' and v_ev.device_captured_at is not null then
        v_tok := private.verify_geo_token(p_item ->> 'geo_token');
        if v_tok is not null
           and abs(extract(epoch from ((v_tok ->> 'at')::timestamptz - v_ev.device_captured_at))) > 600 then
            v_tok := null;                                    -- token not from the time of the shot
        end if;
    end if;
    if not v_mocked and v_tok is null then
        return;
    end if;
    if v_tok is not null and jsonb_typeof(v_tok -> 'lat') = 'number' and jsonb_typeof(v_tok -> 'lon') = 'number' then
        v_dist := round(private.haversine_km(v_ev.latitude, v_ev.longitude,
                                             (v_tok ->> 'lat')::double precision, (v_tok ->> 'lon')::double precision)::numeric, 1);
    end if;
    insert into public.evidence_location_checks (evidence_id, case_id, location_mocked, network_at, network_country,
                                                 network_region, network_city, network_lat, network_lon, network_org,
                                                 network_distance_km, network_far)
    values (v_ev.id, v_ev.case_id, v_mocked, (v_tok ->> 'at')::timestamptz, v_tok ->> 'country',
            v_tok ->> 'region', v_tok ->> 'city', (v_tok ->> 'lat')::double precision, (v_tok ->> 'lon')::double precision,
            v_tok ->> 'org', v_dist,
            v_tok is not null and (coalesce(v_tok ->> 'country' <> 'IN', false) or coalesce(v_dist > 300, false)))
    on conflict (evidence_id) do nothing;
end $$;
comment on function private.record_location_check(uuid, jsonb) is
    'D88: writes the evidence_location_checks row of a camera file stored in this transaction from its file object '
    '(location_mocked, geo_token). Called by post_thread_message() and private.post_field_files().';
-- post_thread_message runs as the caller, so signed-in users execute it (it acts only on files stored in this transaction)
revoke all on function private.record_location_check(uuid, jsonb) from public, anon;
grant execute on function private.record_location_check(uuid, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. post_thread_message / private.post_field_files: location checks per file (otherwise unchanged from
--    20261210110000_recordings)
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
        perform private.record_location_check(v_ev, v_item);                       -- D88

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
        perform private.record_location_check(v_ev, v_item);                       -- D88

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
-- 5. Counts for the Evidence page and the report workspace
-- ---------------------------------------------------------------------
create or replace function public.case_location_flags(p_case_id uuid)
returns table (mocked_count int, far_count int, mocked_evidence_ids uuid[], far_evidence_ids uuid[])
language sql stable security invoker set search_path = '' as $$
    select (count(*) filter (where c.location_mocked))::int,
           (count(*) filter (where c.network_far))::int,
           coalesce(array_agg(c.evidence_id order by e.server_received_at, c.evidence_id) filter (where c.location_mocked),
                    '{}'::uuid[]),
           coalesce(array_agg(c.evidence_id order by e.server_received_at, c.evidence_id) filter (where c.network_far),
                    '{}'::uuid[])
      from public.evidence_location_checks c
      join public.evidence e on e.id = c.evidence_id
     where c.case_id = p_case_id
       and e.withdrawn_at is null and e.deleted_at is null;
$$;
comment on function public.case_location_flags(uuid) is
    'D88: files in use on the case with a fake location / a far network location (counts + evidence ids). '
    'Security invoker: staff in scope see their case, everyone else gets 0 and empty lists.';
revoke all on function public.case_location_flags(uuid) from public, anon;
grant execute on function public.case_location_flags(uuid) to authenticated, service_role;
