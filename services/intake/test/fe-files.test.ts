// fe-files edge function (D85): the people/{uid}/ key layout, request validation (type / size / hash), the own-prefix
// guard, upload allowed / refused with a fake rpc, the view path (RLS row → presigned GET), the rate limit and the
// error shapes. Lives here because this workspace runs the Node tests for supabase/functions/_shared.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  agreementKey, ID_KINDS, idPhotoKey, mapDbError, parseFeKey, parseRequest, signedPageKey, signedPdfKey,
} from '../../../supabase/functions/_shared/fe-files/logic.ts';
import { createFeFilesRateLimit, type Gateway, handleFeFiles, MAX_BODY_CHARS } from '../../../supabase/functions/_shared/fe-files/handler.ts';
import { createRateLimit } from '../../../supabase/functions/_shared/evidence-view/logic.ts';

const FE = '4f100000-0000-4000-8000-000000000001';
const FE2 = '4f100000-0000-4000-8000-000000000002';
const ADMIN = '4f200000-0000-4000-8000-000000000001';
const COPY = '4f300000-0000-4000-8000-000000000001';
const ROW = '4f400000-0000-4000-8000-000000000001';
const SHA = 'ab'.repeat(32);
const MB = 1024 * 1024;
const W = { accountId: 'acct', bucket: 'toyam-evidence', accessKeyId: 'WRITEKEY', secretAccessKey: 'WRITESECRETVALUE' };
const RD = { accountId: 'acct', bucket: 'toyam-evidence', accessKeyId: 'READKEY', secretAccessKey: 'READSECRETVALUE' };
const NOW = new Date('2026-12-14T10:00:00Z');

function fakeGateway(opts: {
  uid?: string | null;
  allowed?: unknown;
  rpcError?: { code: string; message?: string };
  viewRows?: unknown;
} = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const gw: Gateway = {
    async verifyCaller() {
      return opts.uid === undefined ? FE : opts.uid;
    },
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (opts.rpcError) return { data: null, error: opts.rpcError };
      if (fn === 'fe_upload_allowed') return { data: opts.allowed === undefined ? true : opts.allowed, error: null };
      if (fn === 'fe_file_for_view') return { data: opts.viewRows === undefined ? [] : opts.viewRows, error: null };
      return { data: null, error: { code: 'XX000' } };
    },
    logError(msg) {
      logs.push(msg);
    },
  };
  return { gw, calls, logs };
}
const open = () => createRateLimit({ calls: 1000, ids: 100_000 });
const post = (gw: Gateway, b: unknown, r2: { write: typeof W | null; read: typeof RD | null } = { write: W, read: RD }, limit = open()) =>
  handleFeFiles('POST', true, JSON.stringify(b), gw, r2, limit, () => NOW);
const up = (over: Record<string, unknown> = {}) => ({
  action: 'upload', r2_key: idPhotoKey(FE, 'aadhaar_front', SHA, 'jpg'), mime: 'image/jpeg', size_bytes: 2 * MB, sha256: SHA, ...over,
});
const code = (r: { body: Record<string, unknown> }) => (r.body.error as { code: string }).code;
const field = (r: { body: Record<string, unknown> }) => (r.body.error as { field?: string }).field;

describe('fe-files key layout', () => {
  it('parses the four areas', () => {
    for (const k of ID_KINDS) {
      assert.deepEqual(parseFeKey(idPhotoKey(FE, k, SHA, 'png')), { area: 'id', userId: FE, kind: k, sha256: SHA, ext: 'png' });
    }
    assert.deepEqual(parseFeKey(agreementKey(FE, SHA)), { area: 'agreement', userId: FE, sha256: SHA, ext: 'pdf' });
    assert.deepEqual(parseFeKey(signedPageKey(FE, COPY, 60, SHA, 'jpg')),
      { area: 'signed_page', userId: FE, copyId: COPY, pageNo: 60, sha256: SHA, ext: 'jpg' });
    assert.deepEqual(parseFeKey(signedPdfKey(FE, COPY, SHA)), { area: 'signed_pdf', userId: FE, copyId: COPY, sha256: SHA, ext: 'pdf' });
  });

  it('refuses traversal, other prefixes and anything off the layout', () => {
    const bad = [
      `people/${FE}/id/../${FE2}/id/pan-${SHA}.jpg`,
      `people/${FE}/../${FE2}/id/pan-${SHA}.jpg`,
      `people/${FE}/id/pan-${SHA}.jpg/..`,
      `people/${FE}//id/pan-${SHA}.jpg`,
      `/people/${FE}/id/pan-${SHA}.jpg`,
      `people/${FE}/id/pan-${SHA}.JPG`,
      `people/${FE.toUpperCase()}/id/pan-${SHA}.jpg`,
      `people/${FE}/id/pan-${SHA.toUpperCase()}.jpg`,
      `people/${FE}/id/voter_id-${SHA}.jpg`,
      `people/${FE}/id/pan-${SHA}.pdf`,
      `people/${FE}/id/pan-${SHA}.jpeg`,
      `people/${FE}/id/pan-${SHA.slice(2)}.jpg`,
      `people/${FE}/agreement/${SHA}.jpg`,
      `people/${FE}/agreement/v1-${SHA}.pdf`,
      `people/${FE}/signed/${COPY}/page-0-${SHA}.jpg`,
      `people/${FE}/signed/${COPY}/page-61-${SHA}.jpg`,
      `people/${FE}/signed/${COPY}/page-01-${SHA}.jpg`,
      `people/${FE}/signed/${COPY}/page-1-${SHA}.pdf`,
      `people/${FE}/signed/${COPY}/${SHA}.jpg`,
      `people/${FE}/signed/not-a-uuid/${SHA}.pdf`,
      `cases/${FE}/tasks/${COPY}/${SHA}.jpg`,
      `people/${FE}/id/pan-${SHA}.jpg%00`,
      `people/${FE}/id/pan-${SHA}.jpg\n`,
      `people/%2e%2e/id/pan-${SHA}.jpg`,
      '',
    ];
    for (const k of bad) assert.equal(parseFeKey(k), null, k);
    assert.equal(parseFeKey(42), null);
    assert.equal(parseFeKey(null), null);
  });
});

describe('fe-files request validation', () => {
  it('accepts a well-formed upload and normalises the type', () => {
    const r = parseRequest(up({ mime: 'IMAGE/JPEG; q=1' }));
    assert.equal(r.ok, true);
    if (r.ok && r.value.action === 'upload') assert.equal(r.value.mime, 'image/jpeg');
  });

  it('needs an action', () => {
    for (const b of [{}, { action: 'delete' }]) {
      const r = parseRequest(b);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.failure.error.field, 'action');
    }
    for (const b of [null, [], 'x']) {
      const r = parseRequest(b);
      assert.equal(!r.ok && r.failure.error.code, 'invalid_body');
    }
  });

  it('refuses a wrong extension / type pair and other types', () => {
    const pairs: [string, string, string][] = [
      [idPhotoKey(FE, 'pan', SHA, 'jpg'), 'image/png', 'invalid_input'],
      [idPhotoKey(FE, 'pan', SHA, 'png'), 'image/jpeg', 'invalid_input'],
      [agreementKey(FE, SHA), 'image/jpeg', 'invalid_input'],
      [signedPageKey(FE, COPY, 1, SHA, 'jpg'), 'application/pdf', 'invalid_input'],
      [idPhotoKey(FE, 'pan', SHA, 'jpg'), 'image/heic', 'unsupported_type'],
      [agreementKey(FE, SHA), 'text/html', 'unsupported_type'],
    ];
    for (const [r2_key, mime, c] of pairs) {
      const r = parseRequest(up({ r2_key, mime }));
      assert.equal(r.ok, false, `${r2_key} ${mime}`);
      if (!r.ok) {
        assert.equal(r.failure.error.code, c);
        assert.equal(r.failure.error.field, 'mime');
      }
    }
  });

  it('caps images at 20 MB and PDFs at 25 MB', () => {
    const img = (size_bytes: number) => parseRequest(up({ size_bytes }));
    const pdf = (size_bytes: number) => parseRequest(up({ r2_key: agreementKey(FE, SHA), mime: 'application/pdf', size_bytes }));
    assert.equal(img(20 * MB).ok, true);
    assert.equal(pdf(25 * MB).ok, true);
    for (const r of [img(20 * MB + 1), pdf(25 * MB + 1)]) {
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.equal(r.failure.status, 413);
        assert.equal(r.failure.error.code, 'file_too_large');
      }
    }
    for (const s of [0, -1, 1.5, '100', null, Number.MAX_SAFE_INTEGER + 2]) {
      const r = img(s as number);
      assert.equal(!r.ok && r.failure.error.field, 'size_bytes', String(s));
    }
  });

  it('needs a well-formed sha256 that equals the one in the key', () => {
    for (const sha256 of ['AB'.repeat(32), 'ab'.repeat(31), 'zz'.repeat(32), undefined]) {
      const r = parseRequest(up({ sha256 }));
      assert.equal(!r.ok && r.failure.error.field, 'sha256');
    }
    const other = 'cd'.repeat(32);
    const r = parseRequest(up({ sha256: other }));
    assert.equal(!r.ok && r.failure.error.message, 'sha256 does not match the hash in r2_key.');
  });

  it('validates view requests', () => {
    const ok = parseRequest({ action: 'view', kind: 'agreement', id: ROW.toUpperCase(), download: true });
    assert.deepEqual(ok, { ok: true, value: { action: 'view', kind: 'agreement', id: ROW, download: true } });
    const d = parseRequest({ action: 'view', kind: 'signed_page', id: ROW });
    assert.equal(d.ok && d.value.action === 'view' && d.value.download, false);
    for (const [b, f] of [
      [{ action: 'view', kind: 'evidence', id: ROW }, 'kind'],
      [{ action: 'view', kind: 'id_photo', id: 'x' }, 'id'],
      [{ action: 'view', kind: 'id_photo', id: ROW, download: 'yes' }, 'download'],
    ] as const) {
      const r = parseRequest(b);
      assert.equal(!r.ok && r.failure.error.field, f);
    }
  });

  it('maps database errors', () => {
    assert.equal(mapDbError({ code: 'PGRST301' }).status, 401);
    assert.equal(mapDbError({ code: '42501' }).error.code, 'forbidden');
    assert.equal(mapDbError({ code: '22023', message: 'photo_not_needed' }).error.message, 'photo_not_needed');
    assert.equal(mapDbError({ code: 'XX000', message: 'secret detail' }).error.message, 'Something went wrong. Try again later.');
    assert.equal(mapDbError({ code: 'P0002', message: 'no such copy' }).status, 404);
    const c = mapDbError({ code: '55000', message: 'x', hint: 'copy_under_review' });
    assert.equal(c.status, 409);
    assert.equal(c.error.code, 'conflict');
    assert.equal(c.error.message, 'copy_under_review');
    assert.equal(mapDbError({ code: '55000', message: 'internal detail', hint: 'Not A Code!' }).error.message, 'This cannot be done now.');
  });
});

describe('fe-files upload flow', () => {
  it('an FE gets a PUT bound to hash, size and type for their own card photo after fe_upload_allowed', async () => {
    const { gw, calls } = fakeGateway();
    const r = await post(gw, up());
    assert.equal(r.status, 200);
    assert.deepEqual(calls, [{ fn: 'fe_upload_allowed', args: { p_r2_key: idPhotoKey(FE, 'aadhaar_front', SHA, 'jpg'), p_mime: 'image/jpeg', p_size_bytes: 2 * MB } }]);
    const b = r.body as Record<string, any>;
    assert.equal(b.ok, true);
    assert.equal(b.method, 'PUT');
    assert.equal(b.r2_key, idPhotoKey(FE, 'aadhaar_front', SHA, 'jpg'));
    assert.deepEqual(b.headers, { 'content-type': 'image/jpeg', 'x-amz-content-sha256': SHA });
    assert.equal(b.expires_in, 600);
    const u = new URL(b.url);
    assert.equal(u.host, 'acct.r2.cloudflarestorage.com');
    assert.equal(u.pathname, `/toyam-evidence/people/${FE}/id/aadhaar_front-${SHA}.jpg`);
    assert.match(u.searchParams.get('X-Amz-Credential')!, /^WRITEKEY\//, 'signed with the write token');
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;x-amz-content-sha256');
    assert.ok(!JSON.stringify(b).includes('SECRETVALUE'));
  });

  it('a card photo or page photo under another user\'s prefix is refused before the database is asked', async () => {
    for (const r2_key of [idPhotoKey(FE2, 'pan', SHA, 'jpg'), signedPageKey(FE2, COPY, 2, SHA, 'jpg')]) {
      const { gw, calls } = fakeGateway({ uid: FE });
      const r = await post(gw, up({ r2_key }));
      assert.equal(r.status, 403);
      assert.equal(code(r), 'forbidden');
      assert.equal(calls.length, 0);
    }
  });

  it('an admin presigns an agreement PDF under the FE\'s prefix when the database allows it', async () => {
    const { gw, calls } = fakeGateway({ uid: ADMIN });
    const r = await post(gw, up({ r2_key: agreementKey(FE, SHA), mime: 'application/pdf', size_bytes: 400_000 }));
    assert.equal(r.status, 200);
    assert.equal(calls[0].fn, 'fe_upload_allowed');
    assert.deepEqual((r.body as Record<string, any>).headers, { 'content-type': 'application/pdf', 'x-amz-content-sha256': SHA });
  });

  it('fe_upload_allowed false / null / an error → refused, no URL', async () => {
    for (const allowed of [false, null, 'true', 1]) {
      const { gw } = fakeGateway({ allowed });
      const r = await post(gw, up({ r2_key: signedPdfKey(FE, COPY, SHA), mime: 'application/pdf' }));
      assert.equal(r.status, 403, String(allowed));
      assert.equal(code(r), 'forbidden');
      assert.equal(JSON.stringify(r.body).includes('X-Amz'), false);
    }
    const denied = await post(fakeGateway({ rpcError: { code: '42501' } }).gw, up());
    assert.equal(denied.status, 403);
    const broken = fakeGateway({ rpcError: { code: 'XX000', message: 'boom' } });
    const r = await post(broken.gw, up());
    assert.equal(r.status, 502);
    assert.equal(code(r), 'upstream_error');
    assert.equal(broken.logs.length, 1);
    assert.ok(!broken.logs[0].includes('boom'));
  });

  it('validation errors come before the database; missing write token → 503', async () => {
    const { gw, calls } = fakeGateway();
    const r = await post(gw, up({ size_bytes: 21 * MB }));
    assert.equal(r.status, 413);
    assert.equal(field(r), 'size_bytes');
    const k = await post(gw, up({ r2_key: `people/${FE}/id/../pan-${SHA}.jpg` }));
    assert.equal(k.status, 400);
    assert.equal(field(k), 'r2_key');
    assert.equal(calls.length, 0);
    const s = await post(gw, up(), { write: null, read: RD });
    assert.equal(s.status, 503);
    assert.equal(code(s), 'storage_not_configured');
  });
});

describe('fe-files view flow', () => {
  it('signs a 300 s GET with the read token for the row RLS returns', async () => {
    const key = signedPdfKey(FE, COPY, SHA);
    const { gw, calls } = fakeGateway({ viewRows: [{ r2_key: key, mime: 'application/pdf', file_name: 'Signed agreement v1.pdf' }] });
    const r = await post(gw, { action: 'view', kind: 'signed_copy', id: ROW });
    assert.equal(r.status, 200);
    assert.deepEqual(calls, [{ fn: 'fe_file_for_view', args: { p_kind: 'signed_copy', p_id: ROW } }]);
    const b = r.body as Record<string, any>;
    assert.equal(b.expires_in, 300);
    assert.equal(b.expires_at, '2026-12-14T10:05:00.000Z');
    assert.equal(b.content_type, 'application/pdf');
    assert.equal(b.disposition, 'inline');
    assert.equal(b.file_name, 'Signed agreement v1.pdf');
    const u = new URL(b.url);
    assert.equal(u.pathname, `/toyam-evidence/${key}`);
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.match(u.searchParams.get('X-Amz-Credential')!, /^READKEY\//);
    assert.equal(u.searchParams.get('response-content-type'), 'application/pdf');
    assert.match(u.searchParams.get('response-content-disposition')!, /^inline; filename="Signed agreement v1\.pdf"/);
  });

  it('download: attachment with a sanitised name; no name → fallback by kind', async () => {
    const key = idPhotoKey(FE, 'aadhaar_back', SHA, 'jpg');
    let { gw } = fakeGateway({ viewRows: { r2_key: key, file_name: '../../etc/"aadhaar"\u0007.jpg' } });
    let r = await post(gw, { action: 'view', kind: 'id_photo', id: ROW, download: true });
    let b = r.body as Record<string, any>;
    assert.equal(b.disposition, 'attachment');
    assert.equal(b.file_name, 'aadhaar.jpg');
    assert.match(new URL(b.url).searchParams.get('response-content-disposition')!, /^attachment; filename="aadhaar\.jpg"/);
    ({ gw } = fakeGateway({ viewRows: [{ r2_key: key, file_name: null }] }));
    r = await post(gw, { action: 'view', kind: 'id_photo', id: ROW });
    b = r.body as Record<string, any>;
    assert.equal(b.file_name, 'aadhaar_back.jpg');
    assert.equal(b.content_type, 'image/jpeg');
  });

  it('a row not returned (missing or not visible) → 404 not_found', async () => {
    for (const viewRows of [[], null]) {
      const r = await post(fakeGateway({ viewRows }).gw, { action: 'view', kind: 'agreement', id: ROW });
      assert.equal(r.status, 404);
      assert.equal(code(r), 'not_found');
    }
  });

  it('a signed copy without its PDF yet → 409 no_file', async () => {
    const r = await post(fakeGateway({ viewRows: [{ r2_key: null, mime: null, file_name: null }] }).gw, { action: 'view', kind: 'signed_copy', id: ROW });
    assert.equal(r.status, 409);
    assert.equal(code(r), 'no_file');
  });

  it('a stored key off the layout or of another kind is never signed', async () => {
    for (const [kind, r2_key] of [
      ['agreement', idPhotoKey(FE, 'pan', SHA, 'jpg')],
      ['id_photo', `cases/${FE}/tasks/${COPY}/${SHA}.jpg`],
      ['signed_page', signedPdfKey(FE, COPY, SHA)],
      ['signed_copy', `people/${FE}/signed/${COPY}/../../agreement/${SHA}.pdf`],
    ]) {
      const { gw, logs } = fakeGateway({ viewRows: [{ r2_key, mime: 'application/pdf', file_name: 'x.pdf' }] });
      const r = await post(gw, { action: 'view', kind, id: ROW });
      assert.equal(r.status, 502, `${kind} ${r2_key}`);
      assert.equal(code(r), 'unavailable');
      assert.equal(JSON.stringify(r.body).includes('X-Amz'), false);
      assert.equal(logs.length, 1);
    }
  });

  it('the type served comes from the key\'s extension, not the row', async () => {
    const { gw } = fakeGateway({ viewRows: [{ r2_key: agreementKey(FE, SHA), mime: 'text/html', file_name: 'a.html' }] });
    const b = (await post(gw, { action: 'view', kind: 'agreement', id: ROW })).body as Record<string, any>;
    assert.equal(b.content_type, 'application/pdf');
    assert.equal(new URL(b.url).searchParams.get('response-content-type'), 'application/pdf');
  });

  it('missing read token → 503 after the access check', async () => {
    const { gw, calls } = fakeGateway({ viewRows: [{ r2_key: agreementKey(FE, SHA) }] });
    const r = await post(gw, { action: 'view', kind: 'agreement', id: ROW }, { write: W, read: null });
    assert.equal(r.status, 503);
    assert.equal(calls.length, 1);
  });
});

describe('fe-files request guards', () => {
  it('POST only, a user session, a small JSON body', async () => {
    const { gw, calls } = fakeGateway();
    assert.equal((await handleFeFiles('GET', true, '', gw, { write: W, read: RD }, open())).status, 405);
    const noAuth = await handleFeFiles('POST', false, JSON.stringify(up()), gw, { write: W, read: RD }, open());
    assert.equal(noAuth.status, 401);
    assert.equal(code(noAuth), 'unauthorized');
    const big = await handleFeFiles('POST', true, 'x'.repeat(MAX_BODY_CHARS + 1), gw, { write: W, read: RD }, open());
    assert.equal(code(big), 'invalid_body');
    const junk = await handleFeFiles('POST', true, '{nope', gw, { write: W, read: RD }, open());
    assert.equal(code(junk), 'invalid_body');
    assert.equal(calls.length, 0);
    const expired = await post(fakeGateway({ uid: null }).gw, up());
    assert.equal(expired.status, 401);
  });

  it('error shape is {ok:false, error:{code, message, field?}}', async () => {
    const r = await post(fakeGateway().gw, up({ sha256: 'x' }));
    assert.equal(r.body.ok, false);
    assert.deepEqual(Object.keys(r.body.error as object).sort(), ['code', 'field', 'message']);
  });

  it('rate limit: 60 requests a minute per user, then 429 with Retry-After', async () => {
    const limit = createFeFilesRateLimit();
    const { gw } = fakeGateway();
    for (let i = 0; i < 60; i++) assert.equal((await post(gw, up(), { write: W, read: RD }, limit)).status, 200);
    const r = await post(gw, up(), { write: W, read: RD }, limit);
    assert.equal(r.status, 429);
    assert.equal(code(r), 'rate_limited');
    assert.ok((r.retryAfter ?? 0) >= 1);
    // another user is not affected
    assert.equal((await post(fakeGateway({ uid: FE2 }).gw, up({ r2_key: idPhotoKey(FE2, 'pan', SHA, 'jpg') }), { write: W, read: RD }, limit)).status, 200);
  });
});
