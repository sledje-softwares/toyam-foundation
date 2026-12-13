import { describe, expect, it } from 'vitest';
import { ago, clock, dayClock } from './time';

const now = new Date('2026-12-13T05:14:00Z'); // 10:44 India time

describe('clock', () => {
  it('shows India time whatever the offset of the input', () => {
    expect(clock('2026-12-13T05:11:00Z')).toBe('10:41');
    expect(clock('2026-12-13T10:41:30+05:30')).toBe('10:41');
    expect(clock('2026-12-12T18:35:00Z')).toBe('00:05');
  });
  it('is empty for missing or bad input', () => {
    expect(clock(null)).toBe('');
    expect(clock('soon')).toBe('');
  });
});

describe('dayClock', () => {
  it('today, yesterday, earlier (India dates)', () => {
    expect(dayClock('2026-12-13T05:11:00Z', now)).toBe('10:41');
    expect(dayClock('2026-12-12T18:35:00Z', now)).toBe('00:05'); // already 13 Dec in India
    expect(dayClock('2026-12-12T16:40:00Z', now)).toBe('Yesterday 22:10');
    expect(dayClock('2026-12-10T04:00:00Z', now)).toBe('10 Dec 09:30');
    expect(dayClock('2025-12-10T04:00:00Z', now)).toBe('10 Dec 2025 09:30');
  });
});

describe('ago', () => {
  it('rounds down to whole minutes and hours', () => {
    expect(ago('2026-12-13T05:13:30Z', now)).toBe('just now');
    expect(ago('2026-12-13T05:11:00Z', now)).toBe('3 min ago');
    expect(ago('2026-12-13T03:14:00Z', now)).toBe('2 h ago');
    expect(ago('2026-12-13T03:09:00Z', now)).toBe('2 h 5 min ago');
    expect(ago('2026-12-12T05:00:00Z', now)).toBe('Yesterday');
    expect(ago('2026-12-10T05:00:00Z', now)).toBe('3 days ago');
  });
  it('a time slightly in the future (phone clock) is "just now"', () => {
    expect(ago('2026-12-13T05:15:00Z', now)).toBe('just now');
  });
});
