import { describe, expect, it } from 'vitest';
import { newlyRinging, reconcile } from './reconcile';
import type { Sos } from './types';

const sos = (id: string, acked = false): Sos => ({
  id, profileId: null, feName: 'X', fePhone: null, raisedAt: '2026-12-13T05:11:00Z', batteryPct: null,
  acknowledgedAt: acked ? '2026-12-13T05:15:00Z' : null, acknowledgedByName: null, ackNote: null, locations: [],
});

describe('reconcile', () => {
  it('rings open SOS not ringing yet and stops ids no longer open', () => {
    const r = reconcile(['a', 'b'], [sos('b'), sos('c')]);
    expect(r.toRing.map((s) => s.id)).toEqual(['c']);
    expect(r.toStop).toEqual(['a']);
  });
  it('an acknowledged row is never rung and stops its ring', () => {
    const r = reconcile(['a'], [sos('a', true)]);
    expect(r.toRing).toEqual([]);
    expect(r.toStop).toEqual(['a']);
  });
  it('ids compare case-insensitively', () => {
    expect(reconcile(['A'], [sos('a')])).toEqual({ toRing: [], toStop: [] });
  });
  it('an SMS ring ("sms:<short id>", decision 11) is never stopped for not being listed', () => {
    expect(reconcile(['sms:7f3a9c2e', 'a'], [])).toEqual({ toRing: [], toStop: ['a'] });
  });
  it('newlyRinging', () => {
    expect(newlyRinging(['a'], ['b', 'a'])).toEqual(['b']);
    expect(newlyRinging(['a'], [])).toEqual([]);
  });
});
