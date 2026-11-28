// Forged / altered JWTs against PostgREST, Storage and Auth (/user). All should be 401/403 or anon-level.
import { createHmac } from 'node:crypto';
import { jwt, signIn, URL_, ANON, log, short, TARGET } from './lib.mjs';
const real = await jwt('field2');
const [h, p] = real.split('.');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = (s) => JSON.parse(Buffer.from(s, 'base64url').toString());
const header = dec(h), payload = dec(p);
log(TARGET, 'real header', JSON.stringify(header), 'claims', Object.keys(payload).join(','));
const now = Math.floor(Date.now() / 1000);
const escalated = { ...payload, role: 'service_role', app_metadata: { ...payload.app_metadata, role: 'admin' }, user_metadata: { role: 'admin' } };
const hs = (hdr, pl, key) => { const a = `${b64(hdr)}.${b64(pl)}`; return `${a}.${createHmac('sha256', key).update(a).digest('base64url')}`; };
const cases = {
  'alg none (escalated)': `${b64({ alg: 'none', typ: 'JWT' })}.${b64(escalated)}.`,
  'alg none no-dot': `${b64({ alg: 'none', typ: 'JWT' })}.${b64(escalated)}`,
  'real sig, payload role=service_role': `${b64(header)}.${b64(escalated)}.${real.split('.')[2]}`,
  'real sig, sub=other user': `${b64(header)}.${b64({ ...payload, sub: 'a0000000-0000-4000-8000-000000000001' })}.${real.split('.')[2]}`,
  'HS256 key=anon key (alg confusion)': hs({ alg: 'HS256', typ: 'JWT' }, escalated, ANON),
  'HS256 key=wrong secret': hs({ alg: 'HS256', typ: 'JWT' }, escalated, 'not-the-secret-not-the-secret-123456'),
  'HS256 key=local default secret': hs({ alg: 'HS256', typ: 'JWT' }, { ...escalated, exp: now + 600 }, 'super-secret-jwt-token-with-at-least-32-characters-long'),
  'expired-claim edit (real sig)': `${b64(header)}.${b64({ ...payload, exp: now + 10 * 86400 })}.${real.split('.')[2]}`,
  'kid header removed': `${b64({ alg: header.alg, typ: 'JWT' })}.${p}.${real.split('.')[2]}`,
};
for (const [name, tok] of Object.entries(cases)) {
  const r1 = await fetch(`${URL_}/rest/v1/profiles?select=id,role&limit=3`, { headers: { apikey: ANON, authorization: `Bearer ${tok}` } });
  const r2 = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, authorization: `Bearer ${tok}` } });
  const r3 = await fetch(`${URL_}/storage/v1/bucket`, { headers: { apikey: ANON, authorization: `Bearer ${tok}` } });
  log(`${name.padEnd(40)} rest ${r1.status} ${short(await r1.text(), 90)} | auth ${r2.status} | storage-buckets ${r3.status} ${short(await r3.text(), 60)}`);
}
// apikey-only escalation: forged token sent as apikey too
const r = await fetch(`${URL_}/rest/v1/profiles?select=id&limit=1`, { headers: { apikey: cases['HS256 key=anon key (alg confusion)'] } });
log('forged as apikey', r.status, short(await r.text(), 100));
