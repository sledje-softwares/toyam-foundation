-- =====================================================================
-- D89 (2026-12-11, user decision): FE location trail while on duty. Spec: docs/25-fe-location-trail.md
--
--   1. Enum location_point_kind and table public.location_points: one row per point the field app's duty service
--      recorded (a fix, or an event: duty start / end / resumed, no fix, location off / on, permission off).
--      recorded_at is the phone's clock (untrusted, rule 3); received_at is the server clock. Insert-only: no
--      update ever; delete only through private.purge_location_points() (guard trigger, as evidence refuses).
--   2. RLS: orchestrator / admin read every point; an office employee reads an FE's point only when a task_holds
--      window of that FE ([held_from, held_until or now]) covers recorded_at on a case they manage (D44,
--      private.can_manage_case). Field operators read nothing, not even their own points (the phone keeps its own
--      status). No insert / update / delete / truncate grant to anon, authenticated or service_role.
--   3. public.location_device_check(device_id, secret): the edge function's device credential check. Same secret,
--      rate-limit and lock rules as field-drain (public.drain_check(), 20261114600000), then the device must not
--      be finished and its profile must be an active field operator. Never raises (drain_check's counters commit).
--   4. public.record_location_points(profile_id, device_id, points): service role only (edge function
--      `location-trail`). Idempotent on client_point_id. A point that fails validation is skipped, still listed
--      as accepted (a bad point must not block the phone's queue forever) and counted in `rejected`.
--   5. Staff reads, security invoker (RLS applies): location_trail(profile, from, to) and location_trail_people().
--   6. Retention: private.purge_location_points() + pg_cron job `location-trail-purge` daily 03:30 IST (22:00 UTC).
--      A point older than 30 days is deleted unless a task_holds window of its FE covers it on a case that is
--      not finished (closed / cancelled) or finished less than 30 days ago (finish time from case_status_history).
-- Pinned by supabase/tests/69_location_trail.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Enum and table
-- ---------------------------------------------------------------------
create type public.location_point_kind as enum (
    'duty_start', 'duty_end', 'duty_resumed', 'fix', 'no_fix', 'location_off', 'location_on', 'permission_off');

create table public.location_points (
    id              bigint generated always as identity primary key,
    profile_id      uuid        not null references public.profiles(id),
    device_id       uuid        not null,
    client_point_id uuid        not null unique,
    kind            public.location_point_kind not null,
    recorded_at     timestamptz not null,                     -- phone clock (untrusted)
    received_at     timestamptz not null default now(),       -- server clock (rule 3)
    lat             double precision check (lat is null or lat between -90 and 90),
    lon             double precision check (lon is null or lon between -180 and 180),
    accuracy_m      real        check (accuracy_m is null or accuracy_m >= 0),
    mocked          boolean,
    battery_pct     smallint    check (battery_pct is null or battery_pct between 0 and 100),
    -- why the FE ended duty: asked when duty is ended during a location problem; signed_out set by sign-out
    end_reason      text        check (end_reason is null or end_reason in ('work_finished', 'no_signal', 'other', 'signed_out')),
    end_note        text        check (end_note is null or char_length(end_note) between 1 and 200),
    check (kind <> 'fix' or (lat is not null and lon is not null)),
    check ((end_reason is null and end_note is null) or kind = 'duty_end')
);
create index ix_location_points_profile_time on public.location_points (profile_id, recorded_at);
-- latest duty event per FE (location_trail_people)
create index ix_location_points_duty on public.location_points (profile_id, recorded_at)
    where kind in ('duty_start', 'duty_end', 'duty_resumed');
-- the purge scans by age
create index ix_location_points_recorded on public.location_points (recorded_at);

comment on table public.location_points is
    'D89 FE location trail while on duty. Insert-only; deleted only by private.purge_location_points(). docs/25-fe-location-trail.md';

-- received_at is the server clock, whatever the writer sends
create or replace function private.location_points_received_at() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.received_at := now();
    return new;
end $$;
create trigger trg_location_points_received_at before insert on public.location_points
    for each row execute function private.location_points_received_at();

-- Insert-only; a delete only from the purge (which sets app.location_purge for its own transaction)
create or replace function private.location_points_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
    if tg_op = 'UPDATE' then
        raise exception 'Location points cannot be changed' using errcode = '42501';
    end if;
    if coalesce(current_setting('app.location_purge', true), '') <> 'on' then
        raise exception 'Location points are deleted only by the retention purge' using errcode = '42501';
    end if;
    return old;
end $$;
create trigger trg_location_points_guard before update or delete on public.location_points
    for each row execute function private.location_points_guard();

create or replace function private.location_points_no_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
    raise exception 'Location points cannot be truncated' using errcode = '42501';
end $$;
create trigger trg_location_points_no_truncate before truncate on public.location_points
    for each statement execute function private.location_points_no_truncate();

revoke all on function private.location_points_received_at(), private.location_points_guard(),
    private.location_points_no_truncate() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Who may read a point
-- ---------------------------------------------------------------------
create or replace function private.can_see_location_point(p_profile_id uuid, p_recorded_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((
        select case p.role
                 when 'admin' then true
                 when 'orchestrator' then true
                 when 'office' then exists (
                     select 1 from public.task_holds h join public.tasks t on t.id = h.task_id
                      where h.profile_id = p_profile_id
                        and p_recorded_at >= h.held_from
                        and p_recorded_at <= coalesce(h.held_until, now())
                        and private.can_manage_case(t.case_id))
                 else false end
          from public.profiles p where p.id = (select auth.uid()) and p.is_active), false);
$$;
revoke all on function private.can_see_location_point(uuid, timestamptz) from public, anon;
grant execute on function private.can_see_location_point(uuid, timestamptz) to authenticated, service_role;

alter table public.location_points enable row level security;
create policy p_location_points_staff_r on public.location_points for select to authenticated
    using ((select private.sees_all_cases()) or private.can_see_location_point(profile_id, recorded_at));
revoke all on public.location_points from anon;
revoke insert, update, delete, truncate on public.location_points from authenticated, service_role;
grant select on public.location_points to authenticated;

-- ---------------------------------------------------------------------
-- 3. Device credential check (edge function `location-trail`)
-- result: 'ok' (profile_id set), 'device_unknown' (wrong secret, unknown or finished device), 'not_allowed'
-- (inactive user or not a field operator), 'device_locked' / 'rate_limited' (retry_after_seconds set).
-- ---------------------------------------------------------------------
create or replace function public.location_device_check(p_device_id uuid, p_secret text)
returns table (result text, profile_id uuid, retry_after_seconds int)
language plpgsql security definer set search_path = '' as $$
declare
    v_chk record;
    v_dev public.field_devices;
    v_prof public.profiles;
begin
    select c.result, c.retry_after_seconds into v_chk from public.drain_check(p_device_id, p_secret, 'location') c;
    if v_chk.result is distinct from 'ok' then
        return query select coalesce(v_chk.result, 'device_unknown'), null::uuid, v_chk.retry_after_seconds;
        return;
    end if;
    select * into v_dev from public.field_devices d
     where d.device_id = p_device_id and d.secret_sha256 = encode(extensions.digest(p_secret, 'sha256'), 'hex');
    if v_dev.device_id is null or v_dev.finished_at is not null then
        return query select 'device_unknown'::text, null::uuid, null::int;
        return;
    end if;
    select * into v_prof from public.profiles p where p.id = v_dev.profile_id;
    if v_prof.id is null or not v_prof.is_active or v_prof.role <> 'field' then
        return query select 'not_allowed'::text, null::uuid, null::int;
        return;
    end if;
    return query select 'ok'::text, v_prof.id, null::int;
end $$;
revoke all on function public.location_device_check(uuid, text) from public, anon, authenticated;
grant execute on function public.location_device_check(uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 4. Store points (service role only)
-- p_points: JSON array (<= 500) of {client_point_id, kind, recorded_at, lat?, lon?, accuracy_m?, mocked?, battery_pct?,
--           end_reason?, end_note? (duty_end only)}.
-- Returns {"accepted": [client_point_id, ...], "rejected": n, "stored": n}. accepted lists every point the phone
-- may drop: newly stored, already stored (idempotent), and skipped as invalid (counted in rejected). A point whose
-- client_point_id is not a string is not listed (nothing to acknowledge) and counted in rejected.
-- Skipped: client_point_id not a UUID; unknown kind; recorded_at not ISO 8601 with an offset, more than 10 minutes
-- in the future or older than 30 days; a fix without lat / lon or with lat / lon out of range; a client_point_id
-- already stored for another FE. Optional values that are out of range (accuracy, battery) are stored as null.
-- Event points carry no location (lat / lon / accuracy / mocked are kept only on fixes).
-- ---------------------------------------------------------------------
create or replace function public.record_location_points(p_profile_id uuid, p_device_id uuid, p_points jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c_kinds constant text[] := array['duty_start', 'duty_end', 'duty_resumed', 'fix', 'no_fix', 'location_off',
                                     'location_on', 'permission_off'];
    v_pt jsonb;
    v_id_text text;
    v_id uuid;
    v_kind text;
    v_at_text text;
    v_at timestamptz;
    v_lat double precision;
    v_lon double precision;
    v_acc real;
    v_mocked boolean;
    v_batt smallint;
    v_reason text;
    v_note text;
    v_owner uuid;
    v_n int;
    v_accepted text[] := '{}';
    v_rejected int := 0;
    v_stored int := 0;
begin
    if p_profile_id is null or p_device_id is null or p_points is null or jsonb_typeof(p_points) <> 'array' then
        raise exception 'profile, device and a JSON array of points are required' using errcode = '22023';
    end if;
    if jsonb_array_length(p_points) > 500 then
        raise exception 'At most 500 points per request' using errcode = '22023';
    end if;
    -- defence in depth: the edge function has checked the device secret already
    if not exists (select 1 from public.field_devices d join public.profiles p on p.id = d.profile_id
                    where d.device_id = p_device_id and d.profile_id = p_profile_id and d.finished_at is null
                      and p.is_active and p.role = 'field') then
        raise exception 'This device cannot send locations' using errcode = '42501';
    end if;

    for v_pt in select e from jsonb_array_elements(p_points) e loop
        v_id_text := case when jsonb_typeof(v_pt) = 'object' and jsonb_typeof(v_pt -> 'client_point_id') = 'string'
                          then v_pt ->> 'client_point_id' end;
        if v_id_text is null then
            v_rejected := v_rejected + 1;
            continue;
        end if;
        v_id := null;
        if v_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
            v_id := v_id_text::uuid;
        end if;
        v_kind := case when jsonb_typeof(v_pt -> 'kind') = 'string' then v_pt ->> 'kind' end;
        v_at_text := case when jsonb_typeof(v_pt -> 'recorded_at') = 'string' then v_pt ->> 'recorded_at' end;
        v_at := null;
        if v_at_text ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
            begin
                v_at := v_at_text::timestamptz;
            exception when others then
                v_at := null;
            end;
        end if;
        v_lat := case when jsonb_typeof(v_pt -> 'lat') = 'number' then (v_pt ->> 'lat')::double precision end;
        v_lon := case when jsonb_typeof(v_pt -> 'lon') = 'number' then (v_pt ->> 'lon')::double precision end;

        if v_id is null or v_kind is null or not (v_kind = any (c_kinds)) or v_at is null
           or v_at > now() + interval '10 minutes' or v_at < now() - interval '30 days'
           or (v_kind = 'fix' and (v_lat is null or v_lon is null or v_lat not between -90 and 90
                                   or v_lon not between -180 and 180)) then
            v_rejected := v_rejected + 1;
            v_accepted := v_accepted || v_id_text;
            continue;
        end if;

        v_acc := null; v_mocked := null;
        if v_kind = 'fix' then
            if jsonb_typeof(v_pt -> 'accuracy_m') = 'number' and (v_pt ->> 'accuracy_m')::numeric between 0 and 1000000 then
                v_acc := (v_pt ->> 'accuracy_m')::real;
            end if;
            if jsonb_typeof(v_pt -> 'mocked') = 'boolean' then
                v_mocked := (v_pt ->> 'mocked')::boolean;
            end if;
        else
            v_lat := null; v_lon := null;
        end if;
        v_batt := null;
        if jsonb_typeof(v_pt -> 'battery_pct') = 'number' and (v_pt ->> 'battery_pct')::numeric between 0 and 100 then
            v_batt := round((v_pt ->> 'battery_pct')::numeric)::smallint;
        end if;

        -- end reason only on duty_end; an unknown reason is dropped, the note is trimmed and cut to 200
        v_reason := null; v_note := null;
        if v_kind = 'duty_end' and jsonb_typeof(v_pt -> 'end_reason') = 'string'
           and v_pt ->> 'end_reason' in ('work_finished', 'no_signal', 'other', 'signed_out') then
            v_reason := v_pt ->> 'end_reason';
            if jsonb_typeof(v_pt -> 'end_note') = 'string' then
                v_note := nullif(left(btrim(v_pt ->> 'end_note'), 200), '');
            end if;
        end if;

        insert into public.location_points (profile_id, device_id, client_point_id, kind, recorded_at,
                                            lat, lon, accuracy_m, mocked, battery_pct, end_reason, end_note)
        values (p_profile_id, p_device_id, v_id, v_kind::public.location_point_kind, v_at,
                v_lat, v_lon, v_acc, v_mocked, v_batt, v_reason, v_note)
        on conflict (client_point_id) do nothing;
        get diagnostics v_n = row_count;
        if v_n = 1 then
            v_stored := v_stored + 1;
        else
            select lp.profile_id into v_owner from public.location_points lp where lp.client_point_id = v_id;
            if v_owner is distinct from p_profile_id then
                v_rejected := v_rejected + 1;              -- someone else's id: never theirs to overwrite
            end if;
        end if;
        v_accepted := v_accepted || v_id_text;
    end loop;

    return jsonb_build_object('accepted', to_jsonb(v_accepted), 'rejected', v_rejected, 'stored', v_stored);
end $$;
revoke all on function public.record_location_points(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_location_points(uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 5. Staff reads (security invoker: the table's RLS decides what comes back)
-- ---------------------------------------------------------------------
create or replace function public.location_trail(p_profile_id uuid, p_from timestamptz, p_to timestamptz)
returns table (
    id bigint, kind public.location_point_kind, recorded_at timestamptz, received_at timestamptz,
    lat double precision, lon double precision, accuracy_m real, mocked boolean, battery_pct smallint,
    received_late boolean, end_reason text, end_note text)
language sql stable set search_path = '' as $$
    select lp.id, lp.kind, lp.recorded_at, lp.received_at, lp.lat, lp.lon, lp.accuracy_m, lp.mocked, lp.battery_pct,
           (lp.received_at - lp.recorded_at) > interval '15 minutes', lp.end_reason, lp.end_note
      from public.location_points lp
     where lp.profile_id = p_profile_id and lp.recorded_at >= p_from and lp.recorded_at <= p_to
     order by lp.recorded_at, lp.id
     limit 5000;
$$;
revoke all on function public.location_trail(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.location_trail(uuid, timestamptz, timestamptz) to authenticated;

-- FEs whose points the caller may see. on_duty: the latest visible duty event is duty_start / duty_resumed; when
-- no duty event is visible (an office employee whose window began after the FE started duty), the latest visible
-- point is not duty_end and is less than 30 minutes old.
create or replace function public.location_trail_people()
returns table (profile_id uuid, full_name text, region text, on_duty boolean, last_point_at timestamptz,
               last_kind public.location_point_kind)
language sql stable set search_path = '' as $$
    select p.id, p.full_name, p.region,
           coalesce(d.kind in ('duty_start', 'duty_resumed'),
                    l.kind <> 'duty_end' and l.recorded_at > now() - interval '30 minutes'),
           l.recorded_at, l.kind
      from public.profiles p
      cross join lateral (select lp.kind, lp.recorded_at from public.location_points lp
                           where lp.profile_id = p.id order by lp.recorded_at desc, lp.id desc limit 1) l
      left join lateral (select lp.kind from public.location_points lp
                          where lp.profile_id = p.id and lp.kind in ('duty_start', 'duty_end', 'duty_resumed')
                          order by lp.recorded_at desc, lp.id desc limit 1) d on true
     where p.role = 'field'
     order by 4 desc, p.full_name;
$$;
revoke all on function public.location_trail_people() from public, anon;
grant execute on function public.location_trail_people() to authenticated;

-- ---------------------------------------------------------------------
-- 6. Retention purge (daily, 03:30 IST)
-- ---------------------------------------------------------------------
create or replace function private.purge_location_points(p_batch int default 10000) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
    perform set_config('app.location_purge', 'on', true);
    with doomed as (
        select lp.id from public.location_points lp
         where lp.recorded_at < now() - interval '30 days'
           and not exists (
               select 1 from public.task_holds h
                 join public.tasks t on t.id = h.task_id
                 join public.cases c on c.id = t.case_id
                where h.profile_id = lp.profile_id
                  and lp.recorded_at >= h.held_from
                  and lp.recorded_at <= coalesce(h.held_until, now())
                  and (c.status not in ('closed', 'cancelled')
                       or coalesce((select max(sh.changed_at) from public.case_status_history sh
                                     where sh.case_id = c.id and sh.to_status = c.status),
                                   c.closed_at, c.updated_at) > now() - interval '30 days'))
         order by lp.recorded_at
         limit greatest(coalesce(p_batch, 10000), 1))
    delete from public.location_points lp using doomed where lp.id = doomed.id;
    get diagnostics v_n = row_count;
    perform set_config('app.location_purge', 'off', true);
    return v_n;
end $$;
revoke all on function private.purge_location_points(int) from public, anon, authenticated, service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'location-trail-purge';
select cron.schedule('location-trail-purge', '0 22 * * *', $$select private.purge_location_points()$$);
