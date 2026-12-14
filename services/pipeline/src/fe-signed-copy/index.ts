// D85 signed agreement copy job source (docs/22-fe-agreement.md, "Build contract"): a field operator photographed
// each page of their signed joining agreement and finished the copy (finish_fe_signed_copy queues one
// fe_signed_copy_jobs row). This source claims the job, reads every page photo from R2 (hash-checked, key checked
// against the people/{uid}/signed/{copy_id}/page-{k}-{sha}.{ext} layout), builds one A4 page per photo in page order
// with the D83 builder (../compiled-pdf/build.ts: planPages / buildPdf, imported, not copied), uploads the PDF to
// people/{uid}/signed/{copy_id}/{sha}.pdf with a presigned PUT bound to its hash / size / type, and records it
// (record_fe_signed_copy_pdf). Nothing here goes to a model; these files are not case evidence.
//
// Unlike a compiled case PDF, a signed copy must hold EVERY page the operator sent: a page that cannot be read,
// does not match its hash or cannot be embedded fails the job (the reviewer then asks the operator again).
//
// JobSource contract (../job-source.ts): one job at a time while at least `minJobMs` is left; at the deadline or on
// abort the job is handed back (release_fe_signed_copy_job: attempt not charged). Off (jobs stay queued) without the
// R2 write token (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY) or read token (R2_READ_*), or with FE_SIGNED_COPY=off.
//
// Registration in supabase/functions/pipeline-run/index.ts (SOURCES):
//   feSignedCopySource(createFeSignedCopyDeps(sb, store, Deno.env.toObject(), config.workerId, loadPdfLib)),
import type { JobSource } from '../job-source.ts';
import { DeadlineExceeded } from '../job-source.ts';
import type { Logger } from '../log.ts';
import { errorText } from '../log.ts';
import type { ObjectStore } from '../storage.ts';
import { StoreError } from '../storage.ts';
import { presignEvidencePut, readR2Config } from '../../../../supabase/functions/_shared/r2/presign.ts';
import type { R2Config } from '../../../../supabase/functions/_shared/r2/presign.ts';
import { parseFeKey, signedPdfKey } from '../../../../supabase/functions/_shared/fe-files/logic.ts';
import { buildPdf, ORIGINAL_MAX_BYTES, PDF_MAX_BYTES, planPages, PNG_ORIGINAL_MAX_BYTES, sniffImageKind, winAnsi } from '../compiled-pdf/build.ts';
import type { BuildPage, ContextPage, PdfLibLike } from '../compiled-pdf/build.ts';

export type { PdfLibLike };

/** A claimed fe_signed_copy_jobs row (only the columns this source reads). */
export interface FeSignedCopyJob { id: string; copy_id?: string | null; attempts?: number; max_attempts?: number }

/** One page photo as fe_signed_copy_context() returns it. */
export interface FeContextPage { page_no: number; r2_key: string; sha256: string; mime: string; size_bytes: number | null; created_at?: string | null }

/** fe_signed_copy_context(p_job_id): `{job, copy, agreement: {user_id, version, page_count, page_code}, pages}`. */
export interface FeSignedCopyContext {
  job: { id: string; copy_id?: string | null; created_at?: string | null; attempts?: number } & Record<string, unknown>;
  copy: { id: string; source?: string | null; created_at?: string | null; r2_key?: string | null } & Record<string, unknown>;
  agreement: { user_id: string; version: number; page_count: number | null; page_code: string | null } & Record<string, unknown>;
  pages: FeContextPage[];
}

export interface FeSignedCopyDb {
  claim(limit: number, worker: string, leaseMinutes: number): Promise<FeSignedCopyJob[]>;
  context(jobId: string): Promise<FeSignedCopyContext>;
  record(jobId: string, worker: string, pdf: { r2_key: string; sha256: string; size_bytes: number }): Promise<void>;
  release(jobId: string, worker: string): Promise<void>;
  complete(jobId: string, worker: string, status: 'failed' | 'skipped', error: string, final: boolean): Promise<void>;
}

type Res = { data: any; error: { message?: string; code?: string } | null };
export interface FeSignedCopySupabase { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Res> }

export class RpcError extends Error {
  code: string;
  constructor(op: string, e: { message?: string; code?: string }) {
    super(`${op}: ${e.message ?? 'database error'}`);
    this.code = e.code ?? '';
  }
}

function must(op: string, r: Res): any {
  if (r.error) throw new RpcError(op, r.error);
  return r.data;
}

export function createSupabaseFeSignedCopyDb(sb: FeSignedCopySupabase): FeSignedCopyDb {
  return {
    async claim(limit, worker, leaseMinutes) {
      const rows: FeSignedCopyJob[] | null = must('claim_fe_signed_copy_jobs',
        await sb.rpc('claim_fe_signed_copy_jobs', { p_limit: limit, p_worker: worker, p_lease_minutes: leaseMinutes }));
      return rows ?? [];
    },
    async context(jobId) {
      return must('fe_signed_copy_context', await sb.rpc('fe_signed_copy_context', { p_job_id: jobId })) as FeSignedCopyContext;
    },
    async record(jobId, worker, pdf) {
      must('record_fe_signed_copy_pdf', await sb.rpc('record_fe_signed_copy_pdf', {
        p_job_id: jobId, p_worker: worker, p_r2_key: pdf.r2_key, p_sha256: pdf.sha256, p_size_bytes: pdf.size_bytes }));
    },
    async release(jobId, worker) {
      must('release_fe_signed_copy_job', await sb.rpc('release_fe_signed_copy_job', { p_job_id: jobId, p_worker: worker }));
    },
    async complete(jobId, worker, status, error, final) {
      must('complete_fe_signed_copy_job', await sb.rpc('complete_fe_signed_copy_job', {
        p_job_id: jobId, p_worker: worker, p_status: status, p_error: error, p_final: final }));
    },
  };
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface FeSignedCopySourceDeps {
  db: FeSignedCopyDb;
  /** reads (R2 read token; hash checked here) */
  store: ObjectStore;
  /** R2 write token; null = source off */
  r2Write: R2Config | null;
  offReason?: string;
  loadPdfLib: () => Promise<PdfLibLike>;
  workerId: string;
  fetch?: FetchFn;
  now?: () => number;
  sha256Hex?: (b: Uint8Array) => Promise<string>;
  options?: Partial<FeSignedCopyOptions>;
}

export interface FeSignedCopyOptions {
  /** do not claim with less than this left before the deadline */
  minJobMs: number;
  leaseMinutes: number;
  jobsPerRun: number;
  /** parallel page downloads */
  concurrency: number;
}

export const DEFAULT_FE_SIGNED_COPY_OPTIONS: FeSignedCopyOptions = { minJobMs: 30_000, leaseMinutes: 5, jobsPerRun: 5, concurrency: 4 };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A job that cannot succeed (`final`: another try cannot fix it, the job ends failed at once). */
class JobFailure extends Error {
  reason: string;
  final: boolean;
  constructor(reason: string, final: boolean) {
    super(reason);
    this.reason = reason;
    this.final = final;
  }
}

async function webSha256(b: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Run `fn` over `items` with at most `n` at once, results in order. */
async function mapLimit<T, R>(items: readonly T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** "Signed agreement v2 · <page code>": the builder's footer adds "· Page n of m" under every page photo. */
export function signedCopyTitle(version: number, pageCode: string | null): string {
  const code = typeof pageCode === 'string' ? winAnsi(pageCode).trim().slice(0, 60) : '';
  return `Signed agreement v${version}${code ? ` · ${code}` : ''}`;
}

/**
 * The context checked and turned into the D83 page plan input: every page key must follow the layout for this
 * user, copy, page number and hash (the key is never trusted on its own); pages in page order.
 */
export function feContextPages(c: FeSignedCopyContext): { userId: string; copyId: string; pages: ContextPage[] } {
  const userId = String(c.agreement?.user_id ?? '').toLowerCase();
  const copyId = String(c.copy?.id ?? '').toLowerCase();
  if (!UUID.test(userId) || !UUID.test(copyId)) throw new JobFailure('bad_context', true);
  if (!Array.isArray(c.pages) || c.pages.length === 0) throw new JobFailure('no_pages', true);
  const seen = new Set<number>();
  const pages: ContextPage[] = [];
  for (const p of [...c.pages].sort((a, b) => a.page_no - b.page_no)) {
    const key = parseFeKey(p.r2_key);
    const sha = typeof p.sha256 === 'string' ? p.sha256.toLowerCase() : '';
    if (!key || key.area !== 'signed_page' || key.userId !== userId || key.copyId !== copyId || key.pageNo !== p.page_no || key.sha256 !== sha) {
      throw new JobFailure(`page_key_mismatch: page ${p.page_no}`, true);
    }
    if (seen.has(p.page_no)) throw new JobFailure(`duplicate_page: page ${p.page_no}`, true);
    seen.add(p.page_no);
    pages.push({
      page_no: p.page_no, evidence_id: `page-${p.page_no}`, problem: null, storage_backend: 'r2', storage_path: p.r2_key, sha256: sha,
      mime_type: p.mime, size_bytes: p.size_bytes, captured_at: null, received_at: p.created_at ?? null,
      document: true, copy: null,                                    // the photo itself, as sent: no shrunk copies exist
    });
  }
  return { userId, copyId, pages };
}

function unplannedReason(p: ContextPage): string {
  const mime = (p.mime_type ?? '').toLowerCase();
  if (mime === 'image/jpeg' && (p.size_bytes ?? 0) > ORIGINAL_MAX_BYTES) return 'page_too_large';
  if (mime === 'image/png' && (p.size_bytes ?? 0) > PNG_ORIGINAL_MAX_BYTES) return 'page_too_large';
  return 'page_unsupported_type';
}

export function feSignedCopySource(deps: FeSignedCopySourceDeps): JobSource {
  const opts: FeSignedCopyOptions = { ...DEFAULT_FE_SIGNED_COPY_OPTIONS, ...(deps.options ?? {}) };
  const now = deps.now ?? (() => Date.now());
  const hash = deps.sha256Hex ?? webSha256;
  const fetchFn: FetchFn = deps.fetch ?? ((u, i) => fetch(u, i));
  const { db, workerId } = deps;
  let offLogged = false;
  let lib: Promise<PdfLibLike> | null = null;

  async function readPage(p: ContextPage, signal: AbortSignal): Promise<Uint8Array> {
    const max = (p.mime_type ?? '').toLowerCase() === 'image/png' ? PNG_ORIGINAL_MAX_BYTES : ORIGINAL_MAX_BYTES;
    let bytes: Uint8Array;
    try {
      bytes = await deps.store.get('r2', p.storage_path as string, { maxBytes: max + 1024, signal });
    } catch (err) {
      if (signal.aborted) throw signal.reason ?? err;
      // 404 / refused: the photo may still be on its way (non-final, the job is tried again up to max_attempts)
      if (err instanceof StoreError && !err.retryable) throw new JobFailure(`page_missing: page ${p.page_no}`, false);
      throw err;
    }
    if ((await hash(bytes)) !== p.sha256) throw new JobFailure(`hash_mismatch: page ${p.page_no}`, true);
    if (!sniffImageKind(bytes)) throw new JobFailure(`page_not_an_image: page ${p.page_no}`, true);
    return bytes;
  }

  async function runJob(job: FeSignedCopyJob, ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<void> {
    const { log } = ctx;
    const t0 = now();
    const ctrl = new AbortController();
    const onOuter = () => ctrl.abort(ctx.signal.reason ?? new Error('runner stopping'));
    if (ctx.signal.aborted) onOuter();
    ctx.signal.addEventListener('abort', onOuter, { once: true });
    const timer = setTimeout(() => ctrl.abort(new DeadlineExceeded()), Math.max(ctx.deadline - now(), 0));
    try {
      const c = await db.context(job.id);
      if (c.copy?.source && c.copy.source !== 'page_photos') throw new JobFailure('not_page_photos', true);
      if (c.copy?.r2_key) {
        await db.complete(job.id, workerId, 'skipped', 'already_recorded', true);
        log.log('info', 'fe_signed_copy_skipped', { job_id: job.id, reason: 'already_recorded' });
        return;
      }
      const { userId, copyId, pages: ctxPages } = feContextPages(c);
      const plan = planPages(ctxPages);
      if (plan.skipped.length > 0) {
        const s = plan.skipped[0];
        const p = ctxPages.find((x) => x.evidence_id === s.evidence_id) as ContextPage;
        throw new JobFailure(`${unplannedReason(p)}: page ${p.page_no}`, true);
      }
      if (plan.tooLarge) throw new JobFailure('too_large', true);
      if (plan.pages.length !== ctxPages.length) throw new JobFailure('no_pages', true);

      const pdfLib = await (lib ??= deps.loadPdfLib().catch((e) => { lib = null; throw e; }));
      const got = await mapLimit(ctxPages, opts.concurrency, (p) => readPage(p, ctrl.signal));
      const pages: BuildPage[] = got.map((bytes, i) => ({
        bytes, kind: sniffImageKind(bytes)!, capturedAt: null, receivedAt: ctxPages[i].received_at,
      }));
      const created = c.copy?.created_at ?? c.job?.created_at ?? null;
      const createdAt = created && !Number.isNaN(Date.parse(created)) ? new Date(created) : new Date(0);
      const tb = now();
      const pdf = await buildPdf(pdfLib, {
        title: signedCopyTitle(Number(c.agreement.version) || 1, c.agreement.page_code ?? null),
        author: 'Toyam field executive', createdAt, pages,
      });
      const buildMs = now() - tb;
      if (pdf.byteLength > PDF_MAX_BYTES) throw new JobFailure('too_large', true);
      if (ctrl.signal.aborted) throw ctrl.signal.reason;
      const sha = await hash(pdf);
      const key = signedPdfKey(userId, copyId, sha);
      const put = await presignEvidencePut(deps.r2Write as R2Config, key, sha, new Date(now()), { contentLength: pdf.byteLength, contentType: 'application/pdf' });
      const res = await fetchFn(put.url, { method: 'PUT', headers: put.headers, body: pdf as Uint8Array<ArrayBuffer>, signal: ctrl.signal });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`r2_put_http_${res.status}`);
      await db.record(job.id, workerId, { r2_key: key, sha256: sha, size_bytes: pdf.byteLength });
      log.log('info', 'fe_signed_copy_recorded', { job_id: job.id, copy_id: copyId, pages: pages.length,
        expected_pages: c.agreement.page_count ?? null, bytes: pdf.byteLength, build_ms: buildMs, ms: now() - t0 });
    } catch (err) {
      if (ctrl.signal.aborted) {
        await db.release(job.id, workerId).catch((e) => log.log('error', 'fe_signed_copy_release_failed', { job_id: job.id, error: errorText(e) }));
        log.log('info', 'fe_signed_copy_handed_back', { job_id: job.id, reason: ctx.signal.aborted ? 'aborted' : 'deadline' });
        throw err;
      }
      const reason = err instanceof JobFailure ? err.reason : errorText(err);
      await db.complete(job.id, workerId, 'failed', reason.slice(0, 300), err instanceof JobFailure && err.final)
        .catch((e) => log.log('error', 'fe_signed_copy_complete_failed', { job_id: job.id, error: errorText(e) }));
      log.log('warn', 'fe_signed_copy_failed', { job_id: job.id, error: reason.slice(0, 300) });
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onOuter);
    }
  }

  return {
    name: 'fe_signed_copy',
    async runOnce(ctx) {
      if (!deps.r2Write) {
        if (!offLogged) ctx.log.log('warn', 'fe_signed_copy_off', { reason: deps.offReason ?? 'no R2 write token' });
        offLogged = true;
        return { worked: 0 };
      }
      let worked = 0;
      while (worked < opts.jobsPerRun && !ctx.signal.aborted && ctx.deadline - now() >= opts.minJobMs) {
        const [job] = await db.claim(1, workerId, opts.leaseMinutes);
        if (!job) break;
        worked++;
        try {
          await runJob(job, ctx);
        } catch {
          break;                                                   // handed back: time is up
        }
      }
      return { worked };
    },
  };
}

/** Everything the edge runner needs: R2 write token from env (same secrets as evidence-upload) plus the read token. */
export function createFeSignedCopyDeps(sb: FeSignedCopySupabase, store: ObjectStore, env: Record<string, string | undefined>, workerId: string,
                                       loadPdfLib: () => Promise<PdfLibLike>): FeSignedCopySourceDeps {
  const r2Write = readR2Config((k) => env[k]);
  const readable = !!(env.R2_READ_ACCESS_KEY_ID && env.R2_READ_SECRET_ACCESS_KEY);
  const on = (env.FE_SIGNED_COPY ?? 'on').trim().toLowerCase() !== 'off';
  return {
    db: createSupabaseFeSignedCopyDb(sb), store, loadPdfLib, workerId: `${workerId}-fe`.slice(0, 100),
    r2Write: on && readable ? r2Write : null,
    offReason: on ? 'R2 tokens missing (R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_READ_*): signed copy jobs stay queued'
                  : 'FE_SIGNED_COPY=off',
  };
}
