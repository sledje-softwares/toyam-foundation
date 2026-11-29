// Progress line of the checklist sheet (pure): "3 of 7 done", required items still missing highlighted.
// A row is done only when the server ticked it (D41); a hollow pending tick (file queued) is not done yet.
import type { TickState } from './offline';

export interface ProgressRow { id: string; text: string; state: TickState; required: boolean }

export interface ChecklistProgress {
  done: number;
  total: number;
  /** 0..1 for the progress bar */
  fraction: number;
  /** "3 of 7 done"; "Nothing on the checklist yet" when empty */
  text: string;
  /** required items not done yet (pending ticks included: they are not ticked until labelled) */
  requiredMissing: number;
  /** "2 required items still missing", or null */
  requiredText: string | null;
  allDone: boolean;
}

export function checklistProgress(rows: readonly Pick<ProgressRow, 'state' | 'required'>[]): ChecklistProgress {
  const total = rows.length;
  const done = rows.filter((r) => r.state === 'done').length;
  const requiredMissing = rows.filter((r) => r.required && r.state !== 'done').length;
  return {
    done,
    total,
    fraction: total === 0 ? 0 : done / total,
    text: total === 0 ? 'Nothing on the checklist yet' : `${done} of ${total} done`,
    requiredMissing,
    requiredText: requiredMissing === 0 ? null : `${requiredMissing} required ${requiredMissing === 1 ? 'item' : 'items'} still missing`,
    allDone: total > 0 && done === total,
  };
}

/** Row emphasis: required and not ticked yet → highlighted. */
export const isMissingRequired = (r: Pick<ProgressRow, 'state' | 'required'>): boolean => r.required && r.state !== 'done';

/** Row ids whose state turned to done since the last view (for the tick animation). */
export function newlyDone(prev: ReadonlyMap<string, TickState>, rows: readonly Pick<ProgressRow, 'id' | 'state'>[]): string[] {
  return rows.filter((r) => r.state === 'done' && prev.has(r.id) && prev.get(r.id) !== 'done').map((r) => r.id);
}
