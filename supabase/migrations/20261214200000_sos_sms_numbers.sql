-- =====================================================================
-- D90 decision 11 (2026-12-14, user: "let the message be sent to two numbers that triggers an event through that
-- app"): the SOS SMS goes to up to two numbers set by an admin, typically orchestrator phones running Toyam Alert,
-- which ring at once from the SMS and forward it to the server when online. Spec: docs/26-sos.md decision 11 and
-- "Contracts for decision 11 (two SMS numbers)".
--
-- (The contract named this file 20261214100000_sos_sms_numbers.sql; that version is already taken by
--  20261214100000_fe_agreement.sql, and two migrations cannot share a version, so this one is 20261214200000.)
--
--   1. public.sos_sms_numbers  slot 1 / 2, E.164 number, label. Numbers are entered by an admin on hosted, never in
--      git / seed (personal data). RLS on, no policies, no table grants: read through sos_sms_numbers(), written only
--      through set_sos_sms_numbers().
--   2. sos_sms_numbers()            active field operators and staff (the FE phone caches the numbers).
--      set_sos_sms_numbers(jsonb)   admin only; replaces all; audit_log SOS_SMS_NUMBERS_SET.
--      sos_sms_senders()            staff only: active FEs with a usable phone (Toyam Alert names an SMS sender offline).
--   3. alert_device_state entries gain sms_short_id and client_short_id (first 8 hex of client_sos_id), so a phone
--      ringing for an SMS short id matches the server SOS.
--   4. alert_device_sms(...)        service role (edge function alert-device, action sms): the alert device
--      credential check of alert_device_state (same counters, lock and limits), then raise_sos_by_sms with provider
--      'alert_app' (same sender check, outcomes, joining, idempotency and per-sender limit as the sos-sms webhook).
-- Pinned by supabase/tests/72_sos_sms_numbers.test.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.sos_sms_numbers (
    slot        smallint    primary key check (slot in (1, 2)),
    e164        text        not null check (e164 ~ '^\+[1-9][0-9]{7,14}$'),
    label       text        check (label is null or char_length(label) <= 60),
    updated_by  uuid        references public.profiles(id),
    updated_at  timestamptz not null default now(),
    unique (e164)
);
comment on table public.sos_sms_numbers is
    'D90 decision 11: up to two numbers the FE phone sends the SOS SMS to. Admin sets them (set_sos_sms_numbers); '
    'read through sos_sms_numbers(). Never in git / seed. docs/26-sos.md';

alter table public.sos_sms_numbers enable row level security;
revoke all on public.sos_sms_numbers from anon, authenticated, service_role;

create trigger trg_sos_sms_numbers_no_truncate before truncate on public.sos_sms_numbers
    for each statement execute function private.sos_no_truncate();

-- ---------------------------------------------------------------------
-- 2. Read / write
-- ---------------------------------------------------------------------
-- Active field operators and staff (any active profile). Ordered by slot.
create or replace function public.sos_sms_numbers()
returns table (slot smallint, e164 text, label text)
language plpgsql stable security definer set search_path = '' as $$
begin
    if coalesce(private.current_user_role() in ('field', 'office', 'orchestrator', 'admin'), false) is not true then
        raise exception 'Only active users can read the SOS numbers' using errcode = '42501';
    end if;
    return query select n.slot, n.e164, n.label from public.sos_sms_numbers n order by n.slot;
end $$;
revoke all on function public.sos_sms_numbers() from public, anon;
grant execute on function public.sos_sms_numbers() to authenticated;

-- Admin only. p_numbers: JSON array of 0-2 objects {slot?, e164, label?}; replaces every row.
--   slot   1 or 2 (absent: the position in the array); each slot once
--   e164   any phone notation private.phone_e164() accepts (10-digit Indian -> +91...); stored normalised; each
--          number once
--   label  trimmed, empty -> null, <= 60 characters
-- Errors 22023 with a message for people (HINT: too_many | bad_slot | bad_number | duplicate_number | bad_label |
-- bad_input); 42501 not an admin. Writes audit_log SOS_SMS_NUMBERS_SET (old and new lists). Returns the new rows.
create or replace function public.set_sos_sms_numbers(p_numbers jsonb)
returns table (slot smallint, e164 text, label text)
language plpgsql security definer set search_path = '' as $$
declare
    v_item jsonb;
    v_ord int;
    v_slot int;
    v_num text;
    v_label text;
    v_new jsonb := '[]'::jsonb;
    v_old jsonb;
begin
    if not public.is_admin() then
        raise exception 'Only an admin can change the SOS numbers' using errcode = '42501';
    end if;
    if p_numbers is null or jsonb_typeof(p_numbers) <> 'array' then
        raise exception 'Send a list of numbers' using errcode = '22023', hint = 'bad_input';
    end if;
    if jsonb_array_length(p_numbers) > 2 then
        raise exception 'At most two SOS numbers' using errcode = '22023', hint = 'too_many';
    end if;

    for v_item, v_ord in select e.value, e.ordinality from jsonb_array_elements(p_numbers) with ordinality e loop
        if jsonb_typeof(v_item) <> 'object' then
            raise exception 'Send a list of numbers' using errcode = '22023', hint = 'bad_input';
        end if;
        if v_item ? 'slot' and jsonb_typeof(v_item -> 'slot') <> 'null' then
            if jsonb_typeof(v_item -> 'slot') <> 'number' or (v_item ->> 'slot') !~ '^[12]$' then
                raise exception 'Slot must be 1 or 2' using errcode = '22023', hint = 'bad_slot';
            end if;
            v_slot := (v_item ->> 'slot')::int;
        else
            v_slot := v_ord;
        end if;
        if exists (select 1 from jsonb_array_elements(v_new) x where (x.value ->> 'slot')::int = v_slot) then
            raise exception 'Slot % is given twice', v_slot using errcode = '22023', hint = 'bad_slot';
        end if;
        v_num := case when jsonb_typeof(v_item -> 'e164') = 'string' then private.phone_e164(v_item ->> 'e164') end;
        if v_num is null or v_num !~ '^\+[1-9][0-9]{7,14}$' then
            raise exception 'Number % is not a phone number. Enter a 10-digit mobile number or +country code and number.', v_slot
                using errcode = '22023', hint = 'bad_number';
        end if;
        if exists (select 1 from jsonb_array_elements(v_new) x where x.value ->> 'e164' = v_num) then
            raise exception 'The same number is given twice' using errcode = '22023', hint = 'duplicate_number';
        end if;
        if v_item ? 'label' and jsonb_typeof(v_item -> 'label') not in ('string', 'null') then
            raise exception 'Label must be text' using errcode = '22023', hint = 'bad_label';
        end if;
        v_label := nullif(btrim(regexp_replace(coalesce(v_item ->> 'label', ''), '[[:cntrl:]]', ' ', 'g')), '');
        if char_length(v_label) > 60 then
            raise exception 'Label % is longer than 60 characters', v_slot using errcode = '22023', hint = 'bad_label';
        end if;
        v_new := v_new || jsonb_build_array(jsonb_build_object('slot', v_slot, 'e164', v_num, 'label', v_label));
    end loop;

    -- one admin at a time
    perform pg_advisory_xact_lock(hashtextextended('sos_sms_numbers', 0));
    select coalesce(jsonb_agg(jsonb_build_object('slot', n.slot, 'e164', n.e164, 'label', n.label) order by n.slot), '[]'::jsonb)
      into v_old from public.sos_sms_numbers n;

    delete from public.sos_sms_numbers where true;
    insert into public.sos_sms_numbers (slot, e164, label, updated_by, updated_at)
    select (x.value ->> 'slot')::smallint, x.value ->> 'e164', x.value ->> 'label', auth.uid(), now()
      from jsonb_array_elements(v_new) x;

    select coalesce(jsonb_agg(x.value order by (x.value ->> 'slot')::int), '[]'::jsonb) into v_new from jsonb_array_elements(v_new) x;
    insert into public.audit_log (actor_id, action, table_name, record_id, old_data, new_data)
    values (auth.uid(), 'SOS_SMS_NUMBERS_SET', 'sos_sms_numbers', null,
            jsonb_build_object('numbers', v_old), jsonb_build_object('numbers', v_new));

    return query select n.slot, n.e164, n.label from public.sos_sms_numbers n order by n.slot;
end $$;
revoke all on function public.set_sos_sms_numbers(jsonb) from public, anon;
grant execute on function public.set_sos_sms_numbers(jsonb) to authenticated;

-- Staff only. Every active field operator whose profiles.phone normalises (private.phone_e164, the rule the server
-- uses to match an SMS sender). Two FEs with the same number are both listed (the server refuses such an SMS as
-- ambiguous_sender). Ordered by name.
create or replace function public.sos_sms_senders()
returns table (profile_id uuid, fe_name text, e164 text)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_staff() then
        raise exception 'Only office staff can read the SOS senders' using errcode = '42501';
    end if;
    return query
        select p.id, p.full_name, private.phone_e164(p.phone)
          from public.profiles p
         where p.role = 'field' and p.is_active and private.phone_e164(p.phone) is not null
         order by p.full_name, p.id;
end $$;
revoke all on function public.sos_sms_senders() from public, anon;
grant execute on function public.sos_sms_senders() to authenticated;

-- ---------------------------------------------------------------------
-- 3. alert_device_state: + sms_short_id, client_short_id (otherwise as in 20261213100000_sos.sql)
-- ---------------------------------------------------------------------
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
                       'sms_short_id', a.sms_short_id, 'client_short_id', left(a.client_sos_id::text, 8),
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

-- ---------------------------------------------------------------------
-- 4. SMS forwarded by a Toyam Alert phone (edge function alert-device, action sms; service role)
-- ---------------------------------------------------------------------
-- p_provider_message_id: 'app:' + SHA-256 hex of "<normalised from>|<body>|<received_at truncated to the minute,
-- ISO UTC>", made by the edge function, so two phones forwarding the same SMS make one record and one SOS.
-- Other arguments as raise_sos_by_sms (the edge function parses the body with the same parser as sos-sms).
-- Answer: {result: 'ok', outcome, duplicate, sos_id, profile_id, ...status} or a failed credential check
-- {result: 'device_unknown' | 'not_allowed' | 'device_locked' | 'rate_limited', retry_after_seconds}.
-- 22023: provider message id not 'app:' + 64 hex (before the credential check).
create or replace function public.alert_device_sms(p_device_id uuid, p_secret text, p_provider_message_id text,
                                                   p_from text, p_body text, p_received_at timestamptz,
                                                   p_is_sos boolean, p_short_id text, p_location jsonb,
                                                   p_battery integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_chk record;
begin
    if coalesce(p_provider_message_id, '') !~ '^app:[0-9a-f]{64}$' then
        raise exception 'provider_message_id must be app: and 64 hex characters' using errcode = '22023';
    end if;
    select c.result, c.profile_id, c.retry_after_seconds into v_chk from private.alert_device_check(p_device_id, p_secret) c;
    if v_chk.result is distinct from 'ok' then
        return jsonb_build_object('result', coalesce(v_chk.result, 'device_unknown'),
                                  'retry_after_seconds', v_chk.retry_after_seconds);
    end if;
    update public.alert_devices set last_seen_at = now() where id = p_device_id;
    return public.raise_sos_by_sms('alert_app', p_provider_message_id, p_from, p_body, p_received_at, p_is_sos,
                                   p_short_id, p_location, p_battery)
        || jsonb_build_object('result', 'ok');
end $$;
revoke all on function public.alert_device_sms(uuid, text, text, text, text, timestamptz, boolean, text, jsonb, integer)
    from public, anon, authenticated;
grant execute on function public.alert_device_sms(uuid, text, text, text, text, timestamptz, boolean, text, jsonb, integer)
    to service_role;
