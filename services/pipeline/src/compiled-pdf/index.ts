// D83 compiled PDF job source: an operator asked for a PDF of photos they sent (request_compiled_pdf); this source
// claims the request, reads each page from R2 (hash-checked), builds the A4 PDF with pdf-lib (build.ts), uploads it
// to R2 at cases/{case}/tasks/{task}/{sha256}.pdf with a presigned PUT bound to its hash / size / type, and records
// it (record_compiled_pdf: evidence compiled_pdf + thread message from the operator + pages + label, atomically).
// The compiled PDF is never sent to the AI labeller (its pages are already labelled).
//
// JobSource contract (../job-source.ts): one job at a time while at least `minJobMs` is left; at the deadline or on
// abort the job is handed back (release: attempt not charged). Off (jobs stay queued) without the R2 write token
// (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY) or read token.
//
// Registration in supabase/functions/pipeline-run/index.ts (SOURCES):
//   compiledPdfSource(createCompiledPdfDeps(sb, store, Deno.env.toObject(), config.workerId, loadPdfLib)),
import type { JobSource } from '../job-source.ts';
import { DeadlineExceeded } from '../job-source.ts';
import type { Logger } from '../log.ts';
import { errorText } from '../log.ts';
import type { ObjectStore } from '../storage.ts';
import { StoreError } from '../storage.ts';
import { presignEvidencePut, readR2Config } from '../../../../supabase/functions/_shared/r2/presign.ts';
import type { R2Config } from '../../../../supabase/functions/_shared/r2/presign.ts';
import { buildPdf, PDF_MAX_BYTES, planPages, sniffImageKind } from './build.ts';
import type { BuildPage, ContextPage, PdfLibLike, PlannedPage, Skip } from './build.ts';

export { buildPdf, planPages };
export type { PdfLibLike };

export interface CompiledJob { id: string; case_id: string; task_id: string; attempts: number; max_attempts: number }

export interface CompiledContext {
  job: { id: string; case_id: string; task_id: string; title: string; requested_by: string; created_at: string; attempts: number;
         category_code: string | null };
  case_status: string;
  pages: ContextPage[];
}

export interface CompiledResult {
  storage_path: string; sha256: string; size_bytes: number; builder: string;
  pages: Array<{ page_no: number; evidence_id: string; variant: string }>;
  skipped: Skip[];
}

export interface CompiledDb {
  claim(limit: number, worker: string, leaseMinutes: number): Promise<CompiledJob[]>;
  context(jobId: string): Promise<CompiledContext>;
  record(jobId: string, worker: string, result: CompiledResult): Promise<{ evidence_id: string; message_id: string; page_count: number }>;
  release(jobId: string, worker: string): Promise<void>;
  complete(jobId: string, worker: string, status: 'failed' | 'skipped', error: string, final: boolean, skipped: Skip[]): Promise<void>;
}

type Res = { data: any; error: { message?: string; code?: string } | null };
export interface CompiledSupabase { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Res> }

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

export function createSupabaseCompiledDb(sb: CompiledSupabase): CompiledDb {
  return {
    async claim(limit, worker, leaseMinutes) {
      const rows: CompiledJob[] | null = must('claim_compiled_pdf_jobs',
        await sb.rpc('claim_compiled_pdf_jobs', { p_limit: limit, p_worker: worker, p_lease_minutes: leaseMinutes }));
      return rows ?? [];
    },
    async context(jobId) {
      return must('compiled_pdf_context', await sb.rpc('compiled_pdf_context', { p_job_id: jobId })) as CompiledContext;
    },
    async record(jobId, worker, result) {
      return must('record_compiled_pdf', await sb.rpc('record_compiled_pdf', { p_job_id: jobId, p_worker: worker, p_result: result }));
    },
    async release(jobId, worker) {
      must('release_compiled_pdf_job', await sb.rpc('release_compiled_pdf_job', { p_job_id: jobId, p_worker: worker }));
    },
    async complete(jobId, worker, status, error, final, skipped) {
      must('complete_compiled_pdf_job', await sb.rpc('complete_compiled_pdf_job', {
        p_job_id: jobId, p_worker: worker, p_status: status, p_error: error, p_final: final, p_skipped: skipped }));
    },
  };
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface CompiledSourceDeps {
  db: CompiledDb;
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
  options?: Partial<CompiledSourceOptions>;
}

export interface CompiledSourceOptions {
  /** do not claim with less than this left before the deadline */
  minJobMs: number;
  leaseMinutes: number;
  jobsPerRun: number;
  /** parallel page downloads */
  concurrency: number;
  /** cap per downloaded page */
  maxPageBytes: number;
}

export const DEFAULT_COMPILED_OPTIONS: CompiledSourceOptions = {
  minJobMs: 30_000, leaseMinutes: 5, jobsPerRun: 5, concurrency: 4, maxPageBytes: 13 * 1024 * 1024,
};

/** Reasons another try cannot fix: the job ends failed at once (the operator sees "Try again"). */
const FINAL = new Set(['too_large', 'no_pages', 'already_on_case']);

class JobFailure extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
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

export function compiledPdfSource(deps: CompiledSourceDeps): JobSource {
  const opts: CompiledSourceOptions = { ...DEFAULT_COMPILED_OPTIONS, ...(deps.options ?? {}) };
  const now = deps.now ?? (() => Date.now());
  const hash = deps.sha256Hex ?? webSha256;
  const fetchFn: FetchFn = deps.fetch ?? ((u, i) => fetch(u, i));
  const { db, workerId } = deps;
  let offLogged = false;
  let lib: Promise<PdfLibLike> | null = null;

  async function readPage(p: PlannedPage, signal: AbortSignal): Promise<Uint8Array> {
    const bytes = await deps.store.get(p.backend, p.path, { maxBytes: opts.maxPageBytes, signal });
    if ((await hash(bytes)) !== p.sha256.toLowerCase()) throw new StoreError('stored bytes do not match the recorded SHA-256', false);
    return bytes;
  }

  async function runJob(job: CompiledJob, ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<void> {
    const { log } = ctx;
    const t0 = now();
    const ctrl = new AbortController();
    const onOuter = () => ctrl.abort(ctx.signal.reason ?? new Error('runner stopping'));
    if (ctx.signal.aborted) onOuter();
    ctx.signal.addEventListener('abort', onOuter, { once: true });
    const timer = setTimeout(() => ctrl.abort(new DeadlineExceeded()), Math.max(ctx.deadline - now(), 0));
    let skipped: Skip[] = [];
    try {
      const c = await db.context(job.id);
      if (['closed', 'cancelled'].includes(c.case_status)) {
        await db.complete(job.id, workerId, 'skipped', 'case_closed', true, []);
        log.log('info', 'compiled_pdf_skipped', { job_id: job.id, case_id: job.case_id, reason: 'case_closed' });
        return;
      }
      const plan = planPages(c.pages);
      skipped = plan.skipped;
      if (plan.pages.length === 0) throw new JobFailure('no_pages');
      if (plan.tooLarge) throw new JobFailure('too_large');

      const pdfLib = await (lib ??= deps.loadPdfLib().catch((e) => { lib = null; throw e; }));
      const pages: BuildPage[] = [];
      const used: PlannedPage[] = [];
      const got = await mapLimit(plan.pages, opts.concurrency, async (p) => {
        try {
          const bytes = await readPage(p, ctrl.signal);
          return { p, bytes, why: null as string | null };
        } catch (err) {
          if (ctrl.signal.aborted) throw ctrl.signal.reason ?? err;
          if (err instanceof StoreError && !err.retryable) {
            // the original may be gone (purged after archive, D13) or bad: try the copy once
            if (p.fallback) {
              try { return { p: p.fallback, bytes: await readPage(p.fallback, ctrl.signal), why: null }; } catch { /* below */ }
            }
            return { p, bytes: null, why: /SHA-256/.test(err.message) ? 'hash_mismatch' : 'download_refused' };
          }
          throw err;
        }
      });
      for (const g of got) {
        if (!g.bytes) { skipped.push({ evidence_id: g.p.evidence_id, reason: g.why ?? 'download_refused' }); continue; }
        const kind = sniffImageKind(g.bytes);
        if (!kind) { skipped.push({ evidence_id: g.p.evidence_id, reason: 'not_an_image' }); continue; }
        pages.push({ bytes: g.bytes, kind, capturedAt: g.p.capturedAt, receivedAt: g.p.receivedAt });
        used.push(g.p);
      }
      if (pages.length === 0) throw new JobFailure('no_pages');
      const tb = now();
      const pdf = await buildPdf(pdfLib, { title: c.job.title, author: 'Toyam field operator', createdAt: new Date(c.job.created_at), pages });
      const buildMs = now() - tb;
      if (pdf.byteLength > PDF_MAX_BYTES) throw new JobFailure('too_large');
      if (ctrl.signal.aborted) throw ctrl.signal.reason;
      const sha = await hash(pdf);
      const key = `cases/${c.job.case_id}/tasks/${c.job.task_id}/${sha}.pdf`;
      const put = await presignEvidencePut(deps.r2Write as R2Config, key, sha, new Date(now()), { contentLength: pdf.byteLength, contentType: 'application/pdf' });
      const res = await fetchFn(put.url, { method: 'PUT', headers: put.headers, body: pdf as Uint8Array<ArrayBuffer>, signal: ctrl.signal });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`r2_put_http_${res.status}`);
      let out;
      try {
        out = await db.record(job.id, workerId, {
          storage_path: key, sha256: sha, size_bytes: pdf.byteLength, builder: 'pdf-lib@1.17.1',
          pages: used.map((p, i) => ({ page_no: i + 1, evidence_id: p.evidence_id, variant: p.variant })), skipped,
        });
      } catch (err) {
        if (err instanceof RpcError && err.code === '23505') throw new JobFailure('already_on_case');
        throw err;
      }
      log.log('info', 'compiled_pdf_recorded', { job_id: job.id, case_id: job.case_id, evidence_id: out.evidence_id, pages: used.length,
        skipped: skipped.length, bytes: pdf.byteLength, build_ms: buildMs, ms: now() - t0 });
    } catch (err) {
      if (ctrl.signal.aborted) {
        await db.release(job.id, workerId).catch((e) => log.log('error', 'compiled_pdf_release_failed', { job_id: job.id, error: errorText(e) }));
        log.log('info', 'compiled_pdf_handed_back', { job_id: job.id, case_id: job.case_id, reason: ctx.signal.aborted ? 'aborted' : 'deadline' });
        throw err;
      }
      const reason = err instanceof JobFailure ? err.reason : errorText(err);
      await db.complete(job.id, workerId, 'failed', reason.slice(0, 300), err instanceof JobFailure && FINAL.has(reason), skipped)
        .catch((e) => log.log('error', 'compiled_pdf_complete_failed', { job_id: job.id, error: errorText(e) }));
      log.log('warn', 'compiled_pdf_failed', { job_id: job.id, case_id: job.case_id, error: reason.slice(0, 300) });
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onOuter);
    }
  }

  return {
    name: 'compiled_pdf',
    async runOnce(ctx) {
      if (!deps.r2Write) {
        if (!offLogged) ctx.log.log('warn', 'compiled_pdf_off', { reason: deps.offReason ?? 'no R2 write token' });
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

/** Everything the edge runner needs: R2 write token from env (same secrets as evidence-upload). */
export function createCompiledPdfDeps(sb: CompiledSupabase, store: ObjectStore, env: Record<string, string | undefined>, workerId: string,
                                      loadPdfLib: () => Promise<PdfLibLike>): CompiledSourceDeps {
  const r2Write = readR2Config((k) => env[k]);
  const readable = !!(env.R2_READ_ACCESS_KEY_ID && env.R2_READ_SECRET_ACCESS_KEY);
  const on = (env.COMPILED_PDF ?? 'on').trim().toLowerCase() !== 'off';
  return {
    db: createSupabaseCompiledDb(sb), store, loadPdfLib, workerId: `${workerId}-pdf`.slice(0, 100),
    r2Write: on && readable ? r2Write : null,
    offReason: on ? 'R2 tokens missing (R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_READ_*): compiled PDF jobs stay queued'
                  : 'COMPILED_PDF=off',
  };
}
