// (a) access token reuse after sign-out; (b) MODE=deactivate (local): what an inactive profile
// (= a deactivated operator, or a user created by open sign-up: role field, is_active false) can still read/do.
import { URL_, ANON, USERS, rest, rpc, jwt, log, short, TARGET } from './lib.mjs';
const who = process.env.WHO || 'field2';
async function freshSession() {
  const u = USERS[who]; const body = { password: u.password || 'DevPassw0rd!', ...(u.email ? { email: u.email } : { phone: u.phone }) };
  return (await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
}
const s = await freshSession();
const t = s.access_token;
log(TARGET, 'before logout cases', (await rest(t, 'GET', 'cases?select=id')).json.length);
const lo = await fetch(`${URL_}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${t}` } });
log('logout', lo.status);
const after = await rest(t, 'GET', 'cases?select=id');
log('after logout: REST cases', after.status, Array.isArray(after.json) ? after.json.length + ' rows' : short(after.json));
const au = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, authorization: `Bearer ${t}` } });
log('after logout: /auth/v1/user', au.status);
const rf = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }) });
log('after logout: refresh', rf.status);
const st = await fetch(`${URL_}/storage/v1/object/list/email-raw`, { method: 'POST', headers: { apikey: ANON, authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: '{"prefix":""}' });
log('after logout: storage list', st.status);

if (process.env.MODE === 'deactivate' && TARGET === 'local') {
  const admin = await jwt('admin');
  const target = (await (await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, authorization: `Bearer ${(await freshSession()).access_token}` } })).json()).id;
  const tok = (await freshSession()).access_token;
  log('deactivate', (await rest(admin, 'PATCH', `profiles?id=eq.${target}`, { body: { is_active: false }, headers: { Prefer: 'return=representation' } })).status);
  for (const r of ['cases', 'tasks', 'case_messages', 'evidence', 'notifications', 'profiles', 'case_thread_reads', 'device_tokens', 'evidence_comments', 'processing_jobs', 'v_field_evidence_labels', 'device_outbox_status'])
    { const x = await rest(tok, 'GET', `${r}?select=*`); log(`  inactive reads ${r.padEnd(24)} ${x.status} ${Array.isArray(x.json) ? x.json.length : short(x.json, 80)}`); }
  for (const [fn, a] of [['field_case_list', {}], ['set_availability', { p_user_id: target, p_availability: 'available', p_until: null }], ['case_thread_state', { p_case_id: 'd0000000-0000-4000-8000-000000000103' }], ['register_field_device', { p_device_id: crypto.randomUUID(), p_secret_sha256: 'b'.repeat(64), p_platform: 'android' }]])
    { const x = await rpc(tok, fn, a); log(`  inactive rpc ${fn.padEnd(26)} ${x.status} ${short(x.json, 120)}`); }
  const s2 = await freshSession(); log('sign-in while inactive', s2.access_token ? 'TOKEN ISSUED' : short(s2));
  log('reactivate', (await rest(admin, 'PATCH', `profiles?id=eq.${target}`, { body: { is_active: true }, headers: { Prefer: 'return=representation' } })).status);
}
