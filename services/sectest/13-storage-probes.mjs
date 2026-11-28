// Storage per role: list buckets/objects, uploads to paths that should be refused.
// Uploads that should be refused only; a success is a finding (and a write: logged).
import { jwt, URL_, ANON, log, short, TARGET, TAG } from './lib.mjs';
const OWN = process.env.OWN_CASE || 'd0000000-0000-4000-8000-000000000105';
const OTHER = process.env.OTHER_CASE || 'd0000000-0000-4000-8000-000000000106';
const H = (t) => ({ apikey: ANON, ...(t ? { authorization: `Bearer ${t}` } : {}) });
for (const who of (process.env.ROLES || 'anon field2 office').split(' ')) {
  const t = who === 'anon' ? null : await jwt(who);
  const b = await fetch(`${URL_}/storage/v1/bucket`, { headers: H(t) });
  log(`${TARGET} ${who} buckets ${b.status} ${short(await b.text(), 120)}`);
  for (const bucket of ['email-raw', 'reports', 'report-templates']) {
    for (const prefix of ['', 'emails', 'cases', `cases/${OTHER}`]) {
      const r = await fetch(`${URL_}/storage/v1/object/list/${bucket}`, { method: 'POST', headers: { ...H(t), 'content-type': 'application/json' }, body: JSON.stringify({ prefix, limit: 100 }) });
      const j = await r.json().catch(() => null);
      if (Array.isArray(j) && j.length) log(`  list ${bucket}/${prefix || '<root>'} ${r.status} ${j.length} entries e.g. ${short(j.map((x) => x.name).slice(0, 3), 160)}`);
      else if (!Array.isArray(j)) log(`  list ${bucket}/${prefix} ${r.status} ${short(j, 100)}`);
    }
  }
  if (process.env.NO_UPLOAD) continue;
  for (const [bucket, path] of [['email-raw', `emails/${TAG}.pdf`], ['report-templates', `${TAG}/x.pdf`], ['reports', `cases/${OTHER}/${TAG}.pdf`], ['reports', `cases/${OWN}/../${OTHER}/${TAG}.pdf`], ['reports', `${OTHER}/${crypto.randomUUID()}/report.pdf`], ['reports', `cases/${OWN.toUpperCase()}/${TAG}.pdf`]]) {
    const r = await fetch(`${URL_}/storage/v1/object/${bucket}/${path}`, { method: 'POST', headers: { ...H(t), 'content-type': 'application/pdf' }, body: `%PDF-1.4 ${TAG}` });
    log(`  upload ${bucket}/${path.padEnd(80)} ${r.status} ${short(await r.text(), 110)}`);
  }
}
