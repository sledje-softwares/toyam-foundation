import { describe, expect, it } from 'vitest';
import { formatDmy, formatDmyTime, formatTime24, istParts, parseDmy } from './dates.ts';

describe('dates (dd/mm/yyyy, 24 h, India time)', () => {
  it('formats an instant in India time', () => {
    expect(formatDmy('2026-11-29T08:35:00Z')).toBe('29/11/2026');
    expect(formatDmyTime('2026-11-29T08:35:00Z')).toBe('29/11/2026 14:05');
    expect(formatTime24('2026-11-29T08:35:00Z')).toBe('14:05');
  });
  it('rolls over midnight at +05:30', () => {
    expect(formatDmyTime('2026-12-31T18:29:00Z')).toBe('31/12/2026 23:59');
    expect(formatDmyTime('2026-12-31T18:30:00Z')).toBe('01/01/2027 00:00');
  });
  it('accepts Date and ms', () => {
    const d = new Date('2026-01-05T00:00:00Z');
    expect(formatDmy(d)).toBe('05/01/2026');
    expect(formatDmy(d.getTime())).toBe('05/01/2026');
    expect(istParts(d)).toEqual({ y: 2026, m: 1, d: 5, hh: 5, mm: 30 });
  });
  it('shows a bare calendar date as that day', () => {
    expect(formatDmy('2026-03-07')).toBe('07/03/2026');
  });
  it('gives empty text for empty or invalid input', () => {
    for (const v of [null, undefined, '', 'nope', Number.NaN]) {
      expect(formatDmy(v)).toBe('');
      expect(formatDmyTime(v)).toBe('');
      expect(formatTime24(v)).toBe('');
    }
  });
  it('parses typed dd/mm/yyyy', () => {
    expect(parseDmy('29/11/2026')).toBe('2026-11-29');
    expect(parseDmy(' 9-1-2026 ')).toBe('2026-01-09');
    expect(parseDmy('29.02.2028')).toBe('2028-02-29');
    expect(parseDmy('29/02/2027')).toBeNull();
    expect(parseDmy('31/04/2026')).toBeNull();
    expect(parseDmy('2026-11-29')).toBeNull();
    expect(parseDmy('')).toBeNull();
  });
});
