// Checklist progress as one line + a tone (pure): "3 of 7 · 2 required left". Used by ProgressSummary and the
// segmented control ("4 left"). A row is done only when the server ticked it (D41).
import { checklistProgress, type ProgressRow } from './checklistProgress';

export interface ProgressCounts {
  done: number;
  total: number;
  /** required items not ticked yet */
  requiredLeft: number;
}

/** done = all ticked; needs = a required item is left; neutral = only optional items left; empty = no items. */
export type ProgressTone = 'done' | 'needs' | 'neutral';

export interface ProgressSummaryView {
  /** "3 of 7 · 2 required left", "5 of 7", "7 of 7 · all done", "No checklist items" */
  text: string;
  tone: ProgressTone;
  /** 0..1 */
  fraction: number;
  done: number;
  total: number;
  left: number;
  requiredLeft: number;
  allDone: boolean;
  empty: boolean;
  /** short form for a tab / chip: "4 left", "All done", "" when empty */
  leftText: string;
  /** spoken form: "3 of 7 items done, 2 required items left" */
  accessibilityLabel: string;
}

const clampInt = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);

export function progressSummary(c: ProgressCounts): ProgressSummaryView {
  const total = clampInt(c.total);
  const done = Math.min(clampInt(c.done), total);
  const left = total - done;
  const requiredLeft = Math.min(clampInt(c.requiredLeft), left);
  const empty = total === 0;
  const allDone = !empty && left === 0;
  const tone: ProgressTone = allDone ? 'done' : requiredLeft > 0 ? 'needs' : 'neutral';
  const base = `${done} of ${total}`;
  const text = empty
    ? 'No checklist items'
    : allDone
      ? `${base} · all done`
      : requiredLeft > 0 ? `${base} · ${requiredLeft} required left` : base;
  const spoken = empty
    ? 'No checklist items'
    : `${done} of ${total} items done${requiredLeft > 0 ? `, ${requiredLeft} required ${requiredLeft === 1 ? 'item' : 'items'} left` : ''}`;
  return {
    text, tone, fraction: empty ? 0 : done / total, done, total, left, requiredLeft, allDone, empty,
    leftText: empty ? '' : allDone ? 'All done' : `${left} left`,
    accessibilityLabel: spoken,
  };
}

/** Same, from checklist rows (state 'done' = ticked by the server; a pending tick is not done). */
export function progressSummaryFromRows(rows: readonly Pick<ProgressRow, 'state' | 'required'>[]): ProgressSummaryView {
  const p = checklistProgress(rows);
  return progressSummary({ done: p.done, total: p.total, requiredLeft: p.requiredMissing });
}
