// Non-exposed schemas via Accept-Profile, GraphQL introspection, OpenAPI exposure, per role.
import { jwt, rest, URL_, ANON, log, short, TARGET } from './lib.mjs';
for (const who of ['anon', 'field2', 'office']) {
  const t = who === 'anon' ? null : await jwt(who);
  for (const [schema, rel] of [['private', 'app_secrets'], ['private', 'rpc/current_user_role'], ['auth', 'users'], ['storage', 'objects'], ['storage', 'buckets'], ['graphql_public', 'rpc/graphql'], ['extensions', 'pg_stat_statements'], ['vault', 'decrypted_secrets'], ['cron', 'job'], ['realtime', 'messages']]) {
    const r = await rest(t, rel.startsWith('rpc/') ? 'POST' : 'GET', `${rel}${rel.startsWith('rpc/') ? '' : '?limit=1'}`, { profile: schema, body: rel.startsWith('rpc/') ? {} : undefined });
    log(`${TARGET} ${who.padEnd(7)} ${schema}.${rel.padEnd(22)} ${r.status} ${short(r.json, 110)}`);
  }
  const g = await fetch(`${URL_}/graphql/v1`, { method: 'POST', headers: { apikey: ANON, ...(t ? { authorization: `Bearer ${t}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ __schema { queryType { fields { name } } } }' }) });
  const gj = await g.json();
  log(`${TARGET} ${who.padEnd(7)} graphql introspection ${g.status} fields=${gj?.data?.__schema?.queryType?.fields?.length ?? short(gj, 120)}`);
  const o = await fetch(`${URL_}/rest/v1/`, { headers: { apikey: ANON, ...(t ? { authorization: `Bearer ${t}` } : {}) } });
  const oj = await o.text();
  log(`${TARGET} ${who.padEnd(7)} openapi ${o.status} paths=${(() => { try { return Object.keys(JSON.parse(oj).paths).length; } catch { return short(oj, 80); } })()}`);
}
