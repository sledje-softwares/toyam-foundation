// D86 piece C: the `recording_cut` job source. 48 h after an operator's latest crop save (docs/23 §4), each crop of
// the recording becomes its own file, cut from the parts without re-encoding (../recording-cut, spike
// docs/23-recordings-spike.md), and then every part of the recording is erased from R2.
//
// Per job (claim_recording_cut_jobs → recording_cut_context):
//   1. Check every crop that still needs a file, before anything is written: each part it overlaps must be on R2 and
//      in use as far as the operator is concerned (not withdrawn / deleted: `source_removed`; not erased:
//      `source_erased`). A failure here records nothing, so no crop file appears for a recording that is not erased.
//   2. For each crop without a file (a crop already recorded by an earlier attempt is skipped): read each part's moov
//      with ranged GETs (locateMoov + parseMoov), planCut on the recording timeline of the database (part n starts at
//      the sum of the earlier parts' recorded lengths, so the cutter and the crop's part list agree), then writeCut
//      streaming one whole part at a time (the next part is fetched meanwhile; parts hash-checked against
//      evidence.sha256) into an incremental SHA-256 and an R2 multipart upload (8 MiB parts, one in flight) under
//      tmp/recording-cut/{job}/crop{n}.{ext}. CopyObject to {storage_dir}{sha}.{ext}, delete the temporary key
//      (any failure aborts the multipart upload). record_recording_cut_file (duration from plan.report, plan summary
//      in `builder`, D74 `media` for video).
//   3. Poster frame (video only, no server decoding): a part's own frame (its w512 copy) is taken from the middle of
//      the part (D74). When that middle lies inside the crop's requested range, the frame is copied on R2 to the crop
//      file's derivative key and recorded with record_recording_cut_frame (migration 20261210120000; its insert
//      re-queues the crop file's label job). Of several such parts, the one whose middle is nearest the crop's middle.
//      No such part (or an audio crop): no frame; the label job then skips with no_video_frame as for any video
//      without a frame. Runs for every crop before the erase, also for crops recorded by an earlier attempt.
//   4. erase_recording_parts (refuses until every crop file is stored), then DELETE every returned R2 key (original +
//      copies / frame), only keys under cases/{case_id}/ or derived/{case_id}/ (404 = already gone). An archive copy
//      (archive_location) cannot be erased yet: no archive writer exists (D13 not built); logged, never happens today.
//   5. complete_recording_cut_job('done').
//
// Time: one crop cannot resume mid-way (no serialisable SHA-256 state), so a crop starts only with enough time left,
// estimated from its parts' bytes (download + upload at `throughputBytesPerSec` + `perCropOverheadMs`). Not enough
// time before a crop: the job is handed back (release_recording_cut_job, attempt not charged) and the next run goes on
// with the remaining crops. A crop that does not fit even a fresh run is still tried when at least `freshRunMs` is
// left and no crop of this job ran yet in this call (otherwise it would be handed back for ever). The runner deadline
// reached in the middle of a crop fails the attempt (`deadline`, charged; final after max_attempts), so a crop that
// never fits cannot loop. Shutdown (beforeunload) and the deadline outside a crop hand the job back.
//
// Failure codes (complete_recording_cut_job 'failed'; FINAL ones end the job at once and notify orchestrators /
// admins; nothing is erased): source_removed, source_erased, part_missing, part_too_large, hash_mismatch, mp4_<code>
// (the cutter refused a part: mp4_no_moov, mp4_fragmented, mp4_codec_config_mismatch, ...), too_large,
// already_on_case — final; deadline, crop_files_missing, r2_<op>_http_<status>[_<S3 code>] and other errors — retried
// with back-off up to max_attempts.
//
// Pure apart from node:crypto (incremental SHA-256; available in Deno too). Registered in
// supabase/functions/pipeline-run/index.ts (SOURCES) with createRecordingCutDeps.
import { createHash } from 'node:crypto';
import type { JobSource } from '../job-source.ts';
import { DeadlineExceeded } from '../job-source.ts';
import type { Logger } from '../log.ts';
import { errorText } from '../log.ts';
import { locateMoov, Mp4Error, parseMoov, parseMp4, planCut, writeCut } from '../recording-cut/index.ts';
import type { CutPlan, CutReport, MovieIndex } from '../recording-cut/index.ts';
import { createR2Client, R2Error } from '../../../../supabase/functions/_shared/r2/s3.ts';
import type { R2Client } from '../../../../supabase/functions/_shared/r2/s3.ts';
import { readR2Config } from '../../../../supabase/functions/_shared/r2/presign.ts';

// ------------------------------------------------------------------------------------------------ database shapes
export interface CutJobRow { id: string; recording_id: string; case_id: string; task_id: string; attempts: number; max_attempts: number }

export interface CutCrop {
  crop_no: number;
  start_ms: number;
  end_ms: number;
  name: string | null;
  evidence_type: 'audio' | 'video' | string;
  storage_dir: string;
  extension: string;
  mime_type: string;
  part_ids: string[] | null;
  /** the crop file already recorded (an earlier attempt), else null */
  evidence_id: string | null;
}

export interface CutPart {
  evidence_id: string;
  part: number;
  start_ms: number;
  duration_ms: number;
  evidence_type: string;
  storage_backend: string;
  storage_path: string | null;
  sha256: string;
  mime_type: string | null;
  size_bytes: number | null;
  media_info: { width?: number; height?: number; duration_ms?: number } | null;
  withdrawn: boolean;
  deleted: boolean;
  cropped_out: boolean;
  erased: boolean;
  archive_location: string | null;
  derivatives: Array<{ width: number; storage_path: string }>;
}

export interface CutContext {
  job: { id: string; recording_id: string; case_id: string; task_id: string; attempts: number; erased_at: string | null };
  case_status: string | null;
  crops: CutCrop[];
  parts: CutPart[];
}

export interface CutFileResult {
  storage_path: string; sha256: string; size_bytes: number; duration_ms: number; mime_type: string;
  media?: Record<string, unknown>; builder: string;
}

export interface FrameAnswer { done: boolean; storage_path: string | null; source_path?: string | null; recorded?: boolean }

export interface EraseAnswer {
  recording_id: string;
  crop_files: Array<{ evidence_id: string; crop_no: number; sha256: string }>;
  parts: Array<{ evidence_id: string; part: number; storage_backend: string; storage_path: string | null; archive_location: string | null; derivatives: string[] }>;
}

export interface CutDb {
  claim(limit: number, worker: string, leaseMinutes: number): Promise<CutJobRow[]>;
  context(jobId: string): Promise<CutContext>;
  release(jobId: string, worker: string): Promise<void>;
  record(jobId: string, worker: string, cropNo: number, result: CutFileResult): Promise<{ evidence_id: string; message_id: string; replayed: boolean }>;
  /** storagePath null: what to copy (nothing written); else record the copied frame */
  frame(jobId: string, worker: string, cropNo: number, sourceEvidenceId: string, storagePath: string | null): Promise<FrameAnswer>;
  erase(jobId: string, worker: string): Promise<EraseAnswer>;
  complete(jobId: string, worker: string, status: 'done' | 'failed', error: string | null, final: boolean): Promise<void>;
}

type Res = { data: any; error: { message?: string; code?: string; hint?: string } | null };
export interface CutSupabase { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Res> }

export class CutRpcError extends Error {
  code: string;
  /** the `code:` prefix of a coded P0001 message (private.raise_coded), else '' */
  reason: string;
  constructor(op: string, e: { message?: string; code?: string; hint?: string }) {
    super(`${op}: ${e.message ?? 'database error'}`);
    this.code = e.code ?? '';
    this.reason = /^([a-z_]+):/.exec(e.message ?? '')?.[1] ?? (e.hint && /^[a-z_]+$/.test(e.hint) ? e.hint : '');
  }
}

function must(op: string, r: Res): any {
  if (r.error) throw new CutRpcError(op, r.error);
  return r.data;
}

export function createSupabaseCutDb(sb: CutSupabase): CutDb {
  return {
    async claim(limit, worker, leaseMinutes) {
      return (must('claim_recording_cut_jobs', await sb.rpc('claim_recording_cut_jobs',
        { p_limit: limit, p_worker: worker, p_lease_minutes: leaseMinutes })) as CutJobRow[] | null) ?? [];
    },
    async context(jobId) {
      return must('recording_cut_context', await sb.rpc('recording_cut_context', { p_job_id: jobId })) as CutContext;
    },
    async release(jobId, worker) {
      must('release_recording_cut_job', await sb.rpc('release_recording_cut_job', { p_job_id: jobId, p_worker: worker }));
    },
    async record(jobId, worker, cropNo, result) {
      return must('record_recording_cut_file', await sb.rpc('record_recording_cut_file',
        { p_job_id: jobId, p_worker: worker, p_crop_no: cropNo, p_result: result }));
    },
    async frame(jobId, worker, cropNo, sourceEvidenceId, storagePath) {
      return must('record_recording_cut_frame', await sb.rpc('record_recording_cut_frame', {
        p_job_id: jobId, p_worker: worker, p_crop_no: cropNo, p_source_evidence_id: sourceEvidenceId, p_storage_path: storagePath }));
    },
    async erase(jobId, worker) {
      return must('erase_recording_parts', await sb.rpc('erase_recording_parts', { p_job_id: jobId, p_worker: worker })) as EraseAnswer;
    },
    async complete(jobId, worker, status, error, final) {
      must('complete_recording_cut_job', await sb.rpc('complete_recording_cut_job',
        { p_job_id: jobId, p_worker: worker, p_status: status, p_error: error, p_final: final }));
    },
  };
}

// ------------------------------------------------------------------------------------------------ options
export interface CutSourceOptions {
  /** do not claim with less than this left before the deadline */
  minJobMs: number;
  /** a crop estimated longer than what is left still starts when this much is left (first crop of the job in this call) */
  freshRunMs: number;
  leaseMinutes: number;
  jobsPerRun: number;
  /** assumed R2 throughput, each direction (download + upload are both counted) */
  throughputBytesPerSec: number;
  perCropOverheadMs: number;
  /** multipart part size; R2 wants equal parts except the last, >= 5 MiB */
  uploadPartBytes: number;
  /** first bytes read to find the moov */
  headBytes: number;
  maxMoovBytes: number;
  /** one part is held in memory at a time (two with prefetch) */
  maxPartBytes: number;
  /** check each part's bytes against evidence.sha256 before cutting (rule 3; ~0.5 s CPU per 200 MB) */
  verifyParts: boolean;
  prefetch: boolean;
  /** tries per R2 call on retryable errors (5xx, 429, network) */
  r2Tries: number;
  r2RetryBaseMs: number;
}

export const DEFAULT_CUT_OPTIONS: CutSourceOptions = {
  minJobMs: 30_000, freshRunMs: 90_000, leaseMinutes: 5, jobsPerRun: 2,
  throughputBytesPerSec: 8 * 1024 * 1024, perCropOverheadMs: 5_000,
  uploadPartBytes: 8 * 1024 * 1024, headBytes: 64 * 1024, maxMoovBytes: 16 * 1024 * 1024,
  maxPartBytes: 120 * 1024 * 1024, verifyParts: true, prefetch: true, r2Tries: 3, r2RetryBaseMs: 500,
};

/** Size limits of record_recording_cut_file (same as evidence-upload's caps). */
export const MAX_CUT_BYTES = { video: 300 * 1024 * 1024, audio: 50 * 1024 * 1024 } as const;
export const CUTTER = 'toyam-cut/1';

/** Reasons another try cannot fix: the job ends failed at once (orchestrators / admins are notified). */
const FINAL = new Set(['source_removed', 'source_erased', 'part_missing', 'part_too_large', 'hash_mismatch', 'too_large', 'already_on_case']);

export class CutFailure extends Error {
  reason: string;
  constructor(reason: string, detail = '') {
    super(detail ? `${reason}: ${detail}` : reason);
    this.reason = reason;
  }
}
const isFinal = (reason: string) => FINAL.has(reason) || reason.startsWith('mp4_');

export interface Hasher { update(b: Uint8Array): void; digest(): string }
const nodeHasher = (): Hasher => {
  const h = createHash('sha256');
  return { update: (b) => { h.update(b); }, digest: () => h.digest('hex') };
};

export interface CutSourceDeps {
  db: CutDb;
  /** R2 with the write token (reads, multipart, copy, delete); null = source off (jobs stay queued) */
  r2: R2Client | null;
  offReason?: string;
  workerId: string;
  now?: () => number;
  newHasher?: () => Hasher;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  options?: Partial<CutSourceOptions>;
}

// ------------------------------------------------------------------------------------------------ pure helpers
/** Time a crop is expected to take: its parts down, the cut file up (~ the share of the parts it keeps), overhead. */
export function estimateCropMs(crop: CutCrop, parts: CutPart[], opts: Pick<CutSourceOptions, 'throughputBytesPerSec' | 'perCropOverheadMs'>): number {
  const inBytes = parts.reduce((s, p) => s + (p.size_bytes ?? 0), 0);
  const partsMs = parts.reduce((s, p) => s + p.duration_ms, 0);
  const share = partsMs > 0 ? Math.min(1, (crop.end_ms - crop.start_ms) / partsMs) : 1;
  return opts.perCropOverheadMs + Math.ceil(((inBytes + inBytes * share) / opts.throughputBytesPerSec) * 1000);
}

/** The parts a crop is cut from, in order, or a failure reason (checked for every crop before anything is written). */
export function cropParts(crop: CutCrop, parts: CutPart[]): CutPart[] | CutFailure {
  const ids = crop.part_ids ?? [];
  if (ids.length === 0) return new CutFailure('part_missing', `crop ${crop.crop_no} overlaps no part`);
  const out: CutPart[] = [];
  for (const id of ids) {
    const p = parts.find((x) => x.evidence_id === id);
    if (!p) return new CutFailure('part_missing', `crop ${crop.crop_no}: part ${id} not in the recording`);
    if (p.withdrawn || p.deleted) return new CutFailure('source_removed', `crop ${crop.crop_no}: part ${p.part} was ${p.withdrawn ? 'withdrawn' : 'deleted'}`);
    if (p.erased) return new CutFailure('source_erased', `crop ${crop.crop_no}: part ${p.part} is erased`);
    if (p.storage_backend !== 'r2' || !p.storage_path) return new CutFailure('part_missing', `crop ${crop.crop_no}: part ${p.part} has no R2 object`);
    if (p.evidence_type !== crop.evidence_type) return new CutFailure('part_missing', `crop ${crop.crop_no}: part ${p.part} is ${p.evidence_type}`);
    out.push(p);
  }
  for (let i = 1; i < out.length; i++) {
    if (out[i].part !== out[i - 1].part + 1) return new CutFailure('part_missing', `crop ${crop.crop_no}: parts are not consecutive`);
  }
  return out;
}

/**
 * The part whose poster frame (its w512 copy, taken from the middle of the part, D74) lies inside the crop's
 * requested range; of several, the one nearest the crop's middle. Null for audio or when none does.
 */
export function frameSource(crop: CutCrop, parts: CutPart[]): CutPart | null {
  if (crop.evidence_type !== 'video') return null;
  const mid = (crop.start_ms + crop.end_ms) / 2;
  let best: CutPart | null = null;
  for (const id of crop.part_ids ?? []) {
    const p = parts.find((x) => x.evidence_id === id);
    if (!p || p.erased || !p.derivatives.some((d) => d.width === 512)) continue;
    const m = p.start_ms + p.duration_ms / 2;
    if (m < crop.start_ms || m >= crop.end_ms) continue;
    if (!best || Math.abs(m - mid) < Math.abs(best.start_ms + best.duration_ms / 2 - mid)) best = p;
  }
  return best;
}

/** Brands of the ftyp box at the start of a part's head (fallback in the cutter when absent). */
export function ftypBrands(head: Uint8Array): { major: string; compatible: string[] } | undefined {
  if (head.length < 16) return undefined;
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const size = v.getUint32(0);
  const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
  if (type !== 'ftyp' || size < 16 || size > head.length) return undefined;
  const cc = (at: number) => String.fromCharCode(head[at], head[at + 1], head[at + 2], head[at + 3]);
  const compatible: string[] = [];
  for (let at = 16; at + 4 <= size; at += 4) compatible.push(cc(at));
  return { major: cc(8), compatible };
}

/** Display size of the cut video: the first part's recorded media size, else its tkhd size (swapped when rotated 90 / 270). */
export function displaySize(part: CutPart, index: MovieIndex): { width: number; height: number } | null {
  const m = part.media_info;
  if (m && Number.isInteger(m.width) && Number.isInteger(m.height) && (m.width as number) > 0 && (m.height as number) > 0) {
    return { width: m.width as number, height: m.height as number };
  }
  const t = index.video;
  if (!t) return null;
  let w = t.tkhd.width >>> 16;
  let h = t.tkhd.height >>> 16;
  const a = new DataView(t.tkhd.matrix.buffer, t.tkhd.matrix.byteOffset, t.tkhd.matrix.byteLength).getInt32(0);
  if (a === 0) [w, h] = [h, w];
  return w > 0 && h > 0 && w <= 8192 && h <= 8192 ? { width: w, height: h } : null;
}

/** Plan summary stored with the cut file (evidence.device_info.builder, at most 60 characters). */
export function builderText(r: CutReport): string {
  const parts = [`${CUTTER}`, `s=${r.startMs}`, `e=${r.endMs}`, `pre=${r.preRollMs}`];
  if (r.audio?.silentFramesInserted) parts.push(`sil=${r.audio.silentFramesInserted}`);
  if (r.video && r.video.configs > 1) parts.push(`cfg=${r.video.configs}`);
  return parts.join(' ').slice(0, 60);
}

const tmpKey = (jobId: string, crop: CutCrop) => `tmp/recording-cut/${jobId}/crop${crop.crop_no}.${crop.extension}`;

// ------------------------------------------------------------------------------------------------ multipart sink
/** Buffers the output into fixed-size parts; one UploadPart in flight while the next part fills. */
class MultipartSink {
  client: R2Client;
  key: string;
  uploadId: string;
  partSize: number;
  signal: AbortSignal;
  retry: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  buf: Uint8Array;
  fill: number;
  partNo: number;
  etags: Array<{ partNumber: number; etag: string }>;
  inflight: Promise<void> | null;

  constructor(client: R2Client, key: string, uploadId: string, partSize: number, signal: AbortSignal,
              retry: <T>(name: string, fn: () => Promise<T>) => Promise<T>) {
    this.client = client;
    this.key = key;
    this.uploadId = uploadId;
    this.partSize = partSize;
    this.signal = signal;
    this.retry = retry;
    this.buf = new Uint8Array(partSize);
    this.fill = 0;
    this.partNo = 0;
    this.etags = [];
    this.inflight = null;
  }

  async write(chunk: Uint8Array): Promise<void> {
    let at = 0;
    while (at < chunk.length) {
      const n = Math.min(chunk.length - at, this.partSize - this.fill);
      this.buf.set(chunk.subarray(at, at + n), this.fill);
      this.fill += n;
      at += n;
      if (this.fill === this.partSize) await this.ship();
    }
  }

  async ship(): Promise<void> {
    const bytes = this.buf.subarray(0, this.fill);
    const partNumber = ++this.partNo;
    if (this.inflight) await this.inflight;
    this.inflight = this.retry('upload_part', () => this.client.uploadPart(this.key, this.uploadId, partNumber, bytes, this.signal))
      .then((etag) => { this.etags.push({ partNumber, etag }); });
    this.inflight.catch(() => { /* awaited by the next ship / finish */ });
    this.buf = new Uint8Array(this.partSize);
    this.fill = 0;
  }

  async finish(): Promise<Array<{ partNumber: number; etag: string }>> {
    if (this.fill > 0 || this.partNo === 0) await this.ship();
    if (this.inflight) await this.inflight;
    return this.etags.sort((a, b) => a.partNumber - b.partNumber);
  }
}

// ------------------------------------------------------------------------------------------------ the source
export function recordingCutSource(deps: CutSourceDeps): JobSource {
  const opts: CutSourceOptions = { ...DEFAULT_CUT_OPTIONS, ...(deps.options ?? {}) };
  const now = deps.now ?? (() => Date.now());
  const newHasher = deps.newHasher ?? nodeHasher;
  const sleep = deps.sleep ?? ((ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason); }, { once: true });
  }));
  const { db, workerId } = deps;
  let offLogged = false;

  async function withRetry<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (signal.aborted || !(err instanceof R2Error) || !err.retryable || attempt >= opts.r2Tries) throw err;
        await sleep(opts.r2RetryBaseMs * attempt, signal);
      }
    }
  }

  /** Index of one part from ranged GETs: the head, then the moov when it is not inside the head. */
  async function indexPart(r2: R2Client, p: CutPart, signal: AbortSignal): Promise<MovieIndex> {
    const key = p.storage_path as string;
    const head = await withRetry(signal, () => r2.getRange(key, 0, opts.headBytes - 1, signal));
    const size = head.totalSize ?? p.size_bytes ?? 0;
    if (size <= 0) throw new CutFailure('part_missing', `part ${p.part}: size unknown`);
    if (size > opts.maxPartBytes) throw new CutFailure('part_too_large', `part ${p.part}: ${size} bytes`);
    const loc = locateMoov(head.bytes, size);
    if (!loc) {
      if (head.bytes.length >= size) return parseMp4(head.bytes);                     // the whole part was in the head
      return parseMp4(await withRetry(signal, () => r2.getObject(key, opts.maxPartBytes, signal)));
    }
    if (loc.end - loc.start > opts.maxMoovBytes) throw new CutFailure('part_too_large', `part ${p.part}: moov of ${loc.end - loc.start} bytes`);
    const moov = loc.end <= head.bytes.length
      ? head.bytes.subarray(loc.start, loc.end)
      : (await withRetry(signal, () => r2.getRange(key, loc.start, loc.end - 1, signal))).bytes;
    if (moov.length !== loc.end - loc.start) throw new Mp4Error('short_read', `part ${p.part}: moov cut short`);
    return parseMoov(moov, { moov: loc, brands: ftypBrands(head.bytes) });
  }

  /** Cut one crop into a new R2 object; returns what record_recording_cut_file needs. */
  async function cutCrop(r2: R2Client, job: CutJobRow, crop: CutCrop, parts: CutPart[], signal: AbortSignal, log: Logger):
    Promise<{ result: CutFileResult; report: CutReport; ms: number }> {
    const t0 = now();
    const indexes = await Promise.all(parts.map((p) => indexPart(r2, p, signal)));
    parts.forEach((p, i) => {
      const fileMs = Math.round(indexes[i].durationS * 1000);
      if (Math.abs(fileMs - p.duration_ms) > 100) {
        log.log('warn', 'recording_part_length_differs', { job_id: job.id, part: p.part, recorded_ms: p.duration_ms, file_ms: fileMs });
      }
    });
    const plan: CutPlan = planCut(parts.map((p, i) => ({ index: indexes[i], startS: p.start_ms / 1000 })),
      { startMs: crop.start_ms, endMs: crop.end_ms }, { onConfigMismatch: 'inband' });
    const cap = crop.evidence_type === 'video' ? MAX_CUT_BYTES.video : MAX_CUT_BYTES.audio;
    if (plan.totalBytes > cap) throw new CutFailure('too_large', `${plan.totalBytes} bytes`);

    // whole parts, in the order the plan copies them; the next one is fetched while this one is written
    const order = plan.ops.map((g) => g.part);
    const loading = new Map<number, Promise<Uint8Array>>();
    const load = (i: number): Promise<Uint8Array> => {
      let pr = loading.get(i);
      if (!pr) {
        const p = parts[i];
        pr = withRetry(signal, () => r2.getObject(p.storage_path as string, opts.maxPartBytes, signal)).then((bytes) => {
          if (opts.verifyParts) {
            const h = newHasher();
            h.update(bytes);
            if (h.digest() !== p.sha256.toLowerCase()) throw new CutFailure('hash_mismatch', `part ${p.part}`);
          }
          return bytes;
        });
        pr.catch(() => { /* awaited by read() */ });
        loading.set(i, pr);
      }
      return pr;
    };
    const read = async (i: number): Promise<Uint8Array> => {
      const k = order.indexOf(i);
      if (opts.prefetch && k >= 0 && k + 1 < order.length) void load(order[k + 1]);
      const bytes = await load(i);
      loading.delete(i);
      return bytes;
    };

    const tmp = tmpKey(job.id, crop);
    const retry = <T>(_n: string, fn: () => Promise<T>) => withRetry(signal, fn);
    const uploadId = await withRetry(signal, () => r2.createMultipartUpload(tmp, crop.mime_type, signal));
    const hash = newHasher();
    const sink = new MultipartSink(r2, tmp, uploadId, opts.uploadPartBytes, signal, retry);
    let size = 0;
    try {
      size = await writeCut(plan, read, async (chunk) => {
        hash.update(chunk);
        await sink.write(chunk);
      });
      const etags = await sink.finish();
      await withRetry(signal, () => r2.completeMultipartUpload(tmp, uploadId, etags, signal));
    } catch (err) {
      // never leave an open upload behind (own short timeout: the job's signal may be the reason we are here)
      await r2.abortMultipartUpload(tmp, uploadId, AbortSignal.timeout(10_000))
        .catch((e) => log.log('warn', 'recording_cut_abort_failed', { job_id: job.id, crop_no: crop.crop_no, error: errorText(e) }));
      throw err;
    }
    const sha = hash.digest();
    const key = `${crop.storage_dir}${sha}.${crop.extension}`;
    try {
      await withRetry(signal, () => r2.copyObject(tmp, key, signal));
    } finally {
      await r2.deleteObject(tmp, AbortSignal.timeout(10_000))
        .catch((e) => log.log('warn', 'recording_cut_tmp_delete_failed', { job_id: job.id, crop_no: crop.crop_no, error: errorText(e) }));
    }
    const r = plan.report;
    const result: CutFileResult = {
      storage_path: key, sha256: sha, size_bytes: size, duration_ms: Math.max(1, Math.round(r.durationMs)), mime_type: crop.mime_type,
      builder: builderText(r),
    };
    if (crop.evidence_type === 'video') {
      const used = r.parts.length ? r.parts[0] - 1 : 0;                      // report.parts is 1-based
      const dims = displaySize(parts[used] ?? parts[0], indexes[used] ?? indexes[0]);
      if (dims) {
        result.media = { duration_ms: result.duration_ms, width: dims.width, height: dims.height, recorded_at: null,
          original_sha256: sha, original_size_bytes: size, original_mime: crop.mime_type, transcoded: false };
      }
    }
    return { result, report: r, ms: now() - t0 };
  }

  /** Copy and record the crop file's poster frame (video), when one of its parts has a frame inside the crop. */
  async function frameStep(r2: R2Client, job: CutJobRow, crop: CutCrop, parts: CutPart[], signal: AbortSignal, log: Logger): Promise<void> {
    const src = frameSource(crop, parts);
    if (!src) return;
    let plan: FrameAnswer;
    try {
      plan = await db.frame(job.id, workerId, crop.crop_no, src.evidence_id, null);
    } catch (err) {
      // refused for this crop, or a database without 20261210120000 (PGRST202 / 42883): the file gets no frame
      if (err instanceof CutRpcError && ['22023', 'P0002', '55000', 'PGRST202', '42883'].includes(err.code)) {
        log.log('warn', 'recording_cut_no_frame', { job_id: job.id, crop_no: crop.crop_no, error: errorText(err) });
        return;
      }
      throw err;
    }
    if (plan.done || !plan.storage_path || !plan.source_path) return;
    const target = plan.storage_path;
    if (!target.startsWith(`derived/${job.case_id}/`) || !plan.source_path.startsWith(`derived/${job.case_id}/`)) {
      log.log('warn', 'recording_cut_no_frame', { job_id: job.id, crop_no: crop.crop_no, error: 'frame key outside the case' });
      return;
    }
    try {
      await withRetry(signal, () => r2.copyObject(plan.source_path as string, target, signal));
    } catch (err) {
      if (err instanceof R2Error && err.status === 404) {
        log.log('warn', 'recording_cut_no_frame', { job_id: job.id, crop_no: crop.crop_no, error: 'frame object missing' });
        return;
      }
      throw err;
    }
    const done = await db.frame(job.id, workerId, crop.crop_no, src.evidence_id, target);
    log.log('info', 'recording_cut_frame', { job_id: job.id, crop_no: crop.crop_no, part: src.part, recorded: done.recorded ?? false });
  }

  type Outcome = 'done' | 'failed' | 'handed_back';

  async function runJob(r2: R2Client, job: CutJobRow, ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<Outcome> {
    const { log } = ctx;
    const t0 = now();
    const ctrl = new AbortController();
    const onOuter = () => ctrl.abort(ctx.signal.reason ?? new Error('runner stopping'));
    if (ctx.signal.aborted) onOuter();
    ctx.signal.addEventListener('abort', onOuter, { once: true });
    const timer = setTimeout(() => ctrl.abort(new DeadlineExceeded()), Math.max(ctx.deadline - now(), 0));
    let phase: 'prepare' | 'cut' | 'frame' | 'erase' = 'prepare';
    let cropsCut = 0;
    const handBack = async (why: string): Promise<Outcome> => {
      await db.release(job.id, workerId).catch((e) => log.log('error', 'recording_cut_release_failed', { job_id: job.id, error: errorText(e) }));
      log.log('info', 'recording_cut_handed_back', { job_id: job.id, case_id: job.case_id, reason: why, crops_cut: cropsCut });
      return 'handed_back';
    };
    try {
      const c = await db.context(job.id);
      const pending = c.job.erased_at ? [] : c.crops.filter((k) => !k.evidence_id);
      // 1. every crop still to cut can be cut, before anything is written
      const sources = new Map<number, CutPart[]>();
      for (const crop of pending) {
        const ps = cropParts(crop, c.parts);
        if (ps instanceof CutFailure) throw ps;
        sources.set(crop.crop_no, ps);
      }
      // 2. one file per crop
      for (const crop of pending) {
        const ps = sources.get(crop.crop_no) as CutPart[];
        const need = estimateCropMs(crop, ps, opts);
        const left = ctx.deadline - now();
        if (need > left && !(cropsCut === 0 && left >= opts.freshRunMs)) return await handBack(`needs ~${Math.round(need / 1000)} s`);
        if (ctrl.signal.aborted) throw ctrl.signal.reason;
        phase = 'cut';
        const cut = await cutCrop(r2, job, crop, ps, ctrl.signal, log);
        let out;
        try {
          out = await db.record(job.id, workerId, crop.crop_no, cut.result);
        } catch (err) {
          if (err instanceof CutRpcError && err.code === '23505') throw new CutFailure('already_on_case', `crop ${crop.crop_no}`);
          throw err;
        }
        phase = 'prepare';
        cropsCut++;
        crop.evidence_id = out.evidence_id;
        const r = cut.report;
        log.log('info', 'recording_cut_file', {
          job_id: job.id, case_id: job.case_id, crop_no: crop.crop_no, evidence_id: out.evidence_id, replayed: out.replayed,
          parts: ps.length, bytes: cut.result.size_bytes, duration_ms: cut.result.duration_ms, pre_roll_ms: r.preRollMs,
          silent_frames: r.audio?.silentFramesInserted ?? 0, video_configs: r.video?.configs ?? 0, notes: r.notes.length,
          estimate_ms: need, ms: cut.ms,
        });
      }
      // 3. poster frames (before the erase: the parts' frames are deleted with them)
      if (!c.job.erased_at) {
        phase = 'frame';
        for (const crop of c.crops) if (crop.evidence_id) await frameStep(r2, job, crop, c.parts, ctrl.signal, log);
      }
      // 4. erase: the database first (refuses until every crop file is stored), then the R2 objects
      phase = 'erase';
      let er: EraseAnswer;
      try {
        er = await db.erase(job.id, workerId);
      } catch (err) {
        if (err instanceof CutRpcError && err.reason === 'crop_files_missing') throw new CutFailure('crop_files_missing');
        throw err;
      }
      const keys: string[] = [];
      let archived = 0;
      let outside = 0;
      for (const p of er.parts) {
        if (p.archive_location) archived++;
        for (const k of [p.storage_path, ...(p.derivatives ?? [])]) {
          if (!k) continue;
          if (p.storage_backend === 'r2' && (k.startsWith(`cases/${job.case_id}/`) || k.startsWith(`derived/${job.case_id}/`))) keys.push(k);
          else outside++;
        }
      }
      for (let i = 0; i < keys.length; i += 4) {
        await Promise.all(keys.slice(i, i + 4).map((k) => withRetry(ctrl.signal, () => r2.deleteObject(k, ctrl.signal))));
      }
      if (archived) log.log('warn', 'recording_archive_copy_not_erased', { job_id: job.id, parts: archived, note: 'no archive writer exists yet (D13)' });
      if (outside) log.log('warn', 'recording_erase_key_skipped', { job_id: job.id, keys: outside });
      await db.complete(job.id, workerId, 'done', null, false);
      log.log('info', 'recording_cut_done', { job_id: job.id, case_id: job.case_id, crops: c.crops.length, cut_now: cropsCut,
        parts_erased: er.parts.length, objects_deleted: keys.length, ms: now() - t0 });
      return 'done';
    } catch (err) {
      if (ctrl.signal.aborted && (ctx.signal.aborted || phase !== 'cut')) return await handBack(ctx.signal.aborted ? 'aborted' : 'deadline');
      const reason = ctrl.signal.aborted ? 'deadline'
        : err instanceof CutFailure ? err.reason
        : err instanceof Mp4Error ? `mp4_${err.code}`
        : errorText(err);
      const detail = err instanceof CutFailure ? errorText(err) : err instanceof Mp4Error ? `${reason}: ${errorText(err)}` : reason;
      const final = isFinal(reason);
      await db.complete(job.id, workerId, 'failed', detail.slice(0, 300), final)
        .catch((e) => log.log('error', 'recording_cut_complete_failed', { job_id: job.id, error: errorText(e) }));
      log.log('warn', 'recording_cut_failed', { job_id: job.id, case_id: job.case_id, reason: reason.slice(0, 100), final, phase, crops_cut: cropsCut });
      return 'failed';
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onOuter);
    }
  }

  return {
    name: 'recording_cut',
    async runOnce(ctx) {
      if (!deps.r2) {
        if (!offLogged) ctx.log.log('warn', 'recording_cut_off', { reason: deps.offReason ?? 'no R2 write token' });
        offLogged = true;
        return { worked: 0 };
      }
      let worked = 0;
      while (worked < opts.jobsPerRun && !ctx.signal.aborted && ctx.deadline - now() >= opts.minJobMs) {
        const [job] = await db.claim(1, workerId, opts.leaseMinutes);
        if (!job) break;
        worked++;
        if ((await runJob(deps.r2, job, ctx)) === 'handed_back') break;
      }
      return { worked };
    },
  };
}

/** Everything the edge runner needs, from env: the R2 write token (reads, multipart, copy, delete). */
export function createRecordingCutDeps(sb: CutSupabase, env: Record<string, string | undefined>, workerId: string): CutSourceDeps {
  const cfg = readR2Config((k) => env[k]);
  const on = (env.RECORDING_CUT ?? 'on').trim().toLowerCase() !== 'off';
  const options: Partial<CutSourceOptions> = {};
  const mbps = Number(env.RECORDING_CUT_MBPS);
  if (Number.isFinite(mbps) && mbps >= 0.5 && mbps <= 200) options.throughputBytesPerSec = mbps * 1024 * 1024;
  if ((env.RECORDING_CUT_VERIFY_PARTS ?? '').trim().toLowerCase() === 'off') options.verifyParts = false;
  // a fresh run gives this source about the whole deadline window (it runs before the evidence source)
  const deadlineS = Number(env.PIPELINE_DEADLINE_S);
  const windowS = Number.isFinite(deadlineS) && deadlineS >= 20 ? deadlineS : 110;
  options.freshRunMs = Math.max(20_000, (windowS - 20) * 1000);
  return {
    db: createSupabaseCutDb(sb), workerId: `${workerId}-cut`.slice(0, 100), options,
    r2: on && cfg ? createR2Client(cfg) : null,
    offReason: on ? 'R2 write token missing (R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY): recording cut jobs stay queued'
                  : 'RECORDING_CUT=off',
  };
}
