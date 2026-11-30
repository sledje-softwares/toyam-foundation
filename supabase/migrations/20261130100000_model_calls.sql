-- P2 WP1 (docs/17 "Database changes", D65): model usage log, DB-backed limits (config/assist-limits.yaml) and the
-- monthly text-assist budget.
--
--   1. public.model_calls: one row per assist action (feature, case, user, field, provider, model, prompt version,
--      tokens incl. cached, cost, latency, outcome, redactions, output SHA-256, evidence ids). No text, no prompt.
--      Inserted by report_assist_begin(), finished once by report_assist_finish() (service role). Rows are never
--      deleted; identity columns never change; a finished row never changes (guard trigger).
--      RLS: admin reads (Q23); nobody else reads; no direct writes for any client role.
--   2. Limits per action from config/assist-limits.yaml: assist_limits (per user per IST day / per minute, per
--      case per IST day, max input; per-role overrides of the daily limit) and assist_limit_config (monthly budget,
--      alert percent), written only by load_assist_limits() (service role, audited ASSIST_LIMITS_LOADED); admin
--      reads. app setting text_assist_budget_hard_stop (true).
--   3. report_assist_begin(case, action, field, judgement) -> {assist_id, limits}: staff, D44 scope, status, field
--      assist_mode, limits (an action without limits is switched off), monthly budget (alert_at_percent -> one
--      admin notification a month, 100 % -> refused). The `draft` action is added in 20261130500000_report_drafts.
--   4. report_assist_finish(assist id, result): service role only.
--
-- Refusals (for the edge function's error mapping): the exception MESSAGE is the contract code
-- (docs/17 "Edge function contract"), HINT is a human sentence, DETAIL is JSON with extras:
--   42501 forbidden · not_formattable      P0002 not_found       55000 report_locked
--   22023 bad_request                      RA503 assist_disabled (action without limits / no config loaded)
--   RA429 rate_limited (detail {"limit": per_user_per_day|per_user_per_minute|per_case_per_day, "limit_value",
--         "resets_at", "retry_after": s}) · budget_exhausted
--   RA409 judgement_required · judgement_changed · draft_running (detail {"draft_id"}) · draft_unavailable  (draft, …500000)

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------
create table public.model_calls (
    id                 uuid primary key default gen_random_uuid(),
    feature            text not null check (feature in ('label', 'format', 'draft', 'name_match', 'crosscheck')),
    case_id            uuid references public.cases(id),
    user_id            uuid references public.profiles(id),
    field_key          text check (field_key is null or field_key ~ '^[a-z][a-z0-9_]{1,60}$'),
    provider           text check (provider is null or char_length(provider) between 1 and 60),
    model              text check (model is null or char_length(model) between 1 and 120),
    prompt_version     text check (prompt_version is null or char_length(prompt_version) between 1 and 60),
    input_tokens       int  check (input_tokens >= 0),
    cached_tokens      int  check (cached_tokens >= 0),
    cache_write_tokens int  check (cache_write_tokens >= 0),
    output_tokens      int  check (output_tokens >= 0),
    cost_usd           numeric(12, 6) check (cost_usd >= 0),
    latency_ms         int  check (latency_ms >= 0),
    ok                 boolean,                                   -- null while the call is running
    error_code         text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
    redactions         int  check (redactions >= 0),
    output_sha256      text check (output_sha256 is null or output_sha256 ~ '^[0-9a-f]{64}$'),
    evidence_refs      jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_refs) = 'array'),
    created_at         timestamptz not null default now(),
    finished_at        timestamptz,
    check ((finished_at is null) = (ok is null))
);
create index ix_model_calls_user on public.model_calls (user_id, feature, created_at desc);
create index ix_model_calls_case on public.model_calls (case_id, feature, created_at desc);
create index ix_model_calls_created on public.model_calls (created_at);

comment on table public.model_calls is
    'D65: one row per model / assist action (no text): feature, case, user, provider, model, tokens, cost, outcome, '
    'output SHA-256, evidence ids. Begun by report_assist_begin(), finished once by report_assist_finish() (service role)';
comment on column public.model_calls.output_sha256 is
    'SHA-256 (hex) of the output text after CRLF -> LF and trimming spaces / tabs / CR / LF at both ends; '
    'save_case_field_values compares it with the saved value (D62)';
comment on column public.model_calls.evidence_refs is 'Evidence ids (of this case) the output cites; ids only';

-- Never deleted; identity columns fixed; finished once.
create or replace function private.model_calls_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Model usage rows cannot be deleted' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
        new.created_at := now();
        if new.finished_at is not null or new.ok is not null then
            new.finished_at := coalesce(new.finished_at, now());
        end if;
        return new;
    end if;
    if old.finished_at is not null then
        raise exception 'A finished model usage row cannot change' using errcode = '55000';
    end if;
    if (new.id, new.feature, new.case_id, new.user_id, new.field_key, new.created_at)
       is distinct from (old.id, old.feature, old.case_id, old.user_id, old.field_key, old.created_at) then
        raise exception 'Model usage identity columns cannot change' using errcode = '42501';
    end if;
    return new;
end $$;
create trigger trg_model_calls_guard before insert or update or delete on public.model_calls
    for each row execute function private.model_calls_guard();

alter table public.model_calls enable row level security;
create policy p_model_calls_admin_r on public.model_calls for select to authenticated using ((select public.is_admin()));
comment on policy p_model_calls_admin_r on public.model_calls is 'Q23: admins read the usage log; nobody else';
revoke all on table public.model_calls from anon, public, authenticated;
grant select on table public.model_calls to authenticated;
grant select, insert, update on table public.model_calls to service_role;

-- ---------------------------------------------------------------------
-- 2. Limits and budget (source of truth: config/assist-limits.yaml, loaded with load_assist_limits())
-- ---------------------------------------------------------------------
-- One row per action (role null = everyone) plus optional per-role overrides of per_user_per_day.
-- Without a loaded config every action is switched off (assist_disabled), never unlimited.
create table public.assist_limits (
    action              text not null check (action in ('format', 'draft', 'name_match', 'crosscheck')),
    role                public.user_role check (role is null or role in ('office', 'orchestrator', 'admin')),
    per_user_per_day    int  not null check (per_user_per_day between 1 and 100000),
    per_user_per_minute int  check (per_user_per_minute between 1 and 1000),
    per_case_per_day    int  check (per_case_per_day between 1 and 10000),
    max_input_chars     int  check (max_input_chars between 100 and 360000),
    updated_at          timestamptz not null default now(),
    updated_by          uuid references public.profiles(id),
    unique nulls not distinct (action, role),
    -- default rows carry the per-minute limit; override rows only per_user_per_day
    check ((role is null and per_user_per_minute is not null and per_user_per_minute <= per_user_per_day)
           or (role is not null and per_user_per_minute is null and per_case_per_day is null and max_input_chars is null))
);
comment on table public.assist_limits is
    'D65: per-action limits of text assist (per user per calendar day in India time / per rolling minute, per case per '
    'day, input size) and per-role overrides of per_user_per_day. Written only by load_assist_limits() (service role)';

-- Single row: the budget part of the config and the hash of the loaded config.
create table public.assist_limit_config (
    id                 boolean primary key default true check (id),
    version            int not null check (version = 1),
    monthly_budget_usd numeric(12, 2) not null check (monthly_budget_usd > 0 and monthly_budget_usd <= 10000),
    alert_at_percent   int not null check (alert_at_percent between 1 and 100),
    hard_stop          boolean not null default true,
    config_sha256      text not null check (config_sha256 ~ '^[0-9a-f]{64}$'),
    loaded_at          timestamptz not null default now(),
    loaded_by          uuid references public.profiles(id)
);
comment on table public.assist_limit_config is
    'D65: monthly text-assist budget, alert threshold and hard stop from config/assist-limits.yaml (single row)';
comment on column public.assist_limit_config.hard_stop is
    'true: refuse Format / Draft / name check at 100 % of the budget (budget_exhausted); false: allow but still alert';

alter table public.assist_limits enable row level security;
alter table public.assist_limit_config enable row level security;
create policy p_assist_limits_admin_r on public.assist_limits for select to authenticated using ((select public.is_admin()));
create policy p_assist_limit_config_admin_r on public.assist_limit_config for select to authenticated using ((select public.is_admin()));
revoke all on table public.assist_limits, public.assist_limit_config from anon, public, authenticated, service_role;
grant select on table public.assist_limits, public.assist_limit_config to authenticated, service_role;

-- load_assist_limits(p_config) — service role only. p_config is config/assist-limits.yaml as JSON:
--   {"version": 1, "monthly_budget_usd": 20, "alert_at_percent": 80, "hard_stop": true,
--    "actions": {"format":     {"per_user_per_minute": 20, "per_user_per_day": 400, "max_input_chars": 8000,
--                               "role_overrides": {"orchestrator": {"per_user_per_day": 600}}},
--                "draft":      {"per_user_per_minute": 2, "per_user_per_day": 30, "per_case_per_day": 10, "max_input_chars": 360000},
--                "name_match": {"per_user_per_minute": 10, "per_user_per_day": 200, "max_input_chars": 8000},
--                "crosscheck": {"per_user_per_minute": 10, "per_user_per_day": 1000}}}
-- Same rules as services/intake/src/assist-limits.ts (validateAssistLimits): unknown keys refused, all four actions
-- required, per_user_per_minute 1-1000 and not above per_user_per_day (1-100000), per_case_per_day 1-10000,
-- max_input_chars 100 to 8000 (format, name_match) / 360000 (draft) and not for crosscheck, role overrides only
-- per_user_per_day for office / orchestrator / admin, budget > 0 and <= 10000, alert 1-100, hard_stop boolean
-- (default true). Replaces every row atomically; identical config is a no-op. Returns {changed, sha256, actions,
-- overrides}. Audit ASSIST_LIMITS_LOADED.
create or replace function public.load_assist_limits(p_config jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_sha     text := encode(extensions.digest(coalesce(p_config, 'null'::jsonb)::text, 'sha256'), 'hex');
    v_actions jsonb;
    v_key     text;
    v_val     jsonb;
    v_role    text;
    v_ovr     jsonb;
    v_ceil    int;
    v_n       int;
    v_o       int;
    c_actions constant text[] := array['format', 'draft', 'name_match', 'crosscheck'];
    c_top     constant text[] := array['version', 'monthly_budget_usd', 'alert_at_percent', 'hard_stop', 'actions'];
    c_keys    constant text[] := array['per_user_per_minute', 'per_user_per_day', 'per_case_per_day', 'max_input_chars', 'role_overrides'];
begin
    if p_config is null or jsonb_typeof(p_config) <> 'object' then
        raise exception 'The limits config must be a JSON object' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_object_keys(p_config) k where not (k = any (c_top))) then
        raise exception 'unknown key %',
            (select string_agg(k, ', ' order by k) from jsonb_object_keys(p_config) k where not (k = any (c_top))) using errcode = '22023';
    end if;
    if jsonb_typeof(p_config->'version') is distinct from 'number' or (p_config->>'version')::numeric <> 1 then
        raise exception 'version must be 1' using errcode = '22023';
    end if;
    if jsonb_typeof(p_config->'monthly_budget_usd') is distinct from 'number'
       or (p_config->>'monthly_budget_usd')::numeric <= 0 or (p_config->>'monthly_budget_usd')::numeric > 10000 then
        raise exception 'monthly_budget_usd must be a number above 0 and at most 10000' using errcode = '22023';
    end if;
    if not private.assist_is_int(p_config->'alert_at_percent', 1, 100) then
        raise exception 'alert_at_percent must be a whole number from 1 to 100' using errcode = '22023';
    end if;
    if p_config ? 'hard_stop' and jsonb_typeof(p_config->'hard_stop') <> 'boolean' then
        raise exception 'hard_stop must be true or false' using errcode = '22023';
    end if;
    v_actions := p_config->'actions';
    if jsonb_typeof(v_actions) is distinct from 'object' then
        raise exception 'actions must be a map of format, draft, name_match, crosscheck' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_object_keys(v_actions) k where not (k = any (c_actions))) then
        raise exception 'actions: unknown action %',
            (select string_agg(k, ', ' order by k) from jsonb_object_keys(v_actions) k where not (k = any (c_actions))) using errcode = '22023';
    end if;

    foreach v_key in array c_actions loop
        v_val := v_actions->v_key;
        if jsonb_typeof(v_val) is distinct from 'object' then
            raise exception 'actions.% is required', v_key using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_object_keys(v_val) k where not (k = any (c_keys))) then
            raise exception 'actions.%: unknown key %', v_key,
                (select string_agg(k, ', ' order by k) from jsonb_object_keys(v_val) k where not (k = any (c_keys))) using errcode = '22023';
        end if;
        if not private.assist_is_int(v_val->'per_user_per_minute', 1, 1000) then
            raise exception 'actions.%.per_user_per_minute must be a whole number from 1 to 1000', v_key using errcode = '22023';
        end if;
        if not private.assist_is_int(v_val->'per_user_per_day', 1, 100000) then
            raise exception 'actions.%.per_user_per_day must be a whole number from 1 to 100000', v_key using errcode = '22023';
        end if;
        if (v_val->>'per_user_per_minute')::int > (v_val->>'per_user_per_day')::int then
            raise exception 'actions.%.per_user_per_minute must not be above per_user_per_day', v_key using errcode = '22023';
        end if;
        if v_val ? 'per_case_per_day' and not private.assist_is_int(v_val->'per_case_per_day', 1, 10000) then
            raise exception 'actions.%.per_case_per_day must be a whole number from 1 to 10000', v_key using errcode = '22023';
        end if;
        if v_val ? 'max_input_chars' then
            v_ceil := case v_key when 'format' then 8000 when 'draft' then 360000 when 'name_match' then 8000 end;
            if v_ceil is null then
                raise exception 'actions.%.max_input_chars is not used for % (it sends no text of its own)', v_key, v_key using errcode = '22023';
            end if;
            if not private.assist_is_int(v_val->'max_input_chars', 100, v_ceil) then
                raise exception 'actions.%.max_input_chars must be a whole number from 100 to %', v_key, v_ceil using errcode = '22023';
            end if;
        end if;
        if v_val ? 'role_overrides' then
            if jsonb_typeof(v_val->'role_overrides') <> 'object' then
                raise exception 'actions.%.role_overrides must be a map of role → {per_user_per_day}', v_key using errcode = '22023';
            end if;
            for v_role, v_ovr in select k, v from jsonb_each(v_val->'role_overrides') x(k, v) loop
                if v_role not in ('office', 'orchestrator', 'admin') then
                    raise exception 'actions.%.role_overrides: unknown role % (office, orchestrator, admin)', v_key, v_role using errcode = '22023';
                end if;
                if jsonb_typeof(v_ovr) <> 'object' or exists (select 1 from jsonb_object_keys(v_ovr) k where k <> 'per_user_per_day')
                   or not private.assist_is_int(v_ovr->'per_user_per_day', 1, 100000) then
                    raise exception 'actions.%.role_overrides.% must be {per_user_per_day: 1 to 100000}', v_key, v_role using errcode = '22023';
                end if;
            end loop;
        end if;
    end loop;

    if exists (select 1 from public.assist_limit_config c where c.config_sha256 = v_sha) then
        return jsonb_build_object('changed', false, 'sha256', v_sha,
                                  'actions', (select count(*) from public.assist_limits where role is null),
                                  'overrides', (select count(*) from public.assist_limits where role is not null));
    end if;

    delete from public.assist_limits;
    insert into public.assist_limits (action, role, per_user_per_day, per_user_per_minute, per_case_per_day, max_input_chars, updated_by)
    select k, null, (v->>'per_user_per_day')::int, (v->>'per_user_per_minute')::int, (v->>'per_case_per_day')::int,
           (v->>'max_input_chars')::int, (select auth.uid())
      from jsonb_each(v_actions) x(k, v);
    get diagnostics v_n = row_count;
    insert into public.assist_limits (action, role, per_user_per_day, updated_by)
    select a.k, r.k::public.user_role, (r.v->>'per_user_per_day')::int, (select auth.uid())
      from jsonb_each(v_actions) a(k, v)
      cross join lateral jsonb_each(coalesce(a.v->'role_overrides', '{}'::jsonb)) r(k, v);
    get diagnostics v_o = row_count;
    insert into public.assist_limit_config (id, version, monthly_budget_usd, alert_at_percent, hard_stop, config_sha256, loaded_by)
    values (true, 1, (p_config->>'monthly_budget_usd')::numeric, (p_config->>'alert_at_percent')::int,
            coalesce((p_config->>'hard_stop')::boolean, true), v_sha, (select auth.uid()))
    on conflict (id) do update set version = excluded.version, monthly_budget_usd = excluded.monthly_budget_usd,
        alert_at_percent = excluded.alert_at_percent, hard_stop = excluded.hard_stop, config_sha256 = excluded.config_sha256,
        loaded_at = now(), loaded_by = excluded.loaded_by;

    insert into public.audit_log (actor_id, action, table_name, record_id, new_data)
    values ((select auth.uid()), 'ASSIST_LIMITS_LOADED', 'assist_limits', null,
            jsonb_build_object('sha256', v_sha, 'config', p_config));
    return jsonb_build_object('changed', true, 'sha256', v_sha, 'actions', v_n, 'overrides', v_o);
end $$;
comment on function public.load_assist_limits(jsonb) is
    'D65: loads config/assist-limits.yaml (as JSON) into assist_limits / assist_limit_config; service role only';
revoke all on function public.load_assist_limits(jsonb) from public, anon, authenticated;
grant execute on function public.load_assist_limits(jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 3. Helpers (private; called by the security-definer RPCs only)
-- ---------------------------------------------------------------------
create or replace function private.assist_refuse(p_code text, p_errcode text, p_hint text, p_detail jsonb default null)
returns void
language plpgsql set search_path = '' as $$
begin
    raise exception using message = p_code, errcode = p_errcode, hint = p_hint,
                          detail = coalesce(p_detail, '{}'::jsonb)::text;
end $$;

-- p_value is a JSON whole number in [p_min, p_max]
create or replace function private.assist_is_int(p_value jsonb, p_min numeric, p_max numeric) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_typeof(p_value) = 'number'
                    and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
                    and (p_value #>> '{}')::numeric between p_min and p_max, false);
$$;

-- Start of the current calendar day / month in India (the firm's day); limits and the budget count from here.
create or replace function private.assist_day_start() returns timestamptz
language sql stable set search_path = '' as $$
    select date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
$$;
create or replace function private.assist_month_start() returns timestamptz
language sql stable set search_path = '' as $$
    select date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
$$;

-- Limits state of one action for the caller (role override of per_user_per_day applied), without raising:
-- {ok, limits} or {ok: false, code: assist_disabled | rate_limited, detail: {limit, limit_value, reset_at, retry_after}}.
-- Counts model_calls rows of the action: per user since the start of the India day, per user in the last minute,
-- per case since the start of the India day. The name check runs inside crosscheck calls, so name_match also counts
-- crosscheck rows that used the model (input tokens recorded).
create or replace function private.assist_limit_state(p_uid uuid, p_action text, p_case_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    v_lim    public.assist_limits;
    v_day    int;
    v_role   public.user_role := private.current_user_role();
    v_start  timestamptz := private.assist_day_start();
    v_next   timestamptz := private.assist_day_start() + interval '1 day';
    v_n      int;
    v_oldest timestamptz;
begin
    select * into v_lim from public.assist_limits l where l.action = p_action and l.role is null;
    if not found then
        return jsonb_build_object('ok', false, 'code', 'assist_disabled');
    end if;
    v_day := coalesce((select l.per_user_per_day from public.assist_limits l where l.action = p_action and l.role = v_role),
                      v_lim.per_user_per_day);

    select count(*) into v_n from public.model_calls m
     where m.user_id = p_uid and m.created_at >= v_start
       and (m.feature = p_action or (p_action = 'name_match' and m.feature = 'crosscheck' and coalesce(m.input_tokens, 0) > 0));
    if v_n >= v_day then
        return jsonb_build_object('ok', false, 'code', 'rate_limited', 'detail', jsonb_build_object(
            'limit', 'per_user_per_day', 'limit_value', v_day, 'reset_at', v_next,
            'retry_after', greatest(1, ceil(extract(epoch from (v_next - now())))::int)));
    end if;

    select count(*), min(x.created_at) into v_n, v_oldest
      from (select m.created_at from public.model_calls m
             where m.user_id = p_uid and m.created_at > now() - interval '1 minute'
               and (m.feature = p_action or (p_action = 'name_match' and m.feature = 'crosscheck' and coalesce(m.input_tokens, 0) > 0))
             order by m.created_at desc limit v_lim.per_user_per_minute) x;
    if v_n >= v_lim.per_user_per_minute then
        return jsonb_build_object('ok', false, 'code', 'rate_limited', 'detail', jsonb_build_object(
            'limit', 'per_user_per_minute', 'limit_value', v_lim.per_user_per_minute,
            'reset_at', v_oldest + interval '1 minute',
            'retry_after', greatest(1, ceil(extract(epoch from (v_oldest + interval '1 minute' - now())))::int)));
    end if;

    if v_lim.per_case_per_day is not null and p_case_id is not null then
        select count(*) into v_n from public.model_calls m
         where m.case_id = p_case_id and m.feature = p_action and m.created_at >= v_start;
        if v_n >= v_lim.per_case_per_day then
            return jsonb_build_object('ok', false, 'code', 'rate_limited', 'detail', jsonb_build_object(
                'limit', 'per_case_per_day', 'limit_value', v_lim.per_case_per_day, 'reset_at', v_next,
                'retry_after', greatest(1, ceil(extract(epoch from (v_next - now())))::int)));
        end if;
    end if;
    return jsonb_build_object('ok', true, 'limits', jsonb_build_object(
        'per_user_per_day', v_day, 'per_user_per_minute', v_lim.per_user_per_minute,
        'per_case_per_day', v_lim.per_case_per_day, 'max_input_chars', v_lim.max_input_chars));
end $$;

-- As assist_limit_state, raising assist_disabled (RA503) / rate_limited (RA429); returns the effective limits.
create or replace function private.assist_limit_check(p_uid uuid, p_action text, p_case_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_state jsonb := private.assist_limit_state(p_uid, p_action, p_case_id);
begin
    if (v_state->>'code') = 'assist_disabled' then
        perform private.assist_refuse('assist_disabled', 'RA503', 'This assist action is switched off');
    elsif (v_state->>'code') = 'rate_limited' then
        perform private.assist_refuse('rate_limited', 'RA429',
            case v_state->'detail'->>'limit'
                when 'per_user_per_minute' then 'Too many requests. Try again shortly'
                when 'per_case_per_day' then 'This case reached its daily limit. It resets at midnight India time'
                else 'Daily limit reached. It resets at midnight India time' end,
            v_state->'detail');
    end if;
    return v_state->'limits';
end $$;

-- Monthly budget: returns true when model calls are allowed. At alert_at_percent every active admin gets one
-- notification a month (read or not); at 100 % with hard_stop, p_refuse raises budget_exhausted.
-- Without a loaded config nothing is allowed.
create or replace function private.assist_budget_check(p_refuse boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    v_cfg    public.assist_limit_config;
    v_spent  numeric;
    v_dedupe text := 'text_budget_alert:' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM');
begin
    select * into v_cfg from public.assist_limit_config c where c.id;
    if not found then
        if p_refuse then
            perform private.assist_refuse('assist_disabled', 'RA503', 'Text assist limits are not loaded');
        end if;
        return false;
    end if;
    select coalesce(sum(m.cost_usd), 0) into v_spent from public.model_calls m
     where m.created_at >= private.assist_month_start() and m.feature in ('format', 'draft', 'name_match', 'crosscheck');
    if v_spent >= v_cfg.monthly_budget_usd * v_cfg.alert_at_percent / 100.0 then
        insert into public.notifications (user_id, kind, case_id, title, body, dedupe_key)
        select p.id, 'text_budget_alert', null,
               'Text assist: ' || v_cfg.alert_at_percent || ' % of the monthly budget used',
               'Spent ' || round(v_spent, 2)::text || ' of ' || round(v_cfg.monthly_budget_usd, 2)::text || ' USD this month.', v_dedupe
          from public.profiles p
         where p.role = 'admin' and p.is_active
           and not exists (select 1 from public.notifications n where n.user_id = p.id and n.dedupe_key = v_dedupe)
        on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null do nothing;
    end if;
    if v_cfg.hard_stop and v_spent >= v_cfg.monthly_budget_usd then
        if p_refuse then
            perform private.assist_refuse('budget_exhausted', 'RA429', 'The monthly text assist budget is used up',
                jsonb_build_object('reset_at', private.assist_month_start() + interval '1 month'));
        end if;
        return false;
    end if;
    return true;
end $$;

revoke all on function private.assist_refuse(text, text, text, jsonb), private.assist_is_int(jsonb, numeric, numeric),
    private.assist_day_start(), private.assist_month_start(),
    private.assist_limit_state(uuid, text, uuid), private.assist_limit_check(uuid, text, uuid), private.assist_budget_check(boolean),
    private.model_calls_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. report_assist_begin (format, crosscheck, name_match; draft in …500000)
-- ---------------------------------------------------------------------
-- Returns {assist_id, limits: {per_user_per_day, per_user_per_minute, per_case_per_day, max_input_chars}}
-- (crosscheck also names_allowed: false when name_match is over a limit or the budget is used up, so the rules
-- still run without the name check).
-- Format with a field: the field must be of the case template, assist_mode format, case editable.
-- Format without a field (sticky box): any status (only what the user typed is sent).
-- name_match: the edge function's internal name check inside a crosscheck (its own usage row and limits).
create or replace function public.report_assist_begin(p_case_id uuid, p_action text, p_field_key text default null,
                                                      p_judgement_id uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v_uid    uuid := (select auth.uid());
    v_case   public.cases;
    v_field  public.case_template_fields;
    v_id     uuid;
    v_names  boolean;
    v_limits jsonb;
begin
    if v_uid is null or not public.is_staff() then
        perform private.assist_refuse('forbidden', '42501', 'Only office staff can use text assist');
    end if;
    if p_action is null or p_action not in ('format', 'crosscheck', 'name_match') then
        perform private.assist_refuse('bad_request', '22023', 'Unknown assist action');
    end if;
    if p_case_id is null then
        perform private.assist_refuse('bad_request', '22023', 'A case is required');
    end if;
    select * into v_case from public.cases c where c.id = p_case_id;
    if not found or not private.can_manage_case(p_case_id) then
        perform private.assist_refuse('not_found', 'P0002', 'Case not found');
    end if;

    -- one user's requests are counted one at a time (limits hold under concurrent calls)
    perform pg_advisory_xact_lock(hashtextextended('report_assist:' || v_uid::text, 0));

    if p_action = 'format' and p_field_key is not null then
        select * into v_field from public.case_template_fields f
         where f.template_id = v_case.template_id and f.key = p_field_key;
        if not found then
            perform private.assist_refuse('not_found', 'P0002', 'Field not found');
        end if;
        if v_field.assist_mode <> 'format' or v_field.field_type <> 'long_text' then
            perform private.assist_refuse('not_formattable', '42501', 'This field has no Format action');
        end if;
        if not private.report_editable_status(v_case.status) then
            perform private.assist_refuse('report_locked', '55000', 'The report values are locked in this status');
        end if;
    end if;

    v_limits := private.assist_limit_check(v_uid, p_action, p_case_id);
    if p_action = 'crosscheck' then
        -- the rules always run; the name check only while name_match is within its limits and the budget
            v_names := private.assist_budget_check(false)
                       and coalesce((private.assist_limit_state(v_uid, 'name_match', p_case_id) ->> 'ok')::boolean, false);
    else
        perform private.assist_budget_check(true);
    end if;
    insert into public.model_calls (feature, case_id, user_id, field_key)
    values (p_action, p_case_id, v_uid, case when p_action = 'format' then p_field_key end) returning id into v_id;
    return jsonb_build_object('assist_id', v_id, 'limits', v_limits)
           || case when p_action = 'crosscheck' then jsonb_build_object('names_allowed', v_names) else '{}'::jsonb end;
end $$;

comment on function public.report_assist_begin(uuid, text, text, uuid) is
    'D65: checks staff, D44 scope, status, field assist_mode, the limits in assist_limits and the monthly budget, then '
    'begins a model_calls row; returns {assist_id, limits} (+ names_allowed for crosscheck, + draft_id for draft)';

revoke all on function public.report_assist_begin(uuid, text, text, uuid) from public, anon;
grant execute on function public.report_assist_begin(uuid, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 5. report_assist_finish (service role only)
-- ---------------------------------------------------------------------
-- p_result: {ok, provider, model, prompt_version, input_tokens, cached_tokens, cache_write_tokens, output_tokens,
--            cost_usd, latency_ms, error_code?, redactions, output_sha256?, evidence_refs?: [uuid]}
-- (name_verdicts from …300000, draft from …500000). Every evidence ref must be a file of the row's case.
create or replace function private.assist_finish_usage(p_row public.model_calls, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    v_refs jsonb := coalesce(p_result->'evidence_refs', '[]'::jsonb);
    v_int  text;
begin
    if p_result is null or jsonb_typeof(p_result) <> 'object' then
        raise exception 'The result must be a JSON object' using errcode = '22023';
    end if;
    if jsonb_typeof(p_result->'ok') is distinct from 'boolean' then
        raise exception 'result.ok must be true or false' using errcode = '22023';
    end if;
    foreach v_int in array array['input_tokens', 'cached_tokens', 'cache_write_tokens', 'output_tokens', 'latency_ms', 'redactions'] loop
        if p_result ? v_int and jsonb_typeof(p_result->v_int) <> 'null'
           and (jsonb_typeof(p_result->v_int) <> 'number' or (p_result->>v_int)::numeric < 0
                or (p_result->>v_int)::numeric <> trunc((p_result->>v_int)::numeric)
                or (p_result->>v_int)::numeric > 2000000000) then
            raise exception 'result.% must be a whole number of 0 or more', v_int using errcode = '22023';
        end if;
    end loop;
    if p_result ? 'cost_usd' and jsonb_typeof(p_result->'cost_usd') <> 'null'
       and (jsonb_typeof(p_result->'cost_usd') <> 'number' or (p_result->>'cost_usd')::numeric < 0
            or (p_result->>'cost_usd')::numeric > 1000) then
        raise exception 'result.cost_usd must be a number of 0 or more' using errcode = '22023';
    end if;
    if jsonb_typeof(v_refs) <> 'array' or jsonb_array_length(v_refs) > 2000 then
        raise exception 'result.evidence_refs must be a list of evidence ids' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_refs) r
                where jsonb_typeof(r) <> 'string'
                   or (r #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   or not exists (select 1 from public.evidence e
                                   where e.id = (r #>> '{}')::uuid and e.case_id = p_row.case_id)) then
        raise exception 'result.evidence_refs must be files of this case' using errcode = '22023';
    end if;

    update public.model_calls m
       set ok                 = (p_result->>'ok')::boolean,
           provider           = left(p_result->>'provider', 60),
           model              = left(p_result->>'model', 120),
           prompt_version     = left(p_result->>'prompt_version', 60),
           input_tokens       = (p_result->>'input_tokens')::int,
           cached_tokens      = (p_result->>'cached_tokens')::int,
           cache_write_tokens = (p_result->>'cache_write_tokens')::int,
           output_tokens      = (p_result->>'output_tokens')::int,
           cost_usd           = coalesce((p_result->>'cost_usd')::numeric, 0),
           latency_ms         = (p_result->>'latency_ms')::int,
           error_code         = p_result->>'error_code',
           redactions         = (p_result->>'redactions')::int,
           output_sha256      = p_result->>'output_sha256',
           evidence_refs      = (select coalesce(jsonb_agg(distinct r), '[]'::jsonb) from jsonb_array_elements(v_refs) r),
           finished_at        = now()
     where m.id = p_row.id;
end $$;
revoke all on function private.assist_finish_usage(public.model_calls, jsonb) from public, anon, authenticated;

create or replace function public.report_assist_finish(p_assist_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_row public.model_calls;
begin
    select * into v_row from public.model_calls m where m.id = p_assist_id for update;
    if not found then
        raise exception 'Unknown assist id' using errcode = 'P0002';
    end if;
    if v_row.finished_at is not null then
        raise exception 'This assist call is already finished' using errcode = '55000';
    end if;
    if p_result ? 'name_verdicts' or p_result ? 'draft' then
        raise exception 'result.% is not accepted for this call', case when p_result ? 'draft' then 'draft' else 'name_verdicts' end
            using errcode = '22023';
    end if;
    perform private.assist_finish_usage(v_row, p_result);
end $$;

comment on function public.report_assist_finish(uuid, jsonb) is
    'D65: records the outcome of one assist call (counts, cost, hashes, evidence ids); service role only; once per call';

revoke all on function public.report_assist_finish(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.report_assist_finish(uuid, jsonb) to service_role;
