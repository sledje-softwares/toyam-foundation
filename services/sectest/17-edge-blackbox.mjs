// Edge functions, black box: no auth, anon key as bearer, forged alg:none token, signed-out token.
// Bodies are empty / invalid so nothing is processed even if a check were missing.
import { URL_, ANON, USERS, log, short, TARGET } from './lib.mjs';
const u = USERS.field2;
const s = await (await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ password: u.password || 'DevPassw0rd!', ...(u.email ? { email: u.email } : { phone: u.phone }) }) })).json();
const p = JSON.parse(Buffer.from(s.access_token.split('.')[1], 'base64url'));
log(TARGET, 'access token lifetime (s):', p.exp - p.iat);
await fetch(`${URL_}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${s.access_token}` } });
const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ ...p, role: 'service_role', app_metadata: { role: 'admin' } })).toString('base64url')}.`;
const tokens = { 'no auth': null, 'anon as bearer': ANON, 'alg none': none, 'signed-out user jwt': s.access_token };
for (const fn of ['intake', 'admin-users', 'field-drain', 'evidence-upload', 'evidence-view', 'report-generate', 'report-send']) {
  const row = [];
  for (const [name, t] of Object.entries(tokens)) {
    const r = await fetch(`${URL_}/functions/v1/${fn}`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: '{}' });
    row.push(`${name}=${r.status}:${short((await r.text()).replace(/\s+/g, ' '), 70)}`);
  }
  log(`${fn}\n   ${row.join('\n   ')}`);
}
