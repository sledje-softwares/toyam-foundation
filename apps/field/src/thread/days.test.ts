import { describe, expect, it } from 'vitest';
import { clockTime, dayKey, dayLabel, dmy, withDaySeparators } from './days';

// local times, so the tests pass in any time zone
const at = (y: number, m: number, d: number, h = 10, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
const NOW = new Date(2026, 10, 29, 15, 0);

describe('dates', () => {
  it('dd/mm/yyyy', () => {
    expect(dmy(at(2026, 3, 5))).toBe('05/03/2026');
    expect(dmy(null)).toBe('');
    expect(dmy('nope')).toBe('');
  });
  it('day key is the local calendar day', () => {
    expect(dayKey(at(2026, 11, 29, 0, 5))).toBe('2026-11-29');
    expect(dayKey(at(2026, 11, 29, 23, 55))).toBe('2026-11-29');
  });
  it('Today, Yesterday, then the date', () => {
    expect(dayLabel(at(2026, 11, 29, 1), NOW)).toBe('Today');
    expect(dayLabel(at(2026, 11, 28, 23), NOW)).toBe('Yesterday');
    expect(dayLabel(at(2026, 11, 27), NOW)).toBe('27/11/2026');
    expect(dayLabel(at(2026, 12, 1), new Date(2026, 11, 2, 9))).toBe('Yesterday'); // across a month
  });
  it('clock time, just now under a minute', () => {
    expect(clockTime(new Date(NOW.getTime() - 20_000).toISOString(), NOW)).toBe('just now');
    expect(clockTime(at(2026, 11, 29, 14, 5), NOW)).toBe('2:05 pm');
    expect(clockTime(at(2026, 11, 29, 0, 7), NOW)).toBe('12:07 am');
    expect(clockTime(at(2026, 11, 29, 12, 0), NOW)).toBe('12:00 pm');
    expect(clockTime(undefined, NOW)).toBe('');
  });
});

describe('day separators', () => {
  const r = (key: string, iso: string) => ({ key, at: iso });
  const show = (out: ReturnType<typeof withDaySeparators<{ key: string; at: string }>>) =>
    out.map((e) => (e.type === 'day' ? `[${e.label}]` : e.key));
  it('one separator before the first row of each day', () => {
    const out = withDaySeparators([r('a', at(2026, 11, 27)), r('b', at(2026, 11, 27, 18)), r('c', at(2026, 11, 29))], NOW);
    expect(show(out)).toEqual(['[27/11/2026]', 'a', 'b', '[Today]', 'c']);
  });
  it('stable keys taken from the row they head', () => {
    const out = withDaySeparators([r('a', at(2026, 11, 28)), r('b', at(2026, 11, 29))], NOW);
    expect(out.filter((e) => e.type === 'day').map((e) => e.key)).toEqual(['day:a', 'day:b']);
    expect(new Set(out.map((e) => e.key)).size).toBe(out.length);
  });
  it('a row out of order (kept in place) gets its own separator', () => {
    const out = withDaySeparators([r('a', at(2026, 11, 29)), r('b', at(2026, 11, 28)), r('c', at(2026, 11, 29, 12))], NOW);
    expect(show(out)).toEqual(['[Today]', 'a', '[Yesterday]', 'b', '[Today]', 'c']);
  });
  it('rows with a bad time get no separator', () => {
    expect(withDaySeparators([r('a', '')], NOW)).toEqual([{ type: 'row', key: 'a', row: r('a', '') }]);
  });
});
