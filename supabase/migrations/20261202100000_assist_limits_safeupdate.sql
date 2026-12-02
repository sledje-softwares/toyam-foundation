-- =====================================================================
-- Fix (2026-12-02): load_assist_limits() failed on hosted with 21000 "DELETE requires a WHERE clause".
-- Requests through the API (PostgREST) run with the `safeupdate` extension loaded, which refuses a DELETE / UPDATE
-- without a WHERE clause, also inside functions. The local stack's direct psql connection does not load it, so
-- pgTAP never saw it. Same function as 20261130100000; only `delete from public.assist_limits` gains `where true`.
-- Pinned by supabase/tests/55_assist_limits_safeupdate.test.sql.
-- =====================================================================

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

    delete from public.assist_limits where true;   -- safeupdate (API requests) refuses a DELETE without WHERE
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
