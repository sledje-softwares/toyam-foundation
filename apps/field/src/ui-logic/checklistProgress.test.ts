import { describe, expect, it } from 'vitest';
import { checklistProgress, isMissingRequired, newlyDone } from './checklistProgress';
import type { TickState } from './offline';

const row = (id: string, state: TickState, required = false) => ({ id, text: id, state, required });

describe('checklist progress', () => {
  it('x of y, pending ticks are not done', () => {
    const p = checklistProgress([row('a', 'done'), row('b', 'pending'), row('c', 'todo')]);
    expect(p).toMatchObject({ done: 1, total: 3, text: '1 of 3 done', requiredMissing: 0, requiredText: null, allDone: false });
    expect(p.fraction).toBeCloseTo(1 / 3);
  });
  it('required items still missing', () => {
    expect(checklistProgress([row('a', 'todo', true), row('b', 'done', true)]).requiredText).toBe('1 required item still missing');
    expect(checklistProgress([row('a', 'todo', true), row('b', 'pending', true)]).requiredText).toBe('2 required items still missing');
  });
  it('empty and complete', () => {
    expect(checklistProgress([])).toMatchObject({ text: 'Nothing on the checklist yet', fraction: 0, allDone: false });
    expect(checklistProgress([row('a', 'done', true)])).toMatchObject({ allDone: true, requiredMissing: 0 });
  });
  it('row highlight', () => {
    expect(isMissingRequired(row('a', 'todo', true))).toBe(true);
    expect(isMissingRequired(row('a', 'done', true))).toBe(false);
    expect(isMissingRequired(row('a', 'todo'))).toBe(false);
  });
  it('newly done rows (seen before, now ticked)', () => {
    const prev = new Map<string, TickState>([['a', 'pending'], ['b', 'done'], ['c', 'todo']]);
    expect(newlyDone(prev, [row('a', 'done'), row('b', 'done'), row('c', 'todo'), row('d', 'done')])).toEqual(['a']);
  });
});
