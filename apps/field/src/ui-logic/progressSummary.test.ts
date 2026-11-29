import { describe, expect, it } from 'vitest';
import type { TickState } from './offline';
import { progressSummary, progressSummaryFromRows } from './progressSummary';

describe('progress summary', () => {
  it('required left: amber text with the count', () => {
    const v = progressSummary({ done: 3, total: 7, requiredLeft: 2 });
    expect(v).toMatchObject({ text: '3 of 7 · 2 required left', tone: 'needs', left: 4, leftText: '4 left', allDone: false, empty: false });
    expect(v.fraction).toBeCloseTo(3 / 7);
    expect(v.accessibilityLabel).toBe('3 of 7 items done, 2 required items left');
    expect(progressSummary({ done: 0, total: 2, requiredLeft: 1 }).accessibilityLabel).toBe('0 of 2 items done, 1 required item left');
  });
  it('only optional items left: neutral, no required part', () => {
    expect(progressSummary({ done: 5, total: 7, requiredLeft: 0 })).toMatchObject({ text: '5 of 7', tone: 'neutral', leftText: '2 left' });
  });
  it('all done and empty', () => {
    expect(progressSummary({ done: 7, total: 7, requiredLeft: 0 })).toMatchObject({ text: '7 of 7 · all done', tone: 'done', allDone: true, leftText: 'All done', fraction: 1 });
    expect(progressSummary({ done: 0, total: 0, requiredLeft: 0 })).toMatchObject({ text: 'No checklist items', empty: true, fraction: 0, leftText: '', allDone: false });
  });
  it('clamps bad input', () => {
    expect(progressSummary({ done: 9, total: 4, requiredLeft: 3 })).toMatchObject({ done: 4, total: 4, requiredLeft: 0, allDone: true });
    expect(progressSummary({ done: -1, total: 3, requiredLeft: 9 })).toMatchObject({ done: 0, requiredLeft: 3, text: '0 of 3 · 3 required left' });
    expect(progressSummary({ done: Number.NaN, total: 2.7, requiredLeft: 0 })).toMatchObject({ done: 0, total: 2 });
  });
  it('from rows: pending ticks are not done', () => {
    const r = (state: TickState, required = false) => ({ state, required });
    expect(progressSummaryFromRows([r('done', true), r('pending', true), r('todo'), r('done')]).text).toBe('2 of 4 · 1 required left');
  });
});
