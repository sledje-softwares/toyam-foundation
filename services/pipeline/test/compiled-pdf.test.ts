// D83 compiled PDFs: page plan, EXIF orientation, footer, the pdf-lib builder (real pdf-lib, the same self-contained
// ESM build the edge function loads from jsDelivr) and the job source with fake db / store / R2 PUT. Includes the
// 30-page timing check against pipeline-run's 110 s deadline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { buildPdf, footerText, istStamp, jpegOrientation, planPages, PLAN_BUDGET_BYTES, sniffImageKind, winAnsi } from '../src/compiled-pdf/build.ts';
import type { ContextPage, PdfLibLike } from '../src/compiled-pdf/build.ts';
import { compiledPdfSource, RpcError } from '../src/compiled-pdf/index.ts';
import type { CompiledContext, CompiledDb, CompiledJob, CompiledResult } from '../src/compiled-pdf/index.ts';
import type { ObjectStore } from '../src/storage.ts';
import { StoreError } from '../src/storage.ts';
import { memoryLogger } from '../src/log.ts';

// @ts-ignore -- the dist build has no types; it is the file the edge function imports
const lib = (await import('pdf-lib/dist/pdf-lib.esm.min.js')) as unknown as PdfLibLike & { PDFDocument: { load(b: Uint8Array): Promise<any> } };

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function jpeg(w: number, h: number, opts: { orientation?: number; noisy?: boolean } = {}): Promise<Uint8Array> {
  const sw = opts.noisy ? w : Math.max(8, Math.round(w / 8));
  const sh = opts.noisy ? h : Math.max(8, Math.round(h / 8));
  const raw = Buffer.alloc(sw * sh * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (Math.random() * 255) | 0;
  let img = sharp(raw, { raw: { width: sw, height: sh, channels: 3 } }).resize(w, h);
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return new Uint8Array(await img.jpeg({ quality: 85 }).toBuffer());
}
async function png(w: number, h: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: w, height: h, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 0.5 } } }).png().toBuffer());
}

function page(n: number, over: Partial<ContextPage> = {}): ContextPage {
  return {
    page_no: n, evidence_id: `e${n}`, problem: null, storage_backend: 'r2', storage_path: `cases/c/tasks/t/o${n}.jpg`, sha256: 'a'.repeat(64),
    mime_type: 'image/jpeg', size_bytes: 3_000_000, captured_at: '2026-12-08T08:30:00Z', received_at: '2026-12-08T08:31:00Z', document: false,
    copy: { width: 1024, storage_path: `derived/c/o${n}/w1024-x.jpg`, sha256: 'b'.repeat(64), size_bytes: 200_000 }, ...over,
  };
}

// ------------------------------------------------------------------ plan

test('plan: documents use the original, other photos the 1024 copy, else the original', () => {
  const r = planPages([page(2, { document: true }), page(1), page(3, { copy: null })]);
  assert.deepEqual(r.pages.map((p) => `${p.evidence_id}:${p.variant}`), ['e1:w1024', 'e2:original', 'e3:original']);
  assert.equal(r.tooLarge, false);
  assert.deepEqual(r.skipped, []);
});

test('plan: problems and unembeddable files are skipped with a reason', () => {
  const r = planPages([page(1, { problem: 'withdrawn' }), page(2, { mime_type: 'image/heic', copy: null }), page(3, { mime_type: 'image/heic' })]);
  assert.deepEqual(r.skipped, [{ evidence_id: 'e1', reason: 'withdrawn' }, { evidence_id: 'e2', reason: 'unsupported_type' }]);
  assert.deepEqual(r.pages.map((p) => p.variant), ['w1024']);          // a HEIC original with a copy: the copy
});

test('plan: a large PNG original is not embedded (decoded by pdf-lib); its copy is used', () => {
  const r = planPages([page(1, { document: true, mime_type: 'image/png', size_bytes: 6_000_000 })]);
  assert.equal(r.pages[0].variant, 'w1024');
});

test('plan: over the 25 MB budget, document originals give way to copies, largest first', () => {
  const pages = Array.from({ length: 10 }, (_, i) => page(i + 1, { document: true, size_bytes: 3_000_000 + i * 100_000 }));
  const r = planPages(pages);
  assert.equal(r.tooLarge, false);
  const est = r.pages.reduce((s, p) => s + p.estBytes, 0);
  assert.ok(est <= PLAN_BUDGET_BYTES);
  assert.equal(r.pages[9].variant, 'w1024', 'the largest original went first');
  assert.equal(r.pages[0].variant, 'original', 'small ones stay originals');
});

test('plan: too large even with copies', () => {
  const r = planPages(Array.from({ length: 5 }, (_, i) => page(i + 1, { copy: null, size_bytes: 9_000_000 })));
  assert.equal(r.tooLarge, true);
});

// ------------------------------------------------------------------ images and text

test('sniff and EXIF orientation', async () => {
  const a = await jpeg(64, 32, { orientation: 6 });
  assert.equal(sniffImageKind(a), 'jpeg');
  assert.equal(jpegOrientation(a), 6);
  assert.equal(jpegOrientation(await jpeg(64, 32, { orientation: 3 })), 3);
  assert.equal(jpegOrientation(await jpeg(64, 32)), 1);
  assert.equal(sniffImageKind(await png(8, 8)), 'png');
  assert.equal(sniffImageKind(new TextEncoder().encode('%PDF-1.7')), null);
});

test('footer: India time, received fallback, WinAnsi only', () => {
  assert.equal(istStamp('2026-12-08T08:30:00Z'), '08/12/2026 14:00 IST');
  assert.equal(footerText('RC copy', 2, 5, '2026-12-08T08:30:00Z', null), 'RC copy · Page 2 of 5 · Taken 08/12/2026 14:00 IST');
  assert.equal(footerText('RC', 1, 1, null, '2026-12-08T18:45:00Z'), 'RC · Page 1 of 1 · Received 09/12/2026 00:15 IST');
  assert.equal(footerText('RC', 1, 1, null, null), 'RC · Page 1 of 1');
  assert.equal(winAnsi('दावा ₹ form'), '???? ? form');
});

// ------------------------------------------------------------------ builder

test('build: one page per photo, landscape for a wide or rotated photo, same bytes twice', async () => {
  const pages = [
    { bytes: await jpeg(600, 800), kind: 'jpeg' as const, capturedAt: '2026-12-08T08:30:00Z', receivedAt: null },
    { bytes: await jpeg(800, 600), kind: 'jpeg' as const, capturedAt: null, receivedAt: '2026-12-08T08:30:00Z' },
    { bytes: await jpeg(800, 600, { orientation: 6 }), kind: 'jpeg' as const, capturedAt: null, receivedAt: null },
    { bytes: await png(300, 200), kind: 'png' as const, capturedAt: null, receivedAt: null },
  ];
  const input = { title: 'Claim form ₹', author: 'op', createdAt: new Date('2026-12-08T08:00:00Z'), pages };
  const a = await buildPdf(lib, input);
  const b = await buildPdf(lib, input);
  assert.equal(sha(a), sha(b), 'deterministic: same request, same hash');
  const doc = await lib.PDFDocument.load(a);
  assert.equal(doc.getPageCount(), 4);
  const sizes = doc.getPages().map((p: any) => p.getWidth() > p.getHeight() ? 'L' : 'P');
  assert.deepEqual(sizes, ['P', 'L', 'P', 'L'], 'orientation 6 of a wide stored image shows portrait');
  assert.equal(doc.getTitle(), 'Claim form ?');
});

// ------------------------------------------------------------------ job source

interface Fake {
  db: CompiledDb; calls: string[]; recorded: CompiledResult[]; completed: Array<{ status: string; error: string; final: boolean }>;
}
function fakeDb(ctx: CompiledContext, opts: { recordError?: RpcError } = {}): Fake {
  const calls: string[] = [];
  const recorded: CompiledResult[] = [];
  const completed: Fake['completed'] = [];
  let claimed = false;
  const job: CompiledJob = { id: ctx.job.id, case_id: ctx.job.case_id, task_id: ctx.job.task_id, attempts: 1, max_attempts: 3 };
  return {
    calls, recorded, completed,
    db: {
      async claim() { calls.push('claim'); if (claimed) return []; claimed = true; return [job]; },
      async context() { calls.push('context'); return ctx; },
      async record(_id, _w, r) { calls.push('record'); if (opts.recordError) throw opts.recordError; recorded.push(r); return { evidence_id: 'pdf1', message_id: 'm1', page_count: r.pages.length }; },
      async release() { calls.push('release'); },
      async complete(_id, _w, status, error, final) { calls.push('complete'); completed.push({ status, error, final }); },
    },
  };
}
function fakeStore(files: Map<string, Uint8Array>, delayMs = 0): ObjectStore {
  return {
    async get(_b, path, o) {
      if (delayMs) await new Promise((r, j) => { const t = setTimeout(r, delayMs); o.signal?.addEventListener('abort', () => { clearTimeout(t); j(o.signal?.reason); }); });
      const b = files.get(path);
      if (!b) throw new StoreError('R2 GET failed: HTTP 404', false);
      return b;
    },
  };
}
const R2 = { accountId: 'acc', bucket: 'bkt', accessKeyId: 'AK', secretAccessKey: 'SK' };

async function fixture(n: number, opts: { noisy?: boolean; document?: boolean } = {}) {
  const files = new Map<string, Uint8Array>();
  const pages: ContextPage[] = [];
  for (let i = 1; i <= n; i++) {
    const copy = await jpeg(1024, 768, { noisy: opts.noisy && i % 2 === 0 });
    const orig = await jpeg(1600, 1200);
    files.set(`cases/c1/tasks/t1/o${i}.jpg`, orig);
    files.set(`derived/c1/o${i}/w1024.jpg`, copy);
    pages.push(page(i, { storage_path: `cases/c1/tasks/t1/o${i}.jpg`, sha256: sha(orig), size_bytes: orig.byteLength, document: !!opts.document,
      copy: { width: 1024, storage_path: `derived/c1/o${i}/w1024.jpg`, sha256: sha(copy), size_bytes: copy.byteLength } }));
  }
  const ctx: CompiledContext = {
    job: { id: 'j1', case_id: 'c1', task_id: 't1', title: 'RC copy', requested_by: 'f1', created_at: '2026-12-08T08:00:00Z', attempts: 1, category_code: null },
    case_status: 'field_in_progress', pages,
  };
  return { files, ctx };
}

function putFetch(puts: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }>, status = 200) {
  return async (url: string, init: RequestInit) => {
    puts.push({ url, headers: init.headers as Record<string, string>, body: init.body as Uint8Array });
    return new Response(null, { status });
  };
}

const run = (src: ReturnType<typeof compiledPdfSource>, deadlineMs = 110_000, signal = new AbortController().signal) =>
  src.runOnce({ deadline: Date.now() + deadlineMs, signal, log: memoryLogger() });

test('source: builds, uploads with a hash-bound PUT and records pages in order', async () => {
  const { files, ctx } = await fixture(3);
  ctx.pages[1] = { ...ctx.pages[1], document: true };
  ctx.pages.push(page(4, { problem: 'withdrawn' }));
  const f = fakeDb(ctx);
  const puts: Parameters<typeof putFetch>[0] = [];
  const src = compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch(puts) });
  assert.deepEqual(await run(src), { worked: 1 });
  assert.equal(puts.length, 1);
  const body = puts[0].body;
  const r = f.recorded[0];
  assert.equal(r.sha256, sha(body));
  assert.equal(r.size_bytes, body.byteLength);
  assert.equal(r.storage_path, `cases/c1/tasks/t1/${r.sha256}.pdf`);
  assert.match(puts[0].url, new RegExp(`^https://acc\\.r2\\.cloudflarestorage\\.com/bkt/cases/c1/tasks/t1/${r.sha256}\\.pdf\\?`));
  assert.equal(puts[0].headers['x-amz-content-sha256'], r.sha256);
  assert.equal(puts[0].headers['content-type'], 'application/pdf');
  assert.deepEqual(r.pages.map((p) => `${p.page_no}:${p.evidence_id}:${p.variant}`), ['1:e1:w1024', '2:e2:original', '3:e3:w1024']);
  assert.deepEqual(r.skipped, [{ evidence_id: 'e4', reason: 'withdrawn' }]);
  assert.equal((await lib.PDFDocument.load(body)).getPageCount(), 3);
});

test('source: a page whose bytes do not match its hash is skipped; the original falls back to its copy when missing', async () => {
  const { files, ctx } = await fixture(3);
  files.set(ctx.pages[0].copy!.storage_path, await jpeg(10, 10));      // tampered copy
  ctx.pages[1] = { ...ctx.pages[1], document: true };
  files.delete(ctx.pages[1].storage_path!);                             // original gone (purged): its copy is used
  const f = fakeDb(ctx);
  const src = compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]) });
  await run(src);
  assert.deepEqual(f.recorded[0].pages.map((p) => `${p.evidence_id}:${p.variant}`), ['e2:w1024', 'e3:w1024']);
  assert.deepEqual(f.recorded[0].skipped, [{ evidence_id: 'e1', reason: 'hash_mismatch' }]);
});

test('source: no usable page / too large end failed for good; R2 errors retry; duplicate is final', async () => {
  const { files, ctx } = await fixture(1);
  const none = { ...ctx, pages: [page(1, { problem: 'withdrawn' })] };
  let f = fakeDb(none);
  await run(compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]) }));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'no_pages', final: true }]);

  const big = { ...ctx, pages: Array.from({ length: 5 }, (_, i) => page(i + 1, { copy: null, size_bytes: 9_000_000 })) };
  f = fakeDb(big);
  await run(compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]) }));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'too_large', final: true }]);

  f = fakeDb(ctx);
  await run(compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([], 503) }));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'r2_put_http_503', final: false }]);

  f = fakeDb(ctx, { recordError: new RpcError('record_compiled_pdf', { code: '23505', message: 'This PDF is already on the case' }) });
  await run(compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]) }));
  assert.deepEqual(f.completed, [{ status: 'failed', error: 'already_on_case', final: true }]);
});

test('source: a closed case is skipped; without R2 tokens nothing is claimed', async () => {
  const { files, ctx } = await fixture(1);
  let f = fakeDb({ ...ctx, case_status: 'closed' });
  await run(compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]) }));
  assert.deepEqual(f.completed, [{ status: 'skipped', error: 'case_closed', final: true }]);

  f = fakeDb(ctx);
  const log = memoryLogger();
  const r = await compiledPdfSource({ db: f.db, store: fakeStore(files), r2Write: null, loadPdfLib: async () => lib, workerId: 'w' })
    .runOnce({ deadline: Date.now() + 100_000, signal: new AbortController().signal, log });
  assert.deepEqual(r, { worked: 0 });
  assert.deepEqual(f.calls, []);
  assert.equal(log.lines[0].event, 'compiled_pdf_off');
});

test('source: at the deadline the job is handed back, not failed', async () => {
  const { files, ctx } = await fixture(2);
  const f = fakeDb(ctx);
  const src = compiledPdfSource({ db: f.db, store: fakeStore(files, 500), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch([]),
    options: { minJobMs: 0 } });
  await run(src, 100);
  assert.ok(f.calls.includes('release'));
  assert.deepEqual(f.completed, []);
  assert.deepEqual(f.recorded, []);
});

test('timing: 30 pages of 1024 px JPEGs build and record well inside the 110 s deadline', async () => {
  const { files, ctx } = await fixture(30, { noisy: true });
  const f = fakeDb(ctx);
  const puts: Parameters<typeof putFetch>[0] = [];
  const src = compiledPdfSource({ db: f.db, store: fakeStore(files, 20), r2Write: R2, loadPdfLib: async () => lib, workerId: 'w', fetch: putFetch(puts) });
  const t0 = performance.now();
  await run(src);
  const ms = performance.now() - t0;
  const bytes = puts[0].body.byteLength;
  const input = [...files.entries()].filter(([k]) => k.startsWith('derived/')).reduce((s, [, b]) => s + b.byteLength, 0);
  console.log(`# 30-page compiled PDF: ${Math.round(ms)} ms total (20 ms per simulated R2 read, 4 at a time), `
    + `${(bytes / 1e6).toFixed(1)} MB PDF from ${(input / 1e6).toFixed(1)} MB of copies`);
  const copies = [...files.entries()].filter(([k]) => k.startsWith('derived/')).map(([, b]) => ({ bytes: b, kind: 'jpeg' as const, capturedAt: null, receivedAt: null }));
  const cpu0 = process.cpuUsage();
  const tb = performance.now();
  await buildPdf(lib, { title: 'RC copy', author: 'op', createdAt: new Date(0), pages: copies });
  const cpu = process.cpuUsage(cpu0);
  console.log(`# buildPdf alone: ${Math.round(performance.now() - tb)} ms wall, ${Math.round((cpu.user + cpu.system) / 1000)} ms CPU`);
  assert.equal(f.recorded[0].pages.length, 30);
  assert.ok(bytes <= 25 * 1024 * 1024);
  assert.ok(ms < 10_000, `took ${ms} ms`);
});
