// Job sources (D76): one unit of queued work the runner drains under a deadline. The evidence-stage worker
// (evidence-source.ts) is one source; other queues (e.g. mail analysis) register their own in the edge function's
// source list (supabase/functions/pipeline-run/index.ts, `SOURCES`). Pure: no node: or npm imports.
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

export interface JobSource { name: string; runOnce(ctx: { deadline: number; signal: AbortSignal; log: Logger }): Promise<{ worked: number }> }

/**
 * Contract of runOnce:
 *   - claim and run jobs until nothing is claimable, or until close to `deadline` (epoch ms; Infinity = none):
 *     stop CLAIMING early enough that a claimed job can normally finish before the deadline;
 *   - at `deadline` abort what still runs (abort reason: DeadlineExceeded) and hand those jobs back to the queue;
 *   - when `signal` aborts: stop at once, abort running jobs and hand them back;
 *   - never throw for a job's failure (record it on the job); throw only when the source cannot work at all;
 *   - `worked` = jobs finished (any final status or handed back) in this call; 0 = nothing to do.
 */

/** Abort reason for "the runner's time is up" (as opposed to a shutdown). */
export class DeadlineExceeded extends Error {
  constructor(message = 'the runner deadline was reached') {
    super(message);
    this.name = 'DeadlineExceeded';
  }
}

export function isDeadlineAbort(signal: AbortSignal | null | undefined): boolean {
  const r = signal?.aborted ? (signal.reason as { name?: string } | undefined) : undefined;
  return !!r && r.name === 'DeadlineExceeded';
}

export interface SourceRun { name: string; worked: number; error: string | null; ms: number }

/**
 * Run every source in order, in rounds, until a round does no work or the deadline is near (`minRoundMs` left).
 * A source that throws is logged and skipped for the rest of the call; the others still run.
 */
export async function runSources(sources: readonly JobSource[], ctx: { deadline: number; signal: AbortSignal; log: Logger },
                                 opts: { minRoundMs?: number; maxRounds?: number; now?: () => number } = {}): Promise<SourceRun[]> {
  const now = opts.now ?? Date.now;
  const minRoundMs = opts.minRoundMs ?? 0;
  const maxRounds = opts.maxRounds ?? 20;
  const totals = new Map<string, SourceRun>(sources.map((s) => [s.name, { name: s.name, worked: 0, error: null, ms: 0 }]));
  const broken = new Set<string>();
  for (let round = 0; round < maxRounds; round++) {
    let worked = 0;
    for (const s of sources) {
      if (ctx.signal.aborted || ctx.deadline - now() <= minRoundMs) break;
      if (broken.has(s.name)) continue;
      const t = totals.get(s.name) as SourceRun;
      const t0 = now();
      try {
        const r = await s.runOnce(ctx);
        t.worked += r.worked;
        worked += r.worked;
      } catch (err) {
        broken.add(s.name);
        t.error = errorText(err);
        ctx.log.log('error', 'source_failed', { source: s.name, error: t.error });
      } finally {
        t.ms += now() - t0;
      }
    }
    if (worked === 0 || ctx.signal.aborted || ctx.deadline - now() <= minRoundMs) break;
  }
  return [...totals.values()];
}
