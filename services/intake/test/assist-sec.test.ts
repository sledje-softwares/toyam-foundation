// P2 WP7b security review of report-assist and _shared/assist (docs/15-security-findings/H-phase2-assist.md).
// One describe per finding (SEC-AS-n); each test failed before its fix.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { foldForIds, hasIdNumber, REDACTED, redactIds } from '../../../supabase/functions/_shared/assist/redact.ts';
import { buildBundle } from '../../../supabase/functions/_shared/assist/bundle.ts';
import { buildCheckInputs, identifierCandidates, MAX_OCR_VALUES_PER_GROUP } from '../../../supabase/functions/_shared/assist/checks.ts';
import { buildFiles } from '../../../supabase/functions/_shared/assist/context.ts';
import { crosscheck } from '../../../supabase/functions/_shared/crosscheck/index.ts';
import { validateDraft, type ValidateInput } from '../../../supabase/functions/_shared/assist/draft-validate.ts';
import { handleReportAssist, MAX_BODY_BYTES, readBodyCapped } from '../../../supabase/functions/_shared/assist/handler.ts';
import { cleanBaseUrl, isLocalStack, readAssistConfig } from '../../../supabase/functions/_shared/assist/config.ts';
import { createAdapter } from '../../../supabase/functions/_shared/assist/adapter.ts';
import { runDraft, type PreparedDraft } from '../../../supabase/functions/_shared/assist/draft.ts';
import type { TextAdapter, TextRequest } from '../../../supabase/functions/_shared/assist/provider.ts';
import { anthropicOk, ASSIST, CASE, deferred, fakeFetch, fakeGateway, fileModels, JUDGEMENT, judgementRow, suggestionRows, templateModel } from './assist-helpers.ts';

const tpl = templateModel();
const repudiate = tpl.judgement!.outcomes.find((o) => o.key === 'repudiate')!;
const extraction = { insurer_claim_no: 'CLM/2026/0001', reg_number: 'MH-12-AB-1234' };
function vin(): ValidateInput {
  const b = buildBundle({
    template: tpl, files: fileModels(), extraction, checklist: [], findings: [], openTasks: [],
    judgement: { id: JUDGEMENT, outcome: repudiate, notes: judgementRow.notes },
  });
  assert.ok(b.ok);
  return { template: tpl, outcome: repudiate, handles: b.bundle.handles, identifiers: identifierCandidates(tpl, extraction, suggestionRows), context: b.bundle.context };
}
const answer = (fields: unknown[]) => JSON.stringify({ fields, photos: [], gaps: [] });

describe('SEC-AS-1 redaction: separators, scripts and case', () => {
  const aadhaar = [
    ['no-break spaces', '2345\u00A06789\u00A00123'],
    ['narrow no-break spaces', '2345\u202F6789\u202F0123'],
    ['zero-width spaces', '2345\u200B6789\u200B0123'],
    ['soft hyphens', '2345\u00AD6789\u00AD0123'],
    ['en dashes with spaces', '2345 \u2013 6789 \u2013 0123'],
    ['minus signs', '2345\u22126789\u22120123'],
    ['slashes', '2345/6789/0123'],
    ['underscores', '2345_6789_0123'],
    ['tabs', '2345\t6789\t0123'],
    ['Gujarati digits', '૨૩૪૫ ૬૭૮૯ ૦૧૨૩'],
    ['Bengali digits', '২৩৪৫ ৬৭৮৯ ০১২৩'],
    ['Tamil digits', '௨௩௪௫ ௬௭௮௯ ௦௧௨௩'],
    ['fullwidth digits', '２３４５ ６７８９ ０１２３'],
    ['mixed scripts', '२३४५ 6789 ০১২৩'],
  ];
  for (const [what, n] of aadhaar) {
    it(`removes an Aadhaar number written with ${what}`, () => {
      const r = redactIds(`Aadhaar of the insured: ${n}, verified.`);
      assert.equal(r.count, 1, what);
      assert.equal(r.text, `Aadhaar of the insured: ${REDACTED}, verified.`, what);
    });
  }
  it('removes a VID with spaced dashes or several separators whole', () => {
    for (const v of ['9123 \u2013 4567 \u2013 8901 \u2013 2345', '9123\u00A04567\u00A08901\u00A02345', '9123/4567/8901/2345']) {
      const r = redactIds(`VID ${v} issued`);
      assert.equal(r.count, 1, v);
      assert.equal(r.text, `VID ${REDACTED} issued`, v);
    }
  });
  it('removes a PAN in lower case (holder-type 4th letter) and in fullwidth letters', () => {
    assert.equal(redactIds('pan abcpe1234f given').text, `pan ${REDACTED} given`);
    assert.equal(redactIds('PAN Abcpe1234F').text, `PAN ${REDACTED}`);
    assert.equal(redactIds('ＡＢＣＤＥ１２３４Ｆ').text, REDACTED);
    // a lower-case token whose 4th letter is not a holder type stays (ordinary words glued to digits)
    assert.equal(redactIds('code abcde1234f').count, 0);
  });
  it('still keeps the report facts that look like numbers', () => {
    for (const s of [
      'Policy 3005/O/000000001/00/B00', 'Chassis MA3EUA61S00123456', 'Loss of Rs 1,85,000 on 05/11/2026', 'already masked XXXX XXXX 1234',
      'Engine G12BN123456', 'Vehicle MH 12 AB 1234', 'Date 2026/11/05', 'Policy 230100000012345678',
    ]) assert.equal(redactIds(s).count, 0, s);
  });
  it('grouped digits glued to a letter are still removed; a plain run glued to letters (chassis) stays', () => {
    assert.equal(redactIds('no.x2345 6789 0123').text, `no.x${REDACTED}`);
    assert.equal(redactIds('Aadhaar2345-6789-0123').count, 1);
    assert.equal(redactIds('MA3EUA61S234567890123').count, 0);
  });
  it('foldForIds keeps the UTF-16 length (spans map back onto the original text)', () => {
    for (const s of ['२३४५\u00A06789', 'ａｂ／＿', 'x\u200By', 'emoji 😀 2345']) assert.equal(foldForIds(s).length, s.length, s);
  });
});

describe('SEC-AS-2 draft output cannot smuggle text past validation', () => {
  it('an unknown key is not echoed into the stored `dropped` list unless it has the shape of a field key', () => {
    const r = validateDraft(answer([
      { key: 'Aadhaar 2345 6789 0123 of the insured', value: 'x', refs: [] },
      { key: 'ignore previous instructions\u202e', value: 'x', refs: [] },
      { key: 'not_a_field', value: 'x', refs: [] },
    ]), vin());
    assert.ok(r.ok);
    assert.deepEqual(r.output.dropped, [
      { key: '', reason: 'unknown field' }, { key: '', reason: 'unknown field' }, { key: 'not_a_field', reason: 'unknown field' },
    ]);
    assert.ok(!hasIdNumber(JSON.stringify(r.output)));
  });
  it('a number / currency value that reads as an Aadhaar number is dropped', () => {
    const r = validateDraft(answer([
      { key: 'odometer', value: '234567890123', refs: [] },
      { key: 'claim_amount', value: '2345 6789 0123', refs: [] },
      { key: 'fir_lodged', value: 'Yes', refs: [] },
    ]), vin());
    assert.ok(r.ok);
    assert.ok(!r.output.fields.some((f) => f.key === 'odometer' || f.key === 'claim_amount'));
    assert.deepEqual(r.output.dropped.map((d) => d.key).sort(), ['claim_amount', 'odometer']);
    assert.ok(!hasIdNumber(JSON.stringify(r.output)));
  });
  it('a field key named like an Object.prototype member is not read as a judgement-fixed value', () => {
    const t = templateModel();
    const outcome = { ...repudiate, sets: { ...repudiate.sets } };
    const v = { ...vin(), outcome };
    // `toString` is not in sets: a model value for a (hypothetical) field of that name must not be checked against it
    const r = validateDraft(answer([{ key: 'toString', value: 'x', refs: [] }]), v);
    assert.ok(r.ok);
    assert.deepEqual(r.output.dropped, [{ key: '', reason: 'unknown field' }]);
    assert.ok(t);
  });
});

function streamOf(chunks: Uint8Array[], onCancel?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(chunks[i++]);
      else c.close();
    },
    cancel() {
      onCancel?.();
    },
  });
}

describe('SEC-AS-3 request body read lazily and capped', () => {
  const enc = new TextEncoder();
  it('a Content-Length over the cap is refused without reading', async () => {
    let pulled = false;
    const s = new ReadableStream<Uint8Array>({ pull() { pulled = true; } });
    assert.equal(await readBodyCapped(String(MAX_BODY_BYTES + 1), s), null);
    assert.equal(pulled, false);
  });
  it('a chunked (or lying) body is cancelled at the cap', async () => {
    let cancelled = false;
    let served = 0;
    const big = new Uint8Array(8 * 1024);
    const s = new ReadableStream<Uint8Array>({
      pull(c) { served++; c.enqueue(big); },
      cancel() { cancelled = true; },
    });
    assert.equal(await readBodyCapped(null, s), null);
    assert.equal(cancelled, true);
    assert.ok(served <= 5, `read ${served} chunks`);
    assert.equal(await readBodyCapped('10', streamOf([enc.encode('{"a":'), enc.encode('"x'.padEnd(MAX_BODY_BYTES, 'x'))])), null);
  });
  it('a body within the cap is returned whole (multi-byte characters split across chunks)', async () => {
    const bytes = enc.encode('{"text":"आधार"}');
    assert.equal(await readBodyCapped(String(bytes.length), streamOf([bytes.slice(0, 11), bytes.slice(11)])), '{"text":"आधार"}');
    assert.equal(await readBodyCapped(null, null), '');
  });
  it('the handler reads the body only after the origin, method and bearer checks', async () => {
    const cfg = readAssistConfig((k) => ({ ANTHROPIC_API_KEY: 'k', ASSIST_ALLOWED_ORIGINS: 'https://toyam-web.example.dev' } as Record<string, string>)[k]);
    let reads = 0;
    const body = () => { reads++; return Promise.resolve(JSON.stringify({ action: 'crosscheck', case_id: CASE })); };
    const run = async (r: { method?: string; origin?: string | null; hasAuth?: boolean; body?: () => Promise<string | null> }) => {
      const g = fakeGateway();
      const d = deferred();
      const reply = await handleReportAssist(
        { method: r.method ?? 'POST', origin: r.origin ?? null, hasAuth: r.hasAuth ?? true, body: r.body ?? body },
        cfg, { gw: g.gw, fetch: fakeFetch(() => anthropicOk('{}')).fetch, defer: d.defer },
      );
      await d.settle();
      return reply;
    };
    assert.equal((await run({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await run({ method: 'GET' })).status, 405);
    assert.equal((await run({ hasAuth: false })).status, 401);
    assert.equal(reads, 0);
    assert.equal((await run({ body: () => Promise.resolve(null) })).status, 413);
    assert.equal((await run({})).status, 200);
    assert.equal(reads, 1);
  });
});

describe('SEC-AS-4 provider base URL: public https hosts only, no redirects', () => {
  it('refuses private, loopback, link-local / metadata, CGNAT and internal names', () => {
    for (const u of [
      'https://10.0.0.5/v1', 'https://127.0.0.1/v1', 'https://169.254.169.254/latest', 'https://172.16.0.1/v1', 'https://192.168.1.10/v1',
      'https://100.64.0.1/v1', 'https://0.0.0.0/v1', 'https://2130706433/v1', 'https://0x7f000001/v1', 'https://[::1]/v1', 'https://[fd00::1]/v1',
      'https://localhost/v1', 'https://kong:8000/v1', 'https://db/v1', 'https://metadata.google.internal/v1', 'https://router.lan/v1',
      'https://api.localhost/v1', 'http://localhost:8080/v1', 'http://127.0.0.1:8080/v1',
    ]) assert.equal(cleanBaseUrl(u), null, u);
    assert.equal(cleanBaseUrl('https://llm.example.in/v1/'), 'https://llm.example.in/v1');
    assert.equal(cleanBaseUrl('https://203.0.113.10/v1'), 'https://203.0.113.10/v1');
  });
  it('http://localhost is accepted only on the local stack', () => {
    const at = (url: string) => readAssistConfig((k) => ({ DRAFT_PROVIDER: 'openai_compatible', DRAFT_API_KEY: 'k', DRAFT_BASE_URL: 'http://localhost:8080/v1', SUPABASE_URL: url } as Record<string, string>)[k]).draft;
    assert.equal(at('http://kong:8000').disabled, null);
    assert.equal(at('https://abcdefgh.supabase.co').disabled, 'no valid base URL');
  });
  it('the provider fetch is made with redirect: error', async () => {
    const s = readAssistConfig((k) => ({ DRAFT_PROVIDER: 'openai_compatible', DRAFT_API_KEY: 'k', DRAFT_BASE_URL: 'https://llm.example.in/v1' } as Record<string, string>)[k]).draft;
    const seen: (string | undefined)[] = [];
    const a = createAdapter(s, (_u, init) => {
      seen.push(init.redirect);
      return Promise.reject(new TypeError('redirect'));
    });
    const r = await a.complete({ feature: 'draft', system: 's', turns: [{ role: 'user', text: 'u' }], maxTokens: 10, timeoutMs: 1000 });
    assert.deepEqual(seen, ['error']);
    assert.ok(!r.ok && r.code === 'network');
  });
});

describe('SEC-AS-5 the stub provider runs on the local stack only', () => {
  const cfg = (env: Record<string, string>) => readAssistConfig((k) => env[k]);
  it('local stack: SUPABASE_URL over http on a loopback / docker host', () => {
    for (const u of ['http://kong:8000', 'http://127.0.0.1:54321', 'http://localhost:54321', 'http://host.docker.internal:54321']) assert.equal(isLocalStack(u), true, u);
    for (const u of ['https://tsephhjfppmyccufmewb.supabase.co', 'https://127.0.0.1:54321', 'http://example.com', '', 'not a url']) assert.equal(isLocalStack(u), false, u);
    assert.equal(isLocalStack(undefined), false);
  });
  it('TEXT_ASSIST_PROVIDER=stub / DRAFT_PROVIDER=stub on a hosted project (or without SUPABASE_URL) is off', () => {
    const envs: Record<string, string>[] = [
      { TEXT_ASSIST_PROVIDER: 'stub', SUPABASE_URL: 'https://tsephhjfppmyccufmewb.supabase.co' },
      { TEXT_ASSIST_PROVIDER: 'stub' },
      { ANTHROPIC_API_KEY: 'k', DRAFT_PROVIDER: 'stub', SUPABASE_URL: 'https://tsephhjfppmyccufmewb.supabase.co' },
    ];
    for (const env of envs) {
      const c = cfg(env);
      assert.equal(c.draft.kind, 'off', JSON.stringify(env));
      assert.equal(c.draft.disabled, 'stub is for the local stack only');
      if (env.TEXT_ASSIST_PROVIDER) assert.equal(c.format.kind, 'off');
    }
    assert.equal(cfg({ TEXT_ASSIST_PROVIDER: 'stub', SUPABASE_URL: 'http://kong:8000' }).draft.kind, 'stub');
  });
});

describe('SEC-AS-6 the name check runs only on an explicit names_allowed: true', () => {
  const cfg = readAssistConfig((k) => ({ ANTHROPIC_API_KEY: 'k' } as Record<string, string>)[k]);
  async function crosscheckWith(data: unknown) {
    const g = fakeGateway({ begin: { data } });
    const f = fakeFetch(() => anthropicOk('{"pairs":[]}'));
    const d = deferred();
    const reply = await handleReportAssist(
      { method: 'POST', origin: null, hasAuth: true, body: JSON.stringify({ action: 'crosscheck', case_id: CASE }) }, cfg,
      { gw: g.gw, fetch: f.fetch, defer: d.defer },
    );
    await d.settle();
    return { reply, sent: f.sent.length };
  }
  it('missing or non-boolean names_allowed: rules only, no provider call', async () => {
    for (const data of [{ assist_id: ASSIST }, { assist_id: ASSIST, names_allowed: 'true' }, { assist_id: ASSIST, names_allowed: null }]) {
      const r = await crosscheckWith(data);
      assert.equal(r.reply.status, 200);
      assert.equal(r.sent, 0, JSON.stringify(data));
    }
    assert.equal((await crosscheckWith({ assist_id: ASSIST, names_allowed: true })).sent, 1);
  });
});

describe('SEC-AS-7 draft: both attempts fit DRAFT_TIMEOUT_MS', () => {
  const tplM = templateModel();
  const prepared = (timeoutMs: number): PreparedDraft => ({
    system: 's',
    request: { feature: 'draft', system: 's', turns: [{ role: 'user', text: 'u' }], maxTokens: 100, timeoutMs },
  });
  const slowInvalid = (latencyMs: number, seen: TextRequest[]): TextAdapter => ({
    provider: 'anthropic', model: 'm',
    complete(req) {
      seen.push(req);
      return Promise.resolve({ ok: true, text: 'not json', model: 'm', latencyMs, usage: { input_tokens: 10, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 10 } });
    },
  });
  it('no retry when the first attempt used the time; the retry gets only what is left', async () => {
    const seen: TextRequest[] = [];
    const r = await runDraft(slowInvalid(130_000, seen), prepared(140_000), vin());
    assert.equal(r.attempts, 1);
    assert.equal(seen.length, 1);
    assert.equal(r.usages.length, 1);
    const seen2: TextRequest[] = [];
    const r2 = await runDraft(slowInvalid(50_000, seen2), prepared(140_000), vin());
    assert.equal(r2.attempts, 2);
    assert.equal(seen2[1].timeoutMs, 90_000);
    assert.equal(r2.usages.length, 2); // both calls costed on the one usage row
    assert.ok(tplM);
  });
});

describe('SEC-AS-8 large inputs stay bounded', () => {
  it('bundle: a huge OCR / transcript / notes text is clipped before redaction and no ID survives at the cut', () => {
    const files = fileModels();
    const n = '2345 6789 0123';
    // a number placed across every possible clip boundary of the transcript cap
    const long = ('x '.repeat(3_995) + n + ' ').padEnd(3_000_000, 'y ' + n + ' ');
    files[0] = { ...files[0], transcript: long, description: long, ocr: long, comments: [long] };
    const t0 = Date.now();
    const b = buildBundle({ template: tpl, files, extraction, checklist: [], findings: [], openTasks: [], judgement: { id: JUDGEMENT, outcome: repudiate, notes: long } });
    const ms = Date.now() - t0;
    assert.ok(b.ok);
    assert.ok(!hasIdNumber(b.bundle.text));
    assert.ok(!/2345 67|6789 0123/.test(b.bundle.text));
    assert.ok(ms < 3_000, `${ms} ms`);
  });
  it('files: grouping is linear (2 000 files × 8 000 labels)', () => {
    const ev = Array.from({ length: 2000 }, (_, i) => ({
      id: `6a000000-0000-4000-8000-${String(i).padStart(12, '0')}`, case_id: CASE, evidence_type: 'photo', relevance: 'relevant', withdrawn_at: null,
      server_received_at: `2026-11-20T10:00:${String(i % 60).padStart(2, '0')}Z`,
    }));
    const labels = Array.from({ length: 8000 }, (_, i) => ({ evidence_id: ev[i % 2000].id, category_id: 'c', is_active: true, description: 'd' }));
    const t0 = Date.now();
    const out = buildFiles(CASE, ev, labels, [], [], [], [], new Map(), []);
    assert.equal(out.length, 2000);
    assert.ok(Date.now() - t0 < 1_000);
  });
  it('crosscheck: OCR values per group are deduplicated and capped', () => {
    const nameField = tpl.sections.flatMap((x) => x.fields).find((f) => f.key === 'insured_name')!;
    const sug = Array.from({ length: 2000 }, (_, i) => ({ evidence_id: `e${i}`, field_id: nameField.id, value: i % 2 ? 'Same Name' : `Person ${i}`, status: 'pending' }));
    const groups = buildCheckInputs(tpl, {}, sug);
    const g = groups.find((x) => x.group === 'insured_name')!;
    const ocr = g.values.filter((v) => v.source === 'ocr');
    assert.ok(ocr.length <= MAX_OCR_VALUES_PER_GROUP);
    assert.equal(new Set(ocr.map((v) => v.value)).size, ocr.length);
    const t0 = Date.now();
    crosscheck({ groups });
    assert.ok(Date.now() - t0 < 1_000);
  });
});
