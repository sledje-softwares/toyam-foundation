// The evidence-stage job source (6.1, D38, D76): the shared core of the container loop (worker.ts) and the edge
// function (supabase/functions/pipeline-run). One runOnce() claims jobs of the enabled stages with
// claim_processing_jobs (FOR UPDATE SKIP LOCKED) up to `concurrency`, runs each stage handler and completes the job
// with complete_processing_job, until nothing is claimable or the deadline is near:
//   - claiming stops when less than `claimCutoffMs` is left before the deadline;
//   - at the deadline the running jobs are aborted (reason DeadlineExceeded) and handed back with
//     release_processing_job (queued again at once; the attempt stays counted, so a job that always overruns ends
//     `failed` after max_attempts), with one `deadline_exceeded` log line each;
//   - when ctx.signal aborts (container shutdown) the same happens with reason "runner stopping";
//   - stale `running` jobs (older than staleMinutes; at the first run also this worker id's own) are handed back
//     with complete_processing_job('failed'), at most every 5 minutes.
// Pure: no node: or npm imports (runs in Node and in Deno).
import type { PipelineDb } from './db.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import type { JobSource } from './job-source.ts';
import { DeadlineExceeded, isDeadlineAbort } from './job-source.ts';
import type { Job, Stage, StageOutcome } from './types.ts';

export type Handler = (job: Job, signal: AbortSignal) => Promise<StageOutcome>;

export interface WorkerStats {
  workerId: string;
  startedAt: string;
  stages: Stage[];
  inflight: number;
  claimed: number;
  done: number;
  skipped: number;
  failed: number;
  released: number;
  lastPollAt: string | null;
  lastPollOk: boolean;
  stopping: boolean;
}

export interface EvidenceSourceOptions {
  workerId: string;
  stages: Stage[];
  concurrency: number;
  /** Stop claiming when less than this is left before the deadline (ms). */
  claimCutoffMs: number;
  /** With jobs running but none claimable: look again after this long (ms), or as soon as one finishes. */
  pollMs: number;
  /** Keep polling an empty queue until this long after runOnce started (ms; 0 = return at once). The edge
   *  function uses it to absorb jobs whose wake-up was debounced while this run started. */
  minRunMs?: number;
  staleMinutes: number;
  /** First run: also hand back jobs locked by this worker id (a container restarted with a stable WORKER_ID). */
  recoverOwnAtStart?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const STALE_CHECK_EVERY_MS = 5 * 60_000;

/** Hint written with every deadline hand-back (D76: free-plan wall clock). */
export const DEADLINE_HINT = 'the job did not finish before the runner deadline (edge function wall clock); '
  + 'if this repeats for label escalations, lower LABEL_ESCALATION_MAX_TOKENS or run the container';

export class EvidenceJobSource implements JobSource {
  name: string;
  db: PipelineDb;
  handlers: Partial<Record<Stage, Handler>>;
  opts: EvidenceSourceOptions;
  stats: WorkerStats;
  running: Map<number, { job: Job; ctrl: AbortController; done: Promise<void> }>;
  claiming: boolean;
  firstRun: boolean;
  lastStaleCheck: number;

  constructor(db: PipelineDb, handlers: Partial<Record<Stage, Handler>>, opts: EvidenceSourceOptions) {
    this.name = 'evidence';
    this.db = db;
    this.handlers = handlers;
    this.opts = opts;
    this.stats = {
      workerId: opts.workerId, startedAt: new Date(this.now()).toISOString(), stages: opts.stages.filter((s) => handlers[s]),
      inflight: 0, claimed: 0, done: 0, skipped: 0, failed: 0, released: 0, lastPollAt: null, lastPollOk: false, stopping: false,
    };
    this.running = new Map();
    this.claiming = true;
    this.firstRun = true;
    this.lastStaleCheck = 0;
  }

  now(): number {
    return (this.opts.now ?? Date.now)();
  }

  sleep(ms: number): Promise<void> {
    if (this.opts.sleep) return this.opts.sleep(ms);
    return new Promise((r) => setTimeout(r, ms));
  }

  /** Container shutdown: claim nothing more; running jobs go on until they finish or the signal aborts. */
  stopClaiming(): void {
    this.claiming = false;
    this.stats.stopping = true;
  }

  /** Hand back jobs a dead runner left `running` (and, at the first run, this worker id's own). */
  async recoverStale(atStart: boolean, log: Logger): Promise<number> {
    const rows = await this.db.listRunningJobs();
    const cutoff = this.now() - this.opts.staleMinutes * 60_000;
    let n = 0;
    for (const r of rows) {
      if (this.running.has(r.id)) continue;
      const mine = atStart && r.locked_by === this.opts.workerId;
      const old = r.locked_at !== null && Date.parse(r.locked_at) < cutoff;
      if (!mine && !old) continue;
      try {
        await this.db.completeJob(r.id, 'failed', mine ? 'worker restarted while the job was running' : 'stale: no worker finished the job');
        n++;
      } catch (err) {
        log.log('warn', 'stale_requeue_failed', { job_id: r.id, error: errorText(err) });
      }
    }
    if (n) log.log('warn', 'stale_jobs_requeued', { count: n });
    return n;
  }

  async runOnce(ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<{ worked: number }> {
    const { log, signal, deadline } = ctx;
    const stages = this.stats.stages;
    if (stages.length === 0) {
      log.log('warn', 'no_stages_enabled', { source: this.name });
      return { worked: 0 };
    }
    const t0 = this.now();
    if (this.firstRun || t0 - this.lastStaleCheck > STALE_CHECK_EVERY_MS) {
      const atStart = this.firstRun && this.opts.recoverOwnAtStart === true;
      this.firstRun = false;
      this.lastStaleCheck = t0;
      await this.recoverStale(atStart, log).catch((err) => log.log('warn', 'stale_check_failed', { error: errorText(err) }));
    }

    let worked = 0;
    const onAbort = () => { for (const r of this.running.values()) r.ctrl.abort(signal.reason ?? new Error('runner stopping')); };
    signal.addEventListener('abort', onAbort, { once: true });
    const deadlineTimer = Number.isFinite(deadline)
      ? setTimeout(() => { for (const r of this.running.values()) r.ctrl.abort(new DeadlineExceeded()); }, Math.max(0, deadline - t0))
      : null;
    try {
      for (;;) {
        const left = deadline - this.now();
        const mayClaim = this.claiming && !signal.aborted && left > this.opts.claimCutoffMs;
        const free = this.opts.concurrency - this.running.size;
        let claimed = 0;
        if (mayClaim && free > 0) {
          let jobs: Job[] = [];
          try {
            jobs = await this.db.claimJobs(stages, free, this.opts.workerId);
            this.stats.lastPollAt = new Date(this.now()).toISOString();
            this.stats.lastPollOk = true;
          } catch (err) {
            this.stats.lastPollOk = false;
            log.log('error', 'claim_failed', { error: errorText(err) });
            // finish what runs, then return: the caller decides when to try again
            await Promise.all([...this.running.values()].map((r) => r.done));
            return { worked };
          }
          claimed = jobs.length;
          this.stats.claimed += jobs.length;
          for (const job of jobs) this.launch(job, log, () => { worked++; });
          // a deadline already passed while claiming: abort at once
          if (this.now() >= deadline) for (const r of this.running.values()) r.ctrl.abort(new DeadlineExceeded());
        }
        if (claimed > 0 && this.running.size < this.opts.concurrency) continue;   // the queue may hold more
        if (this.running.size > 0) {
          // wait for a job to finish (or, while claiming is allowed, look again after pollMs)
          await this.waitAny(mayClaim ? this.opts.pollMs : null);
          continue;
        }
        // nothing running, nothing claimed
        const minRunMs = this.opts.minRunMs ?? 0;
        if (mayClaim && claimed === 0 && this.now() - t0 < minRunMs) {
          await this.sleep(Math.min(this.opts.pollMs, Math.max(1, t0 + minRunMs - this.now())));
          continue;
        }
        return { worked };
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (deadlineTimer !== null) clearTimeout(deadlineTimer);
    }
  }

  waitAny(ms: number | null): Promise<void> {
    const dones = [...this.running.values()].map((r) => r.done);
    if (ms === null) return Promise.race(dones);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t = new Promise<void>((r) => { timer = setTimeout(r, ms); });
    return Promise.race([...dones, t]).finally(() => clearTimeout(timer));
  }

  launch(job: Job, log: Logger, finished: () => void): void {
    const ctrl = new AbortController();
    const done = this.run(job, ctrl.signal, log).finally(() => {
      this.running.delete(job.id);
      this.stats.inflight = this.running.size;
      finished();
    });
    this.running.set(job.id, { job, ctrl, done });
    this.stats.inflight = this.running.size;
  }

  async run(job: Job, signal: AbortSignal, log: Logger): Promise<void> {
    const t0 = this.now();
    const handler = this.handlers[job.stage];
    let outcome: StageOutcome | null = null;
    let thrown: unknown = null;
    try {
      outcome = handler ? await handler(job, signal) : { status: 'skipped', reason: `stage_not_handled_${job.stage}` };
    } catch (err) {
      thrown = err;
    }

    if (outcome === null && signal.aborted) {
      // aborted (deadline or shutdown): hand the job back instead of counting a failure with back-off
      const deadline = isDeadlineAbort(signal);
      const reason = deadline ? `deadline: ${DEADLINE_HINT}` : 'runner stopping';
      try {
        const st = await this.db.releaseJob(job.id, reason);
        this.stats.released++;
        log.log(st === 'failed' ? 'error' : 'warn', deadline ? 'deadline_exceeded' : 'job_released', {
          job_id: job.id, evidence_id: job.evidence_id, stage: job.stage, version: job.pipeline_version, attempt: job.attempts,
          max_attempts: job.max_attempts, final: st === 'failed', status: st, ms: this.now() - t0,
          message: deadline ? DEADLINE_HINT : undefined,
        });
      } catch (err) {
        // stays `running`; the stale check hands it back later
        log.log('error', 'release_failed', { job_id: job.id, stage: job.stage, error: errorText(err) });
      }
      return;
    }
    if (outcome === null) outcome = { status: 'failed', reason: errorText(thrown) };

    const reason = outcome.reason ? outcome.reason.slice(0, 500) : null;
    try {
      await this.db.completeJob(job.id, outcome.status, reason);
    } catch (err) {
      // the job stays `running`; the stale check hands it back later
      log.log('error', 'complete_failed', { job_id: job.id, stage: job.stage, error: errorText(err) });
      return;
    }
    this.stats[outcome.status]++;
    const final = outcome.status !== 'failed' || job.attempts >= job.max_attempts;
    log.log(outcome.status === 'failed' ? (final ? 'error' : 'warn') : 'info', 'job_finished', {
      job_id: job.id, evidence_id: job.evidence_id, stage: job.stage, version: job.pipeline_version, status: outcome.status,
      reason, attempt: job.attempts, final, ms: this.now() - t0,
    });
  }
}
