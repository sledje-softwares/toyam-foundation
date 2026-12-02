-- 20261202100000: API requests (PostgREST) run with the `safeupdate` extension, which refuses DELETE / UPDATE without a
-- WHERE clause, also inside functions. The test runner connects as postgres and cannot load it (access to the
-- library is not allowed), so this file pins the source instead: no function in public / private has a bare
-- `delete from <table>;` or an `update <table> set ...;` without WHERE. The behaviour itself was checked through the
-- local API (load_assist_limits with a changed config: 21000 before, changed:true after). Rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select ok((select prosrc ~ 'delete from public\.assist_limits where true' from pg_proc
            where oid = 'public.load_assist_limits(jsonb)'::regprocedure),
    '[1] load_assist_limits clears the limits with a WHERE clause');

select is((select coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by 1), '')
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private') and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
              and p.prosrc ~* '\mdelete\s+from\s+[a-z_.]+\s*;'),
    '', '[2] no plpgsql function in public / private has a DELETE without WHERE');

select is((select coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by 1), '')
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private') and p.prolang in (select oid from pg_language where lanname in ('plpgsql', 'sql'))
              and p.prosrc ~* '\mupdate\s+[a-z_.]+(\s+[a-z_]+)?\s+set\s[^;]*;'
              and not p.prosrc ~* '\mupdate\s+[a-z_.]+(\s+[a-z_]+)?\s+set\s[^;]*\mwhere\M[^;]*;'),
    '', '[3] no function in public / private has an UPDATE without WHERE');

select * from finish();
rollback;
