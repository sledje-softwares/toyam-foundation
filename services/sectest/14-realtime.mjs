// Realtime: a field operator subscribes to every published table without filters and also to
// private/public broadcast topics; staff then write a staff-only note on HIS case, a message on
// ANOTHER case and a human label on his case's file. Report every payload the operator receives.
import { createClient } from '@supabase/supabase-js';
import { URL_, ANON, jwt, rpc, log, short, TAG, TARGET } from './lib.mjs';
const spy = process.env.SPY || 'field1';
const OWN_CASE = process.env.SPY_CASE || 'd0000000-0000-4000-8000-000000000002';
const OTHER_CASE = process.env.OTHER_CASE || 'd0000000-0000-4000-8000-000000000103';
const spyTok = spy === 'anon' ? ANON : await jwt(spy);
const sb = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
await sb.realtime.setAuth(spyTok);
const got = [];
const ch = sb.channel('sectest-spy');
for (const table of ['case_messages', 'evidence_comments', 'evidence_labels', 'notifications', 'case_field_values'])
  ch.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => got.push({ table, type: p.eventType, row: Object.keys(p.new || {}).length ? p.new : p }));
ch.on('system', {}, (p) => log('system', short(p, 200)));
await new Promise((res) => ch.subscribe((s, e) => { log('subscribe', s, e?.message || ''); if (s === 'SUBSCRIBED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') res(); }));
const sb2 = createClient(URL_, ANON, { accessToken: async () => spyTok });
const priv = sb2.channel(`case:${OTHER_CASE}`, { config: { private: true } });
priv.on('broadcast', { event: '*' }, (p) => got.push({ broadcast: true, p }));
await new Promise((res) => priv.subscribe((s, e) => { log('private broadcast subscribe', s, e?.message || ''); if (s !== 'CLOSED') res(); }));
await new Promise((r) => setTimeout(r, 5000));
if (TARGET === 'local' || process.env.ALLOW_WRITES) {
  const uma = await jwt(process.env.STAFF_OWN || 'office');
  const neel = await jwt(process.env.STAFF_OTHER || 'office2');
  log('staff note on spy case', (await rpc(uma, 'post_staff_note', { p_case_id: OWN_CASE, p_client_message_id: crypto.randomUUID(), p_body: `${TAG} staff-only note`, p_reply_to: null })).status);
  log('POSITIVE CONTROL: normal message on spy case', (await rpc(uma, 'post_thread_message', { p_case_id: OWN_CASE, p_client_message_id: crypto.randomUUID(), p_kind: 'text', p_body: `${TAG} visible to operator`, p_task_id: null, p_reply_to: null, p_items: [] })).status);
  log('message on other case', (await rpc(neel, 'post_thread_message', { p_case_id: OTHER_CASE, p_client_message_id: crypto.randomUUID(), p_kind: 'text', p_body: `${TAG} other case msg`, p_task_id: null, p_reply_to: null, p_items: [] })).status);
}
await new Promise((r) => setTimeout(r, 4000));
log(`payloads received by ${spy}: ${got.length}`);
for (const g of got) log('  ', g.table || 'broadcast', g.type || '', short(g.row || g.p, 260));
await sb.removeAllChannels(); await sb2.removeAllChannels();
process.exit(0);
