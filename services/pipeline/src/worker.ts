// Container polling loop (6.1, D38): repeatedly drains the evidence job source (evidence-source.ts, the same core the
// edge function runs, D76) with no deadline; idle rounds and claim errors back off. On shutdown no new jobs are
// claimed, running ones get a grace period and are then aborted and handed back (release_processing_job). Jobs left
// `running` by a crashed worker are handed back at start (this worker id's own) and when older than `staleMinutes`.
import type { PipelineDb } from './db.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { EvidenceJobSource } from './evidence-source.ts';
import type { Handler, WorkerStats } from './evidence-source.ts';
import type { Job, Stage } from './types.ts';

export type { Handler, WorkerStats } from './evidence-source.ts';

export interface WorkerOptions {
  workerId: string;
  stages: Stage[];
  concurrency: number;
  pollMs: number;                      // first idle wait (and the re-poll interval while jobs run)
  maxIdleMs: number;                   // idle back-off cap
  staleMinutes: number;
  shutdownGraceMs: number;
  /** test hooks */
  sleep?: (ms: number, wake: Promise<void>) => Promise<void>;
  now?: () => number;
}

export class Worker {
  log: Logger;
  opts: WorkerOptions;
  source: EvidenceJobSource;
  stopping: boolean;
  ctrl: AbortController;
  loopDone: Promise<void> | null;
  wakeResolve: (() => void) | null;
  wake: Promise<void>;

  constructor(db: PipelineDb, handlers: Partial<Record<Stage, Handler>>, log: Logger, opts: WorkerOptions) {
    this.log = log;
    this.opts = opts;
    this.source = new EvidenceJobSource(db, handlers, {
      workerId: opts.workerId, stages: opts.stages, concurrency: opts.concurrency, claimCutoffMs: 0, pollMs: opts.pollMs,
      staleMinutes: opts.staleMinutes, recoverOwnAtStart: true, now: opts.now,
    });
    this.stopping = false;
    this.ctrl = new AbortController();
    this.loopDone = null;
    this.wakeResolve = null;
    this.wake = this.newWake();
  }

  get stats(): WorkerStats {
    return this.source.stats;
  }

  get running(): Map<number, { job: Job; ctrl: AbortController; done: Promise<void> }> {
    return this.source.running;
  }

  newWake(): Promise<void> {
    return new Promise<void>((r) => { this.wakeResolve = r; });
  }

  poke(): void {
    const r = this.wakeResolve;
    this.wake = this.newWake();
    r?.();
  }

  sleep(ms: number): Promise<void> {
    if (this.opts.sleep) return this.opts.sleep(ms, this.wake);
    return new Promise<void>((res) => {
      const t = setTimeout(res, ms);
      void this.wake.then(() => { clearTimeout(t); res(); });
    });
  }

  start(): Promise<void> {
    this.loopDone ??= this.loop();
    return this.loopDone;
  }

  async loop(): Promise<void> {
    if (this.stats.stages.length === 0) {
      this.log.log('error', 'no_stages_enabled', {});
      return;
    }
    let idle = this.opts.pollMs;
    while (!this.stopping) {
      let worked = 0;
      try {
        ({ worked } = await this.source.runOnce({ deadline: Infinity, signal: this.ctrl.signal, log: this.log }));
      } catch (err) {
        this.log.log('error', 'run_failed', { error: errorText(err) });
      }
      if (this.stopping) break;
      if (worked > 0 && this.stats.lastPollOk) {
        idle = this.opts.pollMs;
        continue;
      }
      await this.sleep(idle);                          // nothing to do, or the database refused: back off
      idle = Math.min(idle * 2, this.opts.maxIdleMs);
    }
  }

  /** Stop claiming; wait for running jobs up to the grace period, then abort them (they are handed back). */
  async stop(): Promise<void> {
    if (this.stopping) return this.loopDone ?? undefined;
    this.stopping = true;
    this.source.stopClaiming();
    this.poke();
    if (this.loopDone) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const graceOver = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), this.opts.shutdownGraceMs); });
      if (this.running.size) this.log.log('info', 'draining', { running: this.running.size, grace_ms: this.opts.shutdownGraceMs });
      const result = await Promise.race([this.loopDone.then(() => 'drained' as const), graceOver]);
      clearTimeout(timer);
      if (result === 'timeout') {
        this.ctrl.abort(new Error('runner stopping'));
        await this.loopDone;
      }
    }
    this.log.log('info', 'stopped', { done: this.stats.done, skipped: this.stats.skipped, failed: this.stats.failed, released: this.stats.released });
  }
}
