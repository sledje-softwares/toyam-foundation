// Office employee tampers with records of her OWN case that design rules treat as records:
// insurer emails / attachments / intake extractions (raw intake), evidence core fields, case workflow columns.
// Seeded rows are changed and reverted immediately; deletes are tried only on rows the attacker created.
import { jwt, rest, log, short, TAG } from './lib.mjs';
const t = await jwt(process.env.WHO || 'office');
const RET = { Prefer: 'return=representation' };
const P = async (name, p) => { const r = await p; log(`${name.padEnd(44)} ${r.status} ${short(r.json, 220)}`); return r; };
const OWN_CASE = process.env.OWN_CASE || 'd0000000-0000-4000-8000-000000000105';
// 1. insurer email on own case: subject/body/from tamper + revert
const em = (await rest(t, 'GET', `emails?case_id=eq.${OWN_CASE}&select=id,subject,from_address,body_text,status&limit=1&subject=not.like.SECTEST*`)).json[0];
log('own-case email', short(em, 160));
if (em) {
  await P('PATCH email from/subject/body', rest(t, 'PATCH', `emails?id=eq.${em.id}`, { body: { subject: `${TAG} tampered`, from_address: 'ceo@insurer.example', body_text: TAG }, headers: RET }));
  await P('REVERT email', rest(t, 'PATCH', `emails?id=eq.${em.id}`, { body: { subject: em.subject, from_address: em.from_address, body_text: em.body_text }, headers: RET }));
}
// 2. attachments of own-case emails: storage_path / sha256 tamper + revert
const at = (await rest(t, 'GET', `email_attachments?select=id,sha256,storage_path,emails!inner(case_id)&emails.case_id=eq.${OWN_CASE}&limit=1`)).json[0];
if (at) {
  await P('PATCH attachment sha256', rest(t, 'PATCH', `email_attachments?id=eq.${at.id}`, { body: { sha256: '0'.repeat(64) }, headers: RET }));
  await P('REVERT attachment', rest(t, 'PATCH', `email_attachments?id=eq.${at.id}`, { body: { sha256: at.sha256 }, headers: RET }));
}
// 3. evidence core fields on own case (should be blocked by evidence_guard)
const ev = (await rest(t, 'GET', `evidence?case_id=eq.${OWN_CASE}&select=id,sha256,storage_path&limit=1`)).json[0];
await P('PATCH evidence sha256', rest(t, 'PATCH', `evidence?id=eq.${ev.id}`, { body: { sha256: '1'.repeat(64) }, headers: RET }));
await P('PATCH evidence storage_path', rest(t, 'PATCH', `evidence?id=eq.${ev.id}`, { body: { storage_path: 'x' }, headers: RET }));
await P('PATCH evidence server_received_at', rest(t, 'PATCH', `evidence?id=eq.${ev.id}`, { body: { server_received_at: '2020-01-01T00:00:00Z' }, headers: RET }));
await P('DELETE evidence', rest(t, 'DELETE', `evidence?id=eq.${ev.id}`, { headers: RET }));
// 4. deletes on rows the attacker created earlier (SECTEST emails)
const mine = (await rest(t, 'GET', `emails?subject=like.SECTEST*&select=id`)).json;
for (const m of mine) await P(`DELETE own SECTEST email ${m.id.slice(0, 8)}`, rest(t, 'DELETE', `emails?id=eq.${m.id}`, { headers: RET }));
// 5. intake extraction tamper (shared queue, case_id null)
const ix = (await rest(t, 'GET', `intake_extractions?case_id=is.null&select=*&limit=1`)).json[0];
if (ix) {
  log('extraction cols', Object.keys(ix).join(','));
  await P('PATCH extraction status', rest(t, 'PATCH', `intake_extractions?id=eq.${ix.id}`, { body: { status: ix.status }, headers: RET }));
}
// 6. case workflow columns (template / insurer / claim type / orchestrator) — change then revert
const c = (await rest(t, 'GET', `cases?id=eq.${OWN_CASE}&select=template_id,insurer_id,claim_type,orchestrator_id,status`)).json[0];
await P('PATCH case orchestrator_id/claim_type', rest(t, 'PATCH', `cases?id=eq.${OWN_CASE}`, { body: { orchestrator_id: null, claim_type: 'health' }, headers: RET }).then(r => ({ status: r.status, json: r.json?.[0] ? { claim_type: r.json[0].claim_type, orchestrator_id: r.json[0].orchestrator_id } : r.json })));
await P('PATCH case status -> cancelled', rest(t, 'PATCH', `cases?id=eq.${OWN_CASE}`, { body: { status: 'cancelled' }, headers: RET }).then(r => ({ status: r.status, json: r.json?.[0]?.status ?? r.json })));
await P('REVERT case', rest(t, 'PATCH', `cases?id=eq.${OWN_CASE}`, { body: c, headers: RET }).then(r => ({ status: r.status, json: r.json?.[0]?.status ?? r.json })));
