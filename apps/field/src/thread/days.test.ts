import { describe, expect, it } from 'vitest';
import { clockTime, dayKey, dayLabel, withDaySeparators } from './days';

// India time (+05:30): 2026-11-29 15:00 IST = 09:30 UTC
const NOW = new Date('2026-11-29T09:30:00Z');

describe('dates', () => {
  it('day key is the India calendar day, dd/mm/yyyy', () => {
    expect(dayKey('2026-11-28T18:40:00Z')).toBe('29/11/2026'); // 00:10 IST next day
    expect(dayKey('2026-11-28T18:20:00Z')).toBe('28/11/2026'); // 23:50 IST
    expect(dayKey(null)).toBe('');
    expect(dayKey('nope')).toBe('');
  });
  it('Today, Yesterday, then the date', () => {
    expect(dayLabel('2026-11-28T19:00:00Z', NOW)).toBe('Today');
    expect(dayLabel('2026-11-28T18:00:00Z', NOW)).toBe('Yesterday');
    expect(dayLabel('2026-11-26T10:00:00Z', NOW)).toBe('26/11/2026');
    expect(dayLabel('2026-11-30T10:00:00Z', new Date('2026-12-01T05:00:00Z'))).toBe('Yesterday'); // across a month
  });
  it('clock time 24 h, just now under a minute', () => {
    expect(clockTime(new Date(NOW.getTime() - 20_000).toISOString(), NOW)).toBe('just now');
    expect(clockTime('2026-11-29T08:35:00Z', NOW)).toBe('14:05');
    expect(clockTime('2026-11-28T18:37:00Z', NOW)).toBe('00:07');
    expect(clockTime(undefined, NOW)).toBe('');
    expect(clockTime('bad', NOW)).toBe('');
  });
});

describe('day separators', () => {
  const r = (key: string, iso: string) => ({ key, at: iso });
  const show = (out: ReturnType<typeof withDaySeparators<{ key: string; at: string }>>) =>
    out.map((e) => (e.type === 'day' ? `[${e.label}]` : e.key));
  it('one separator before the first row of each day', () => {
    const out = withDaySeparators([r('a', '2026-11-27T05:00:00Z'), r('b', '2026-11-27T12:00:00Z'), r('c', '2026-11-29T05:00:00Z')], NOW);
    expect(show(out)).toEqual(['[27/11/2026]', 'a', 'b', '[Today]', 'c']);
  });
  it('stable keys taken from the row they head', () => {
    const out = withDaySeparators([r('a', '2026-11-28T05:00:00Z'), r('b', '2026-11-29T05:00:00Z')], NOW);
    expect(out.filter((e) => e.type === 'day').map((e) => e.key)).toEqual(['day:a', 'day:b']);
    expect(new Set(out.map((e) => e.key)).size).toBe(out.length);
  });
  it('a row out of order (kept in place) gets its own separator', () => {
    const out = withDaySeparators([r('a', '2026-11-29T05:00:00Z'), r('b', '2026-11-28T05:00:00Z'), r('c', '2026-11-29T06:00:00Z')], NOW);
    expect(show(out)).toEqual(['[Today]', 'a', '[Yesterday]', 'b', '[Today]', 'c']);
  });
  it('rows with a bad time get no separator', () => {
    expect(withDaySeparators([r('a', '')], NOW)).toEqual([{ type: 'row', key: 'a', row: r('a', '') }]);
  });
});
