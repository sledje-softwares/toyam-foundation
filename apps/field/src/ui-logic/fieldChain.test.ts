import { describe, expect, it } from 'vitest';
import { chainStep, nextFieldIndex } from './fieldChain.ts';

describe('field chain', () => {
  it('moves to the next field, the last one submits', () => {
    const all = [true, true, true];
    expect(chainStep(0, all)).toEqual({ returnKeyType: 'next', next: 1, submits: false });
    expect(chainStep(1, all)).toEqual({ returnKeyType: 'next', next: 2, submits: false });
    expect(chainStep(2, all)).toEqual({ returnKeyType: 'done', next: null, submits: true });
  });
  it('uses the requested last key', () => {
    expect(chainStep(0, [true], 'send').returnKeyType).toBe('send');
    expect(chainStep(1, [true, true], 'go')).toEqual({ returnKeyType: 'go', next: null, submits: true });
  });
  it('skips disabled fields', () => {
    expect(nextFieldIndex(0, [true, false, true])).toBe(2);
    expect(chainStep(0, [true, false, false]).submits).toBe(true);
    expect(chainStep(0, [true, false, true]).next).toBe(2);
  });
  it('handles out-of-range indexes', () => {
    expect(nextFieldIndex(5, [true, true])).toBeNull();
    expect(nextFieldIndex(-1, [false, true])).toBe(1);
  });
});
