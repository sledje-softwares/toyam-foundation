// D76: the Deno media path of the label stage (no resizer, no PDF renderer): originals as is with metadata
// removed, copies as they are, PDFs as document blocks; the escalation deferred at the runner deadline.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createLabelStage } from '../src/stages/label.ts';
import type { LabelDeps } from '../src/stages/label.ts';
import { TemplateCache } from '../src/template-context.ts';
import { memoryLogger } from '../src/log.ts';
import { imageDimensions, sniffImageMime, stripImageMetadata } from '../src/image-asis.ts';
import { DeadlineExceeded } from '../src/job-source.ts';
import { FakeDb, FakeStore, FakeModel, fakePdf, evidence, job, answer, sha } from './fakes.ts';
import type { PdfTools } from '../src/media.ts';
import type { LabelModel, LabelRequest } from '../src/models.ts';

// ---- tiny image files ---------------------------------------------------------------------------------
const bytes = (...parts: Array<number[] | string>) => {
  const out: number[] = [];
  for (const p of parts) out.push(...(typeof p === 'string' ? [...new TextEncoder().encode(p)] : p));
  return new Uint8Array(out);
};
const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const le24 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];
const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];

const GPS = 'GPSLatitude 28.6139 N';
function seg(marker: number, payload: number[] | string) {
  const p = typeof payload === 'string' ? [...new TextEncoder().encode(payload)] : payload;
  return [0xff, marker, ...be16(p.length + 2), ...p];
}
/** JPEG with APP0, APP1 (EXIF with a GPS string), COM, SOF0 (w x h), SOS + data, EOI. */
function jpeg(w: number, h: number) {
  return bytes([0xff, 0xd8], seg(0xe0, 'JFIF\0\x01\x01'), seg(0xe1, `Exif\0\0${GPS}`), seg(0xfe, 'shot by Ram'),
    seg(0xc0, [8, ...be16(h), ...be16(w), 1, 1, 0x11, 0]), seg(0xda, [1, 1, 0, 0, 0x3f, 0]), [0x12, 0x34, 0xff, 0x00, 0x56], [0xff, 0xd9]);
}
function chunk(type: string, data: number[] | string) {
  const d = typeof data === 'string' ? [...new TextEncoder().encode(data)] : data;
  return [...be32(d.length), ...new TextEncoder().encode(type), ...d, 0, 0, 0, 0];
}
function png(w: number, h: number) {
  return bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk('IHDR', [...be32(w), ...be32(h), 8, 2, 0, 0, 0]),
    chunk('tEXt', `Comment\0${GPS}`), chunk('eXIf', GPS), chunk('IDAT', [1, 2, 3]), chunk('IEND', []));
}
function webpX(w: number, h: number) {
  const vp8x = [...new TextEncoder().encode('VP8X'), ...le32(10), 0x08 | 0x04, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)];
  const exif = [...new TextEncoder().encode('EXIF'), ...le32(GPS.length), ...new TextEncoder().encode(GPS), ...(GPS.length & 1 ? [0] : [])];
  const img = [...new TextEncoder().encode('VP8 '), ...le32(4), 1, 2, 3, 4];
  const body = [...new TextEncoder().encode('WEBP'), ...vp8x, ...img, ...exif];
  return bytes('RIFF', le32(body.length), body);
}
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s));

describe('image-asis: pixel size and metadata removal without decoding', () => {
  test('reads width and height from JPEG, PNG, GIF and WebP headers', () => {
    assert.deepEqual(imageDimensions(jpeg(4000, 3000)), { width: 4000, height: 3000 });
    assert.deepEqual(imageDimensions(png(640, 480)), { width: 640, height: 480 });
    assert.deepEqual(imageDimensions(bytes('GIF89a', le16(320), le16(200), [0, 0, 0])), { width: 320, height: 200 });
    assert.deepEqual(imageDimensions(webpX(1200, 900)), { width: 1200, height: 900 });
    assert.equal(imageDimensions(bytes('not an image at all, just text')), null);
    assert.equal(imageDimensions(bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), null, 'truncated segment');
  });

  test('drops EXIF / XMP / comments (JPEG), text and eXIf chunks (PNG), EXIF / XMP chunks and flags (WebP)', () => {
    const j = jpeg(100, 50);
    assert.ok(has(j, GPS) && has(j, 'shot by Ram'));
    const jc = stripImageMetadata(j)!;
    assert.ok(!has(jc, GPS) && !has(jc, 'shot by Ram'), 'GPS and comment gone');
    assert.ok(has(jc, 'JFIF'), 'APP0 kept');
    assert.deepEqual(imageDimensions(jc), { width: 100, height: 50 }, 'still a readable JPEG');
    assert.deepEqual([...jc.subarray(-2)], [0xff, 0xd9]);

    const pc = stripImageMetadata(png(10, 10))!;
    assert.ok(!has(pc, GPS));
    assert.ok(has(pc, 'IHDR') && has(pc, 'IDAT') && has(pc, 'IEND'));

    const wc = stripImageMetadata(webpX(30, 20))!;
    assert.ok(!has(wc, GPS));
    assert.equal(wc[20] & 0x0c, 0, 'VP8X EXIF / XMP flags cleared');
    assert.equal(wc.byteLength - 8, wc[4] | (wc[5] << 8) | (wc[6] << 16), 'RIFF size matches');
    assert.deepEqual(imageDimensions(wc), { width: 30, height: 20 });

    assert.equal(stripImageMetadata(bytes('plain text')), null);
    assert.equal(sniffImageMime(jpeg(1, 1)), 'image/jpeg');
    assert.equal(sniffImageMime(bytes('%PDF-1.7')), null);
  });
});

// ---- label stage without a resizer / renderer ------------------------------------------------------------
class DocModel extends FakeModel {
  constructor(key: string, answers: Array<string | Error>, documents: boolean) {
    super(key, answers);
    this.documents = documents;
  }
  documents: boolean;
}

function setup(opts: { primary?: Array<string | Error>; escalation?: Array<string | Error> | null; documents?: boolean;
                       pdf?: PdfTools; pdfDocumentMaxBytes?: number; asIsMaxBytes?: number } = {}) {
  const db = new FakeDb();
  const store = new FakeStore();
  const log = memoryLogger();
  const primary = new DocModel('anthropic/claude-haiku-5-5', opts.primary ?? [], opts.documents ?? true);
  const escalation = opts.escalation === null ? null : new DocModel('anthropic/claude-sonnet-5-5', opts.escalation ?? [], opts.documents ?? true);
  const pdf = opts.pdf ?? { ...fakePdf([], false), canRender: false };
  const deps: LabelDeps = {
    db, store, templates: new TemplateCache(db), resizer: null, pdf, log, primary, escalation,
    threshold: 0.7, maxOriginalBytes: 20_000_000, pdfTextChars: 4000,
    pdfDocumentMaxBytes: opts.pdfDocumentMaxBytes ?? 10_000_000, asIsMaxBytes: opts.asIsMaxBytes ?? 7_500_000,
  };
  return { db, store, log, primary, escalation, deps, run: createLabelStage(deps) };
}

function putOriginal(s: ReturnType<typeof setup>, file: Uint8Array, mime = 'image/jpeg', over: Record<string, unknown> = {}) {
  s.db.evidence.set('e1', evidence({ mime_type: mime, sha256: sha(file), size_bytes: file.byteLength, ...over }));
  s.store.put('r2', 'cases/case1/tasks/t1/orig.jpg', file);
}

describe('label stage without a resizer (edge function, D76)', () => {
  test('an original without a copy goes as is: sniffed type, real pixel size, metadata removed', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    putOriginal(s, png(2000, 1500), 'image/png');
    assert.deepEqual(await s.run(job()), { status: 'done' });
    const img = s.primary.requests[0].image!;
    assert.equal(img.mimeType, 'image/png');
    assert.equal(img.longEdge, 2000);
    assert.ok(!Buffer.from(img.base64, 'base64').includes(Buffer.from(GPS)), 'no GPS text reaches the provider');
    assert.equal(s.primary.requests[0].meta.input_source, 'original');
  });

  test('skips (never fails) originals it cannot send: too big, too many pixels, wrong type, unreadable', async () => {
    const big = setup();
    putOriginal(big, jpeg(100, 100), 'image/jpeg', { size_bytes: 8_000_000 });
    assert.deepEqual(await big.run(job()), { status: 'skipped', reason: 'original_too_large_no_resizer' });
    assert.deepEqual(big.store.reads, [], 'not downloaded');

    const px = setup();
    putOriginal(px, jpeg(9000, 6000));
    assert.deepEqual(await px.run(job()), { status: 'skipped', reason: 'original_too_large_px_no_resizer' });

    const heic = setup();
    putOriginal(heic, bytes('ftypheic....'), 'image/heic');
    assert.deepEqual(await heic.run(job()), { status: 'skipped', reason: 'unsupported_image_type' });

    const fake = setup();
    putOriginal(fake, bytes('this is not really a jpeg'), 'image/jpeg');
    assert.deepEqual(await fake.run(job()), { status: 'skipped', reason: 'unsupported_image_type' });
    assert.equal(fake.primary.requests.length, 0);
  });

  test('escalation: the 1024 px copy is used as it is when LABEL_ESCALATION_EDGE is smaller (no resizer)', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.3]])], escalation: [answer([['vehicle_photo', 0.9]])] });
    s.deps.escalationEdge = 800;
    s.run = createLabelStage(s.deps);
    putOriginal(s, jpeg(10, 10));
    for (const w of [512, 1024]) {
      const b = new TextEncoder().encode(`copy-${w}`);
      const path = `derived/case1/x/w${w}.jpg`;
      s.db.derivatives.set(`e1:${w}`, { evidence_id: 'e1', width: w, storage_path: path, sha256: sha(b), pixel_width: w, pixel_height: Math.round(w * 0.75) });
      s.store.put('r2', path, b);
    }
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const hi = s.escalation!.requests[0];
    assert.equal(Buffer.from(hi.image!.base64, 'base64').toString(), 'copy-1024');
    assert.equal(hi.image!.longEdge, 1024);
  });
});

describe('PDF without a text layer and no renderer: sent as a document block (D76)', () => {
  const PDF = bytes('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF');
  function putPdf(s: ReturnType<typeof setup>, over: Record<string, unknown> = {}) {
    s.db.evidence.set('e1', evidence({ evidence_type: 'document', mime_type: 'application/pdf', sha256: sha(PDF), size_bytes: PDF.byteLength, ...over }));
    s.store.put('r2', 'cases/case1/tasks/t1/orig.jpg', PDF);
  }

  test('the model gets the PDF itself (application/pdf, base64), input_source pdf_document', async () => {
    const s = setup({ primary: [answer([['rc_document', 0.92]])] });
    putPdf(s);
    assert.deepEqual(await s.run(job()), { status: 'done' });
    const req = s.primary.requests[0];
    assert.deepEqual(req.image, { kind: 'document', base64: Buffer.from(PDF).toString('base64'), mimeType: 'application/pdf' });
    assert.match(req.instruction, /PDF document \(attached\)/);
    assert.equal(req.meta.input_source, 'pdf_document');
    assert.equal(req.meta.image_edge, null);
    assert.ok(s.log.lines.some((l) => l.event === 'model_call' && l.input_source === 'pdf_document'));
  });

  test('a statement PDF escalates with the same document and the transcript instruction', async () => {
    const s = setup({
      primary: [answer([['written_statement', 0.9]])],
      escalation: [answer([['written_statement', 0.95]], [], { transcript: 'I, Ram ...' })],
    });
    putPdf(s);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const hi = s.escalation!.requests[0];
    assert.equal((hi.image as { kind?: string }).kind, 'document');
    assert.match(hi.instruction, /full transcript/);
    assert.equal(s.db.recorded.at(-1)!.result.transcript, 'I, Ram ...');
  });

  test('skipped when the model takes no documents, or the file is over the cap (not downloaded)', async () => {
    const noDocs = setup({ documents: false });
    putPdf(noDocs);
    assert.deepEqual(await noDocs.run(job()), { status: 'skipped', reason: 'pdf_without_text_layer_no_renderer' });
    assert.deepEqual(noDocs.store.reads, []);

    const big = setup({ pdfDocumentMaxBytes: 1000 });
    putPdf(big, { size_bytes: 5000 });
    assert.deepEqual(await big.run(job()), { status: 'skipped', reason: 'pdf_too_large_for_document' });
    assert.deepEqual(big.store.reads, []);

    const off = setup({ pdfDocumentMaxBytes: 0 });
    putPdf(off);
    assert.deepEqual(await off.run(job()), { status: 'skipped', reason: 'pdf_without_text_layer_no_renderer' });
  });

  test('container path unchanged: a renderer still renders page 1; without canvas it falls back to the document', async () => {
    const r = setup({ primary: [answer([['rc_document', 0.92]])], pdf: fakePdf([], true) });
    putPdf(r);
    await r.run(job());
    assert.equal(r.primary.requests[0].meta.input_source, 'pdf_render');

    const nc = setup({ primary: [answer([['rc_document', 0.92]])], pdf: fakePdf([], false) });   // canRender absent, renders null
    putPdf(nc);
    await nc.run(job());
    assert.equal(nc.primary.requests[0].meta.input_source, 'pdf_document');
  });
});

describe('runner deadline during the escalation (D76)', () => {
  test('keeps the first answer and queues the escalation as its own job; a shutdown still throws', async () => {
    const slow: LabelModel = {
      key: 'anthropic/claude-sonnet-5-5', documents: true,
      label: (req: LabelRequest) => new Promise((_res, rej) => {
        req.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      }),
    };
    const s = setup({ primary: [answer([['written_statement', 0.9]])] });
    s.deps.escalation = slow;
    const run = createLabelStage(s.deps);
    putOriginal(s, jpeg(100, 80));
    const ctrl = new AbortController();
    const p = run(job(), ctrl.signal);
    setTimeout(() => ctrl.abort(new DeadlineExceeded()), 20);
    assert.deepEqual(await p, { status: 'done', reason: 'escalation_deferred' });
    assert.equal(s.db.recorded.length, 1, 'first answer recorded');
    assert.deepEqual(s.db.enqueued, [{ ids: ['e1'], stages: ['label'], version: 'v1+esc' }]);
    assert.ok(s.log.lines.some((l) => l.event === 'escalation_deferred' && l.error === 'deadline'));

    const t = setup({ primary: [answer([['written_statement', 0.9]])] });
    t.deps.escalation = slow;
    const run2 = createLabelStage(t.deps);
    putOriginal(t, jpeg(100, 80));
    const c2 = new AbortController();
    const p2 = run2(job(), c2.signal);
    setTimeout(() => c2.abort(new Error('runner stopping')), 20);
    await assert.rejects(p2, /aborted/);
    assert.equal(t.db.recorded.length, 0);
  });
});
