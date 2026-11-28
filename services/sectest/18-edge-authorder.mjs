// Edge functions with well-formed bodies: is the caller checked before work is done?
// Uses random ids (nothing exists), so no side effect is possible.
import { URL_, ANON, USERS, jwt, log, short, TARGET } from './lib.mjs';
const u = USERS.field2;
const s = await (await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ password: u.password, email: u.email }) })).json();
await fetch(`${URL_}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${s.access_token}` } });
const field = await jwt('field2');
const id = crypto.randomUUID();
const calls = [
  ['evidence-view', { evidence_ids: [id] }], ['report-generate', { case_id: id }],
  ['report-send', { action: 'mode' }], ['report-send', { action: 'send', id }], ['report-send', { action: 'sweep' }],
  ['admin-users', { action: 'list' }],
];
for (const [fn, body] of calls) {
  const out = [];
  for (const [n, t] of [['none', null], ['anon', ANON], ['signed-out', s.access_token], ['field', field]]) {
    const r = await fetch(`${URL_}/functions/v1/${fn}`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) });
    out.push(`${n}=${r.status}:${short((await r.text()).replace(/\s+/g, ' '), 90)}`);
  }
  log(`${fn} ${JSON.stringify(body)}\n   ${out.join('\n   ')}`);
}
