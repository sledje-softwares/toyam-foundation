// Edge function runner (D76): configuration, the shared-secret check and the request handler of
// supabase/functions/pipeline-run, kept here (pure, no node: or npm imports) so they are tested under Node.
//
// POST /functions/v1/pipeline-run with header x-pipeline-secret: <PIPELINE_SECRET>  -> 202 at once; the work runs
// in the background (EdgeRuntime.waitUntil) under a deadline: claim until PIPELINE_CLAIM_CUTOFF_S before it, abort
// and hand back what still runs at PIPELINE_DEADLINE_S (free plan: 150 s wall clock per invocation).
import { loadConfig } from './config.ts';
import type { Config } from './config.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { JobSource, SourceRun } from './job-source.ts';
import { runSources } from './job-source.ts';

export interface EdgeSettings {
  secret: string;                      // PIPELINE_SECRET; empty = every call refused
  deadlineMs: number;                  // abort and hand back running jobs this long after the call arrived
  claimCutoffMs: number;               // stop claiming when less than this is left
  minRunMs: number;                    // keep polling an empty queue this long (absorbs debounced wake-ups)
  pdfText: boolean;                    // PDF text layer with pdf.js (PIPELINE_PDF_TEXT=off skips text_extract)
  selfUrl: string | null;              // wake the next run when this one stopped with work left
}

/** Free plan: 150 s wall clock per invocation; keep a margin for handing jobs back. */
export const MAX_DEADLINE_S = 140;

function num(env: Record<string, string | undefined>, k: string, def: number, min: number, max: number, errors: string[]): number {
  const raw = env[k];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    errors.push(`${k} must be a number between ${min} and ${max} (got "${raw}")`);
    return def;
  }
  return n;
}

/**
 * The pipeline configuration (config.ts, same variable names) with edge defaults and limits: no manual model, no
 * server OCR, smaller files and pages (256 MB memory, ~2 s CPU), a random worker id per isolate (stale jobs are
 * recovered by age only), short stale timeout (no job can run longer than one invocation).
 */
export function loadEdgeConfig(env: Record<string, string | undefined>, randomId: string): {
  config: Config; edge: EdgeSettings; errors: string[]; warnings: string[];
} {
  const edgeDefaults: Record<string, string> = {
    PIPELINE_CONCURRENCY: '2', MAX_FILE_MB: '20', PDF_MAX_PAGES: '10', STALE_MINUTES: '5', HEALTH_PORT: '0',
  };
  const merged: Record<string, string | undefined> = { ...edgeDefaults };
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== '') merged[k] = v;
  merged.WORKER_ID = `pipeline-run-${randomId}`.slice(0, 60);
  const warnings: string[] = [];
  if (merged.LABEL_PROVIDER === 'manual') {
    warnings.push('LABEL_PROVIDER=manual is container-only: labelling is off on the edge function');
    merged.LABEL_PROVIDER = 'off';
  }
  if (merged.OCR_ENGINE && merged.OCR_ENGINE !== 'none') {
    warnings.push('OCR_ENGINE is ignored on the edge function (server OCR dropped, D76): ocr jobs are skipped unless device OCR exists');
  }
  merged.OCR_ENGINE = 'none';
  const { config, errors, warnings: w2 } = loadConfig(merged);
  warnings.push(...w2);
  if (config.maxOriginalBytes > 50 * 1024 * 1024) errors.push('MAX_FILE_MB must be at most 50 on the edge function (256 MB memory)');

  const secret = env.PIPELINE_SECRET ?? '';
  if (secret.length < 32) errors.push('PIPELINE_SECRET must be set (at least 32 characters)');
  const deadlineS = num(env, 'PIPELINE_DEADLINE_S', 110, 20, MAX_DEADLINE_S, errors);
  const cutoffS = num(env, 'PIPELINE_CLAIM_CUTOFF_S', 45, 5, deadlineS - 5, errors);
  const minRunS = num(env, 'PIPELINE_MIN_RUN_S', 15, 0, 60, errors);
  const pdfRaw = (env.PIPELINE_PDF_TEXT ?? 'on').trim();
  if (!['on', 'off'].includes(pdfRaw)) errors.push(`PIPELINE_PDF_TEXT must be on or off (got "${pdfRaw}")`);
  const base = (env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const selfUrl = env.PIPELINE_SELF_URL || (base ? `${base}/functions/v1/pipeline-run` : null);
  if (config.label.mode === 'api' && config.label.escalation && config.label.escalationMaxTokens > 16_000) {
    warnings.push(`LABEL_ESCALATION_MAX_TOKENS=${config.label.escalationMaxTokens}: a long transcript may not finish within `
      + `PIPELINE_DEADLINE_S=${deadlineS} (free plan: 150 s); such jobs are handed back and end failed after max_attempts`);
  }
  return {
    config, errors, warnings,
    edge: { secret, deadlineMs: deadlineS * 1000, claimCutoffMs: cutoffS * 1000, minRunMs: minRunS * 1000, pdfText: pdfRaw !== 'off', selfUrl },
  };
}

/** Constant-time comparison of the x-pipeline-secret header (SHA-256 of both, then a full XOR scan). */
export async function checkPipelineSecret(given: string | null, expected: string): Promise<boolean> {
  if (!expected || given === null) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export interface RunnerDeps {
  edge: EdgeSettings;
  sources: readonly JobSource[];
  log: Logger;
  /** config errors: every call answers 503 (logged once at start) */
  configErrors: readonly string[];
  waitUntil: (p: Promise<unknown>) => void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  /** aborted when the isolate is shutting down (beforeunload): running jobs are handed back at once */
  signal?: AbortSignal;
}

export interface RunSummary { sources: SourceRun[]; ms: number; chained: boolean }

/**
 * One background run: every source until the deadline. When the run stopped because time ran out while it was still
 * doing work, the next run is started at once (POST to selfUrl) instead of waiting for the 5-minute sweep.
 */
export async function runPipeline(deps: RunnerDeps, startedAt: number): Promise<RunSummary> {
  const now = deps.now ?? Date.now;
  const deadline = startedAt + deps.edge.deadlineMs;
  const signal = deps.signal ?? new AbortController().signal;
  const sources = await runSources(deps.sources, { deadline, signal, log: deps.log }, { minRoundMs: deps.edge.claimCutoffMs, now });
  const worked = sources.reduce((s, r) => s + r.worked, 0);
  const outOfTime = deadline - now() <= deps.edge.claimCutoffMs;
  let chained = false;
  if (worked > 0 && outOfTime && deps.edge.selfUrl) {
    try {
      const f = deps.fetch ?? ((u: string, i: RequestInit) => fetch(u, i));
      const res = await f(deps.edge.selfUrl, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-pipeline-secret': deps.edge.secret }, body: '{}',
        signal: AbortSignal.timeout(5000),
      });
      await res.body?.cancel();
      chained = res.status === 202;
    } catch (err) {
      deps.log.log('warn', 'chain_failed', { error: errorText(err) });
    }
  }
  const summary = { sources, ms: now() - startedAt, chained };
  deps.log.log('info', 'run_finished', {
    ms: summary.ms, chained, worked,
    sources: sources.map((s) => `${s.name}:${s.worked}${s.error ? ':error' : ''}`),
  });
  return summary;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Per isolate: a run still claiming makes a second call a no-op (the running one picks the new jobs up). */
export interface RunnerState { claimingUntil: number; run: number }

export function createRunnerState(): RunnerState {
  return { claimingUntil: 0, run: 0 };
}

/** The HTTP side: POST + secret -> 202 and the run goes to waitUntil. Nothing about jobs is ever returned. */
export async function handlePipelineRequest(req: Request, deps: RunnerDeps, state: RunnerState): Promise<Response> {
  const now = deps.now ?? Date.now;
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!(await checkPipelineSecret(req.headers.get('x-pipeline-secret'), deps.edge.secret))) {
    deps.log.log('warn', 'unauthorized', {});
    return json(401, { error: 'unauthorized' });
  }
  await req.body?.cancel();
  if (deps.configErrors.length) return json(503, { error: 'misconfigured' });
  const t0 = now();
  if (state.claimingUntil > t0) return json(202, { accepted: true, already_running: true });
  state.claimingUntil = t0 + deps.edge.deadlineMs - deps.edge.claimCutoffMs;
  const mine = ++state.run;
  const run = runPipeline(deps, t0)
    .catch((err) => { deps.log.log('error', 'run_crashed', { error: errorText(err) }); })
    .finally(() => { if (state.run === mine) state.claimingUntil = 0; });
  deps.waitUntil(run);
  return json(202, { accepted: true });
}
