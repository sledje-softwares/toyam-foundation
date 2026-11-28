// SEC: office employee changes cases.status (and other workflow columns) directly via PostgREST,
// bypassing approval (D47/report_approvals) and the submitted-case rules (D46).
// Usage: WHO=office2 CASE=<case uuid> TO=office_review [REVERT=submitted] [EXTRA='{"due_at":"..."}']
import { jwt, rest, log, short } from './lib.mjs';
const who = process.env.WHO || 'office2';
const caseId = process.env.CASE || 'd0000000-0000-4000-8000-000000000107'; // INV-2026-000010 submitted, Neel
const to = process.env.TO || 'office_review';
const t = await jwt(who);
const before = await rest(t, 'GET', `cases?id=eq.${caseId}&select=case_ref,status,due_at,received_at,template_id`);
log('before', short(before.json));
const body = { status: to, ...(process.env.EXTRA ? JSON.parse(process.env.EXTRA) : {}) };
const r = await rest(t, 'PATCH', `cases?id=eq.${caseId}`, { body, headers: { Prefer: 'return=representation' } });
log('PATCH', JSON.stringify(body), '->', r.status, short(r.json, 400));
if (process.env.REVERT) {
  const rv = await rest(t, 'PATCH', `cases?id=eq.${caseId}`, { body: { status: process.env.REVERT, ...(process.env.REVERT_EXTRA ? JSON.parse(process.env.REVERT_EXTRA) : {}) }, headers: { Prefer: 'return=representation' } });
  log('REVERT ->', rv.status, short(rv.json, 200));
}
