// evidence-view edge function: validation, names and disposition, the rate limit, presigned GETs and
// the request flow against a fake gateway (the caller's JWT client). Lives here because this
// workspace runs the Node tests for supabase/functions/_shared.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canInline, contentDisposition, createRateLimit, derivedKeyMatches, isDerivedKey, isR2EvidenceKey, isStoragePath, keyExt,
  MAX_IDS, parseRequest, publicStorageUrl, readViewR2Config, safeFileName, serveType,
} from '../../../supabase/functions/_shared/evidence-view/logic.ts';
import {
  type AttachmentRow, type DerivativeRow, type EvidenceRow, type Gateway, handleEvidenceView, MAX_BODY_CHARS,
} from '../../../supabase/functions/_shared/evidence-view/handler.ts';
import { evidenceKey, presignEvidenceGet, presignEvidencePut } from '../../../supabase/functions/_shared/r2/presign.ts';

const CASE = '3e500000-0000-4000-8000-000000000001';
const TASK = '3e600000-0000-4000-8000-000000000001';
const E1 = '3e700000-0000-4000-8000-000000000001';
const E2 = '3e700000-0000-4000-8000-000000000002';
const E3 = '3e700000-0000-4000-8000-000000000003';
const A1 = '3e800000-0000-4000-8000-000000000001';
const SHA = 'a1'.repeat(32);
const R2 = { accountId: 'acct', bucket: 'evidence', accessKeyId: 'AKID', secretAccessKey: 'TOPSECRETVALUE' };
const NOW = new Date('2026-11-15T12:00:00Z');

const r2Row = (over: Partial<EvidenceRow> = {}): EvidenceRow => ({
  id: E1, case_id: CASE, evidence_type: 'photo', storage_backend: 'r2', storage_path: evidenceKey(CASE, TASK, SHA, 'jpg'),
  mime_type: 'image/jpeg', original_filename: 'IMG_0001.jpg', cloud_purged_at: null, sha256: SHA, size_bytes: 2_400_000, ...over,
});
const COPY384 = 'c3'.repeat(32);
const COPY1600 = 'c4'.repeat(32);
const COPY512 = 'c5'.repeat(32);
const COPY1024 = 'c6'.repeat(32);
const copyKey = (width: number, copySha: string, caseId = CASE, origSha = SHA) => `derived/${caseId}/${origSha}/w${width}-${copySha}.jpg`;
const copyRow = (over: Partial<DerivativeRow> = {}): DerivativeRow => ({
  evidence_id: E1, width: 384, storage_path: copyKey(384, COPY384), sha256: COPY384, size_bytes: 31_000, pixel_width: 384, ...over,
});

function fakeGateway(opts: {
  evidence?: EvidenceRow[]; attachments?: AttachmentRow[]; derivatives?: DerivativeRow[]; uid?: string | null;
  selectError?: { code: string }; derivativeError?: { code: string }; signOk?: boolean;
} = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const logs: string[] = [];
  const gw: Gateway = {
    async verifyCaller() {
      return opts.uid === undefined ? 'u-1' : opts.uid;
    },
    async selectEvidence(ids) {
      calls.push({ fn: 'selectEvidence', args: [ids] });
      if (opts.selectError) return { data: null, error: opts.selectError };
      return { data: (opts.evidence ?? []).filter((r) => ids.includes(r.id)), error: null };
    },
    async selectAttachments(ids) {
      calls.push({ fn: 'selectAttachments', args: [ids] });
      return { data: (opts.attachments ?? []).filter((r) => ids.includes(r.id)), error: null };
    },
    async selectDerivatives(ids, widths) {
      calls.push({ fn: 'selectDerivatives', args: [ids, widths] });
      if (opts.derivativeError) return { data: null, error: opts.derivativeError };
      return { data: (opts.derivatives ?? []).filter((d) => ids.includes(d.evidence_id) && widths.includes(d.width)), error: null };
    },
    async signStorage(bucket, path, seconds, name) {
      calls.push({ fn: 'signStorage', args: [bucket, path, seconds, name] });
      return opts.signOk === false ? null : `https://proj.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=t`;
    },
    logError(msg) {
      logs.push(msg);
    },
  };
  return { gw, calls, logs };
}
const open = () => createRateLimit({ calls: 1000, ids: 100_000 });
const post = (gw: Gateway, b: unknown, r2: typeof R2 | null = R2, limit = open()) =>
  handleEvidenceView('POST', true, JSON.stringify(b), gw, r2, limit, () => NOW);
type FileOut = Record<string, unknown>;
const files = (r: { body: Record<string, unknown> }) => r.body.files as FileOut[];

describe('evidence-view validation', () => {
  it('needs 1-50 UUIDs across evidence_ids and attachment_ids', () => {
    assert.equal(parseRequest({ evidence_ids: [E1] }).ok, true);
    assert.equal(parseRequest({ attachment_ids: [A1] }).ok, true);
    for (const b of [{}, { evidence_ids: [] }, { evidence_ids: 'x' }, { evidence_ids: ['nope'] }, [],
      { evidence_ids: Array.from({ length: 30 }, (_, i) => `3e700000-0000-4000-8000-${String(i).padStart(12, '0')}`),
        attachment_ids: Array.from({ length: 21 }, (_, i) => `3e800000-0000-4000-8000-${String(i).padStart(12, '0')}`) }]) {
      assert.equal(parseRequest(b).ok, false, JSON.stringify(b).slice(0, 40));
    }
    assert.equal(MAX_IDS, 50);
  });
  it('lower-cases, drops repeats and defaults to inline', () => {
    const r = parseRequest({ evidence_ids: [E1.toUpperCase(), E1] });
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.value, { evidence_ids: [E1], attachment_ids: [], disposition: 'inline', variant: 'original' });
    const d = parseRequest({ evidence_ids: [E1], disposition: 'download' });
    assert.equal(!d.ok && d.failure.error.field, 'disposition');
  });
});

describe('evidence-view names and types', () => {
  it('only renders known safe types inline', () => {
    for (const m of ['image/jpeg', 'image/png', 'application/pdf', 'video/mp4', 'audio/mpeg', 'text/plain']) assert.ok(canInline(m), m);
    for (const m of ['text/html', 'image/svg+xml', 'application/xml', 'application/octet-stream',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) assert.equal(canInline(m), false, m);
    assert.equal(serveType(' Image/JPEG; q=1'), 'image/jpeg');
    assert.equal(serveType(null), 'application/octet-stream');
    assert.equal(serveType('text/html\r\nX: y'), 'application/octet-stream');
  });
  it('makes header-safe file names', () => {
    assert.equal(safeFileName('../../etc/passwd', 'f'), 'passwd');
    assert.equal(safeFileName('C:\\x\\a"b\r\n.pdf', 'f'), 'ab.pdf');
    assert.equal(safeFileName('', 'photo-1.jpg'), 'photo-1.jpg');
    assert.equal(safeFileName('..', 'f'), 'f');
    assert.equal([...safeFileName('a'.repeat(500), 'f')].length, 120);
    assert.equal(contentDisposition('attachment', 'Claim ₹ form.pdf'),
      `attachment; filename="Claim _ form.pdf"; filename*=UTF-8''Claim%20%E2%82%B9%20form.pdf`);
    assert.equal(keyExt('cases/x/files/abc.JPG'), 'jpg');
    assert.equal(keyExt('noext'), '');
  });
  it('checks object keys before signing', () => {
    assert.ok(isR2EvidenceKey(evidenceKey(CASE, TASK, SHA, 'jpg')));
    assert.ok(isR2EvidenceKey(`cases/${CASE}/files/${SHA}.pdf`));
    assert.equal(isR2EvidenceKey(`cases/${CASE}/../${SHA}.pdf`), false);
    assert.ok(isStoragePath('2026/11/msg-1/att-1.pdf'));
    for (const p of ['', '/abs', 'a/../b']) assert.equal(isStoragePath(p), false, p);
  });
  it('rewrites Storage links to the public origin when configured', () => {
    const s = 'http://kong:8000/storage/v1/object/sign/email-raw/a.pdf?token=t';
    assert.equal(publicStorageUrl(s, undefined), s);
    assert.equal(publicStorageUrl(s, 'http://127.0.0.1:54321/'), 'http://127.0.0.1:54321/storage/v1/object/sign/email-raw/a.pdf?token=t');
  });
  it('prefers the read-only R2 token', () => {
    const base = { R2_ACCOUNT_ID: 'a', R2_BUCKET: 'b', R2_ACCESS_KEY_ID: 'rw', R2_SECRET_ACCESS_KEY: 'rws' } as Record<string, string>;
    assert.equal(readViewR2Config((k) => base[k])?.accessKeyId, 'rw');
    const ro = { ...base, R2_READ_ACCESS_KEY_ID: 'ro', R2_READ_SECRET_ACCESS_KEY: 'ros' } as Record<string, string>;
    assert.deepEqual(readViewR2Config((k) => ro[k]), { accountId: 'a', bucket: 'b', accessKeyId: 'ro', secretAccessKey: 'ros' });
    assert.equal(readViewR2Config((k) => ({ R2_ACCOUNT_ID: 'a', R2_BUCKET: 'b' } as Record<string, string>)[k]), null);
  });
});

describe('evidence-view rate limit', () => {
  it('limits calls and ids per user per minute', () => {
    const l = createRateLimit({ calls: 2, ids: 60 });
    assert.equal(l.take('u', 50, 0), null);
    assert.equal(l.take('u', 20, 1_000), 59); // ids
    assert.equal(l.take('u', 5, 1_000), null);
    assert.equal(l.take('u', 1, 2_000), 58); // calls
    assert.equal(l.take('other', 50, 2_000), null);
    assert.equal(l.take('u', 50, 60_001), null); // window moved on
  });
  it('forgets the least recently used callers', () => {
    const l = createRateLimit({ calls: 1, ids: 10, maxUsers: 2 });
    l.take('a', 1, 0);
    l.take('b', 1, 0);
    l.take('c', 1, 0); // evicts a
    assert.equal(l.take('a', 1, 1), null);
    assert.notEqual(l.take('c', 1, 1), null);
  });
});

describe('evidence-view presigned GET', () => {
  it('signs the disposition and type and lives 300 s', async () => {
    const key = evidenceKey(CASE, TASK, SHA, 'jpg');
    const g = await presignEvidenceGet(R2, key, NOW, { contentType: 'image/jpeg', contentDisposition: contentDisposition('inline', 'a b.jpg') });
    const u = new URL(g.url);
    assert.equal(`${u.origin}${u.pathname}`, `https://acct.r2.cloudflarestorage.com/evidence/${key}`);
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'host');
    assert.equal(u.searchParams.get('response-content-type'), 'image/jpeg');
    assert.equal(u.searchParams.get('response-content-disposition'), `inline; filename="a b.jpg"; filename*=UTF-8''a%20b.jpg`);
    assert.equal(g.expires_in, 300);
    assert.ok(!g.url.includes('TOPSECRETVALUE'));
    const dl = await presignEvidenceGet(R2, key, NOW, { contentType: 'image/jpeg', contentDisposition: contentDisposition('attachment', 'a b.jpg') });
    assert.notEqual(u.searchParams.get('X-Amz-Signature'), new URL(dl.url).searchParams.get('X-Amz-Signature'));
  });
  it('leaves the PUT unchanged (no extra query parameters)', async () => {
    const put = await presignEvidencePut(R2, 'k', SHA, NOW, { contentLength: 10, contentType: 'image/jpeg' });
    assert.deepEqual([...new URL(put.url).searchParams.keys()].sort(),
      ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-Signature', 'X-Amz-SignedHeaders']);
  });
});

describe('evidence-view flow', () => {
  it('refuses non-POST, no session, big or bad bodies', async () => {
    const { gw } = fakeGateway();
    assert.equal((await handleEvidenceView('GET', true, '', gw, R2, open())).status, 405);
    assert.equal((await handleEvidenceView('POST', false, '{}', gw, R2, open())).status, 401);
    assert.equal((await handleEvidenceView('POST', true, 'x'.repeat(MAX_BODY_CHARS + 1), gw, R2, open())).status, 400);
    assert.equal((await handleEvidenceView('POST', true, '{', gw, R2, open())).status, 400);
    assert.equal((await post(fakeGateway({ uid: null }).gw, { evidence_ids: [E1] })).status, 401);
  });
  it('returns an R2 GET for a visible file and not_found for the rest', async () => {
    const { gw, calls } = fakeGateway({ evidence: [r2Row()] });
    const r = await post(gw, { evidence_ids: [E1, E2] });
    assert.equal(r.status, 200);
    assert.equal(r.body.expires_in, 300);
    const [a, b] = files(r);
    assert.equal(a.id, E1);
    assert.equal(a.kind, 'evidence');
    assert.equal(a.content_type, 'image/jpeg');
    assert.equal(a.file_name, 'IMG_0001.jpg');
    assert.equal(a.disposition, 'inline');
    assert.equal(a.expires_at, '2026-11-15T12:05:00.000Z');
    assert.match(String(a.url), /^https:\/\/acct\.r2\.cloudflarestorage\.com\/evidence\/cases\//);
    assert.deepEqual(b, { kind: 'evidence', id: E2, error: 'not_found' });
    assert.deepEqual(calls.map((c) => c.fn), ['selectEvidence']); // R2 is signed locally, no Storage call
  });
  it('signs insurer attachments with the caller client, as a download when asked or unsafe', async () => {
    const { gw, calls } = fakeGateway({
      evidence: [r2Row({ id: E3, storage_backend: 'supabase', storage_path: 'raw/m1/policy.pdf', mime_type: 'application/pdf', original_filename: 'policy.pdf' })],
      attachments: [{ id: A1, filename: 'page.html', mime_type: 'text/html', storage_path: 'raw/m1/page.html', sha256: SHA, size_bytes: 10 }],
    });
    const r = await post(gw, { evidence_ids: [E3], attachment_ids: [A1] });
    const [ev, at] = files(r);
    assert.equal(ev.disposition, 'inline');
    assert.equal(at.disposition, 'attachment'); // HTML is never inline
    assert.equal(at.kind, 'attachment');
    assert.match(String(ev.url), /\/object\/sign\/email-raw\/raw\/m1\/policy\.pdf/);
    assert.deepEqual(calls.filter((c) => c.fn === 'signStorage').map((c) => c.args),
      [['email-raw', 'raw/m1/policy.pdf', 300, null], ['email-raw', 'raw/m1/page.html', 300, 'page.html']]);
    const dl = await post(fakeGateway({ evidence: [r2Row()] }).gw, { evidence_ids: [E1], disposition: 'attachment' });
    assert.match(decodeURIComponent(String(files(dl)[0].url)), /response-content-disposition=attachment; filename="IMG_0001.jpg"/);
  });
  it('names notes, archived and refused files without a link', async () => {
    const { gw, logs } = fakeGateway({
      evidence: [
        r2Row({ id: E1, evidence_type: 'note', storage_path: null }),
        r2Row({ id: E2, cloud_purged_at: '2026-11-01T00:00:00Z' }),
        r2Row({ id: E3, storage_backend: 'supabase', storage_path: 'raw/x.pdf' }),
      ],
      signOk: false,
    });
    const r = await post(gw, { evidence_ids: [E1, E2, E3] });
    assert.deepEqual(files(r).map((f) => f.error), ['no_file', 'archived', 'unavailable']);
    assert.ok(logs.every((l) => !l.includes('TOPSECRET')));
  });
  it('returns 503 when R2 is not configured, but only once a visible R2 file is asked for', async () => {
    const none = await post(fakeGateway().gw, { evidence_ids: [E1] }, null);
    assert.equal(none.status, 200); // nothing visible: same answer as with storage configured
    assert.deepEqual(files(none)[0], { kind: 'evidence', id: E1, error: 'not_found' });
    const r = await post(fakeGateway({ evidence: [r2Row()] }).gw, { evidence_ids: [E1] }, null);
    assert.equal(r.status, 503);
    assert.equal((r.body.error as { code: string }).code, 'storage_not_configured');
    const att = await post(fakeGateway({ attachments: [{ id: A1, filename: 'a.pdf', mime_type: 'application/pdf', storage_path: 'a.pdf', sha256: SHA, size_bytes: 5 }] }).gw,
      { attachment_ids: [A1] }, null);
    assert.equal(att.status, 200);
  });
  it('maps database errors and rate limits', async () => {
    const jwt = await post(fakeGateway({ selectError: { code: 'PGRST301' } }).gw, { evidence_ids: [E1] });
    assert.equal(jwt.status, 401);
    const { gw, logs } = fakeGateway({ selectError: { code: 'XX000' } });
    assert.equal((await post(gw, { evidence_ids: [E1] })).status, 502);
    assert.equal(logs.length, 1);
    const limit = createRateLimit({ calls: 1, ids: 50 });
    const ok = fakeGateway({ evidence: [r2Row()] });
    assert.equal((await post(ok.gw, { evidence_ids: [E1] }, R2, limit)).status, 200);
    const again = await post(ok.gw, { evidence_ids: [E1] }, R2, limit);
    assert.equal(again.status, 429);
    assert.equal(again.retryAfter, 60);
  });
});

describe('evidence-view variants', () => {
  it('parses the variant (default original, anything else 400)', () => {
    for (const v of ['original', 'w384', 'w512', 'w1024', 'w1600'] as const) {
      const r = parseRequest({ evidence_ids: [E1], variant: v });
      assert.ok(r.ok && r.value.variant === v, v);
    }
    const none = parseRequest({ evidence_ids: [E1], variant: null });
    assert.ok(none.ok && none.value.variant === 'original'); // null = not given
    for (const v of ['w800', 'W384', 'w2048', '', 384, 512, ['w384'], 'derived/x', {}]) {
      const r = parseRequest({ evidence_ids: [E1], variant: v });
      assert.equal(!r.ok && r.failure.status, 400, String(v));
      assert.equal(!r.ok && r.failure.error.code, 'invalid_input');
      assert.equal(!r.ok && r.failure.error.field, 'variant');
    }
  });
  it('checks copy keys strictly against the photo', () => {
    const want = { caseId: CASE, originalSha256: SHA, width: 384, copySha256: COPY384 };
    assert.ok(isDerivedKey(copyKey(384, COPY384)));
    assert.ok(derivedKeyMatches(copyKey(384, COPY384), want));
    assert.ok(derivedKeyMatches(copyKey(384, COPY384), { ...want, caseId: CASE.toUpperCase() }));
    const other = '3e500000-0000-4000-8000-000000000999';
    for (const k of [
      copyKey(384, COPY384, other), // wrong case
      copyKey(384, COPY384, CASE, 'b2'.repeat(32)), // wrong original sha
      copyKey(384, COPY1600), // wrong copy sha
      copyKey(1600, COPY384), // wrong width
      copyKey(384, COPY384).replace(/\.jpg$/, '.png'), // wrong extension
      copyKey(384, COPY384).toUpperCase(),
      `derived/${CASE}/../${SHA}/w384-${COPY384}.jpg`, // traversal
      `derived/../cases/${CASE}/${SHA}/w384-${COPY384}.jpg`,
      `/${copyKey(384, COPY384)}`,
      `${copyKey(384, COPY384)}?x=1`,
      `${copyKey(384, COPY384)}\n`,
      `cases/${CASE}/files/${SHA}.jpg`,
    ]) assert.equal(derivedKeyMatches(k, want), false, k);
    assert.equal(isDerivedKey(`derived/${CASE}/${SHA}/w800-${COPY384}.jpg`), false);
    assert.equal(isDerivedKey(`derived/${CASE}/${SHA}/w2048-${COPY384}.jpg`), false);
    for (const w of [384, 512, 1024, 1600]) {
      assert.ok(isDerivedKey(copyKey(w, COPY512)), String(w));
      assert.ok(derivedKeyMatches(copyKey(w, COPY512), { ...want, width: w, copySha256: COPY512 }), String(w));
    }
    assert.equal(derivedKeyMatches(copyKey(512, COPY512), { ...want, width: 1024, copySha256: COPY512 }), false);
  });
  it('serves the recorded copy, read with the caller client, as an inline JPEG', async () => {
    const { gw, calls } = fakeGateway({
      evidence: [r2Row()],
      derivatives: [copyRow(), copyRow({ width: 1600, storage_path: copyKey(1600, COPY1600), sha256: COPY1600, size_bytes: 290_000, pixel_width: 1600 })],
    });
    const r = await post(gw, { evidence_ids: [E1], variant: 'w384' });
    assert.equal(r.status, 200);
    const [f] = files(r);
    assert.equal(f.variant, 'w384');
    assert.equal(f.sha256, COPY384);
    assert.equal(f.size_bytes, 31_000);
    assert.equal(f.width, 384);
    assert.equal(f.mime, 'image/jpeg');
    assert.equal(f.content_type, 'image/jpeg');
    assert.equal(f.disposition, 'inline');
    assert.equal(f.file_name, 'IMG_0001-w384.jpg');
    const u = new URL(String(f.url));
    assert.equal(u.pathname, `/evidence/${copyKey(384, COPY384)}`);
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(u.searchParams.get('response-content-type'), 'image/jpeg');
    assert.deepEqual(calls.find((c) => c.fn === 'selectDerivatives')?.args, [[E1], [384, 512]]);
    const big = files(await post(gw, { evidence_ids: [E1], variant: 'w1600' }))[0];
    assert.equal(big.sha256, COPY1600);
    assert.equal(big.width, 1600);
    assert.match(String(big.url), /w1600-c4c4/);
  });
  it('D73: w512 / w1024 serve the new copies, else the pre-D73 stand-in width, else the original', async () => {
    const c512 = copyRow({ width: 512, storage_path: copyKey(512, COPY512), sha256: COPY512, size_bytes: 60_000, pixel_width: 512 });
    const c1024 = copyRow({ width: 1024, storage_path: copyKey(1024, COPY1024), sha256: COPY1024, size_bytes: 200_000, pixel_width: 1024 });
    const c1600 = copyRow({ width: 1600, storage_path: copyKey(1600, COPY1600), sha256: COPY1600, size_bytes: 290_000, pixel_width: 1600 });
    const c384 = copyRow();
    const served = async (derivatives: DerivativeRow[], variant: string) => {
      const { gw, calls } = fakeGateway({ evidence: [r2Row()], derivatives });
      const [f] = files(await post(gw, { evidence_ids: [E1], variant }));
      return { f, widths: calls.find((c) => c.fn === 'selectDerivatives')?.args[1] };
    };
    // a D73 photo
    let r = await served([c512, c1024], 'w512');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.width, r.f.file_name, r.widths], ['w512', COPY512, 512, 'IMG_0001-w512.jpg', [512, 384]]);
    r = await served([c512, c1024], 'w1024');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.width, r.widths], ['w1024', COPY1024, 1024, [1024, 1600]]);
    assert.equal(new URL(String(r.f.url)).pathname, `/evidence/${copyKey(1024, COPY1024)}`);
    // a pre-D73 photo: the reply names the width actually served
    r = await served([c384, c1600], 'w512');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.width], ['w384', COPY384, 384]);
    r = await served([c384, c1600], 'w1024');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.width], ['w1600', COPY1600, 1600]);
    // an old page asking w384 / w1600 for a D73 photo
    assert.equal((await served([c512, c1024], 'w384')).f.variant, 'w512');
    assert.equal((await served([c512, c1024], 'w1600')).f.variant, 'w1024');
    // the asked-for width wins when both exist
    assert.equal((await served([c384, c512, c1024, c1600], 'w512')).f.variant, 'w512');
    assert.equal((await served([c1600, c1024], 'w1024')).f.variant, 'w1024');
    // the small copies never stand in for the large ones (and back): no copy of the family → the original
    r = await served([c384, c512], 'w1024');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.width], ['original', SHA, null]);
    assert.equal((await served([c1024, c1600], 'w512')).f.variant, 'original');
    // a stand-in copy whose key does not name this photo is refused like the asked-for one
    const { gw, logs } = fakeGateway({ evidence: [r2Row()], derivatives: [{ ...c1600, storage_path: copyKey(1600, COPY384) }] });
    assert.deepEqual(files(await post(gw, { evidence_ids: [E1], variant: 'w1024' }))[0], { kind: 'evidence', id: E1, error: 'unavailable' });
    assert.ok(logs.some((l) => l.includes('derivative key mismatch') && l.includes('w1600')));
  });
  it('D74: w512 of a video serves its poster frame as a JPEG; without a frame, or at w1024, the video itself', async () => {
    const video = r2Row({
      evidence_type: 'video', storage_path: evidenceKey(CASE, TASK, SHA, 'mp4'), mime_type: 'video/mp4', original_filename: 'CCTV gate.mp4', size_bytes: 48_000_000,
    });
    const frame = copyRow({ width: 512, storage_path: copyKey(512, COPY512), sha256: COPY512, size_bytes: 41_000, pixel_width: 512 });
    const ask = async (derivatives: DerivativeRow[], variant: string) => {
      const { gw, calls } = fakeGateway({ evidence: [video], derivatives });
      return { f: files(await post(gw, { evidence_ids: [E1], variant }))[0], calls };
    };
    let r = await ask([frame], 'w512');
    assert.deepEqual(
      [r.f.variant, r.f.sha256, r.f.width, r.f.mime, r.f.content_type, r.f.file_name, r.f.disposition, r.f.size_bytes],
      ['w512', COPY512, 512, 'image/jpeg', 'image/jpeg', 'CCTV gate-w512.jpg', 'inline', 41_000],
    );
    assert.equal(new URL(String(r.f.url)).pathname, `/evidence/${copyKey(512, COPY512)}`);
    // the copy lookup is the same for every evidence type (no photo-only filter)
    assert.ok(r.calls.some((c) => c.fn === 'selectDerivatives'));
    // no frame recorded (older APK, frame not sent yet): the video, as today, and the reply says so
    r = await ask([], 'w512');
    assert.deepEqual([r.f.variant, r.f.sha256, r.f.mime, r.f.width], ['original', SHA, 'video/mp4', null]);
    assert.equal(new URL(String(r.f.url)).pathname, `/evidence/${evidenceKey(CASE, TASK, SHA, 'mp4')}`);
    // the viewer's w1024 never gets the frame: the video plays from the original
    r = await ask([frame], 'w1024');
    assert.deepEqual([r.f.variant, r.f.mime], ['original', 'video/mp4']);
    // a frame row whose key names another file is refused, never signed
    r = await ask([{ ...frame, storage_path: copyKey(512, COPY384) }], 'w512');
    assert.equal(r.f.error, 'unavailable');
  });
  it('reports the original with its hash and size', async () => {
    const { gw, calls } = fakeGateway({ evidence: [r2Row()], derivatives: [copyRow()] });
    const [f] = files(await post(gw, { evidence_ids: [E1] }));
    assert.equal(f.variant, 'original');
    assert.equal(f.sha256, SHA);
    assert.equal(f.size_bytes, 2_400_000);
    assert.equal(f.width, null);
    assert.equal(f.mime, 'image/jpeg');
    assert.ok(!calls.some((c) => c.fn === 'selectDerivatives')); // originals never read copies
    const at = await post(
      fakeGateway({ attachments: [{ id: A1, filename: 'a.jpg', mime_type: 'image/jpeg', storage_path: 'emails/a.jpg', sha256: SHA, size_bytes: 9 }] }).gw,
      { attachment_ids: [A1], variant: 'w1600' },
    );
    const a = files(at)[0];
    assert.deepEqual([a.variant, a.sha256, a.size_bytes], ['original', SHA, 9]); // attachments: always originals
  });
  it('falls back to the original when no copy is recorded (insurer attachments, field users)', async () => {
    const supa = r2Row({ id: E2, storage_backend: 'supabase', storage_path: 'emails/dev/x.png', mime_type: 'image/png', original_filename: 'Front View(1).png' });
    const { gw } = fakeGateway({ evidence: [r2Row(), supa], derivatives: [copyRow()] });
    const r = await post(gw, { evidence_ids: [E2, E1], variant: 'w384' });
    const [a, b] = files(r);
    assert.equal(a.variant, 'original');
    assert.equal(a.sha256, SHA);
    assert.equal(a.mime, 'image/png');
    assert.equal(a.file_name, 'Front View(1).png');
    assert.match(String(a.url), /email-raw\/emails\/dev\/x\.png/);
    assert.equal(b.variant, 'w384');
  });
  it('never signs a copy whose key does not name this photo', async () => {
    const other = '3e500000-0000-4000-8000-000000000999';
    for (const bad of [
      copyRow({ storage_path: copyKey(384, COPY384, other) }), // other case
      copyRow({ storage_path: copyKey(384, COPY384, CASE, 'b2'.repeat(32)) }), // other original
      copyRow({ storage_path: copyKey(384, COPY1600) }), // key's copy sha differs from the row
      copyRow({ sha256: COPY1600 }),
      copyRow({ storage_path: copyKey(1600, COPY384) }), // other width
      copyRow({ storage_path: copyKey(384, COPY384).replace(/\.jpg$/, '.png') }), // other extension
      copyRow({ storage_path: `derived/${CASE}/../../cases/${CASE}/files/${SHA}.jpg` }), // traversal
      copyRow({ storage_path: `cases/${CASE}/tasks/${TASK}/${SHA}.jpg` }), // an original's key
      copyRow({ sha256: 'NOT-A-SHA' }),
    ]) {
      const { gw, logs } = fakeGateway({ evidence: [r2Row()], derivatives: [bad] });
      const r = await post(gw, { evidence_ids: [E1], variant: 'w384' });
      assert.equal(r.status, 200);
      assert.deepEqual(files(r)[0], { kind: 'evidence', id: E1, error: 'unavailable' }, bad.storage_path);
      assert.ok(logs.some((l) => l.includes('derivative key mismatch')));
    }
    // a copy row of another width or photo answered by a misbehaving select is ignored (original served)
    const stray = fakeGateway({ evidence: [r2Row()] });
    stray.gw.selectDerivatives = async () => ({ data: [copyRow({ width: 1600 }), copyRow({ evidence_id: E2 })], error: null });
    assert.equal(files(await post(stray.gw, { evidence_ids: [E1], variant: 'w384' }))[0].variant, 'original');
    // an evidence row without a valid sha256 cannot validate any copy
    const { gw } = fakeGateway({ evidence: [r2Row({ sha256: null })], derivatives: [copyRow()] });
    assert.equal(files(await post(gw, { evidence_ids: [E1], variant: 'w384' }))[0].error, 'unavailable');
  });
  it('keeps invisible files not_found and never reads their copies', async () => {
    const { gw, calls } = fakeGateway({ evidence: [], derivatives: [copyRow()] });
    const r = await post(gw, { evidence_ids: [E1], variant: 'w384' });
    assert.deepEqual(files(r)[0], { kind: 'evidence', id: E1, error: 'not_found' });
    assert.ok(!calls.some((c) => c.fn === 'selectDerivatives'));
    const notes = fakeGateway({
      evidence: [r2Row({ evidence_type: 'note', storage_path: null }), r2Row({ id: E2, cloud_purged_at: '2026-11-01T00:00:00Z' })],
      derivatives: [copyRow(), copyRow({ evidence_id: E2 })],
    });
    const n = await post(notes.gw, { evidence_ids: [E1, E2], variant: 'w1600' });
    assert.deepEqual(files(n).map((f) => f.error), ['no_file', 'archived']);
    assert.ok(!notes.calls.some((c) => c.fn === 'selectDerivatives'));
  });
  it('maps a failed copy select and keeps the rate limit as it was', async () => {
    const failed = await post(fakeGateway({ evidence: [r2Row()], derivativeError: { code: 'XX000' } }).gw, { evidence_ids: [E1], variant: 'w384' });
    assert.equal(failed.status, 502);
    const limit = createRateLimit({ calls: 100, ids: 3 });
    const { gw } = fakeGateway({ evidence: [r2Row()], derivatives: [copyRow()] });
    assert.equal((await post(gw, { evidence_ids: [E1, E2], variant: 'w384' }, R2, limit)).status, 200);
    const again = await post(gw, { evidence_ids: [E1, E2], variant: 'w1600' }, R2, limit);
    assert.equal(again.status, 429); // variants count as ids, like originals
  });
  it('needs R2 for a copy, as for any R2 file', async () => {
    const r = await post(fakeGateway({ evidence: [r2Row()], derivatives: [copyRow()] }).gw, { evidence_ids: [E1], variant: 'w384' }, null);
    assert.equal(r.status, 503);
  });
});

describe('evidence-view: erased recording parts (D86)', () => {
  const erased = (over: Partial<EvidenceRow> = {}) => r2Row({
    evidence_type: 'video', mime_type: 'video/mp4', storage_path: evidenceKey(CASE, TASK, SHA, 'mp4'),
    content_erased_at: '2026-12-12T10:00:00Z', ...over,
  });
  it('a request for erased files only: 410 gone, nothing signed, no copy looked up', async () => {
    for (const variant of ['original', 'w512', 'w1024']) {
      const { gw, calls } = fakeGateway({ evidence: [erased()], derivatives: [copyRow({ width: 512, storage_path: copyKey(512, COPY512), sha256: COPY512 })] });
      const r = await post(gw, { evidence_ids: [E1], variant });
      assert.equal(r.status, 410, variant);
      assert.deepEqual(r.body, { ok: false, error: { code: 'gone', message: 'This part of the recording was erased after the operator cropped the recording.' } });
      assert.ok(!JSON.stringify(r.body).includes('X-Amz'), 'no link');
      assert.ok(!calls.some((c) => c.fn === 'selectDerivatives'), 'the frame is not served either');
    }
  });
  it('the same answer for every caller the row is visible to (staff and field: RLS only decides visibility)', async () => {
    for (const uid of ['staff-user', 'field-user']) {
      const r = await post(fakeGateway({ evidence: [erased()], uid }).gw, { evidence_ids: [E1] });
      assert.equal(r.status, 410);
    }
  });
  it('mixed with files in use: 200, the erased id is answered gone, the others get links', async () => {
    const { gw } = fakeGateway({ evidence: [erased({ id: E1 }), r2Row({ id: E2 })] });
    const r = await post(gw, { evidence_ids: [E1, E2] });
    assert.equal(r.status, 200);
    assert.deepEqual(files(r)[0], { kind: 'evidence', id: E1, error: 'gone' });
    assert.ok(typeof files(r)[1].url === 'string');
  });
  it('gone is answered before the R2 configuration is needed; an invisible erased row stays not_found', async () => {
    const r = await post(fakeGateway({ evidence: [erased()] }).gw, { evidence_ids: [E1] }, null);
    assert.equal(r.status, 410);
    const hidden = await post(fakeGateway({ evidence: [] }).gw, { evidence_ids: [E1] });
    assert.deepEqual(files(hidden)[0], { kind: 'evidence', id: E1, error: 'not_found' });
  });
  it('a row without the column (older database) is served as before', async () => {
    const r = await post(fakeGateway({ evidence: [r2Row({ content_erased_at: undefined })] }).gw, { evidence_ids: [E1] });
    assert.equal(r.status, 200);
    assert.ok(typeof files(r)[0].url === 'string');
  });
});
