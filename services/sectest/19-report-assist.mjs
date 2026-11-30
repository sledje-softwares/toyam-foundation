// report-assist (P2 WP7b, docs/15-security-findings/H-phase2-assist.md): caller checks, input caps, judgement guard,
// refs, limits and the budget, against a running `report-assist` (TARGET=local default).
//
//   node services/sectest/19-report-assist.mjs            local stack, needs `supabase functions serve` with
//                                                         TEXT_ASSIST_PROVIDER=stub (no model is called)
//   TARGET=hosted node …                                  read-only probes only (P1, P2, P5): refused calls write nothing
//
// Local probes P3, P4, P6 and P7 write rows (a judgement, report_drafts / model_calls rows, ~21 refused-or-stub format
// rows for the office user this minute). P7 loads a 0.01 USD budget, finishes one usage row at 0.02 USD with the
// service role, expects budget_exhausted, then reloads config/assist-limits.yaml (the 0.02 USD stays in this month's
// local spend; `db reset` clears it). Never point P3/P4/P6/P7 at hosted.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { URL_, ANON, TARGET, TAG, jwt, rest, rpc, log, short } from './lib.mjs';

const FN = `${URL_}/functions/v1/report-assist`;
const LOCAL = TARGET === 'local';
let failures = 0;
const check = (id, ok, what, detail = '') => {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'} ${id} ${what}${detail ? `  (${detail})` : ''}`);
};

async function call(token, body, { raw, headers = {} } = {}) {
  const r = await fetch(FN, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? JSON.stringify(body),
  });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, headers: r.headers, code: json?.error?.code };
}

// Is the function served at all?
{
  const office = await jwt('office');
  const r = await call(office, { action: 'nope', case_id: crypto.randomUUID() });
  if (r.status !== 400) {
    log(`report-assist is not served at ${FN} (got ${r.status} ${short(r.json, 120)}). Start it with \`supabase functions serve\` (TEXT_ASSIST_PROVIDER=stub) and rerun.`);
    process.exit(2);
  }
}

const tokens = { office: await jwt('office'), office2: await jwt('office2'), field1: await jwt('field1') };
async function caseOf(who, ref) {
  const r = await rest(tokens[who], 'GET', `cases?case_ref=eq.${ref}&select=id,template_id,status`);
  return Array.isArray(r.json) ? r.json[0] : undefined;
}
// Seed: INV-2026-000008 is Uma's (office) in office_review; INV-2026-000006 is Neel's (office2); field1 holds tasks on 7.
const mine = await caseOf('office', 'INV-2026-000008');
const neels = await caseOf('office2', 'INV-2026-000006');
const fieldCase = await caseOf('office', 'INV-2026-000007');
if (!mine || !neels || !fieldCase) {
  log('seed cases INV-2026-000006 / 7 / 8 not found (local seed expected)');
  process.exit(2);
}
const fmtField = await rest(tokens.office, 'GET', `case_template_fields?template_id=eq.${mine.template_id}&assist_mode=eq.format&select=key&limit=1`);
const fieldKey = fmtField.json?.[0]?.key;

// P1 field user refused (rule 4): every action, on a case where the operator holds a task.
for (const body of [
  { action: 'format', case_id: fieldCase.id, text: 'test', source: 'box' },
  { action: 'crosscheck', case_id: fieldCase.id },
  { action: 'draft', case_id: fieldCase.id, judgement_id: crypto.randomUUID() },
]) {
  const r = await call(tokens.field1, body);
  check('P1', r.status === 403 && r.code === 'forbidden', `field user refused: ${body.action}`, `${r.status} ${r.code}`);
}
{
  const r = await call(ANON, { action: 'crosscheck', case_id: mine.id });
  check('P1', r.status === 401, 'anon key as bearer refused', `${r.status} ${r.code ?? short(r.json, 60)}`);
}

// P2 office user out of scope (D44): Uma on Neel's case.
for (const body of [
  { action: 'format', case_id: neels.id, text: 'test', source: 'box' },
  { action: 'crosscheck', case_id: neels.id },
  { action: 'draft', case_id: neels.id, judgement_id: crypto.randomUUID() },
]) {
  const r = await call(tokens.office, body);
  check('P2', r.status === 403 || r.status === 404, `out-of-scope office refused: ${body.action}`, `${r.status} ${r.code}`);
}

// P5 oversized input: text over format.max_input_chars, body over 32 KB, a chunked body over 32 KB, no begin needed.
{
  const t = await call(tokens.office, { action: 'format', case_id: mine.id, text: 'x'.repeat(8_001), source: 'box' });
  check('P5', t.status === 413 && t.code === 'too_large', 'format text over 8 000 characters', `${t.status} ${t.code}`);
  const b = await call(tokens.office, { action: 'crosscheck', case_id: mine.id, pad: 'x'.repeat(40_000) });
  check('P5', b.status === 413, 'body over 32 KB', `${b.status} ${b.code}`);
  const chunks = [new TextEncoder().encode(JSON.stringify({ action: 'crosscheck', case_id: mine.id, pad: 'x'.repeat(200_000) }))];
  const stream = new ReadableStream({ pull(c) { const x = chunks.shift(); if (x) c.enqueue(x); else c.close(); } });
  const r = await fetch(FN, {
    method: 'POST', duplex: 'half', body: stream,
    headers: { apikey: ANON, authorization: `Bearer ${tokens.office}`, 'content-type': 'application/json' },
  });
  check('P5', r.status === 413, 'chunked body over 32 KB (no Content-Length)', `${r.status}`);
}

if (!LOCAL) {
  log(`TARGET=${TARGET}: write probes P3, P4, P6, P7 skipped. ${failures} failure(s).`);
  process.exit(failures ? 1 : 0);
}

// P3 a draft that contradicts the judgement fails (stub honours [stub:contradict]); P4 refs only to this case's files.
{
  const tpl = await rest(tokens.office, 'GET', `case_templates?id=eq.${mine.template_id}&select=judgement`);
  const outcome = tpl.json?.[0]?.judgement?.outcomes?.[0]?.key;
  async function draftWith(notes) {
    const j = await rpc(tokens.office, 'record_case_judgement', { p_case_id: mine.id, p_outcome_key: outcome, p_notes: `${TAG} ${notes}` });
    if (j.status !== 200) return { error: `judgement ${j.status} ${short(j.json, 120)}` };
    const r = await call(tokens.office, { action: 'draft', case_id: mine.id, judgement_id: j.json });
    if (r.status !== 202) return { error: `draft ${r.status} ${r.code}` };
    for (let i = 0; i < 60; i++) {
      const d = await rest(tokens.office, 'GET', `report_drafts?id=eq.${r.json.draft_id}&select=status,error_code,output`);
      const row = d.json?.[0];
      if (row && (row.status === 'done' || row.status === 'failed')) return row;
      await new Promise((res) => setTimeout(res, 500));
    }
    return { error: 'draft did not finish in 30 s' };
  }
  if (!outcome) check('P3', false, 'template has no judgement outcomes');
  else {
    const bad = await draftWith('Probe: contradicting draft [stub:contradict]');
    check('P3', bad.status === 'failed' && bad.error_code === 'contradicts_judgement', 'contradicting draft is refused server-side', bad.error ?? `${bad.status} ${bad.error_code}`);
    const good = await draftWith('Probe: normal stub draft');
    if (good.status !== 'done') check('P4', false, 'stub draft finished', good.error ?? `${good.status} ${good.error_code}`);
    else {
      const ids = [...new Set([...(good.output.fields ?? []).flatMap((f) => (f.refs ?? []).map((x) => x.evidence_id)), ...(good.output.photos ?? []).map((p) => p.evidence_id)])];
      const ev = ids.length ? await rest(tokens.office, 'GET', `evidence?id=in.(${ids.join(',')})&select=id,case_id,withdrawn_at,relevance`) : { json: [] };
      const rows = Array.isArray(ev.json) ? ev.json : [];
      const okRefs = rows.length === ids.length && rows.every((e) => e.case_id === mine.id && !e.withdrawn_at && e.relevance !== 'not_relevant');
      check('P4', okRefs, 'draft refs / photos only name usable files of this case', `${ids.length} refs`);
    }
  }
}

// P6 over the per-minute limit → 429 rate_limited with Retry-After (format: 20 per user per minute, stub costs 0).
{
  let hit = null;
  for (let i = 0; i < 25 && !hit; i++) {
    const r = await call(tokens.office, fieldKey
      ? { action: 'format', case_id: mine.id, field_key: fieldKey, text: 'probe text', source: 'field' }
      : { action: 'format', case_id: mine.id, text: 'probe text', source: 'box' });
    if (r.status === 429) hit = r;
  }
  check('P6', !!hit && hit.code === 'rate_limited' && /^\d+$/.test(hit.headers.get('retry-after') ?? ''), 'over-limit → 429 rate_limited + Retry-After',
    hit ? `${hit.code} retry-after=${hit.headers.get('retry-after')} limit=${hit.json.error.limit}` : 'no 429 after 25 calls');
}

// P7 budget used up → 429 budget_exhausted (service role: tiny budget, one costed row, then the YAML is reloaded).
{
  const env = execSync('npx -y supabase@3.1.0 status -o env 2>/dev/null', { cwd: new URL('../..', import.meta.url).pathname, encoding: 'utf8' });
  const service = (env.match(/^SERVICE_ROLE_KEY="(.*)"$/m) || [])[1];
  const cfg = parse(readFileSync(new URL('../../config/assist-limits.yaml', import.meta.url), 'utf8'));
  const svc = (fn, args) => fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: service, authorization: `Bearer ${service}`, 'content-type': 'application/json' }, body: JSON.stringify(args),
  });
  try {
    await svc('load_assist_limits', { p_config: { ...cfg, monthly_budget_usd: 0.01, hard_stop: true } });
    const b = await rpc(tokens.office2, 'report_assist_begin', { p_case_id: neels.id, p_action: 'crosscheck', p_field_key: null, p_judgement_id: null });
    const id = b.json?.assist_id;
    if (id) {
      await svc('report_assist_finish', { p_assist_id: id, p_result: { ok: true, provider: 'stub', model: 'stub', prompt_version: TAG, input_tokens: 1, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 1, cost_usd: 0.02, latency_ms: 1, redactions: 0 } });
    }
    const r = await call(tokens.office, { action: 'format', case_id: mine.id, text: 'probe text', source: 'box' });
    check('P7', r.status === 429 && r.code === 'budget_exhausted', 'budget used up → 429 budget_exhausted', `${r.status} ${r.code}${id ? '' : ` (begin ${b.status} ${short(b.json, 80)})`}`);
    const c = await call(tokens.office2, { action: 'crosscheck', case_id: neels.id });
    check('P7', c.status === 200 && (c.json.names?.asked ?? 0) === 0, 'crosscheck still answers without the name check', `${c.status} ${short(c.json.names)}`);
  } finally {
    const back = await svc('load_assist_limits', { p_config: cfg });
    log(`restored config/assist-limits.yaml: ${back.status}`);
  }
}

log(`${failures} failure(s).`);
process.exit(failures ? 1 : 0);
