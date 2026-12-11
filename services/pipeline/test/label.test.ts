import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createLabelStage, ESCALATION_SUFFIX } from '../src/stages/label.ts';
import type { LabelDeps } from '../src/stages/label.ts';
import { TemplateCache, buildContext } from '../src/template-context.ts';
import { memoryLogger } from '../src/log.ts';
import { HttpError } from '../../labeller/src/providers.ts';
import { TRANSCRIBE_INSTRUCTION } from '../../labeller/src/prompt.ts';
import { FakeDb, FakeStore, FakeResizer, FakeModel, fakePdf, evidence, job, answer, sha, CATEGORIES, TEMPLATE } from './fakes.ts';

function setup(opts: { primary?: Array<string | Error>; escalation?: Array<string | Error> | null; threshold?: number; escalationEdge?: number } = {}) {
  const db = new FakeDb();
  const store = new FakeStore();
  const resizer = new FakeResizer();
  const log = memoryLogger();
  const primary = new FakeModel('anthropic/claude-haiku-5-5', opts.primary ?? []);
  const escalation = opts.escalation === null ? null : new FakeModel('anthropic/claude-sonnet-5-5', opts.escalation ?? []);
  const deps: LabelDeps = {
    db, store, templates: new TemplateCache(db), resizer, pdf: fakePdf(), log, primary, escalation,
    threshold: opts.threshold ?? 0.7, maxOriginalBytes: 1_000_000, pdfTextChars: 4000,
    ...(opts.escalationEdge ? { escalationEdge: opts.escalationEdge } : {}),
  };
  db.evidence.set('e1', evidence());
  store.put('r2', 'cases/case1/tasks/t1/orig.jpg', 'original');
  return { db, store, resizer, log, primary, escalation, run: createLabelStage(deps), deps };
}

function withCopy1600(db: FakeDb, store: FakeStore) {
  const bytes = new TextEncoder().encode('copy-1600');
  const path = `derived/case1/${sha('original')}/w1600-${sha(bytes)}.jpg`;
  db.derivatives.set('e1:1600', { evidence_id: 'e1', width: 1600, storage_path: path, sha256: sha(bytes), pixel_width: 1200, pixel_height: 1600 });
  store.put('r2', path, bytes);
}

const STATEMENT_TEXT = 'मैं राम कुमार, गाड़ी का मालिक हूँ।\n\nOn 12 Nov the car was hit at [illegible] chowk.';

function withCopy(db: FakeDb, store: FakeStore, width = 512) {
  const bytes = new TextEncoder().encode(`copy-${width}`);
  const path = `derived/case1/${sha('original')}/w${width}-${sha(bytes)}.jpg`;
  db.derivatives.set(`e1:${width}`, { evidence_id: 'e1', width, storage_path: path, sha256: sha(bytes), pixel_width: width, pixel_height: Math.round(width * 0.75) });
  store.put('r2', path, bytes);
}

describe('label stage: input', () => {
  test('uses the 512 px copy when the field app made one (no resizing on the server)', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.95]])] });
    withCopy(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.resizer.calls, 0);
    assert.deepEqual(s.store.reads, [`r2:derived/case1/${sha('original')}/w512-${sha('copy-512')}.jpg`]);
    const req = s.primary.requests[0];
    assert.equal(Buffer.from(req.image!.base64, 'base64').toString(), 'copy-512');
    assert.equal(req.image!.longEdge, 512);
    assert.equal(req.instruction, 'Label this image.');
  });

  test('D73: the 512 px copy wins over a legacy 384 px copy; only 384 is used when there is no 512', async () => {
    const both = setup({ primary: [answer([['odometer_photo', 0.95]])] });
    withCopy(both.db, both.store, 384);
    withCopy(both.db, both.store, 512);
    await both.run(job());
    assert.equal(Buffer.from(both.primary.requests[0].image!.base64, 'base64').toString(), 'copy-512');
    const old = setup({ primary: [answer([['odometer_photo', 0.95]])] });
    withCopy(old.db, old.store, 384);
    await old.run(job());
    assert.equal(Buffer.from(old.primary.requests[0].image!.base64, 'base64').toString(), 'copy-384');
    assert.equal(old.primary.requests[0].image!.longEdge, 384);
    assert.equal(old.resizer.calls, 0);
  });

  test('D73: with no copy the original is shrunk to 512', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.95]])] });
    await s.run(job());
    assert.deepEqual(s.resizer.edges, [512]);
    assert.equal(s.primary.requests[0].meta.input_source, 'resized_original');
  });

  test('D73: escalation picks the 1024 px copy over the legacy 1600 px copy', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])] });
    withCopy(s.db, s.store, 1024);
    withCopy1600(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const e = s.escalation!.requests[0];
    assert.equal(Buffer.from(e.image!.base64, 'base64').toString(), 'copy-1024');
    assert.equal(e.meta.input_source, 'copy_1024');
    assert.ok(!s.store.reads.some((r) => r.includes('w1600')), 'the 1600 copy is not read');
  });

  test('D73: escalation falls back to the legacy 1600 px copy (shrunk to 1024 by default), then to the original at 1024', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])] });
    withCopy1600(s.db, s.store);
    await s.run(job());
    assert.equal(s.escalation!.requests[0].meta.input_source, 'copy_1600');
    assert.equal(s.escalation!.requests[0].image!.longEdge, 1024);
    const t = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])] });
    await t.run(job());
    assert.equal(t.escalation!.requests[0].meta.input_source, 'resized_original');
    assert.deepEqual(t.resizer.edges, [512, 1024]);
  });

  test('D73: a lower escalation edge shrinks the 1024 px copy; a higher one never enlarges it', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])], escalationEdge: 768 });
    withCopy(s.db, s.store, 1024);
    await s.run(job());
    assert.equal(s.escalation!.requests[0].image!.longEdge, 768);
    assert.equal(s.escalation!.requests[0].meta.input_source, 'copy_1024');
    const t = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])], escalationEdge: 2576 });
    withCopy(t.db, t.store, 1024);
    await t.run(job());
    assert.equal(Buffer.from(t.escalation!.requests[0].image!.base64, 'base64').toString(), 'copy-1024');
  });

  test('a copy whose bytes do not match its recorded hash is refused', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.95]])] });
    withCopy(s.db, s.store);
    s.store.put('r2', s.db.derivatives.get('e1:512')!.storage_path, 'tampered');
    await assert.rejects(s.run(job()), /SHA-256/);
    assert.equal(s.primary.requests.length, 0);
  });

  test('without a copy the original is fetched, hash-checked and shrunk', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.9]])] });
    assert.equal((await s.run(job())).status, 'done');
    assert.equal(s.resizer.calls, 1);
    assert.equal(Buffer.from(s.primary.requests[0].image!.base64, 'base64').toString(), 'small-jpeg');
  });

  test('insurer attachments are read from Supabase Storage', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.9]])] });
    s.db.evidence.set('e1', evidence({ storage_backend: 'supabase', storage_path: 'emails/m/att/1', sha256: sha('att') }));
    s.store.put('supabase', 'emails/m/att/1', 'att');
    assert.equal((await s.run(job())).status, 'done');
    assert.deepEqual(s.store.reads, ['supabase:emails/m/att/1']);
  });

  test('a PDF with a text layer is labelled from its text, without an image', async () => {
    const s = setup({ primary: [answer([['dl_document', 0.97]], [['dl_number', 0.9]])] });
    s.db.evidence.set('e1', evidence({ evidence_type: 'document', mime_type: 'application/pdf' }));
    s.db.ocr.push({ id: 'o1', evidence_id: 'e1', page_no: 1, engine: 'pdf_text_layer', text: 'Union of India Driving Licence issued by the transport department', blocks: [], mean_confidence: 1, is_current: true });
    assert.equal((await s.run(job())).status, 'done');
    const req = s.primary.requests[0];
    assert.equal(req.image, null);
    assert.match(req.instruction, /<document_text>\nUnion of India Driving Licence/);
    assert.equal(s.store.reads.length, 0, 'the PDF itself is not downloaded');
  });

  test('existing OCR text (device first) is added after the image as a short excerpt, sent as read (D55)', async () => {
    const s = setup({ primary: [answer([['dl_document', 0.95]])] });
    s.deps.ocrExcerptChars = 120;
    withCopy(s.db, s.store);
    s.db.ocr.push(
      { id: 'o1', evidence_id: 'e1', page_no: 1, engine: 'paddleocr', text: 'server text', blocks: [], mean_confidence: 0.9, is_current: true },
      { id: 'o2', evidence_id: 'e1', page_no: 1, engine: 'mlkit_device', text: 'Union of India\n\nDriving Licence  MH1220110012345\nAadhaar 1234 5678 9012 and 123456789012 ' + 'x '.repeat(100), blocks: [], mean_confidence: 0.9, is_current: true },
    );
    const run = createLabelStage(s.deps);
    assert.equal((await run(job())).status, 'done');
    const ins = s.primary.requests[0].instruction;
    assert.match(ins, /^Label this image\.\nText read from this file by OCR \(excerpt, may contain errors\):\n<ocr_text>\nUnion of India\nDriving Licence MH1220110012345/);
    assert.match(ins, /Aadhaar 1234 5678 9012 and 123456789012/);
    assert.ok(!ins.includes('XXXX') && !ins.includes('server text'));
    assert.ok(ins.length < 250, 'trimmed to the excerpt length');
    assert.ok(s.primary.requests[0].image, 'the image is still sent');
  });

  test('without OCR text the instruction is the plain one; excerpt length 0 turns it off', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    assert.equal((await s.run(job())).status, 'done');
    assert.equal(s.primary.requests[0].instruction, 'Label this image.');
  });

  test('a scanned PDF (no text layer) is labelled from its first page rendered at 512 px', async () => {
    const s = setup({ primary: [answer([['rc_document', 0.9]])] });
    s.db.evidence.set('e1', evidence({ evidence_type: 'document', mime_type: 'application/pdf' }));
    assert.equal((await s.run(job())).status, 'done');
    assert.equal(Buffer.from(s.primary.requests[0].image!.base64, 'base64').toString(), 'page1');
    assert.equal(s.primary.requests[0].image!.longEdge, 512);
  });

  test('skips withdrawn files, audio, and unknown evidence', async () => {
    const s = setup();
    s.db.evidence.set('e1', evidence({ withdrawn_at: '2026-11-18T10:00:00Z' }));
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'withdrawn' });
    s.db.evidence.set('e1', evidence({ deleted_at: '2026-12-08T10:00:00Z' }));   // D80
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'deleted' });
    s.db.evidence.set('e1', evidence({ evidence_type: 'video', cropped_out_at: '2026-12-10T10:00:00Z' }));   // D86
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'cropped_out' });
    s.db.evidence.set('e1', evidence({ evidence_type: 'video', cropped_out_at: '2026-12-10T10:00:00Z', content_erased_at: '2026-12-12T10:00:00Z' }));
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'erased' });
    s.db.evidence.set('e1', evidence({ evidence_type: 'audio', mime_type: 'audio/m4a' }));
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'unsupported_type_audio' });
    assert.deepEqual(await s.run(job({ evidence_id: 'nope' })), { status: 'skipped', reason: 'evidence_not_found' });
    s.db.evidence.set('e1', evidence({ mime_type: 'image/heic' }));
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'unsupported_image_type' });
    assert.equal(s.primary.requests.length, 0);
  });
});

describe('label stage: videos (D74)', () => {
  const video = (over = {}) => evidence({ evidence_type: 'video', mime_type: 'video/mp4', storage_path: 'cases/case1/tasks/t1/clip.mp4', original_filename: 'clip.mp4', media_info: { duration_ms: 12400 }, ...over });

  test('a video is labelled from its 512 px frame, with a note that it is one frame of a clip', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    s.db.evidence.set('e1', video());
    withCopy(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.resizer.calls, 0);
    const req = s.primary.requests[0];
    assert.equal(Buffer.from(req.image!.base64, 'base64').toString(), 'copy-512');
    assert.equal(req.meta.input_source, 'video_frame');
    assert.match(req.instruction, /^Label this image\./);
    assert.match(req.instruction, /single frame taken from the middle of a video named "clip\.mp4" \(12 s long\)/);
    assert.equal(s.db.recorded.length, 1);
  });

  test('the note leaves out the name and duration when unknown', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    s.db.evidence.set('e1', video({ original_filename: null, media_info: null }));
    withCopy(s.db, s.store);
    await s.run(job());
    assert.match(s.primary.requests[0].instruction, /single frame taken from the middle of a video\. Label the video clip/);
  });

  test('without a frame the job is skipped (no_video_frame)', async () => {
    const s = setup();
    s.db.evidence.set('e1', video());
    assert.deepEqual(await s.run(job()), { status: 'skipped', reason: 'no_video_frame' });
    assert.equal(s.primary.requests.length, 0);
  });

  test('escalation uses the same 512 px frame and the plain instruction (no transcript); a written-statement label does not force escalation', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.4]])], escalation: [answer([['vehicle_photo', 0.9]])] });
    s.db.evidence.set('e1', video());
    withCopy(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const req = s.escalation!.requests[0];
    assert.equal(req.image!.longEdge, 512);
    assert.equal(req.meta.input_source, 'video_frame');
    assert.doesNotMatch(req.instruction, /transcript/);
    assert.equal(s.resizer.calls, 0);
  });
});

describe('label stage: answers and escalation (D37)', () => {
  test('confident answer: one call, labels and fields recorded under the job version with provider/model', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.92], ['vehicle_photo', 0.3]], [['odometer_at_entry', 0.9], ['bogus', 0.9]], { description: 'Close-up.' })] });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.escalation!.requests.length, 0);
    assert.equal(s.db.recorded.length, 1);
    const r = s.db.recorded[0];
    assert.equal(r.superseded, null);
    assert.deepEqual(r.result, {
      pipeline_version: 'v1', model: 'anthropic/claude-haiku-5-5',
      labels: [{ code: 'odometer_photo', confidence: 0.92 }, { code: 'vehicle_photo', confidence: 0.3 }],
      fields: [{ key: 'odometer_at_entry', confidence: 0.9 }],
      needs_detail: true, detail_reason: 'number', description: 'Close-up.', transcript: null, transcript_en: null, details: null,
    });
  });

  test('D78: details read in the file are recorded with the labels; logs carry only their count', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.92]], [], { details: [
      { kind: 'odometer_km', value: '45231', label: 'Odometer at survey' },
      { kind: 'registration_no', value: 'UP32 AB 1234', label: null },
      { kind: 'not_a_kind', value: 'x', label: null },
    ] })] });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.deepEqual(s.db.recorded[0].result.details, [
      { kind: 'odometer_km', value: '45231', label: 'Odometer at survey' },
      { kind: 'registration_no', value: 'UP32 AB 1234', label: null },
    ]);
    const call = s.log.lines.find((l) => l.event === 'model_call')!;
    assert.equal(call.details, 2);
    assert.doesNotMatch(JSON.stringify(s.log.lines), /45231|UP32/);
  });

  test('D78: on escalation the escalation answer\'s details win; the first answer keeps its own as superseded', async () => {
    const s = setup({
      primary: [answer([['vehicle_photo', 0.5]], [], { details: [{ kind: 'registration_no', value: 'UP32 A8 1234', label: null }] })],
      escalation: [answer([['odometer_photo', 0.96]], [], { details: [
        { kind: 'engine_no', value: 'K12MN4567890', label: null }, { kind: 'registration_no', value: 'UP32 AB 1234', label: null },
      ] })],
    });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const r = s.db.recorded[0];
    assert.deepEqual(r.result.details?.map((d) => d.value), ['K12MN4567890', 'UP32 AB 1234']);
    assert.deepEqual(r.superseded?.details?.map((d) => d.value), ['UP32 A8 1234']);
    const none = setup({ primary: [answer([['vehicle_photo', 0.5]], [], { details: [{ kind: 'registration_no', value: 'UP32', label: null }] })],
                         escalation: [answer([['vehicle_photo', 0.95]])] });
    await none.run(job());
    assert.equal(none.db.recorded[0].result.details, null, 'escalation without details: none (not the first model\'s)');
  });

  test('low confidence: escalated at once under <version>+esc; the first answer is kept as superseded', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.5]])], escalation: [answer([['odometer_photo', 0.96]], [['odometer_at_entry', 0.9]])] });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const r = s.db.recorded[0];
    assert.equal(r.result.pipeline_version, 'v1' + ESCALATION_SUFFIX);
    assert.equal(r.result.model, 'anthropic/claude-sonnet-5-5');
    assert.equal(r.superseded?.pipeline_version, 'v1');
    assert.equal(r.superseded?.model, 'anthropic/claude-haiku-5-5');
    assert.equal(s.escalation!.requests[0].system, s.primary.requests[0].system, 'same cached system prompt');
    // D56: the escalation model sees the original shrunk to 1024 px (no large copy here), and is asked for a transcript
    assert.equal(s.primary.requests[0].image!.longEdge, 512);
    assert.equal(s.escalation!.requests[0].image!.longEdge, 1024);
    assert.equal(s.escalation!.requests[0].instruction, TRANSCRIBE_INSTRUCTION);
    assert.equal(s.escalation!.requests[0].meta.role, 'escalation');
    assert.equal(s.escalation!.requests[0].meta.image_edge, 1024);
    assert.deepEqual(s.resizer.edges, [512, 1024]);
  });

  test('threshold is configurable', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.5]])], threshold: 0.4 });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.escalation!.requests.length, 0);
  });

  test('escalation call fails: the first answer is kept and the escalation is queued as its own job', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.5]])], escalation: [new HttpError(529, 'overloaded')] });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalation_deferred' });
    assert.equal(s.db.recorded[0].result.model, 'anthropic/claude-haiku-5-5');
    assert.deepEqual(s.db.enqueued, [{ ids: ['e1'], stages: ['label'], version: 'v1+esc' }]);
  });

  test('a queued escalation job uses the escalation model only', async () => {
    const s = setup({ escalation: [answer([['dl_document', 0.9]])] });
    assert.deepEqual(await s.run(job({ pipeline_version: 'v1+esc' })), { status: 'done' });
    assert.equal(s.primary.requests.length, 0);
    assert.equal(s.db.recorded[0].result.pipeline_version, 'v1+esc');
    assert.equal(s.db.recorded[0].superseded, null);
  });

  test('unusable first answer goes to the escalation model', async () => {
    const s = setup({ primary: ['I think it is a car'], escalation: [answer([['vehicle_photo', 0.9]])] });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(s.db.recorded[0].superseded, null, 'nothing to keep from an unusable answer');
  });

  test('unusable answer without escalation fails the job (retried with back-off)', async () => {
    const s = setup({ primary: ['{"labels":[{"code":"spaceship","confidence":1}]}'], escalation: null });
    const out = await s.run(job());
    assert.equal(out.status, 'failed');
    assert.match(out.reason!, /unusable_answer: unknown category "spaceship"/);
    assert.equal(s.db.recorded.length, 0);
  });

  test('escalation answer unusable: the first answer is kept', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.6]])], escalation: ['nonsense'] });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalation_unusable' });
    assert.equal(s.db.recorded[0].result.model, 'anthropic/claude-haiku-5-5');
  });

  test('provider errors propagate (the worker fails the job and the database re-queues it)', async () => {
    const s = setup({ primary: [new HttpError(500, 'boom')] });
    await assert.rejects(s.run(job()), /boom/);
  });

  test('logs tokens and cost per call, with ids only (no file names or answer text)', async () => {
    const s = setup({ primary: [answer([['odometer_photo', 0.95]], [], { description: 'Close-up of an odometer' })] });
    s.db.evidence.set('e1', evidence({ storage_path: 'cases/case1/tasks/t1/orig.jpg' }));
    await s.run(job());
    const call = s.log.lines.find((l) => l.event === 'model_call')!;
    assert.equal(call.model, 'anthropic/claude-haiku-5-5');
    assert.equal(call.input_tokens, 100);
    assert.equal(call.cached_read_tokens, 2000);
    assert.equal(typeof call.cost_usd, 'number');
    assert.ok((call.cost_usd as number) > 0);
    const all = JSON.stringify(s.log.lines);
    assert.ok(!all.includes('orig.jpg') && !all.includes('Close-up'), all);
  });
});

describe('label stage: statements and transcripts (D56)', () => {
  test('a confident statement is escalated at once, to the 1600 px copy, and its transcript is stored', async () => {
    const s = setup({
      primary: [answer([['written_statement', 0.93]], [], { detail_reason: 'handwritten statement', description: 'A handwritten page', transcript: 'garbled' })],
      escalation: [answer([['written_statement', 0.97]], [], {
        detail_reason: 'handwritten statement', description: 'Handwritten statement by the insured about the accident; transcript below.',
        transcript: `  ${STATEMENT_TEXT}\r\n`,
      })],
      escalationEdge: 2576,
    });
    withCopy(s.db, s.store);
    withCopy1600(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(s.resizer.calls, 0, 'both copies came from the phone');
    const [p, e] = [s.primary.requests[0], s.escalation!.requests[0]];
    assert.equal(Buffer.from(p.image!.base64, 'base64').toString(), 'copy-512');
    assert.equal(p.instruction, 'Label this image.', 'the first model is not asked for a transcript');
    assert.equal(Buffer.from(e.image!.base64, 'base64').toString(), 'copy-1600');
    assert.equal(e.image!.longEdge, 1600);
    assert.equal(e.instruction, TRANSCRIBE_INSTRUCTION);
    assert.equal(e.meta.input_source, 'copy_1600');
    const r = s.db.recorded[0];
    assert.equal(r.result.transcript, STATEMENT_TEXT, 'trimmed, CRLF normalised, Devanagari kept');
    assert.equal(r.result.description, 'Handwritten statement by the insured about the accident; transcript below.');
    assert.equal(r.superseded?.transcript, null, 'the first answer never stores a transcript');
    const call = s.log.lines.filter((l) => l.event === 'model_call')[1];
    assert.equal(call.escalation_reason, 'statement');
    assert.equal(call.input_source, 'copy_1600');
    assert.equal(call.input_edge, 1600);
    assert.equal(call.transcript_chars, STATEMENT_TEXT.length);
    assert.ok(!JSON.stringify(s.log.lines).includes('राम'), 'the transcript is never logged');
  });

  test('D75: the escalation answer carries the English translation beside the Devanagari transcript; never logged', async () => {
    const s = setup({
      primary: [answer([['written_statement', 0.93]], [], { transcript: 'garbled', transcript_en: 'garbled translation' })],
      escalation: [answer([['written_statement', 0.97]], [], {
        transcript: STATEMENT_TEXT, transcript_en: '  I, Ram Kumar, am the owner of the vehicle.\r\n',
      })],
    });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    const r = s.db.recorded[0];
    assert.equal(r.result.transcript, STATEMENT_TEXT, 'the original stays in Devanagari');
    assert.equal(r.result.transcript_en, 'I, Ram Kumar, am the owner of the vehicle.', 'trimmed, CRLF normalised');
    assert.equal(r.superseded?.transcript_en, null, 'the first answer never stores a translation');
    const call = s.log.lines.filter((l) => l.event === 'model_call')[1];
    assert.equal(call.transcript_en_chars, 'I, Ram Kumar, am the owner of the vehicle.'.length);
    assert.ok(!JSON.stringify(s.log.lines).includes('Ram Kumar'), 'the translation is never logged');
  });

  test('D75: an English transcript has no translation; a translation without a transcript is dropped', async () => {
    const s = setup({
      primary: [answer([['written_statement', 0.95]])],
      escalation: [answer([['written_statement', 0.95]], [], { transcript: 'I hereby declare', transcript_en: null })],
    });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(s.db.recorded[0].result.transcript_en, null);
    const t = setup({
      primary: [answer([['written_statement', 0.95]])],
      escalation: [answer([['written_statement', 0.95]], [], { transcript: null, transcript_en: 'orphan' })],
    });
    assert.deepEqual(await t.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(t.db.recorded[0].result.transcript_en, null);
  });

  test('a detail reason that names a handwritten text also escalates', async () => {
    const s = setup({
      primary: [answer([['other', 0.9]], [], { detail_reason: 'handwritten declaration' })],
      escalation: [answer([['written_statement', 0.9]], [], { transcript: 'I hereby declare' })],
    });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(s.db.recorded[0].result.transcript, 'I hereby declare');
  });

  test('routine documents with needs_detail are not escalated for a transcript', async () => {
    const s = setup({ primary: [answer([['rc_document', 0.95]], [], { detail_reason: 'registration number' })] });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.escalation!.requests.length, 0);
    assert.equal(s.db.recorded[0].result.transcript, null);
  });

  test('without an escalation model a statement keeps the first answer, without a transcript', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]], [], { transcript: 'low-res guess' })], escalation: null });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.db.recorded[0].result.transcript, null);
  });

  test('the statement list is configurable (empty: statements escalate only on low confidence)', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])] });
    s.deps.transcribeCategories = [];
    const run = createLabelStage(s.deps);
    assert.deepEqual(await run(job()), { status: 'done' });
    assert.equal(s.escalation!.requests.length, 0);
  });

  test('without a 1600 px copy the original is shrunk to the escalation edge (configurable, at most 2576)', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])], escalationEdge: 4000 });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.deepEqual(s.resizer.edges, [512, 2576]);
    assert.equal(Buffer.from(s.escalation!.requests[0].image!.base64, 'base64').toString(), 'jpeg-2576');
    assert.equal(s.escalation!.requests[0].meta.input_source, 'resized_original');
  });

  test('an escalation edge below 1600 shrinks the 1600 px copy (cost lever); above it, the copy is sent as it is', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])], escalationEdge: 1024 });
    withCopy1600(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.deepEqual(s.resizer.edges, [512, 1024], 'no copy here, so the original is shrunk for the first model');
    assert.equal(s.escalation!.requests[0].image!.longEdge, 1024);
    assert.equal(s.escalation!.requests[0].meta.input_source, 'copy_1600');
    assert.ok(!s.store.reads.slice(1).includes('r2:cases/case1/tasks/t1/orig.jpg'), 'the original is not fetched again');
    const t = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]])], escalationEdge: 2576 });
    withCopy1600(t.db, t.store);
    await t.run(job());
    assert.equal(Buffer.from(t.escalation!.requests[0].image!.base64, 'base64').toString(), 'copy-1600');
  });

  test('a scanned PDF is rendered again at the escalation edge for the escalation model', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [answer([['written_statement', 0.95]], [], { transcript: 'text' })] });
    s.db.evidence.set('e1', evidence({ evidence_type: 'document', mime_type: 'application/pdf' }));
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.equal(s.primary.requests[0].image!.longEdge, 512);
    assert.equal(s.escalation!.requests[0].image!.longEdge, 1024);
  });

  test('a PDF with a text layer is not escalated for a transcript (its text is already stored)', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])] });
    s.db.evidence.set('e1', evidence({ evidence_type: 'document', mime_type: 'application/pdf' }));
    s.db.ocr.push({ id: 'o1', evidence_id: 'e1', page_no: 1, engine: 'pdf_text_layer', text: 'I hereby state that on 12 November the vehicle was parked outside', blocks: [], mean_confidence: 1, is_current: true });
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.escalation!.requests.length, 0);
  });

  test('a queued escalation job uses the high-resolution input and keeps the transcript', async () => {
    const s = setup({ escalation: [answer([['written_statement', 0.9]], [], { transcript: 'statement text' })], escalationEdge: 2576 });
    withCopy(s.db, s.store);
    withCopy1600(s.db, s.store);
    assert.deepEqual(await s.run(job({ pipeline_version: 'v1+esc' })), { status: 'done' });
    assert.equal(Buffer.from(s.escalation!.requests[0].image!.base64, 'base64').toString(), 'copy-1600');
    assert.equal(s.db.recorded[0].result.transcript, 'statement text');
  });

  test('a failed escalation of a statement is deferred like any other', async () => {
    const s = setup({ primary: [answer([['written_statement', 0.95]])], escalation: [new HttpError(529, 'overloaded')] });
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalation_deferred' });
    assert.deepEqual(s.db.enqueued, [{ ids: ['e1'], stages: ['label'], version: 'v1+esc' }]);
  });
});

describe('template context', () => {
  test('system prompt per template version is built once and reused (prompt cache stays warm)', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.9]]), answer([['vehicle_photo', 0.9]])] });
    s.db.evidence.set('e2', evidence({ id: 'e2' }));
    await s.run(job());
    await s.run(job({ id: 2, evidence_id: 'e2' }));
    assert.equal(s.db.templateLoads, 1);
    assert.equal(s.primary.requests[0].system, s.primary.requests[1].system);
  });

  test('prompt lists the categories and the template fields; codes and keys come from the database', () => {
    const ctx = buildContext('tpl1', CATEGORIES, TEMPLATE);
    assert.ok(ctx.system.includes('- vehicle_photo: Vehicle photo — Any view of the vehicle'));
    assert.ok(ctx.system.includes('- odometer_at_entry: Odometer reading at entry (From the photo)'));
    assert.ok(ctx.system.includes('Driver:'));
    assert.deepEqual([...ctx.fieldKeys], ['dl_number', 'driver_dob', 'reg_number', 'chassis_no', 'odometer_at_entry']);
    assert.deepEqual(ctx.fieldsByCategory.get('c-dl'), ['dl_number', 'driver_dob']);
    assert.deepEqual(ctx.template?.sections.map((x) => x.categories), [['dl_document'], ['rc_document'], ['odometer_photo']]);
  });

  test('a case without a template is labelled with categories only', () => {
    const ctx = buildContext(null, CATEGORIES, null);
    assert.equal(ctx.fieldKeys.size, 0);
    assert.ok(!ctx.system.includes('The investigation report has these fields'));
  });
});


describe('label stage: task intention (D84)', () => {
  const INTENT = 'Confirm the damage matches a rear-end hit. Read the chassis number.';

  test('a file on a task with an intention: suffix after the instruction, system prompt unchanged, verdict + note recorded', async () => {
    const plain = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    withCopy(plain.db, plain.store);
    await plain.run(job());
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]], [], { description: 'Rear bumper pushed in.', intention_answered: 'Partly', intention_note: 'Rear damage fits; chassis plate not shown.' })] });
    s.db.evidence.set('e1', evidence({ task_intention: INTENT }));
    withCopy(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done' });
    const req = s.primary.requests[0];
    assert.equal(req.system, plain.primary.requests[0].system, 'the cached system prompt is the same with or without an intention');
    assert.ok(req.instruction.startsWith('Label this image.\n'));
    assert.ok(req.instruction.includes('<task_intention>\n' + INTENT + '\n</task_intention>'));
    assert.ok(req.instruction.includes('focus, not a limit'));
    assert.equal(plain.primary.requests[0].instruction, 'Label this image.', 'no intention: the request is as before');
    const r = s.db.recorded[0].result;
    assert.equal(r.intention_answered, 'partly');
    assert.equal(r.intention_note, 'Rear damage fits; chassis plate not shown.');
    assert.equal(r.description, 'Rear bumper pushed in.', 'the normal description is kept');
    assert.equal('intention_answered' in plain.db.recorded[0].result, false, 'no intention: nothing extra recorded');
  });

  test('the escalation model gets the intention too and its verdict is the one recorded', async () => {
    const s = setup({
      primary: [answer([['vehicle_photo', 0.3]], [], { intention_answered: 'no', intention_note: 'Too dark.' })],
      escalation: [answer([['vehicle_photo', 0.9]], [], { intention_answered: 'yes', intention_note: 'Chassis no. readable.' })],
    });
    s.db.evidence.set('e1', evidence({ task_intention: INTENT }));
    withCopy(s.db, s.store);
    withCopy(s.db, s.store, 1024);
    assert.deepEqual(await s.run(job()), { status: 'done', reason: 'escalated' });
    assert.ok(s.escalation!.requests[0].instruction.includes('<task_intention>'));
    assert.ok(s.escalation!.requests[0].instruction.startsWith(TRANSCRIBE_INSTRUCTION));
    const rec = s.db.recorded[0];
    assert.equal(rec.result.intention_answered, 'yes');
    assert.equal(rec.superseded?.intention_answered, 'no');
  });

  test('a missing verdict keeps the labels (the answer is still usable)', async () => {
    const s = setup({ primary: [answer([['vehicle_photo', 0.95]])] });
    s.db.evidence.set('e1', evidence({ task_intention: INTENT }));
    withCopy(s.db, s.store);
    assert.deepEqual(await s.run(job()), { status: 'done' });
    assert.equal(s.db.recorded[0].result.labels[0].code, 'vehicle_photo');
    assert.equal(s.db.recorded[0].result.intention_answered, undefined);
  });
});
