// D85 signed agreement copy job source: page photos → one PDF with the real D83 builder (pdf-lib, the build the edge
// function loads), fake db / store / R2 PUT. Page order, hash-bound upload under people/{uid}/signed/{copy}/,
// hash mismatch / bad keys / missing pages, deadline hand-back and the off switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { PdfLibLike } from '../src/compiled-pdf/build.ts';
import { createFeSignedCopyDeps, feContextPages, feSignedCopySource, signedCopyTitle } from '../src/fe-signed-copy/index.ts';
import type { FeSignedCopyContext, FeSignedCopyDb, FeSignedCopyJob } from '../src/fe-signed-copy/index.ts';
import type { ObjectStore } from '../src/storage.ts';
import { StoreError } from '../src/storage.ts';
import { memoryLogger } from '../src/log.ts';

// @ts-ignore -- the dist build has no types; it is the file the edge function imports
const lib = (await import('pdf-lib/dist/pdf-lib.esm.min.js')) as unknown as PdfLibLike & { PDFDocument: { load(b: Uint8Array): Promise<any> } };

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const UID = '5a100000-0000-4000-8000-000000000001';
const COPY = '5a200000-0000-4000-8000-000000000001';
const R2 = { accountId: 'acc', bucket: 'bkt', accessKeyId: 'AK', secretAccessKey: 'SK' };

/** A JPEG of w × h whose pixels are all `shade`, so the page order can be read back from the PDF's image sizes. */
async function jpeg(w: number, h: number): Promise<Uint8Array> {
  const raw = Buffer.alloc(16 * 16 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (Math.random() * 255) | 0;
  return new Uint8Array(await sharp(raw, { raw: { width: 16, height: 16, channels: 3 } }).resize(w, h).jpeg({ quality: 80 }).toBuffer());
}

const pageKey = (k: number, s: string, ext = 'jpg', uid = UID, copy = COPY) => `people/${uid}/signed/${copy}/page-${k}-${s}.${ext}`;

/** n pages; page k is (600 + k) px wide so the PDF's page order can be checked. Listed out of order on purpose. */
async function fixture(n: number) {
  const files = new Map<string, Uint8Array>();
  const pages: FeSignedCopyContext['pages'] = [];
  for (let k = n; k >= 1; k--) {
    const b = await jpeg(600 + k, 900);
    const key = pageKey(k, sha(b));
    files.set(key, b);
    pages.push({ page_no: k, r2_key: key, sha256: sha(b), mime: 'image/jpeg', size_bytes: b.byteLength, created_at: '2026-12-14T05:00:00Z' });
  }
  const ctx: FeSignedCopyContext = {
    job: { id: 'j1', copy_id: COPY, created_at: '2026-12-14T05:01:00Z', attempts: 1 },
    copy: { id: COPY, source: 'page_photos', created_at: '2026-12-14T04:59:00Z', r2_key: null },
    agreement: { user_id: UID, version: 2, page_count: n, page_code: 'A-5A10-v2 · 1a2b3c4d' },
    pages,
  };
  return { files, ctx };
}

interface Fake {
  db: FeSignedCopyDb; calls: string[];
  recorded: Array<{ r2_key: string; sha256: string; size_bytes: number }>;
  completed: Array<{ status: string; error: string; final: boolean }>;
}
function fakeDb(ctx: FeSignedCopyContext): Fake {
  const calls: string[] = [];
  const recorded: Fake['recorded'] = [];
  const completed: Fake['completed'] = [];
  let claimed = false;
  const job: FeSignedCopyJob = { id: ctx.job.id, copy_id: COPY, attempts: 1, max_attempts: 3 };
  return {
    calls, recorded, completed,
    db: {
      async claim() { calls.push('claim'); if (claimed) return []; claimed = true; return [job]; },
      async context() { calls.push('context'); return ctx; },
      async record(_id, _w, pdf) { calls.push('record'); recorded.push(pdf); },
      async release() { calls.push('release'); },
      async complete(_id, _w, status, error, final) { calls.push('complete'); completed.push({ status, error, final }); },
    },
  };
}
function fakeStore(files: Map<string, Uint8Array>, delayMs = 0): ObjectStore {
  return {
    async get(backend, path, o) {
      assert.equal(backend, 'r2');
      if (delayMs) await new Promise((r, j) => { const t = setTimeout(r, delayMs); o.signal?.addEventListener('abort', () => { clearTimeout(t); j(o.signal?.reason); }); });
      const b = files.get(path);
      if (!b) throw new StoreError('R2 GET failed: HTTP 404', false);
      return b;
    },
  };
}
function putFetch(puts: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }>, status = 200) {
  return async (url: string, init: RequestInit) => {
    puts.push({ url, headers: init.headers as Record<string, string>, body: init.body as Uint8Array });
    return new Response(null, { status });
  };
}
const run = (src: ReturnType<typeof feSignedCopySource>, deadlineMs = 110_000, signal = new AbortController().signal) =>
  src.runOnce({ deadline: Date.now() + deadlineMs, signal, log: memoryLogger() });
const source = (f: Fake, files: Map<string, Uint8Array>, puts: Parameters<typeof putFetch>[0] = [], status = 200) =>
  feSignedCopySource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch(puts, status) });

test('signed copy: pages in page order, hash-bound PUT under people/{uid}/signed/{copy}/, recorded', async () => {
  const { files, ctx } = await fixture(4);
  const f = fakeDb(ctx);
  const puts: Parameters<typeof putFetch>[0] = [];
  assert.deepEqual(await run(source(f, files, puts)), { worked: 1 });
  assert.equal(puts.length, 1);
  const body = puts[0].body;
  const r = f.recorded[0];
  assert.equal(r.sha256, sha(body));
  assert.equal(r.size_bytes, body.byteLength);
  assert.equal(r.r2_key, `people/${UID}/signed/${COPY}/${r.sha256}.pdf`);
  assert.match(puts[0].url, new RegExp(`^https://acc\\.r2\\.cloudflarestorage\\.com/bkt/people/${UID}/signed/${COPY}/${r.sha256}\\.pdf\\?`));
  assert.equal(puts[0].headers['x-amz-content-sha256'], r.sha256);
  assert.equal(puts[0].headers['content-type'], 'application/pdf');
  assert.deepEqual(f.completed, []);
  const doc = await lib.PDFDocument.load(body);
  assert.equal(doc.getPageCount(), 4);
  assert.equal(doc.getTitle(), 'Signed agreement v2 · A-5A10-v2 · 1a2b3c4d');
  // page k's photo is (600 + k) px wide: PDF page k shows page photo k
  const PN = (lib as any).PDFName;
  const widths = doc.getPages().map((p: any) => {
    const xo = p.node.Resources().lookup(PN.of('XObject'));
    const img = xo.lookup(xo.keys()[0]);
    return img.dict.lookup(PN.of('Width')).asNumber();
  });
  assert.deepEqual(widths, [601, 602, 603, 604]);
});

test('signed copy: same pages twice give the same bytes (same key on a retry)', async () => {
  const { files, ctx } = await fixture(2);
  const a: Parameters<typeof putFetch>[0] = [];
  const b: Parameters<typeof putFetch>[0] = [];
  await run(source(fakeDb(ctx), files, a));
  await run(source(fakeDb(ctx), files, b));
  assert.equal(sha(a[0].body), sha(b[0].body));
});

test('page order: the context is sorted by page_no before reading', async () => {
  const { ctx } = await fixture(3);
  const r = feContextPages(ctx);
  assert.deepEqual(r.pages.map((p) => p.page_no), [1, 2, 3]);
  assert.equal(r.userId, UID);
  assert.equal(r.copyId, COPY);
  assert.ok(r.pages.every((p) => p.document && p.copy === null && p.storage_backend === 'r2'));
});

test('a page whose bytes do not match its hash fails the job for good', async () => {
  const { files, ctx } = await fixture(3);
  files.set(ctx.pages[1].r2_key, await jpeg(50, 50));                 // tampered page 2
  const f = fakeDb(ctx);
  await run(source(f, files));
  assert.equal(f.recorded.length, 0);
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'hash_mismatch: page 2', final: true }]);
});

test('page keys must name this user, this copy, this page number and this hash', async () => {
  const other = '5a100000-0000-4000-8000-000000000009';
  const cases: Array<[string, (c: FeSignedCopyContext) => void]> = [
    ['other user', (c) => { c.pages[0].r2_key = pageKey(c.pages[0].page_no, c.pages[0].sha256, 'jpg', other); }],
    ['other copy', (c) => { c.pages[0].r2_key = pageKey(c.pages[0].page_no, c.pages[0].sha256, 'jpg', UID, other); }],
    ['other page', (c) => { c.pages[0].r2_key = pageKey(c.pages[0].page_no + 10, c.pages[0].sha256); }],
    ['other hash', (c) => { c.pages[0].r2_key = pageKey(c.pages[0].page_no, 'f'.repeat(64)); }],
    ['case key', (c) => { c.pages[0].r2_key = `cases/${UID}/tasks/${COPY}/${c.pages[0].sha256}.jpg`; }],
    ['traversal', (c) => { c.pages[0].r2_key = `people/${UID}/signed/${COPY}/../../id/pan-${c.pages[0].sha256}.jpg`; }],
  ];
  for (const [name, mutate] of cases) {
    const { files, ctx } = await fixture(2);
    mutate(ctx);
    const f = fakeDb(ctx);
    const puts: Parameters<typeof putFetch>[0] = [];
    await run(source(f, files, puts));
    assert.equal(puts.length, 0, name);
    assert.equal(f.completed.length, 1, name);
    assert.match(f.completed[0].error, /^page_key_mismatch: page \d+$/, name);
    assert.equal(f.completed[0].final, true, name);
  }
});

test('a missing page photo is retried (not final); R2 PUT errors retry; too large / no pages / wrong type are final', async () => {
  let { files, ctx } = await fixture(2);
  files.delete(ctx.pages[0].r2_key);
  let f = fakeDb(ctx);
  await run(source(f, files));
  assert.equal(f.completed[0].final, false);
  assert.match(f.completed[0].error, /^page_missing: page 2$/);              // fixture lists page 2 first

  ({ files, ctx } = await fixture(1));
  f = fakeDb(ctx);
  await run(source(f, files, [], 503));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'r2_put_http_503', final: false }]);

  ({ files, ctx } = await fixture(1));
  ctx.pages[0].size_bytes = 13 * 1024 * 1024;                               // over the builder's 12 MB original cap
  f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'page_too_large: page 1', final: true }]);

  ({ files, ctx } = await fixture(1));
  ctx.pages[0].mime = 'image/heic';
  f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'page_unsupported_type: page 1', final: true }]);

  ({ files, ctx } = await fixture(1));
  ctx.pages = [];
  f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'no_pages', final: true }]);

  ({ files, ctx } = await fixture(1));
  const notPhoto = new TextEncoder().encode('%PDF-1.7 not a photo');
  ctx.pages[0] = { ...ctx.pages[0], sha256: sha(notPhoto), r2_key: pageKey(1, sha(notPhoto)) };
  files.set(ctx.pages[0].r2_key, notPhoto);
  f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'page_not_an_image: page 1', final: true }]);
});

test('a copy that already has its PDF is skipped; a scanned copy is not compiled', async () => {
  let { files, ctx } = await fixture(1);
  ctx.copy.r2_key = `people/${UID}/signed/${COPY}/${'e'.repeat(64)}.pdf`;
  let f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'skipped', error: 'already_recorded', final: true }]);

  ({ files, ctx } = await fixture(1));
  ctx.copy.source = 'scanned_pdf';
  f = fakeDb(ctx);
  await run(source(f, files));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'not_page_photos', final: true }]);
});

test('at the deadline the job is handed back, not failed', async () => {
  const { files, ctx } = await fixture(2);
  const f = fakeDb(ctx);
  const src = feSignedCopySource({ db: f.db, store: fakeStore(files, 500), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w',
    fetch: putFetch([]), options: { minJobMs: 0 } });
  await run(src, 100);
  assert.ok(f.calls.includes('release'));
  assert.deepEqual(f.completed, []);
  assert.deepEqual(f.recorded, []);
});

test('on abort the job is handed back', async () => {
  const { files, ctx } = await fixture(2);
  const f = fakeDb(ctx);
  const ac = new AbortController();
  const src = feSignedCopySource({ db: f.db, store: fakeStore(files, 500), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w',
    fetch: putFetch([]), options: { minJobMs: 0 } });
  setTimeout(() => ac.abort(new Error('runner stopping')), 50);
  await run(src, 110_000, ac.signal);
  assert.ok(f.calls.includes('release'));
  assert.deepEqual(f.completed, []);
});

test('off without the R2 write or read token (or FE_SIGNED_COPY=off): nothing is claimed', async () => {
  const sb = { rpc: async () => ({ data: [], error: null }) };
  const store = fakeStore(new Map());
  const full = { R2_ACCOUNT_ID: 'a', R2_BUCKET: 'b', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_READ_ACCESS_KEY_ID: 'rk', R2_READ_SECRET_ACCESS_KEY: 'rs' };
  assert.notEqual(createFeSignedCopyDeps(sb, store, full, 'w', async () => lib).r2Write, null);
  assert.equal(createFeSignedCopyDeps(sb, store, { ...full, R2_READ_ACCESS_KEY_ID: undefined }, 'w', async () => lib).r2Write, null);
  assert.equal(createFeSignedCopyDeps(sb, store, { ...full, R2_SECRET_ACCESS_KEY: undefined }, 'w', async () => lib).r2Write, null);
  const off = createFeSignedCopyDeps(sb, store, { ...full, FE_SIGNED_COPY: 'off' }, 'w', async () => lib);
  assert.equal(off.r2Write, null);
  assert.equal(off.offReason, 'FE_SIGNED_COPY=off');

  const { files, ctx } = await fixture(1);
  const f = fakeDb(ctx);
  const log = memoryLogger();
  const r = await feSignedCopySource({ db: f.db, store: fakeStore(files), r2Write: null, loadPdfLib: async () => lib, workerId: 'w' })
    .runOnce({ deadline: Date.now() + 100_000, signal: new AbortController().signal, log });
  assert.deepEqual(r, { worked: 0 });
  assert.deepEqual(f.calls, []);
  assert.equal(log.lines[0].event, 'fe_signed_copy_off');
});

test('the Supabase db adapter calls the contract functions with the contract arguments', async () => {
  const seen: Array<[string, Record<string, unknown> | undefined]> = [];
  const sb = { rpc: async (fn: string, args?: Record<string, unknown>) => { seen.push([fn, args]); return { data: fn === 'claim_fe_signed_copy_jobs' ? [] : null, error: null }; } };
  const deps = createFeSignedCopyDeps(sb, fakeStore(new Map()), {}, 'worker-1', async () => lib);
  await deps.db.claim(1, 'w', 5);
  await deps.db.context('j');
  await deps.db.record('j', 'w', { r2_key: 'k', sha256: 's', size_bytes: 9 });
  await deps.db.release('j', 'w');
  await deps.db.complete('j', 'w', 'failed', 'x', true);
  assert.deepEqual(seen, [
    ['claim_fe_signed_copy_jobs', { p_limit: 1, p_worker: 'w', p_lease_minutes: 5 }],
    ['fe_signed_copy_context', { p_job_id: 'j' }],
    ['record_fe_signed_copy_pdf', { p_job_id: 'j', p_worker: 'w', p_r2_key: 'k', p_sha256: 's', p_size_bytes: 9 }],
    ['release_fe_signed_copy_job', { p_job_id: 'j', p_worker: 'w' }],
    ['complete_fe_signed_copy_job', { p_job_id: 'j', p_worker: 'w', p_status: 'failed', p_error: 'x', p_final: true }],
  ]);
  assert.equal(deps.workerId, 'worker-1-fe');
});

test('title carries the version and page code in WinAnsi', () => {
  assert.equal(signedCopyTitle(1, null), 'Signed agreement v1');
  assert.equal(signedCopyTitle(3, 'A-12ab-v3 · ₹ 9f'), 'Signed agreement v3 · A-12ab-v3 · ? 9f');
});
