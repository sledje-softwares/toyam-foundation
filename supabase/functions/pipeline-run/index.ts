// Supabase Edge Function `pipeline-run` (D76): the processing pipeline's one-shot runner. The database wakes it
// (private.wake_pipeline(): trigger on processing_jobs + 5-minute pg_cron sweep, pg_net POST with the shared secret,
// migration 20261203000000). Contract: ./README.md.
//
//   POST /functions/v1/pipeline-run   x-pipeline-secret: <PIPELINE_SECRET>   (verify_jwt = false)
//   -> 202 at once; the work runs in EdgeRuntime.waitUntil under a deadline (PIPELINE_DEADLINE_S, default 110 s;
//      free plan wall clock 150 s): claim with claim_processing_jobs (SKIP LOCKED) until PIPELINE_CLAIM_CUTOFF_S
//      before it, complete with complete_processing_job, hand back what still runs with release_processing_job.
//
// The stage code is services/pipeline/src and services/labeller/src (shared with the container, D38); here only
// the Deno glue: supabase-js and pdf.js through npm: specifiers, no resizer, no page renderer, no server OCR,
// no manual model. Service-role key from the platform env (server-side only, never returned or logged).
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { createLogger } from '../../../services/pipeline/src/log.ts';
import { createSupabaseDb } from '../../../services/pipeline/src/db.ts';
import { createObjectStore } from '../../../services/pipeline/src/storage.ts';
import { createPdfTools } from '../../../services/pipeline/src/media.ts';
import { createNoneEngine } from '../../../services/pipeline/src/ocr-engine.ts';
import { assembleHandlers } from '../../../services/pipeline/src/assemble.ts';
import { EvidenceJobSource } from '../../../services/pipeline/src/evidence-source.ts';
import type { JobSource } from '../../../services/pipeline/src/job-source.ts';
import { createMailDeps, mailAnalysisSource } from '../../../services/pipeline/src/mail/index.ts';
import { compiledPdfSource, createCompiledPdfDeps } from '../../../services/pipeline/src/compiled-pdf/index.ts';
import type { PdfLibLike } from '../../../services/pipeline/src/compiled-pdf/index.ts';
import { createRecordingCutDeps, recordingCutSource } from '../../../services/pipeline/src/recording-cut-job/index.ts';
import { createFeSignedCopyDeps, feSignedCopySource } from '../../../services/pipeline/src/fe-signed-copy/index.ts';
import { describeConfig } from '../../../services/pipeline/src/config.ts';
import { createRunnerState, handlePipelineRequest, loadEdgeConfig } from '../../../services/pipeline/src/edge.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

// pdf.js from the npm package's files on jsDelivr (exact version), not `npm:pdfjs-dist`: the npm specifier pulls the
// optional @napi-rs/canvas native binaries into the bundle (~110 MB, far over the function size limit). The worker
// module is imported first and handed to pdf.js as globalThis.pdfjsWorker, so its "fake worker" runs in this
// isolate without loading anything at run time. Both URLs are literal: the bundler includes them at deploy.
async function loadPdfjs(): Promise<unknown> {
  const worker = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/pdf.worker.mjs');
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
  return await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/pdf.mjs');
}

// pdf-lib (D83 compiled PDFs): the self-contained ESM build from jsDelivr (exact version; no npm dependencies pulled
// into the bundle); loaded on the first compiled PDF job.
async function loadPdfLib(): Promise<PdfLibLike> {
  return await import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js') as unknown as PdfLibLike;
}

const { config, edge, errors, warnings } = loadEdgeConfig(Deno.env.toObject(), crypto.randomUUID().slice(0, 8));
const log = createLogger({ level: config.logLevel, write: (line) => console.log(line) });
for (const w of warnings) log.log('warn', 'config_warning', { message: w });
for (const e of errors) log.log('error', 'config_error', { message: e });

const sb = createClient(config.supabaseUrl, config.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { headers: { 'x-client-info': 'toyam-pipeline-run' } },
});
const db = createSupabaseDb(sb);

const { handlers, stages } = assembleHandlers(config, {
  db,
  store: createObjectStore({ r2: config.r2, supabase: sb }),
  log,
  // pdf.js text layer only (no canvas: scanned PDFs go to the model as document blocks); loaded on the first PDF
  pdf: createPdfTools({ loadPdfjs: loadPdfjs }),
  resizer: null,
  ocrEngine: createNoneEngine(),
  ...(edge.pdfText ? {} : { textExtract: async () => ({ status: 'skipped' as const, reason: 'pdf_text_off' }) }),
});

const evidence = new EvidenceJobSource(db, handlers, {
  workerId: config.workerId, stages, concurrency: config.concurrency, claimCutoffMs: edge.claimCutoffMs,
  pollMs: 1000, minRunMs: edge.minRunMs, staleMinutes: config.staleMinutes,
});

// ---------------------------------------------------------------------------------------------------------------
// Job sources, run in this order every round until the deadline (JobSource: services/pipeline/src/job-source.ts).
// REGISTRATION POINT: add another queue here with one line, e.g. `mailAnalysisSource(sb, log),`.
// ---------------------------------------------------------------------------------------------------------------
export const SOURCES: JobSource[] = [
  // D77 first: it labels insurer attachments in one pass and holds their per-file label jobs meanwhile
  mailAnalysisSource(createMailDeps(sb, Deno.env.toObject(), config.workerId)),
  // D83: operator-requested PDFs of sent photos (R2 read + write tokens; no model); before the evidence source,
  // which keeps polling an idle queue for PIPELINE_MIN_RUN_S, because an operator is waiting for the PDF
  compiledPdfSource(createCompiledPdfDeps(sb, createObjectStore({ r2: config.r2, supabase: sb }), Deno.env.toObject(), config.workerId, loadPdfLib)),
  // D85: a field operator's signed agreement pages → one PDF under people/{uid}/signed/{copy}/ (R2 read + write tokens;
  // no model; same pdf-lib builder as D83). A reviewer is waiting for it.
  feSignedCopySource(createFeSignedCopyDeps(sb, createObjectStore({ r2: config.r2, supabase: sb }), Deno.env.toObject(), config.workerId, loadPdfLib)),
  // D86: cut each crop of a recording into its own file 48 h after the crop save, then erase the parts (R2 write
  // token: ranged GETs, multipart upload, copy, delete; no model). Before the evidence source: a crop cannot resume
  // mid-way, so it wants most of a fresh run's time.
  recordingCutSource(createRecordingCutDeps(sb, Deno.env.toObject(), config.workerId)),
  evidence,
];

// The isolate is shutting down (wall clock reached): abort what still runs so it is handed back now.
const shutdown = new AbortController();
addEventListener('beforeunload', () => shutdown.abort(new Error('runner stopping')));

log.log('info', 'starting', { ...describeConfig(config), stages, sources: SOURCES.map((s) => s.name),
  deadline_s: edge.deadlineMs / 1000, claim_cutoff_s: edge.claimCutoffMs / 1000, pdf_text: edge.pdfText });

const state = createRunnerState();
Deno.serve((req) => handlePipelineRequest(req, {
  edge, sources: SOURCES, log, configErrors: errors, signal: shutdown.signal,
  // hosted user workers have EdgeRuntime.waitUntil; elsewhere (a bare main service) the promise just runs on
  waitUntil: (p) => {
    if (typeof EdgeRuntime !== 'undefined' && typeof EdgeRuntime?.waitUntil === 'function') EdgeRuntime.waitUntil(p);
  },
}, state));
