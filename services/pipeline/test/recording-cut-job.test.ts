// D86 piece C: the recording_cut job source against a fake database and a fake R2 (the real R2 client and signer,
// supabase/functions/_shared/r2/s3.ts, over a fake fetch). Parts are the cutter's fixtures (3 s MediaRecorder-style
// parts, test/fixtures/recording).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutInMemory, parseMp4 } from '../src/recording-cut/index.ts';
import {
  builderText, cropParts, CutFailure, CutRpcError, displaySize, estimateCropMs, frameSource, ftypBrands, recordingCutSource,
} from '../src/recording-cut-job/index.ts';
import type { CutContext, CutCrop, CutDb, CutFileResult, CutPart, CutSourceOptions, EraseAnswer, FrameAnswer } from '../src/recording-cut-job/index.ts';
import { createR2Client } from '../../../supabase/functions/_shared/r2/s3.ts';
import { DeadlineExceeded } from '../src/job-source.ts';
import { memoryLogger } from '../src/log.ts';

const FX = fileURLToPath(new URL('./fixtures/recording/', import.meta.url));
const load = (name: string) => new Uint8Array(readFileSync(join(FX, name)));
const VIDEO = [1, 2, 3].map((n) => load(`video-part${n}.mp4`));
const AUDIO = [1, 2, 3].map((n) => load(`audio-part${n}.m4a`));
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

const CASE = '86300000-0000-4000-8000-000000000001';
const TASK = '86400000-0000-4000-8000-000000000001';
const JOB = '86500000-0000-4000-8000-000000000001';
const REC = '86700000-0000-4000-8000-000000000001';
const DIR = `cases/${CASE}/tasks/${TASK}/`;

// ------------------------------------------------------------------ fake R2 (path-style S3 API)
function fakeR2(opts: { fail?: (tag: string, key: string, n: number) => number | null; hang?: (tag: string, key: string) => boolean } = {}) {
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  const calls: string[] = [];
  const counts = new Map<string, number>();
  let n = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    assert.equal(u.host, 'acct.r2.cloudflarestorage.com');
    const key = decodeURIComponent(u.pathname.replace(/^\/bkt\//, ''));
    const h = init.headers as Record<string, string>;
    assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/);
    const m = init.method as string;
    const tag = u.searchParams.has('uploads') ? 'create' : u.searchParams.has('partNumber') ? 'part'
      : u.searchParams.has('uploadId') ? (m === 'POST' ? 'complete' : 'abort') : h['x-amz-copy-source'] ? 'copy' : h.range ? 'range' : m.toLowerCase();
    calls.push(`${tag} ${key}`);
    const c = (counts.get(tag) ?? 0) + 1;
    counts.set(tag, c);
    if (opts.hang?.(tag, key)) {
      return new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(init.signal!.reason), { once: true }));
    }
    const forced = opts.fail?.(tag, key, c);
    if (forced) return new Response(`<Error><Code>Forced</Code></Error>`, { status: forced });
    if (tag === 'range' || tag === 'get') {
      const o = objects.get(key);
      if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      if (tag === 'get') return new Response(o.slice() as BodyInit, { status: 200 });
      const r = /bytes=(\d+)-(\d+)/.exec(h.range)!;
      const a = Number(r[1]); const b = Math.min(Number(r[2]), o.length - 1);
      return new Response(o.slice(a, b + 1) as BodyInit, { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${o.length}` } });
    }
    if (tag === 'create') { const id = `up${++n}`; uploads.set(id, { key, parts: new Map() }); return new Response(`<x><UploadId>${id}</UploadId></x>`); }
    if (tag === 'part') {
      const up = uploads.get(u.searchParams.get('uploadId')!);
      if (!up) return new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 });
      up.parts.set(Number(u.searchParams.get('partNumber')), new Uint8Array(init.body as Uint8Array));
      return new Response(null, { status: 200, headers: { etag: `"${sha(new Uint8Array(init.body as Uint8Array)).slice(0, 8)}"` } });
    }
    if (tag === 'complete') {
      const up = uploads.get(u.searchParams.get('uploadId')!)!;
      const nums = [...String(init.body).matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((x) => Number(x[1]));
      assert.deepEqual(nums, [...up.parts.keys()].sort((x, y) => x - y), 'every uploaded part is completed, in order');
      const all = nums.map((i) => up.parts.get(i)!);
      for (let i = 0; i + 1 < all.length; i++) assert.equal(all[i].length, all[0].length, 'equal part sizes except the last');
      const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
      let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
      objects.set(up.key, out); uploads.delete(u.searchParams.get('uploadId')!);
      return new Response('<CompleteMultipartUploadResult/>');
    }
    if (tag === 'abort') { uploads.delete(u.searchParams.get('uploadId')!); return new Response(null, { status: 204 }); }
    if (tag === 'copy') {
      const src = decodeURIComponent(h['x-amz-copy-source']).replace(/^\/bkt\//, '');
      const o = objects.get(src);
      if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      objects.set(key, o); return new Response('<CopyObjectResult/>');
    }
    if (tag === 'delete') { objects.delete(key); return new Response(null, { status: 204 }); }
    return new Response(null, { status: 400 });
  };
  const client = createR2Client({ accountId: 'acct', bucket: 'bkt', accessKeyId: 'AKID', secretAccessKey: 'SECRET' }, { fetch });
  return { objects, uploads, calls, client };
}

// ------------------------------------------------------------------ fixture recording
interface Rec { parts: CutPart[]; files: Uint8Array[] }
function recording(files: Uint8Array[], type: 'video' | 'audio', frames = true): Rec {
  let at = 0;
  const ext = type === 'video' ? 'mp4' : 'm4a';
  const parts = files.map((f, i): CutPart => {
    const dur = Math.round(parseMp4(f).durationS * 1000);
    const s = sha(f);
    const p: CutPart = {
      evidence_id: `part-${i + 1}`, part: i + 1, start_ms: at, duration_ms: dur, evidence_type: type, storage_backend: 'r2',
      storage_path: `${DIR}${s}.${ext}`, sha256: s, mime_type: type === 'video' ? 'video/mp4' : 'audio/mp4', size_bytes: f.length,
      media_info: null, withdrawn: false, deleted: false, cropped_out: false, erased: false, archive_location: null,
      derivatives: type === 'video' && frames ? [{ width: 512, storage_path: `derived/${CASE}/${s}/w512-${sha(`frame${i + 1}`)}.jpg` }] : [],
    };
    at += dur;
    return p;
  });
  return { parts, files };
}
function crop(n: number, start: number, end: number, rec: Rec, over: Partial<CutCrop> = {}): CutCrop {
  const type = rec.parts[0].evidence_type;
  const ids = rec.parts.filter((p) => p.start_ms < end && p.start_ms + p.duration_ms > start).map((p) => p.evidence_id);
  return {
    crop_no: n, start_ms: start, end_ms: end, name: null, evidence_type: type, storage_dir: DIR,
    extension: type === 'video' ? 'mp4' : 'm4a', mime_type: type === 'video' ? 'video/mp4' : 'audio/mp4', part_ids: ids, evidence_id: null, ...over,
  };
}
function seed(r2: ReturnType<typeof fakeR2>, rec: Rec) {
  rec.parts.forEach((p, i) => {
    r2.objects.set(p.storage_path!, rec.files[i]);
    for (const d of p.derivatives) r2.objects.set(d.storage_path, new TextEncoder().encode(`frame${i + 1}`));
  });
}

// ------------------------------------------------------------------ fake database (the runner RPCs)
function fakeDb(ctx: CutContext, opts: { recordError?: { code: string; message: string } } = {}) {
  const calls: string[] = [];
  const records: Array<{ cropNo: number; result: CutFileResult }> = [];
  const frames: Array<{ cropNo: number; source: string; path: string }> = [];
  const completes: Array<{ status: string; error: string | null; final: boolean }> = [];
  let claimed = false;
  let erased = false;
  const fileSha = new Map<string, string>();
  const db: CutDb = {
    async claim() {
      calls.push('claim');
      if (claimed) return [];
      claimed = true;
      return [{ id: JOB, recording_id: REC, case_id: CASE, task_id: TASK, attempts: 1, max_attempts: 5 }];
    },
    async context() { calls.push('context'); return structuredClone(ctx); },
    async release() { calls.push('release'); claimed = false; },
    async record(_j, _w, cropNo, result) {
      calls.push(`record ${cropNo}`);
      if (opts.recordError) throw new CutRpcError('record_recording_cut_file', opts.recordError);
      assert.match(result.storage_path, new RegExp(`^${DIR}[0-9a-f]{64}\\.(mp4|m4a)$`));
      const c = ctx.crops.find((x) => x.crop_no === cropNo)!;
      if (c.evidence_id) return { evidence_id: c.evidence_id, message_id: 'm', replayed: true };
      c.evidence_id = `file-${cropNo}`;
      fileSha.set(c.evidence_id, result.sha256);
      records.push({ cropNo, result });
      return { evidence_id: c.evidence_id, message_id: `msg-${cropNo}`, replayed: false };
    },
    async frame(_j, _w, cropNo, source, path): Promise<FrameAnswer> {
      calls.push(`frame ${cropNo}${path ? ' record' : ''}`);
      const c = ctx.crops.find((x) => x.crop_no === cropNo)!;
      if (frames.some((f) => f.cropNo === cropNo)) return { done: true, storage_path: frames.find((f) => f.cropNo === cropNo)!.path };
      const src = ctx.parts.find((p) => p.evidence_id === source)!;
      const d = src.derivatives.find((x) => x.width === 512)!;
      const frameSha = /w512-([0-9a-f]{64})\.jpg$/.exec(d.storage_path)![1];
      const target = `derived/${CASE}/${fileSha.get(c.evidence_id!) ?? 'f'.repeat(64)}/w512-${frameSha}.jpg`;
      if (!path) return { done: false, storage_path: target, source_path: d.storage_path };
      assert.equal(path, target);
      frames.push({ cropNo, source, path });
      return { done: true, recorded: true, storage_path: path };
    },
    async erase(): Promise<EraseAnswer> {
      calls.push('erase');
      const missing = ctx.crops.filter((c) => !c.evidence_id).length;
      if (missing) throw new CutRpcError('erase_recording_parts', { code: 'P0001', message: `crop_files_missing: ${missing} crop file(s) of this recording are not stored yet` });
      erased = true;
      ctx.job.erased_at ??= '2026-12-12T00:00:00Z';
      for (const p of ctx.parts) { p.erased = true; p.cropped_out = true; }
      return {
        recording_id: REC,
        crop_files: ctx.crops.map((c) => ({ evidence_id: c.evidence_id!, crop_no: c.crop_no, sha256: 'x' })),
        parts: ctx.parts.map((p) => ({ evidence_id: p.evidence_id, part: p.part, storage_backend: p.storage_backend, storage_path: p.storage_path,
          archive_location: p.archive_location, derivatives: p.derivatives.map((d) => d.storage_path) })),
      };
    },
    async complete(_j, _w, status, error, final) {
      calls.push(`complete ${status}`);
      if (status === 'done') assert.ok(erased, 'done only after the erase');
      completes.push({ status, error, final });
    },
  };
  return { db, calls, records, frames, completes };
}

function context(rec: Rec, crops: CutCrop[]): CutContext {
  return { job: { id: JOB, recording_id: REC, case_id: CASE, task_id: TASK, attempts: 1, erased_at: null }, case_status: 'in_progress', crops, parts: rec.parts };
}

const FAST: Partial<CutSourceOptions> = { minJobMs: 0, freshRunMs: 0, uploadPartBytes: 5000, headBytes: 4096, r2RetryBaseMs: 1 };
const noSleep = async () => {};
function run(db: CutDb, r2: ReturnType<typeof fakeR2> | null, opts: { options?: Partial<CutSourceOptions>; deadline?: number; signal?: AbortSignal; now?: () => number } = {}) {
  const log = memoryLogger();
  const src = recordingCutSource({ db, r2: r2?.client ?? null, workerId: 'w-cut', sleep: noSleep, now: opts.now, options: { ...FAST, ...(opts.options ?? {}) } });
  const out = src.runOnce({ deadline: opts.deadline ?? Date.now() + 60_000, signal: opts.signal ?? new AbortController().signal, log });
  return { out, log };
}

// ------------------------------------------------------------------ pure helpers
test('cropParts: consecutive parts in use on R2, else a failure code', () => {
  const rec = recording(VIDEO, 'video');
  const c = crop(1, 4000, 7500, rec);
  assert.deepEqual((cropParts(c, rec.parts) as CutPart[]).map((p) => p.part), [2, 3]);
  const del = structuredClone(rec.parts); del[1].deleted = true;
  assert.equal((cropParts(c, del) as CutFailure).reason, 'source_removed');
  const wd = structuredClone(rec.parts); wd[2].withdrawn = true;
  assert.equal((cropParts(c, wd) as CutFailure).reason, 'source_removed');
  const er = structuredClone(rec.parts); er[1].erased = true;
  assert.equal((cropParts(c, er) as CutFailure).reason, 'source_erased');
  assert.equal((cropParts({ ...c, part_ids: [] }, rec.parts) as CutFailure).reason, 'part_missing');
  assert.equal((cropParts({ ...c, part_ids: ['part-1', 'part-3'] }, rec.parts) as CutFailure).reason, 'part_missing');
  const sb = structuredClone(rec.parts); sb[1].storage_backend = 'supabase';
  assert.equal((cropParts(c, sb) as CutFailure).reason, 'part_missing');
});

test('frameSource: the part whose middle lies inside the crop, nearest the crop middle; none for audio', () => {
  const rec = recording(VIDEO, 'video');
  const [p1, p2, p3] = rec.parts;
  const mid = (p: CutPart) => p.start_ms + p.duration_ms / 2;
  assert.equal(frameSource(crop(1, 0, 2000, rec), rec.parts)?.part, 1);
  assert.equal(frameSource(crop(1, mid(p1) + 1, mid(p2), rec), rec.parts), null, 'end is exclusive');
  assert.equal(frameSource(crop(1, mid(p1) - 1, mid(p2) + 1, rec), rec.parts)?.part, 1, 'two candidates at the same distance: the first');
  assert.equal(frameSource(crop(1, mid(p1), mid(p2) + 1, rec), rec.parts)?.part, 2, 'two candidates: the nearer one');
  assert.equal(frameSource(crop(1, mid(p1) - 10, mid(p3) + 10, rec), rec.parts)?.part, 2, 'nearest the middle');
  assert.equal(frameSource(crop(1, p1.start_ms + 100, mid(p1) - 1, rec), rec.parts), null, 'middle outside the crop');
  const noFrame = recording(VIDEO, 'video', false);
  assert.equal(frameSource(crop(1, 0, 9000, noFrame), noFrame.parts), null);
  const aud = recording(AUDIO, 'audio');
  assert.equal(frameSource(crop(1, 0, 9000, aud), aud.parts), null);
});

test('estimate, brands, display size, builder text', () => {
  const rec = recording(VIDEO, 'video');
  const c = crop(1, 0, rec.parts[0].duration_ms, rec);
  const ms = estimateCropMs(c, rec.parts.slice(0, 1), { throughputBytesPerSec: 1000, perCropOverheadMs: 100 });
  assert.equal(ms, 100 + Math.ceil(((rec.files[0].length * 2) / 1000) * 1000));
  assert.deepEqual(ftypBrands(VIDEO[0])?.major.length, 4);
  assert.equal(ftypBrands(new Uint8Array(8)), undefined);
  const idx = parseMp4(VIDEO[0]);
  const d = displaySize(rec.parts[0], idx)!;
  assert.ok(d.width > 0 && d.height > 0);
  assert.deepEqual(displaySize({ ...rec.parts[0], media_info: { width: 720, height: 1280 } }, idx), { width: 720, height: 1280 });
  const b = builderText({ requested: { startMs: 0, endMs: 1 }, startMs: 1234567, endMs: 2345678, durationMs: 1, preRollMs: 990, parts: [1],
    video: { samples: 1, syncSamples: 1, droppedAtJoins: 0, heldAtJoinsMs: [], configs: 2, entries: 1 },
    audio: { samples: 1, silentFramesInserted: 123, framesDroppedAtJoins: 0, startDelayMs: 0, maxJoinErrorMs: 0, entries: 1 }, bytes: 1, notes: [] });
  assert.equal(b, 'toyam-cut/1 s=1234567 e=2345678 pre=990 sil=123 cfg=2');
  assert.ok(b.length <= 60);
});

// ------------------------------------------------------------------ the job
test('two video crops (one spanning parts): one file each, same bytes as the cutter, frames, then erase and done', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  const crops = [crop(1, 500, 2500, rec, { name: 'Driver statement' }), crop(2, 4000, 7500, rec)];
  const f = fakeDb(context(rec, crops));
  const { out, log } = run(f.db, r2);
  assert.deepEqual(await out, { worked: 1 });
  assert.deepEqual(f.completes, [{ status: 'done', error: null, final: false }]);
  assert.deepEqual(f.calls.filter((c) => c !== 'claim'),
    ['context', 'record 1', 'record 2', 'frame 1', 'frame 1 record', 'frame 2', 'frame 2 record', 'erase', 'complete done']);

  for (const { cropNo, result } of f.records) {
    const c = crops[cropNo - 1];
    const starts = rec.parts.map((p) => p.start_ms / 1000);
    const want = await cutInMemory(rec.files, { startMs: c.start_ms, endMs: c.end_ms }, { onConfigMismatch: 'inband', startsS: starts });
    assert.equal(result.sha256, sha(want.bytes), `crop ${cropNo}: same bytes as an in-memory cut`);
    assert.equal(result.size_bytes, want.bytes.length);
    assert.equal(result.storage_path, `${DIR}${result.sha256}.mp4`);
    assert.equal(result.duration_ms, want.report.durationMs);
    assert.equal(result.mime_type, 'video/mp4');
    assert.match(result.builder, /^toyam-cut\/1 s=\d+ e=\d+ pre=\d+/);
    assert.deepEqual(Object.keys(result.media!).sort(),
      ['duration_ms', 'height', 'original_mime', 'original_sha256', 'original_size_bytes', 'recorded_at', 'transcoded', 'width']);
    assert.equal(result.media!.original_sha256, result.sha256);
    const stored = r2.objects.get(result.storage_path)!;
    assert.equal(sha(stored), result.sha256, 'the stored object is the hashed bytes');
    assert.ok(parseMp4(stored).video && parseMp4(stored).audio);
  }
  // frames: crop 1 from part 1, crop 2 from part 2 (part 3's middle is at the crop's end, outside)
  assert.deepEqual(f.frames.map((x) => `${x.cropNo}:${x.source}`), ['1:part-1', '2:part-2']);
  for (const x of f.frames) assert.ok(r2.objects.has(x.path), 'frame copied before it is recorded');
  // every part object and frame deleted; nothing temporary left; no open upload
  for (const p of rec.parts) {
    assert.ok(!r2.objects.has(p.storage_path!));
    for (const d of p.derivatives) assert.ok(!r2.objects.has(d.storage_path));
  }
  assert.deepEqual([...r2.objects.keys()].filter((k) => k.startsWith('tmp/')), []);
  assert.equal(r2.uploads.size, 0);
  assert.equal([...r2.objects.keys()].length, 4, 'two crop files + two frames remain');
  // parts were read by moov ranges first, and several 5000-byte parts were uploaded
  assert.ok(r2.calls.some((c) => c.startsWith('range ')));
  assert.ok(r2.calls.filter((c) => c.startsWith('part ')).length > 4);
  assert.ok(log.lines.some((l) => l.event === 'recording_cut_done'));
  assert.ok(!JSON.stringify(log.lines).includes('Driver statement'), 'no crop names in logs');
});

test('audio crop across parts: m4a, no media object, no frame step', async () => {
  const rec = recording(AUDIO, 'audio');
  const r2 = fakeR2();
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 1234, 5000, rec)]));
  await run(f.db, r2).out;
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
  const r = f.records[0].result;
  assert.match(r.storage_path, /\.m4a$/);
  assert.equal(r.mime_type, 'audio/mp4');
  assert.equal(r.media, undefined);
  assert.ok(!f.calls.some((c) => c.startsWith('frame')));
  const want = await cutInMemory(rec.files.slice(0, 2), { startMs: 1234, endMs: 5000 }, { onConfigMismatch: 'inband', startsS: rec.parts.slice(0, 2).map((p) => p.start_ms / 1000) });
  assert.equal(r.sha256, sha(want.bytes));
});

test('a crop recorded by an earlier attempt is skipped (its parts are not read); its frame is still made', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  const crops = [crop(1, 500, 2500, rec, { evidence_id: 'file-1' }), crop(2, 6100, 8000, rec)];
  const f = fakeDb(context(rec, crops));
  await run(f.db, r2).out;
  assert.deepEqual(f.records.map((r) => r.cropNo), [2]);
  assert.ok(!r2.calls.some((c) => c.includes(rec.parts[0].storage_path!) && /^(range|get) /.test(c)), 'part 1 not read');
  assert.deepEqual(f.frames.map((x) => x.cropNo), [1, 2]);
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
});

test('erase only after every crop file: a missing crop file fails the attempt (retried), nothing deleted', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  const ctx = context(rec, [crop(1, 500, 2500, rec)]);
  const f = fakeDb(ctx);
  // the database lists a crop the runner does not cut (e.g. its file vanished between context and erase)
  const origContext = f.db.context;
  f.db.context = async (id) => { const c = await origContext(id); for (const k of c.crops) k.evidence_id ??= `file-${k.crop_no}`; return c; };
  ctx.crops.push(crop(2, 4000, 5000, rec));
  ctx.crops[0].evidence_id = 'file-1';
  await run(f.db, r2).out;
  assert.deepEqual(f.completes, [{ status: 'failed', error: 'crop_files_missing', final: false }]);
  assert.ok(rec.parts.every((p) => r2.objects.has(p.storage_path!)), 'no part deleted');
});

test('a part a crop needs was deleted by the operator: source_removed, final, nothing written', async () => {
  const rec = recording(VIDEO, 'video');
  rec.parts[1].deleted = true;
  const r2 = fakeR2();
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec), crop(2, 4000, 7500, rec)]));
  await run(f.db, r2).out;
  assert.equal(f.completes.length, 1);
  assert.equal(f.completes[0].status, 'failed');
  assert.equal(f.completes[0].final, true);
  assert.match(f.completes[0].error!, /^source_removed: crop 2: part 2 was deleted/);
  assert.deepEqual(f.records, [], 'crop 1 was not cut either');
  assert.ok(!r2.calls.some((c) => /^(create|part|copy|delete) /.test(c)));
});

test('a part a crop does not need may be deleted: it is erased with the rest', async () => {
  const rec = recording(VIDEO, 'video');
  rec.parts[2].deleted = true;
  const r2 = fakeR2();
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2).out;
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
  assert.ok(!r2.objects.has(rec.parts[2].storage_path!));
});

test('an upload that keeps failing aborts the multipart upload; the attempt fails (retried)', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2({ fail: (tag) => (tag === 'part' ? 500 : null) });
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2).out;
  assert.equal(f.completes[0].status, 'failed');
  assert.equal(f.completes[0].final, false);
  assert.match(f.completes[0].error!, /^r2_upload_part_http_500_Forced/);
  assert.equal(r2.calls.filter((c) => c.startsWith('part ')).length, 3, 'three tries');
  assert.ok(r2.calls.some((c) => c.startsWith('abort tmp/recording-cut/')));
  assert.equal(r2.uploads.size, 0);
  assert.deepEqual(f.records, []);
  assert.ok(rec.parts.every((p) => r2.objects.has(p.storage_path!)));
});

test('a transient upload error is retried and the cut still succeeds', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2({ fail: (tag, _k, n) => (tag === 'part' && n === 2 ? 503 : null) });
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2).out;
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
  assert.equal(sha(r2.objects.get(f.records[0].result.storage_path)!), f.records[0].result.sha256);
});

test('a failed complete aborts too; a failed copy removes the temporary object', async () => {
  const rec = recording(VIDEO, 'video');
  const a = fakeR2({ fail: (tag) => (tag === 'complete' ? 400 : null) });
  seed(a, rec);
  const fa = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(fa.db, a).out;
  assert.ok(a.calls.some((c) => c.startsWith('abort ')));
  assert.match(fa.completes[0].error!, /^r2_complete_multipart_http_400/);
  const b = fakeR2({ fail: (tag) => (tag === 'copy' ? 400 : null) });
  seed(b, rec);
  const fb = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(fb.db, b).out;
  assert.match(fb.completes[0].error!, /^r2_copy_http_400/);
  assert.deepEqual([...b.objects.keys()].filter((k) => k.startsWith('tmp/')), []);
});

test('stored bytes that do not match a part hash: hash_mismatch, final', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  rec.parts[0].sha256 = 'ab'.repeat(32);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2).out;
  assert.deepEqual(f.completes.map((c) => [c.status, c.final]), [['failed', true]]);
  assert.match(f.completes[0].error!, /^hash_mismatch/);
  assert.ok(r2.calls.some((c) => c.startsWith('abort ')));
});

test('a part the cutter cannot read: mp4_<code>, final', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  r2.objects.set(rec.parts[0].storage_path!, VIDEO[0].slice(0, 2000));          // truncated: no moov
  rec.parts[0].size_bytes = 2000;
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2).out;
  assert.equal(f.completes[0].final, true);
  assert.match(f.completes[0].error!, /^mp4_|^part_missing/);
});

test('the same bytes already on the case (23505): already_on_case, final', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]), { recordError: { code: '23505', message: 'This file is already on the case' } });
  await run(f.db, r2).out;
  assert.deepEqual(f.completes, [{ status: 'failed', error: 'already_on_case: crop 1', final: true }]);
});

test('deadline: a crop that does not fit the time left is not started; the job is handed back and finishes next run', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  const ctx = context(rec, [crop(1, 500, 2500, rec), crop(2, 4000, 7500, rec)]);
  const f = fakeDb(ctx);
  let clock = 1_000_000;
  const now = () => clock;
  // every crop is estimated at 70 s; a fresh run (>= 60 s left) starts the first one anyway, the second does not fit
  const options = { perCropOverheadMs: 70_000, freshRunMs: 60_000 };
  const rec0 = f.db.record;
  f.db.record = async (...a) => { clock += 40_000; return rec0(...a); };   // a crop takes 40 s
  const first = await run(f.db, r2, { options, now, deadline: clock + 100_000 }).out;
  assert.deepEqual(first, { worked: 1 });
  assert.deepEqual(f.records.map((r) => r.cropNo), [1]);
  assert.deepEqual(f.calls.filter((c) => c !== 'claim'), ['context', 'record 1', 'release']);
  assert.equal(f.completes.length, 0);
  assert.ok(rec.parts.every((p) => r2.objects.has(p.storage_path!)), 'nothing erased yet');
  // too little left even for a fresh start: handed back before any cut
  clock += 1;
  await run(f.db, r2, { options, now, deadline: clock + 30_000 }).out;
  assert.deepEqual(f.records.map((r) => r.cropNo), [1]);
  // next run: crop 2, frames, erase, done
  clock += 1;
  await run(f.db, r2, { options, now, deadline: clock + 100_000 }).out;
  assert.deepEqual(f.records.map((r) => r.cropNo), [1, 2]);
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
});

test('deadline reached in the middle of a crop: the upload is aborted and the attempt fails (deadline, charged)', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2({ hang: (tag) => tag === 'part' });
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  await run(f.db, r2, { deadline: Date.now() + 150 }).out;
  assert.deepEqual(f.completes, [{ status: 'failed', error: 'deadline', final: false }]);
  assert.ok(r2.calls.some((c) => c.startsWith('abort ')));
  assert.ok(!f.calls.includes('release'));
});

test('shutdown in the middle of a crop hands the job back (not charged)', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2({ hang: (tag) => tag === 'part' });
  seed(r2, rec);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  const ctrl = new AbortController();
  const p = run(f.db, r2, { signal: ctrl.signal }).out;
  setTimeout(() => ctrl.abort(new Error('runner stopping')), 50);
  await p;
  assert.ok(f.calls.includes('release'));
  assert.equal(f.completes.length, 0);
  assert.ok(r2.calls.some((c) => c.startsWith('abort ')));
});

test('deadline during the erase hands the job back; the retry erases again and finishes', async () => {
  const rec = recording(VIDEO, 'video');
  let hangDeletes = true;
  const r2 = fakeR2({ hang: (tag, key) => hangDeletes && tag === 'delete' && !key.startsWith('tmp/') });
  seed(r2, rec);
  const ctx = context(rec, [crop(1, 500, 2500, rec)]);
  const f = fakeDb(ctx);
  await run(f.db, r2, { deadline: Date.now() + 300 }).out;
  assert.ok(f.calls.includes('erase'));
  assert.ok(f.calls.includes('release'));
  assert.equal(f.completes.length, 0);
  hangDeletes = false;
  await run(f.db, r2).out;
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
  assert.deepEqual(f.records.length, 1, 'nothing cut again');
  assert.ok(!f.calls.slice(f.calls.lastIndexOf('context')).some((c) => c.startsWith('frame')), 'no frame step after the erase');
  assert.ok(rec.parts.every((p) => !r2.objects.has(p.storage_path!)));
});

test('erase deletes only keys of this case; archive copies are logged (no archive writer yet)', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  rec.parts[2].archive_location = 'archive://x';
  rec.parts[1].derivatives.push({ width: 1024, storage_path: 'cases/other-case/evil.mp4' });
  r2.objects.set('cases/other-case/evil.mp4', new Uint8Array(1));
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  const { out, log } = run(f.db, r2);
  await out;
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
  assert.ok(r2.objects.has('cases/other-case/evil.mp4'), 'never deleted');
  assert.ok(log.lines.some((l) => l.event === 'recording_archive_copy_not_erased' && l.parts === 1));
  assert.ok(log.lines.some((l) => l.event === 'recording_erase_key_skipped' && l.keys === 1));
});

test('a frame object missing on R2: the crop file gets no frame, the job still finishes', async () => {
  const rec = recording(VIDEO, 'video');
  const r2 = fakeR2();
  seed(r2, rec);
  r2.objects.delete(rec.parts[0].derivatives[0].storage_path);
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  const { out, log } = run(f.db, r2);
  await out;
  assert.deepEqual(f.frames, []);
  assert.ok(log.lines.some((l) => l.event === 'recording_cut_no_frame'));
  assert.deepEqual(f.completes.map((c) => c.status), ['done']);
});

test('off without the R2 write token: nothing claimed', async () => {
  const rec = recording(VIDEO, 'video');
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  const { out, log } = run(f.db, null);
  assert.deepEqual(await out, { worked: 0 });
  assert.deepEqual(f.calls, []);
  assert.ok(log.lines.some((l) => l.event === 'recording_cut_off'));
});

test('no claim when less than minJobMs is left', async () => {
  const rec = recording(VIDEO, 'video');
  const f = fakeDb(context(rec, [crop(1, 500, 2500, rec)]));
  const r2 = fakeR2();
  assert.deepEqual(await run(f.db, r2, { options: { minJobMs: 30_000 }, deadline: Date.now() + 10_000 }).out, { worked: 0 });
  assert.deepEqual(f.calls, []);
});

test('CutRpcError reads the coded P0001 prefix', () => {
  const e = new CutRpcError('erase_recording_parts', { code: 'P0001', message: 'crop_files_missing: 1 crop file(s)' });
  assert.equal(e.reason, 'crop_files_missing');
  assert.equal(new CutRpcError('x', { code: 'P0001', message: 'Plain text', hint: 'not_erased' }).reason, 'not_erased');
  assert.ok(new DeadlineExceeded() instanceof Error);
});

test('pipeline db: getEvidence reads the D86 state columns, and retries without them on a database without them (42703)', async () => {
  const { createSupabaseDb } = await import('../src/db.ts');
  const selects: string[] = [];
  const row = { id: 'e1', case_id: 'c', evidence_type: 'video', cases: { template_id: 't' }, task: { intention: null }, cropped_out_at: 'x' };
  const make = (missing: boolean) => ({
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({ download: async () => ({ data: null, error: null }) }) },
    from: () => ({
      select: (cols: string) => {
        selects.push(cols);
        const q = { eq: () => q, maybeSingle: async () => (missing && cols.includes('cropped_out_at')
          ? { data: null, error: { code: '42703', message: 'column evidence.cropped_out_at does not exist' } }
          : { data: row, error: null }) };
        return q;
      },
    }),
  });
  const a = await createSupabaseDb(make(false)).getEvidence('e1');
  assert.equal(a?.cropped_out_at, 'x');
  assert.match(selects[0], /cropped_out_at, content_erased_at$/);
  selects.length = 0;
  const b = await createSupabaseDb(make(true)).getEvidence('e1');
  assert.equal(b?.id, 'e1');
  assert.equal(selects.length, 2);
  assert.ok(!selects[1].includes('cropped_out_at'));
});
