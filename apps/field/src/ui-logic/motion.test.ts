import { describe, expect, it } from 'vitest';
import { diffNewKeys, duration, enterOffset, maxStagger, motionDuration, staggerDelay } from './motion.ts';
import { canConfirm, reasonHint } from './confirm.ts';

describe('reduce-motion mapping', () => {
  it('tokens map to ms, everything is 0 when reduced', () => {
    expect(motionDuration('base', false)).toBe(duration.base);
    expect(motionDuration(123.4, false)).toBe(123);
    expect(motionDuration(-5, false)).toBe(0);
    for (const k of Object.keys(duration) as (keyof typeof duration)[]) expect(motionDuration(k, true)).toBe(0);
    expect(motionDuration(500, true)).toBe(0);
  });
  it('no movement or stagger when reduced', () => {
    expect(enterOffset(false)).toBe(16);
    expect(enterOffset(false, 30)).toBe(30);
    expect(enterOffset(true, 30)).toBe(0);
    expect(staggerDelay(3, true)).toBe(0);
    expect(staggerDelay(0, false)).toBe(0);
    expect(staggerDelay(2, false)).toBe(80);
    expect(staggerDelay(100, false)).toBe(maxStagger);
  });
  it('finds new keys in order', () => {
    expect(diffNewKeys(new Set(['a', 'b']), ['a', 'c', 'b', 'd'])).toEqual(['c', 'd']);
    expect(diffNewKeys(new Set(), [])).toEqual([]);
  });
});

describe('confirm reason', () => {
  it('needs enough text when required', () => {
    expect(canConfirm(undefined, '')).toBe(true);
    expect(canConfirm({ label: 'Reason' }, '  ab ')).toBe(false);
    expect(canConfirm({ label: 'Reason' }, 'abc')).toBe(true);
    expect(canConfirm({ label: 'Reason', minLength: 5 }, 'abcd')).toBe(false);
    expect(canConfirm({ label: 'Reason', required: false }, '')).toBe(true);
    expect(reasonHint({ label: 'Reason' }, '')).toBe('Please write a reason.');
    expect(reasonHint({ label: 'Reason', minLength: 5 }, 'ab')).toBe('Please write at least 5 characters.');
    expect(reasonHint({ label: 'Reason' }, 'fine')).toBeNull();
  });
});
