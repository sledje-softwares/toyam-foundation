-- =====================================================================
-- D90 (2026-12-13, user decision): emergency SOS from the field. Spec: docs/26-sos.md ("Server", "Decisions").
--
--   1. Tables
--      public.sos_alerts     one row per SOS an FE raised (device clock raised_at; server clock received_at). The
--                            acknowledgement (acknowledged_at / acknowledged_by / ack_note) is set once, by an
--                            orchestrator or admin, and is final. Rows are never deleted. One open SOS per FE
--                            (partial unique index on profile_id where acknowledged_at is null).
--      public.sos_locations  fixes attached to an SOS (the fix at the SOS, the FE's latest trail fixes, a fix every
--                            minute while open). Insert-only; idempotent on client_point_id.
--      public.alert_devices  office phones running Toyam Alert (apps/alert): FCM token + SHA-256 of a server-made
--                            secret (the device credential of the alert-device function). One active row per token.
--   2. RLS: every active staff user (office, orchestrator, admin) reads every SOS and its locations (decision 7, on
--      purpose NOT through can_manage_case); an active field operator reads only their own SOS and its locations;
--      alert_devices: the owner reads their own rows. No insert / update / delete / truncate for anon,
--      authenticated or service_role: writes only through the functions below.
--   3. Who may acknowledge: private.can_acknowledge_sos() is the ONE place holding the role list (Q38: orchestrator
--      and admin).
--   4. RPCs (all return jsonb status objects; see each function):
--        raise_sos / add_sos_locations                  field operator, caller's JWT (off-duty in-app path)
--        raise_sos_for_device / add_sos_locations_for_device
--                                                       service role only (edge function `sos` after the device
--                                                       credential check, location_device_check of D89)
--        acknowledge_sos                                orchestrator / admin
--        register_alert_device / unregister_alert_device
--                                                       staff (register) / owner (unregister), caller's JWT
--        alert_device_state / alert_device_token        service role only (edge function `alert-device`)
--        sos_dispatch_plan / sos_dispatch_done          service role only (edge function `sos-dispatch`)
--        active_sos() / sos_history()                   staff, caller's JWT
--        raise_sos_by_sms                               service role only (edge function `sos-sms`)
--   5. Dispatch: private.wake_sos_dispatch() POSTs `{}` to the Vault URL `sos_dispatch_url` with the header
--      x-sos-dispatch-secret (Vault `sos_dispatch_secret`); either missing -> no-op. Never fails the caller
--      (BEGIN ... EXCEPTION, as private.wake_pipeline()). Fired after insert on sos_alerts and when
--      acknowledged_at is set; pg_cron job `sos-redispatch` every minute calls it, and it wakes only while an SOS
--      is open or an acknowledgement has not been dispatched yet (stop message).
--   6. Realtime: sos_alerts and sos_locations join the supabase_realtime publication.
--   7. SOS by SMS (decision 9; edge function `sos-sms`): public.raise_sos_by_sms (service role) finds the ONE active
--      field operator whose profiles.phone matches the sender (private.phone_e164 on both sides; none / several ->
--      nothing raised), then raises or joins exactly like the internet path (source 'sms', sms_short_id = the first
--      8 hex of the phone's client_sos_id). The same SOS arriving by SMS and over the internet is matched by that
--      short id (also after the acknowledgement, within 2 days). Every accepted SMS is recorded in
--      public.sos_sms_messages (staff read; idempotent on provider + provider_message_id; 10 per sender per 10 min).
--
-- One-time hosted steps (NOT run by this migration; values never go into git):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/sos-dispatch', 'sos_dispatch_url');
--   select vault.create_secret('<same value as the function secret SOS_DISPATCH_SECRET>', 'sos_dispatch_secret');
-- Pinned by supabase/tests/70_sos.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table public.sos_alerts (
    id               uuid        primary key default gen_random_uuid(),
    client_sos_id    uuid        not null unique,                 -- made on the phone; idempotent raise
    profile_id       uuid        not null references public.profiles(id),   -- the FE
    device_id        uuid,                                        -- field device; null when raised with a JWT
    raised_at        timestamptz not null,                        -- phone clock (untrusted)
    received_at      timestamptz not null default now(),          -- server clock (rule 3)
    battery_pct      smallint    check (battery_pct is null or battery_pct between 0 and 100),
    source           text        not null check (source in ('notification', 'app', 'sms')),
    sms_short_id     text        check (sms_short_id is null or sms_short_id ~ '^[0-9a-f]{8}$'),  -- SMS raise (8 hex)
    acknowledged_at  timestamptz,
    acknowledged_by  uuid        references public.profiles(id),
    ack_note         text        check (ack_note is null or char_length(ack_note) <= 500),
    last_dispatch_at timestamptz,
    dispatch_count   int         not null default 0 check (dispatch_count >= 0),
    check ((acknowledged_at is null) = (acknowledged_by is null)),
    check (ack_note is null or acknowledged_at is not null),
    check (sms_short_id is null or source = 'sms')
);
-- one open SOS per FE (a second press joins the open one)
create unique index ux_sos_alerts_open_per_fe on public.sos_alerts (profile_id) where acknowledged_at is null;
create index ix_sos_alerts_received on public.sos_alerts (received_at desc);
create index ix_sos_alerts_profile on public.sos_alerts (profile_id, received_at desc);
create index ix_sos_alerts_acknowledged on public.sos_alerts (acknowledged_at) where acknowledged_at is not null;
-- the same SOS sent by SMS and over the internet: matched by the short id (first 8 hex of client_sos_id)
create index ix_sos_alerts_short_id on public.sos_alerts (profile_id, sms_short_id) where sms_short_id is not null;
create index ix_sos_alerts_client_prefix on public.sos_alerts (profile_id, left(client_sos_id::text, 8));
comment on table public.sos_alerts is
    'D90 emergency SOS from the field. Acknowledgement set once (orchestrator / admin); never deleted. docs/26-sos.md';

create table public.sos_locations (
    id              bigint      generated always as identity primary key,
    sos_id          uuid        not null references public.sos_alerts(id),
    client_point_id uuid        not null unique,
    source          text        not null check (source in ('sos_fix', 'trail', 'update')),
    recorded_at     timestamptz not null,                         -- phone clock (untrusted)
    received_at     timestamptz not null default now(),           -- server clock (rule 3)
    lat             double precision not null check (lat between -90 and 90),
    lon             double precision not null check (lon between -180 and 180),
    accuracy_m      real        check (accuracy_m is null or accuracy_m >= 0),
    mocked          boolean,
    battery_pct     smallint    check (battery_pct is null or battery_pct between 0 and 100)
);
create index ix_sos_locations_sos_time on public.sos_locations (sos_id, recorded_at desc, id desc);
comment on table public.sos_locations is 'D90 locations of an SOS. Insert-only. docs/26-sos.md';

create table public.alert_devices (
    id            uuid        primary key default gen_random_uuid(),
    profile_id    uuid        not null references public.profiles(id),   -- staff
    fcm_token     text        not null check (char_length(fcm_token) between 16 and 4096),
    secret_sha256 text        not null check (secret_sha256 ~ '^[0-9a-f]{64}$'),
    app_version   text        check (app_version is null or char_length(app_version) <= 64),
    registered_at timestamptz not null default now(),
    last_seen_at  timestamptz,
    finished_at   timestamptz,                                    -- signed out / replaced / unregistered at FCM
    finish_reason text        check (finish_reason is null
                                     or finish_reason in ('signed_out', 'replaced', 'unregistered', 'limit')),
    check ((finished_at is null) = (finish_reason is null))
);
-- one active row per FCM token
create unique index ux_alert_devices_active_token on public.alert_devices (fcm_token) where finished_at is null;
create index ix_alert_devices_profile on public.alert_devices (profile_id) where finished_at is null;
comment on table public.alert_devices is
    'D90 Toyam Alert phones (FCM token + device credential hash). Written only through functions. docs/26-sos.md';

-- ---------------------------------------------------------------------
-- Guards: server clock, set-once acknowledgement, no delete, insert-only locations
-- ---------------------------------------------------------------------
create or replace function private.sos_alerts_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.received_at := now();
    new.acknowledged_at := null;
    new.acknowledged_by := null;
    new.ack_note := null;
    new.last_dispatch_at := null;
    new.dispatch_count := 0;
    return new;
end $$;
create trigger trg_sos_alerts_before_insert before insert on public.sos_alerts
    for each row execute function private.sos_alerts_before_insert();

create or replace function private.sos_alerts_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'An SOS is never deleted' using errcode = '42501';
    end if;
    if new.id is distinct from old.id or new.client_sos_id is distinct from old.client_sos_id
       or new.profile_id is distinct from old.profile_id or new.device_id is distinct from old.device_id
       or new.raised_at is distinct from old.raised_at or new.received_at is distinct from old.received_at
       or new.battery_pct is distinct from old.battery_pct or new.source is distinct from old.source
       or new.sms_short_id is distinct from old.sms_short_id then
        raise exception 'The SOS itself cannot be changed' using errcode = '42501';
    end if;
    if old.acknowledged_at is not null
       and (new.acknowledged_at is distinct from old.acknowledged_at
            or new.acknowledged_by is distinct from old.acknowledged_by
            or new.ack_note is distinct from old.ack_note) then
        raise exception 'The acknowledgement is final' using errcode = '42501';
    end if;
    if new.dispatch_count < old.dispatch_count then
        raise exception 'dispatch_count only grows' using errcode = '42501';
    end if;
    return new;
end $$;
create trigger trg_sos_alerts_guard before update or delete on public.sos_alerts
    for each row execute function private.sos_alerts_guard();

create or replace function private.sos_locations_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.received_at := now();
    return new;
end $$;
create trigger trg_sos_locations_before_insert before insert on public.sos_locations
    for each row execute function private.sos_locations_before_insert();

create or replace function private.sos_locations_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'SOS locations cannot be changed or deleted' using errcode = '42501';
end $$;
create trigger trg_sos_locations_guard before update or delete on public.sos_locations
    for each row execute function private.sos_locations_guard();

create or replace function private.sos_no_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'SOS records cannot be truncated' using errcode = '42501';
end $$;
create trigger trg_sos_alerts_no_truncate before truncate on public.sos_alerts
    for each statement execute function private.sos_no_truncate();
create trigger trg_sos_locations_no_truncate before truncate on public.sos_locations
    for each statement execute function private.sos_no_truncate();

-- alert_devices: identity, owner and credential fixed; finished is final
create or replace function private.alert_devices_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
    if new.id is distinct from old.id or new.profile_id is distinct from old.profile_id
       or new.secret_sha256 is distinct from old.secret_sha256 or new.registered_at is distinct from old.registered_at then
        raise exception 'An alert device keeps its owner and credential' using errcode = '42501';
    end if;
    if old.finished_at is not null and (new.finished_at is distinct from old.finished_at
                                        or new.finish_reason is distinct from old.finish_reason
                                        or new.fcm_token is distinct from old.fcm_token) then
        raise exception 'A finished alert device stays finished' using errcode = '42501';
    end if;
    return new;
end $$;
create trigger trg_alert_devices_guard before update on public.alert_devices
    for each row execute function private.alert_devices_guard();

revoke all on function private.sos_alerts_before_insert(), private.sos_alerts_guard(),
    private.sos_locations_before_insert(), private.sos_locations_guard(), private.sos_no_truncate(),
    private.alert_devices_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. RLS and grants
-- ---------------------------------------------------------------------
-- SOS ids of the calling active field operator (empty for every other role): the field side of the
-- sos_locations policy as a set.
create or replace function private.own_sos_ids() returns setof uuid
language sql stable security definer set search_path = '' rows 10 as $$
    select a.id from public.sos_alerts a
     where a.profile_id = (select auth.uid())
       and private.current_user_role() = 'field';
$$;
revoke all on function private.own_sos_ids() from public, anon;
grant execute on function private.own_sos_ids() to authenticated;

alter table public.sos_alerts enable row level security;
alter table public.sos_locations enable row level security;
alter table public.alert_devices enable row level security;

create policy p_sos_alerts_r on public.sos_alerts for select to authenticated
    using ((select public.is_staff()) or (profile_id = (select auth.uid()) and (select public.is_field())));
create policy p_sos_locations_r on public.sos_locations for select to authenticated
    using ((select public.is_staff()) or sos_id in (select private.own_sos_ids()));
create policy p_alert_devices_own_r on public.alert_devices for select to authenticated
    using (profile_id = (select auth.uid()));

revoke all on public.sos_alerts, public.sos_locations, public.alert_devices from anon, authenticated, service_role;
grant select on public.sos_alerts, public.sos_locations, public.alert_devices to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Who may acknowledge (Q38): the only place with the role list
-- ---------------------------------------------------------------------
create or replace function private.can_acknowledge_sos() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(private.current_user_role() in ('orchestrator', 'admin'), false);
$$;
revoke all on function private.can_acknowledge_sos() from public, anon;
grant execute on function private.can_acknowledge_sos() to authenticated;

-- ---------------------------------------------------------------------
-- 4. Shared internals (private, no grants)
-- ---------------------------------------------------------------------
-- Status object of one SOS (what the FE's phone shows).
create or replace function private.sos_status(p_sos_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
               'sos_id', a.id,
               'raised_at', a.raised_at,
               'received_at', a.received_at,
               'acknowledged', a.acknowledged_at is not null,
               'acknowledged_at', a.acknowledged_at,
               'acknowledged_by_name', b.full_name,
               'ack_note', a.ack_note)
      from public.sos_alerts a left join public.profiles b on b.id = a.acknowledged_by
     where a.id = p_sos_id;
$$;

-- Locations of one SOS, JSON array (<= 20) of
--   {client_point_id, source?, recorded_at, lat, lon, accuracy_m?, mocked?, battery_pct?}
-- source: 'sos_fix' | 'trail' | 'update' (absent = 'update'). Returns {stored, rejected}. A location that fails
-- validation is skipped and counted in rejected (it must not block the SOS): client_point_id not a UUID string,
-- unknown source, recorded_at not ISO 8601 with an offset / more than 10 minutes in the future / older than 30 days,
-- lat / lon missing or out of range, a client_point_id already stored for another SOS, or the SOS already holds
-- 5 000 locations. Out-of-range optional values (accuracy, battery) are stored as null. Idempotent per point.
create or replace function private.sos_insert_locations(p_sos_id uuid, p_locations jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_pt jsonb;
    v_id uuid;
    v_src text;
    v_at_text text;
    v_at timestamptz;
    v_lat double precision;
    v_lon double precision;
    v_acc real;
    v_mocked boolean;
    v_batt smallint;
    v_n int;
    v_owner uuid;
    v_have int;
    v_stored int := 0;
    v_rejected int := 0;
begin
    if p_locations is null or jsonb_typeof(p_locations) = 'null' then
        return jsonb_build_object('stored', 0, 'rejected', 0);
    end if;
    select count(*) into v_have from public.sos_locations l where l.sos_id = p_sos_id;
    for v_pt in select e from jsonb_array_elements(p_locations) e loop
        v_id := null; v_at := null; v_lat := null; v_lon := null;
        if jsonb_typeof(v_pt) = 'object' and jsonb_typeof(v_pt -> 'client_point_id') = 'string'
           and (v_pt ->> 'client_point_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            v_id := (v_pt ->> 'client_point_id')::uuid;
        end if;
        v_src := case when jsonb_typeof(v_pt) <> 'object' then '?'
                      when jsonb_typeof(v_pt -> 'source') = 'string' then v_pt ->> 'source'
                      when coalesce(jsonb_typeof(v_pt -> 'source'), 'null') <> 'null' then '?'
                      else 'update' end;
        v_at_text := case when jsonb_typeof(v_pt -> 'recorded_at') = 'string' then v_pt ->> 'recorded_at' end;
        if v_at_text ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
            begin
                v_at := v_at_text::timestamptz;
            exception when others then
                v_at := null;
            end;
        end if;
        -- compared as numeric first: a huge JSON number must not raise (an SOS is never refused for a bad point)
        if jsonb_typeof(v_pt -> 'lat') = 'number' and (v_pt ->> 'lat')::numeric between -90 and 90 then
            v_lat := (v_pt ->> 'lat')::double precision;
        end if;
        if jsonb_typeof(v_pt -> 'lon') = 'number' and (v_pt ->> 'lon')::numeric between -180 and 180 then
            v_lon := (v_pt ->> 'lon')::double precision;
        end if;

        if v_id is null or v_src not in ('sos_fix', 'trail', 'update') or v_at is null
           or v_at > now() + interval '10 minutes' or v_at < now() - interval '30 days'
           or v_lat is null or v_lon is null or v_have >= 5000 then
            v_rejected := v_rejected + 1;
            continue;
        end if;

        v_acc := null; v_mocked := null; v_batt := null;
        if jsonb_typeof(v_pt -> 'accuracy_m') = 'number' and (v_pt ->> 'accuracy_m')::numeric between 0 and 1000000 then
            v_acc := (v_pt ->> 'accuracy_m')::real;
        end if;
        if jsonb_typeof(v_pt -> 'mocked') = 'boolean' then
            v_mocked := (v_pt ->> 'mocked')::boolean;
        end if;
        if jsonb_typeof(v_pt -> 'battery_pct') = 'number' and (v_pt ->> 'battery_pct')::numeric between 0 and 100 then
            v_batt := round((v_pt ->> 'battery_pct')::numeric)::smallint;
        end if;

        insert into public.sos_locations (sos_id, client_point_id, source, recorded_at, lat, lon, accuracy_m, mocked, battery_pct)
        values (p_sos_id, v_id, v_src, v_at, v_lat, v_lon, v_acc, v_mocked, v_batt)
        on conflict (client_point_id) do nothing;
        get diagnostics v_n = row_count;
        if v_n = 1 then
            v_stored := v_stored + 1;
            v_have := v_have + 1;
        else
            select l.sos_id into v_owner from public.sos_locations l where l.client_point_id = v_id;
            if v_owner is distinct from p_sos_id then
                v_rejected := v_rejected + 1;              -- another SOS's point: never moved
            end if;
        end if;
    end loop;
    return jsonb_build_object('stored', v_stored, 'rejected', v_rejected);
end $$;

create or replace function private.sos_check_locations(p_locations jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
    if p_locations is not null and jsonb_typeof(p_locations) <> 'null' then
        if jsonb_typeof(p_locations) <> 'array' then
            raise exception 'locations must be a JSON array' using errcode = '22023';
        end if;
        if jsonb_array_length(p_locations) > 20 then
            raise exception 'At most 20 locations per request' using errcode = '22023';
        end if;
    end if;
end $$;

-- Raise (or join) the FE's SOS. Caller identity already established by the public wrappers.
create or replace function private.sos_raise(p_profile_id uuid, p_device_id uuid, p_client_sos_id uuid,
                                             p_raised_at timestamptz, p_battery integer, p_source text,
                                             p_locations jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v public.sos_alerts;
    v_created boolean := false;
    v_joined boolean := false;
    v_raised timestamptz;
    v_locs jsonb;
begin
    if p_client_sos_id is null then
        raise exception 'client_sos_id is required' using errcode = '22023';
    end if;
    if p_source is null or p_source not in ('notification', 'app') then
        raise exception 'source must be notification or app' using errcode = '22023';
    end if;
    perform private.sos_check_locations(p_locations);
    -- one FE at a time (the open-SOS rule and the client id check stay consistent)
    perform pg_advisory_xact_lock(hashtextextended('sos:' || p_profile_id::text, 0));

    select * into v from public.sos_alerts a where a.client_sos_id = p_client_sos_id;
    if found then
        if v.profile_id <> p_profile_id then
            raise exception 'This SOS id cannot be used' using errcode = '42501';
        end if;
    else
        -- the same SOS already arrived by SMS (short id = first 8 hex of client_sos_id), even if acknowledged
        select * into v from public.sos_alerts a
         where a.profile_id = p_profile_id and a.sms_short_id = left(p_client_sos_id::text, 8)
           and a.received_at > now() - interval '2 days'
         order by a.received_at desc limit 1;
        if not found then
            select * into v from public.sos_alerts a where a.profile_id = p_profile_id and a.acknowledged_at is null;
        end if;
        if v.id is not null then
            v_joined := true;
        else
            -- the phone clock may be wrong: an unusable raise time becomes the server time (never refuse an SOS)
            v_raised := case when p_raised_at is null or p_raised_at > now() + interval '10 minutes'
                                  or p_raised_at < now() - interval '30 days' then now() else p_raised_at end;
            insert into public.sos_alerts (client_sos_id, profile_id, device_id, raised_at, battery_pct, source)
            values (p_client_sos_id, p_profile_id, p_device_id, v_raised,
                    case when p_battery between 0 and 100 then p_battery::smallint end, p_source)
            returning * into v;
            v_created := true;
        end if;
    end if;

    v_locs := private.sos_insert_locations(v.id, p_locations);
    return private.sos_status(v.id)
        || jsonb_build_object('created', v_created, 'joined', v_joined)
        || v_locs;
end $$;

create or replace function private.sos_add(p_profile_id uuid, p_sos_id uuid, p_locations jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
    perform private.sos_check_locations(p_locations);
    select a.profile_id into v_owner from public.sos_alerts a where a.id = p_sos_id;
    if v_owner is null or v_owner <> p_profile_id then
        raise exception 'Unknown SOS' using errcode = 'P0002';
    end if;
    return private.sos_status(p_sos_id) || private.sos_insert_locations(p_sos_id, p_locations);
end $$;

-- Device credential path: the device must belong to the profile, not be finished, and the profile must be an
-- active field operator (defence in depth; the edge function checked the secret with location_device_check).
create or replace function private.sos_device_ok(p_profile_id uuid, p_device_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.field_devices d join public.profiles p on p.id = d.profile_id
                    where d.device_id = p_device_id and d.profile_id = p_profile_id and d.finished_at is null
                      and p.is_active and p.role = 'field');
$$;

revoke all on function private.sos_status(uuid), private.sos_insert_locations(uuid, jsonb),
    private.sos_check_locations(jsonb),
    private.sos_raise(uuid, uuid, uuid, timestamptz, integer, text, jsonb), private.sos_add(uuid, uuid, jsonb),
    private.sos_device_ok(uuid, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Raise / update: field operator (JWT) and service role (device credential)
-- Every answer: {sos_id, raised_at, received_at, acknowledged, acknowledged_at, acknowledged_by_name, ack_note,
--                created, joined, stored, rejected}   (add_*: without created / joined)
-- Errors: 42501 not an active field operator / device not allowed / client_sos_id of another FE;
--         22023 bad input (client_sos_id missing, source, locations not an array or > 20);
--         P0002 add_*: unknown SOS or not the caller's.
-- ---------------------------------------------------------------------
create or replace function public.raise_sos(p_client_sos_id uuid, p_raised_at timestamptz, p_battery integer,
                                            p_source text, p_locations jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_field() then
        raise exception 'Only an active field operator can raise an SOS' using errcode = '42501';
    end if;
    return private.sos_raise((select auth.uid()), null, p_client_sos_id, p_raised_at, p_battery, p_source, p_locations);
end $$;
revoke all on function public.raise_sos(uuid, timestamptz, integer, text, jsonb) from public, anon;
grant execute on function public.raise_sos(uuid, timestamptz, integer, text, jsonb) to authenticated;

create or replace function public.add_sos_locations(p_sos_id uuid, p_locations jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_field() then
        raise exception 'Only an active field operator can update an SOS' using errcode = '42501';
    end if;
    return private.sos_add((select auth.uid()), p_sos_id, p_locations);
end $$;
revoke all on function public.add_sos_locations(uuid, jsonb) from public, anon;
grant execute on function public.add_sos_locations(uuid, jsonb) to authenticated;

create or replace function public.raise_sos_for_device(p_profile_id uuid, p_device_id uuid, p_client_sos_id uuid,
                                                       p_raised_at timestamptz, p_battery integer, p_source text,
                                                       p_locations jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not private.sos_device_ok(p_profile_id, p_device_id) then
        raise exception 'This device cannot raise an SOS' using errcode = '42501';
    end if;
    return private.sos_raise(p_profile_id, p_device_id, p_client_sos_id, p_raised_at, p_battery, p_source, p_locations);
end $$;
revoke all on function public.raise_sos_for_device(uuid, uuid, uuid, timestamptz, integer, text, jsonb)
    from public, anon, authenticated;
grant execute on function public.raise_sos_for_device(uuid, uuid, uuid, timestamptz, integer, text, jsonb) to service_role;

create or replace function public.add_sos_locations_for_device(p_profile_id uuid, p_device_id uuid, p_sos_id uuid,
                                                               p_locations jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not private.sos_device_ok(p_profile_id, p_device_id) then
        raise exception 'This device cannot update an SOS' using errcode = '42501';
    end if;
    return private.sos_add(p_profile_id, p_sos_id, p_locations);
end $$;
revoke all on function public.add_sos_locations_for_device(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.add_sos_locations_for_device(uuid, uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 6. Acknowledge (orchestrator / admin). Final; a second acknowledgement answers the first one's status with
-- already_acknowledged = true (two people pressing at once). Note trimmed, <= 500 characters (22023 above).
-- Unknown SOS: P0002. Other roles: 42501.
-- ---------------------------------------------------------------------
create or replace function public.acknowledge_sos(p_sos_id uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v public.sos_alerts;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
    if not private.can_acknowledge_sos() then
        raise exception 'Only an orchestrator or admin can acknowledge an SOS' using errcode = '42501';
    end if;
    if char_length(v_note) > 500 then
        raise exception 'The note is longer than 500 characters' using errcode = '22023';
    end if;
    select * into v from public.sos_alerts a where a.id = p_sos_id for update;
    if not found then
        raise exception 'Unknown SOS' using errcode = 'P0002';
    end if;
    if v.acknowledged_at is not null then
        return private.sos_status(p_sos_id) || jsonb_build_object('already_acknowledged', true);
    end if;
    update public.sos_alerts
       set acknowledged_at = now(), acknowledged_by = (select auth.uid()), ack_note = v_note
     where id = p_sos_id;
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values ((select auth.uid()), 'SOS_ACKNOWLEDGED', 'sos_alerts', p_sos_id, null,
            jsonb_build_object('note', v_note, 'fe_profile_id', v.profile_id));
    return private.sos_status(p_sos_id) || jsonb_build_object('already_acknowledged', false);
end $$;
revoke all on function public.acknowledge_sos(uuid, text) from public, anon;
grant execute on function public.acknowledge_sos(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- 7. Alert devices
-- ---------------------------------------------------------------------
create or replace function private.valid_fcm_token(p_token text) returns boolean
language sql immutable set search_path = '' as $$
    select p_token is not null and char_length(p_token) between 16 and 4096 and p_token !~ '[[:space:][:cntrl:]]';
$$;
revoke all on function private.valid_fcm_token(text) from public, anon, authenticated, service_role;

-- Staff only. Returns {device_id, secret}: the secret (64 lower-case hex) is shown this once; only its SHA-256 is
-- stored. Finishes every other active row with the same token ('replaced'); keeps at most 10 active phones per
-- user (the oldest beyond 10 is finished, 'limit').
create or replace function public.register_alert_device(p_fcm_token text, p_app_version text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
    v_id uuid;
    v_ver text := nullif(btrim(coalesce(p_app_version, '')), '');
begin
    if not public.is_staff() then
        raise exception 'Only office staff can register an alert phone' using errcode = '42501';
    end if;
    if not private.valid_fcm_token(p_fcm_token) then
        raise exception 'A push token (16-4096 characters, no spaces) is required' using errcode = '22023';
    end if;
    if char_length(v_ver) > 64 then
        raise exception 'app_version is longer than 64 characters' using errcode = '22023';
    end if;
    update public.alert_devices set finished_at = now(), finish_reason = 'replaced'
     where fcm_token = p_fcm_token and finished_at is null;
    insert into public.alert_devices (profile_id, fcm_token, secret_sha256, app_version, last_seen_at)
    values ((select auth.uid()), p_fcm_token, encode(extensions.digest(v_secret, 'sha256'), 'hex'), v_ver, now())
    returning id into v_id;
    update public.alert_devices set finished_at = now(), finish_reason = 'limit'
     where id in (select d.id from public.alert_devices d
                   where d.profile_id = (select auth.uid()) and d.finished_at is null
                   order by d.registered_at desc, d.id offset 10);
    return jsonb_build_object('device_id', v_id, 'secret', v_secret);
end $$;
revoke all on function public.register_alert_device(text, text) from public, anon;
grant execute on function public.register_alert_device(text, text) to authenticated;

-- Owner only (sign-out). true when the row was active and is now finished; false otherwise (unknown, someone
-- else's, already finished: no difference shown).
create or replace function public.unregister_alert_device(p_device_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
    if (select auth.uid()) is null then
        raise exception 'Sign in first' using errcode = '42501';
    end if;
    update public.alert_devices set finished_at = now(), finish_reason = 'signed_out'
     where id = p_device_id and profile_id = (select auth.uid()) and finished_at is null;
    return found;
end $$;
revoke all on function public.unregister_alert_device(uuid) from public, anon;
grant execute on function public.unregister_alert_device(uuid) to authenticated;

-- Device credential check of an alert phone, same counters, lock and limits as drain_check() (D43:
-- private.drain_rate / drain_lock, keyed by the device id; alert device ids are server-made UUIDs). Never raises,
-- so the counters commit. result: 'ok' (profile_id), 'device_unknown' (unknown id, wrong secret, finished device),
-- 'not_allowed' (owner deactivated or no longer staff), 'device_locked' / 'rate_limited' (retry_after_seconds).
create or replace function private.alert_device_check(p_device_id uuid, p_secret text)
returns table (result text, profile_id uuid, retry_after_seconds int)
language plpgsql security definer set search_path = '' as $$
declare
    v_left int; v_fails int;
    v_dev public.alert_devices;
    v_prof public.profiles;
    v_fail_limit int := private.setting_int('drain_fail_limit', 5);
    v_window int := private.setting_int('drain_fail_window_minutes', 15);
    v_lock_min int := private.setting_int('drain_lock_minutes', 60);
    v_calls int := private.setting_int('drain_calls_per_minute', 120);
begin
    if p_device_id is null then
        return query select 'device_unknown'::text, null::uuid, null::int;
        return;
    end if;
    delete from private.drain_rate where device_id = p_device_id and bucket_start < now() - interval '2 hours';
    delete from private.drain_lock where device_id = p_device_id and locked_until <= now() - interval '1 day';

    v_left := private.drain_lock_left(p_device_id);
    if v_left > 0 then
        return query select 'device_locked'::text, null::uuid, v_left;
        return;
    end if;
    if private.drain_bump(p_device_id, 'call') > v_calls then
        return query select 'rate_limited'::text, null::uuid, greatest(1, ceil(extract(epoch from
            (date_trunc('minute', now()) + interval '1 minute' - now())))::int);
        return;
    end if;

    if coalesce(p_secret, '') ~ '^[0-9a-f]{64}$' then
        select * into v_dev from public.alert_devices d
         where d.id = p_device_id and d.secret_sha256 = encode(extensions.digest(p_secret, 'sha256'), 'hex');
    end if;
    if v_dev.id is null then
        perform private.drain_bump(p_device_id, 'fail');
        select coalesce(sum(r.n), 0) into v_fails from private.drain_rate r
         where r.device_id = p_device_id and r.kind = 'fail'
           and r.bucket_start > now() - make_interval(mins => v_window);
        if v_fails >= v_fail_limit then
            insert into private.drain_lock as l (device_id, locked_at, locked_until)
            values (p_device_id, now(), now() + make_interval(mins => v_lock_min))
            on conflict (device_id) do update set locked_at = excluded.locked_at, locked_until = excluded.locked_until;
            delete from private.drain_rate where device_id = p_device_id and kind = 'fail';
            insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
            values (null, 'ALERT_DEVICE_LOCKED', 'alert_devices', p_device_id, null,
                    jsonb_build_object('failed_checks', v_fails, 'window_minutes', v_window, 'lock_minutes', v_lock_min));
            return query select 'device_locked'::text, null::uuid, v_lock_min * 60;
            return;
        end if;
        return query select 'device_unknown'::text, null::uuid, null::int;
        return;
    end if;
    if v_dev.finished_at is not null then
        return query select 'device_unknown'::text, null::uuid, null::int;
        return;
    end if;
    select * into v_prof from public.profiles p where p.id = v_dev.profile_id;
    if v_prof.id is null or not v_prof.is_active or v_prof.role not in ('office', 'orchestrator', 'admin') then
        return query select 'not_allowed'::text, null::uuid, null::int;
        return;
    end if;
    return query select 'ok'::text, v_prof.id, null::int;
end $$;
revoke all on function private.alert_device_check(uuid, text) from public, anon, authenticated, service_role;

-- Latest location of an SOS as JSON (null when none).
create or replace function private.sos_latest_location(p_sos_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('lat', l.lat, 'lon', l.lon, 'accuracy_m', l.accuracy_m, 'mocked', l.mocked,
                              'recorded_at', l.recorded_at, 'source', l.source)
      from public.sos_locations l where l.sos_id = p_sos_id
     order by l.recorded_at desc, l.id desc limit 1;
$$;
revoke all on function private.sos_latest_location(uuid) from public, anon, authenticated, service_role;

-- Service role (edge function `alert-device`, action state; polled every 20 s by a ringing phone, also without JS).
-- Answer: {result: 'ok', sos: [...]} or {result: 'device_unknown' | 'not_allowed' | 'device_locked' | 'rate_limited',
-- retry_after_seconds}. sos lists every open SOS and every SOS acknowledged in the last 24 hours, newest first
-- (<= 50): {sos_id, fe_name, fe_phone, raised_at, received_at, acknowledged, acknowledged_at, acknowledged_by_name,
-- ack_note, latest: {lat, lon, accuracy_m, mocked, recorded_at, source} | null}. A phone stops ringing every id that
-- is not listed with acknowledged = false. Updates last_seen_at.
create or replace function public.alert_device_state(p_device_id uuid, p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_chk record;
    v_list jsonb;
begin
    select c.result, c.profile_id, c.retry_after_seconds into v_chk from private.alert_device_check(p_device_id, p_secret) c;
    if v_chk.result is distinct from 'ok' then
        return jsonb_build_object('result', coalesce(v_chk.result, 'device_unknown'),
                                  'retry_after_seconds', v_chk.retry_after_seconds);
    end if;
    update public.alert_devices set last_seen_at = now() where id = p_device_id;
    select coalesce(jsonb_agg(x.j order by x.received_at desc), '[]'::jsonb) into v_list
      from (select a.received_at,
                   jsonb_build_object(
                       'sos_id', a.id, 'fe_name', f.full_name, 'fe_phone', f.phone,
                       'raised_at', a.raised_at, 'received_at', a.received_at,
                       'acknowledged', a.acknowledged_at is not null, 'acknowledged_at', a.acknowledged_at,
                       'acknowledged_by_name', b.full_name, 'ack_note', a.ack_note,
                       'latest', private.sos_latest_location(a.id)) as j
              from public.sos_alerts a
              join public.profiles f on f.id = a.profile_id
              left join public.profiles b on b.id = a.acknowledged_by
             where a.acknowledged_at is null or a.acknowledged_at > now() - interval '24 hours'
             order by a.received_at desc
             limit 50) x;
    return jsonb_build_object('result', 'ok', 'sos', v_list);
end $$;
revoke all on function public.alert_device_state(uuid, text) from public, anon, authenticated;
grant execute on function public.alert_device_state(uuid, text) to service_role;

-- Service role (edge function `alert-device`, action token; FirebaseMessagingService.onNewToken). Answer
-- {result: 'ok'} or a failed check as in alert_device_state. Bad token: 22023 (before the credential check).
-- Other active rows with the same token are finished ('replaced').
create or replace function public.alert_device_token(p_device_id uuid, p_secret text, p_fcm_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_chk record;
begin
    if not private.valid_fcm_token(p_fcm_token) then
        raise exception 'A push token (16-4096 characters, no spaces) is required' using errcode = '22023';
    end if;
    select c.result, c.profile_id, c.retry_after_seconds into v_chk from private.alert_device_check(p_device_id, p_secret) c;
    if v_chk.result is distinct from 'ok' then
        return jsonb_build_object('result', coalesce(v_chk.result, 'device_unknown'),
                                  'retry_after_seconds', v_chk.retry_after_seconds);
    end if;
    update public.alert_devices set finished_at = now(), finish_reason = 'replaced'
     where fcm_token = p_fcm_token and finished_at is null and id <> p_device_id;
    update public.alert_devices set fcm_token = p_fcm_token, last_seen_at = now() where id = p_device_id;
    return jsonb_build_object('result', 'ok');
end $$;
revoke all on function public.alert_device_token(uuid, text, text) from public, anon, authenticated;
grant execute on function public.alert_device_token(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 8. Staff reads: active_sos() and sos_history() (caller's JWT; staff only, 42501 otherwise)
-- One row per SOS: FE name and phone (profiles.phone), acknowledgement, and the latest 6 locations newest first
-- [{id, source, recorded_at, received_at, lat, lon, accuracy_m, mocked, battery_pct}].
-- ---------------------------------------------------------------------
create or replace function private.sos_rows(p_open_only boolean, p_limit int, p_before timestamptz)
returns table (sos_id uuid, profile_id uuid, fe_name text, fe_phone text, raised_at timestamptz,
               received_at timestamptz, battery_pct smallint, source text, acknowledged_at timestamptz,
               acknowledged_by uuid, acknowledged_by_name text, ack_note text, dispatch_count int, locations jsonb)
language sql stable security definer set search_path = '' as $$
    select a.id, a.profile_id, f.full_name, f.phone, a.raised_at, a.received_at, a.battery_pct, a.source,
           a.acknowledged_at, a.acknowledged_by, b.full_name, a.ack_note, a.dispatch_count,
           coalesce((select jsonb_agg(jsonb_build_object(
                                'id', l.id, 'source', l.source, 'recorded_at', l.recorded_at,
                                'received_at', l.received_at, 'lat', l.lat, 'lon', l.lon,
                                'accuracy_m', l.accuracy_m, 'mocked', l.mocked, 'battery_pct', l.battery_pct)
                            order by l.recorded_at desc, l.id desc)
                       from (select * from public.sos_locations l2 where l2.sos_id = a.id
                              order by l2.recorded_at desc, l2.id desc limit 6) l), '[]'::jsonb)
      from public.sos_alerts a
      join public.profiles f on f.id = a.profile_id
      left join public.profiles b on b.id = a.acknowledged_by
     where (not p_open_only or a.acknowledged_at is null)
       and (p_before is null or a.received_at < p_before)
     order by a.received_at desc
     limit greatest(1, least(coalesce(p_limit, 20), 200));
$$;
revoke all on function private.sos_rows(boolean, int, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.active_sos()
returns table (sos_id uuid, profile_id uuid, fe_name text, fe_phone text, raised_at timestamptz,
               received_at timestamptz, battery_pct smallint, source text, acknowledged_at timestamptz,
               acknowledged_by uuid, acknowledged_by_name text, ack_note text, dispatch_count int, locations jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_staff() then
        raise exception 'Only office staff can see SOS alerts' using errcode = '42501';
    end if;
    return query select * from private.sos_rows(true, 200, null);
end $$;
revoke all on function public.active_sos() from public, anon;
grant execute on function public.active_sos() to authenticated;

-- Newest first; p_limit 1..200 (default 20); p_before: received_at of the last row of the previous page.
create or replace function public.sos_history(p_limit int default 20, p_before timestamptz default null)
returns table (sos_id uuid, profile_id uuid, fe_name text, fe_phone text, raised_at timestamptz,
               received_at timestamptz, battery_pct smallint, source text, acknowledged_at timestamptz,
               acknowledged_by uuid, acknowledged_by_name text, ack_note text, dispatch_count int, locations jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_staff() then
        raise exception 'Only office staff can see SOS alerts' using errcode = '42501';
    end if;
    return query select * from private.sos_rows(false, p_limit, p_before);
end $$;
revoke all on function public.sos_history(int, timestamptz) from public, anon;
grant execute on function public.sos_history(int, timestamptz) to authenticated;

-- ---------------------------------------------------------------------
-- 8b. SOS by SMS (decision 9; edge function `sos-sms`, service role)
-- ---------------------------------------------------------------------
-- E.164 of a phone number, or null: spaces, dashes, dots and brackets removed; "+…" and "00…" kept as international;
-- a 10-digit number (optionally with a leading 0) or 91 + 10 digits is Indian (+91). Same rules as
-- normaliseIndianPhone() in supabase/functions/_shared/sos/sms.ts.
create or replace function private.phone_e164(p_phone text) returns text
language plpgsql immutable set search_path = '' as $$
declare s text;
begin
    if p_phone is null then
        return null;
    end if;
    s := regexp_replace(p_phone, '[[:space:]().-]', '', 'g');
    if s ~ '^\+[1-9][0-9]{7,14}$' then return s; end if;
    if s ~ '^00[1-9][0-9]{7,14}$' then return '+' || substr(s, 3); end if;
    if s ~ '^0[1-9][0-9]{9}$' then return '+91' || substr(s, 2); end if;
    if s ~ '^[1-9][0-9]{9}$' then return '+91' || s; end if;
    if s ~ '^91[1-9][0-9]{9}$' then return '+' || s; end if;
    return null;
end $$;
revoke all on function private.phone_e164(text) from public, anon, authenticated, service_role;

-- Every inbound SMS the webhook accepted (valid key), with what was done: the audit of the SMS path. Staff read;
-- written only by raise_sos_by_sms(); never changed or deleted. Idempotent on (provider, provider_message_id).
create table public.sos_sms_messages (
    id                   bigint      generated always as identity primary key,
    provider             text        not null check (provider ~ '^[a-z0-9_-]{1,32}$'),
    provider_message_id  text        not null check (char_length(provider_message_id) between 1 and 200),
    from_raw             text        not null check (char_length(from_raw) <= 64),
    from_e164            text,                                    -- null when the sender is not a phone number
    body                 text        not null check (char_length(body) <= 1000),
    provider_received_at timestamptz,                             -- the provider's time (untrusted)
    received_at          timestamptz not null default now(),      -- server clock
    profile_id           uuid        references public.profiles(id),
    sos_id               uuid        references public.sos_alerts(id),
    outcome              text        not null check (outcome in ('raised', 'joined', 'not_sos', 'unknown_sender',
                                                                 'ambiguous_sender', 'rate_limited')),
    unique (provider, provider_message_id)
);
create index ix_sos_sms_sender_time on public.sos_sms_messages ((coalesce(from_e164, from_raw)), received_at);
create index ix_sos_sms_sos on public.sos_sms_messages (sos_id) where sos_id is not null;
comment on table public.sos_sms_messages is
    'D90 inbound SOS SMS (audit). Written only by raise_sos_by_sms(); staff read. docs/26-sos.md decision 9';

create or replace function private.sos_sms_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'SOS SMS records cannot be changed or deleted' using errcode = '42501';
end $$;
create trigger trg_sos_sms_guard before update or delete on public.sos_sms_messages
    for each row execute function private.sos_sms_guard();
create trigger trg_sos_sms_no_truncate before truncate on public.sos_sms_messages
    for each statement execute function private.sos_no_truncate();
create or replace function private.sos_sms_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.received_at := now();
    return new;
end $$;
create trigger trg_sos_sms_before_insert before insert on public.sos_sms_messages
    for each row execute function private.sos_sms_before_insert();
revoke all on function private.sos_sms_guard(), private.sos_sms_before_insert() from public, anon, authenticated;

alter table public.sos_sms_messages enable row level security;
create policy p_sos_sms_messages_staff_r on public.sos_sms_messages for select to authenticated
    using ((select public.is_staff()));
revoke all on public.sos_sms_messages from anon, authenticated, service_role;
grant select on public.sos_sms_messages to authenticated, service_role;

-- Service role (edge function `sos-sms`, after the webhook key check and the body parse). Never raises for a
-- message it cannot use: it records it with an outcome and answers it, so the provider does not retry forever.
--   p_provider              adapter name (lower case, [a-z0-9_-], <= 32)
--   p_provider_message_id   the provider's id (or the function's hash of sender + text + minute), 1-200 chars
--   p_from                  sender as the provider gave it (normalised here with private.phone_e164)
--   p_body                  the SMS text (kept, first 1000 characters)
--   p_received_at           the provider's receive time (or null)
--   p_is_sos                the text starts with TOYAM SOS (false -> outcome not_sos, nothing raised)
--   p_short_id              8 lower-case hex from the body (first 8 hex of the phone's client_sos_id), or null
--   p_location              {lat, lon, accuracy_m?, battery_pct?, recorded_at} or null (validated like any location)
--   p_battery               battery % from the body, or null
-- Outcomes: raised (new SOS), joined (added to the FE's SOS with the same short id within 2 days, else to the FE's
-- open SOS), not_sos, unknown_sender (no active field operator with that phone), ambiguous_sender (several),
-- rate_limited (10 SMS from that sender in the last 10 minutes). Nothing is raised unless exactly one active field
-- operator's profiles.phone matches the sender.
-- Answer: {outcome, duplicate, sos_id, profile_id} (+ the SOS status object and stored / rejected when an SOS is
-- involved). A provider message id seen before answers the first outcome with duplicate = true.
create or replace function public.raise_sos_by_sms(p_provider text, p_provider_message_id text, p_from text, p_body text,
                                                   p_received_at timestamptz, p_is_sos boolean, p_short_id text,
                                                   p_location jsonb, p_battery integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_provider text := lower(btrim(coalesce(p_provider, '')));
    v_msg text := btrim(coalesce(p_provider_message_id, ''));
    v_raw text := left(btrim(coalesce(p_from, '')), 64);
    v_e164 text := private.phone_e164(p_from);
    v_short text := case when lower(btrim(coalesce(p_short_id, ''))) ~ '^[0-9a-f]{8}$' then lower(btrim(p_short_id)) end;
    v_prev public.sos_sms_messages;
    v_outcome text;
    v_n int;
    v_profile uuid;
    v public.sos_alerts;
    v_locs jsonb := jsonb_build_object('stored', 0, 'rejected', 0);
    v_loc jsonb;
begin
    if v_provider !~ '^[a-z0-9_-]{1,32}$' or char_length(v_msg) not between 1 and 200 then
        raise exception 'provider and provider_message_id are required' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('sos-sms:' || v_provider || ':' || v_msg, 0));
    select * into v_prev from public.sos_sms_messages m where m.provider = v_provider and m.provider_message_id = v_msg;
    if found then
        return coalesce(case when v_prev.sos_id is not null then private.sos_status(v_prev.sos_id) end, '{}'::jsonb)
            || jsonb_build_object('outcome', v_prev.outcome, 'duplicate', true, 'sos_id', v_prev.sos_id,
                                  'profile_id', v_prev.profile_id);
    end if;

    if not coalesce(p_is_sos, false) then
        v_outcome := 'not_sos';
    elsif (select count(*) from public.sos_sms_messages m
            where coalesce(m.from_e164, m.from_raw) = coalesce(v_e164, v_raw)
              and m.received_at > now() - interval '10 minutes') >= 10 then
        v_outcome := 'rate_limited';
    else
        select count(*), (array_agg(p.id))[1] into v_n, v_profile from public.profiles p
         where v_e164 is not null and p.role = 'field' and p.is_active and private.phone_e164(p.phone) = v_e164;
        if v_n = 0 then
            v_outcome := 'unknown_sender';
            v_profile := null;
        elsif v_n > 1 then
            v_outcome := 'ambiguous_sender';
            v_profile := null;
        end if;
    end if;

    if v_outcome is null then
        -- same lock as private.sos_raise(): one FE at a time
        perform pg_advisory_xact_lock(hashtextextended('sos:' || v_profile::text, 0));
        if v_short is not null then
            select * into v from public.sos_alerts a
             where a.profile_id = v_profile and (a.sms_short_id = v_short or left(a.client_sos_id::text, 8) = v_short)
               and a.received_at > now() - interval '2 days'
             order by a.received_at desc limit 1;
        end if;
        if v.id is null then
            select * into v from public.sos_alerts a where a.profile_id = v_profile and a.acknowledged_at is null;
        end if;
        if v.id is not null then
            v_outcome := 'joined';
        else
            insert into public.sos_alerts (client_sos_id, profile_id, device_id, raised_at, battery_pct, source, sms_short_id)
            values ((coalesce(v_short, left(gen_random_uuid()::text, 8)) || substr(gen_random_uuid()::text, 9))::uuid,
                    v_profile, null,
                    case when p_received_at is null or p_received_at > now() + interval '10 minutes'
                              or p_received_at < now() - interval '2 days' then now() else p_received_at end,
                    case when p_battery between 0 and 100 then p_battery::smallint end, 'sms', v_short)
            returning * into v;
            v_outcome := 'raised';
        end if;
        if p_location is not null and jsonb_typeof(p_location) = 'object' then
            -- a deterministic point id: the same fix sent in several SMS is stored once
            v_loc := (p_location - 'client_point_id' - 'source')
                || jsonb_build_object('source', 'sos_fix',
                       'client_point_id', md5(v_profile::text || '|' || coalesce(p_location ->> 'lat', '') || '|'
                                              || coalesce(p_location ->> 'lon', '') || '|'
                                              || coalesce(p_location ->> 'recorded_at', ''))::uuid::text);
            v_locs := private.sos_insert_locations(v.id, jsonb_build_array(v_loc));
        end if;
    end if;

    insert into public.sos_sms_messages (provider, provider_message_id, from_raw, from_e164, body, provider_received_at,
                                         profile_id, sos_id, outcome)
    values (v_provider, v_msg, v_raw, v_e164, left(coalesce(p_body, ''), 1000), p_received_at,
            v_profile, v.id, v_outcome);

    return coalesce(case when v.id is not null then private.sos_status(v.id) || v_locs end, '{}'::jsonb)
        || jsonb_build_object('outcome', v_outcome, 'duplicate', false, 'sos_id', v.id, 'profile_id', v_profile);
end $$;
revoke all on function public.raise_sos_by_sms(text, text, text, text, timestamptz, boolean, text, jsonb, integer)
    from public, anon, authenticated;
grant execute on function public.raise_sos_by_sms(text, text, text, text, timestamptz, boolean, text, jsonb, integer)
    to service_role;

-- ---------------------------------------------------------------------
-- 9. Dispatch (edge function `sos-dispatch`, service role)
-- ---------------------------------------------------------------------
-- Work for the dispatcher: an open SOS (ring), or an acknowledgement of the last 24 hours not dispatched since
-- (stop: last_dispatch_at null or before acknowledged_at).
create or replace function private.sos_dispatch_pending() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.sos_alerts a where a.acknowledged_at is null)
        or exists (select 1 from public.sos_alerts a
                    where a.acknowledged_at > now() - interval '24 hours'
                      and (a.last_dispatch_at is null or a.last_dispatch_at < a.acknowledged_at));
$$;
revoke all on function private.sos_dispatch_pending() from public, anon, authenticated, service_role;

-- {alerts: [{sos_id, kind: 'ring' | 'stop', fe_name, raised_at, acknowledged_at, lat, lon, accuracy_m}],
--  devices: [{device_id, fcm_token}]}: open SOS (<= 20, ring), pending acknowledgements (<= 50, stop), and the
-- active alert phones of active staff (<= 500). lat / lon / accuracy_m of the latest location (null when none).
create or replace function public.sos_dispatch_plan() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'alerts', coalesce((
            select jsonb_agg(jsonb_build_object(
                       'sos_id', x.id, 'kind', x.kind, 'fe_name', x.full_name, 'raised_at', x.raised_at,
                       'acknowledged_at', x.acknowledged_at,
                       'lat', x.loc -> 'lat', 'lon', x.loc -> 'lon', 'accuracy_m', x.loc -> 'accuracy_m')
                   order by x.kind, x.received_at)
              from (select a.id, a.raised_at, a.received_at, a.acknowledged_at, f.full_name, 'ring' as kind,
                           private.sos_latest_location(a.id) as loc
                      from public.sos_alerts a join public.profiles f on f.id = a.profile_id
                     where a.acknowledged_at is null
                     order by a.received_at limit 20) x), '[]'::jsonb)
          || coalesce((
            select jsonb_agg(jsonb_build_object(
                       'sos_id', x.id, 'kind', 'stop', 'fe_name', x.full_name, 'raised_at', x.raised_at,
                       'acknowledged_at', x.acknowledged_at,
                       'lat', x.loc -> 'lat', 'lon', x.loc -> 'lon', 'accuracy_m', x.loc -> 'accuracy_m')
                   order by x.acknowledged_at)
              from (select a.id, a.raised_at, a.acknowledged_at, f.full_name,
                           private.sos_latest_location(a.id) as loc
                      from public.sos_alerts a join public.profiles f on f.id = a.profile_id
                     where a.acknowledged_at > now() - interval '24 hours'
                       and (a.last_dispatch_at is null or a.last_dispatch_at < a.acknowledged_at)
                     order by a.acknowledged_at limit 50) x), '[]'::jsonb),
        'devices', coalesce((
            select jsonb_agg(jsonb_build_object('device_id', d.id, 'fcm_token', d.fcm_token) order by d.registered_at)
              from (select d2.id, d2.fcm_token, d2.registered_at
                      from public.alert_devices d2 join public.profiles p on p.id = d2.profile_id
                     where d2.finished_at is null and p.is_active and p.role in ('office', 'orchestrator', 'admin')
                     order by d2.registered_at limit 500) d), '[]'::jsonb));
$$;
revoke all on function public.sos_dispatch_plan() from public, anon, authenticated;
grant execute on function public.sos_dispatch_plan() to service_role;

-- After a dispatch run: ring ids get last_dispatch_at = now() only while still open (an acknowledgement that came
-- in during the run keeps its stop pending); stop ids get last_dispatch_at = now(); both count dispatch_count.
-- Devices FCM answered UNREGISTERED / 404 are finished ('unregistered').
create or replace function public.sos_dispatch_done(p_ring_ids uuid[], p_stop_ids uuid[],
                                                    p_unregistered_device_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
    update public.sos_alerts
       set last_dispatch_at = case when acknowledged_at is null then now() else last_dispatch_at end,
           dispatch_count = dispatch_count + 1
     where id = any (coalesce(p_ring_ids, '{}'));
    update public.sos_alerts
       set last_dispatch_at = now(), dispatch_count = dispatch_count + 1
     where id = any (coalesce(p_stop_ids, '{}')) and acknowledged_at is not null;
    update public.alert_devices set finished_at = now(), finish_reason = 'unregistered'
     where id = any (coalesce(p_unregistered_device_ids, '{}')) and finished_at is null;
end $$;
revoke all on function public.sos_dispatch_done(uuid[], uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.sos_dispatch_done(uuid[], uuid[], uuid[]) to service_role;

-- Wake the dispatcher (pg_net; same pattern as private.wake_pipeline(), without the debounce: SOS rows are few and
-- an acknowledgement right after a raise must not be swallowed). Only when there is work and both Vault secrets
-- exist; never fails the caller. Executable by nobody but its owner (triggers and pg_cron run as postgres).
create or replace function private.wake_sos_dispatch() returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_url    text;
    v_secret text;
begin
    begin
        if not private.sos_dispatch_pending() then
            return;
        end if;
        select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'sos_dispatch_url' limit 1;
        select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'sos_dispatch_secret' limit 1;
        if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
            return;
        end if;
        perform net.http_post(
            url := v_url,
            body := '{}'::jsonb,
            headers := jsonb_build_object('content-type', 'application/json', 'x-sos-dispatch-secret', v_secret),
            timeout_milliseconds := 5000);
    exception when others then
        raise warning 'wake_sos_dispatch: %', sqlerrm;
    end;
end $$;
revoke all on function private.wake_sos_dispatch() from public, anon, authenticated, service_role;

create or replace function private.sos_alerts_wake() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    perform private.wake_sos_dispatch();
    return null;
end $$;
revoke all on function private.sos_alerts_wake() from public, anon, authenticated, service_role;

create trigger trg_sos_alerts_wake_insert after insert on public.sos_alerts
    for each row execute function private.sos_alerts_wake();
create trigger trg_sos_alerts_wake_ack after update of acknowledged_at on public.sos_alerts
    for each row when (old.acknowledged_at is null and new.acknowledged_at is not null)
    execute function private.sos_alerts_wake();

select cron.unschedule(jobid) from cron.job where jobname = 'sos-redispatch';
select cron.schedule('sos-redispatch', '* * * * *', $$select private.wake_sos_dispatch()$$);

-- ---------------------------------------------------------------------
-- 10. Realtime (web banner, alert app in the foreground)
-- ---------------------------------------------------------------------
do $$
begin
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
        if not exists (select 1 from pg_publication_tables
                        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sos_alerts') then
            alter publication supabase_realtime add table public.sos_alerts;
        end if;
        if not exists (select 1 from pg_publication_tables
                        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sos_locations') then
            alter publication supabase_realtime add table public.sos_locations;
        end if;
    end if;
end $$;
