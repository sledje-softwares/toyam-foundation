import { describe, expect, it } from 'vitest';
import type { Sos } from './types';
import { accuracyText, alertView, cleanNote, OFFICE_WAIT_TEXT, recentRow, switcher } from './view';

const now = new Date('2026-12-13T05:14:00Z'); // 10:44 IST
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const open: Sos = {
  id: A, profileId: 'p1', feName: 'Feroz Khan', fePhone: '+91 98765 43210', raisedAt: '2026-12-13T05:11:00Z',
  batteryPct: 34, acknowledgedAt: null, acknowledgedByName: null, ackNote: null,
  locations: [
    { key: 'l2', recordedAt: '2026-12-13T05:13:00Z', lat: 18.51, lon: 73.81, accuracyM: 12.4, mocked: true, batteryPct: 33, source: 'update' },
    { key: 'l1', recordedAt: '2026-12-13T05:11:00Z', lat: 18.5, lon: 73.8, accuracyM: null, mocked: false, batteryPct: null, source: 'sos_fix' },
  ],
};

describe('alertView', () => {
  it('answers who, when and how to call first', () => {
    const v = alertView(open, 'orchestrator', now);
    expect(v.title).toBe('SOS · Feroz Khan');
    expect(v.raised).toBe('Raised 10:41 · 3 min ago');
    expect(v.call).toEqual({ label: 'Call Feroz', url: 'tel:+919876543210' });
    expect(v.acknowledged).toBe(false);
  });
  it('locations newest first; the first is "latest"; accuracy, fake chip, battery, Maps link', () => {
    const [first, second] = alertView(open, 'office', now).locations;
    expect(first).toMatchObject({
      latest: true, when: '10:43 · 1 min ago', accuracy: '± 12 m', fake: true, battery: 'Battery 33 %',
      mapsUrl: 'https://www.google.com/maps?q=18.510000,73.810000', label: null,
    });
    expect(second).toMatchObject({ latest: false, accuracy: null, battery: null, label: 'At the SOS', fake: false });
  });
  it('no location yet', () => {
    const v = alertView({ ...open, locations: [] }, 'office', now);
    expect(v.locations).toEqual([]);
    expect(v.noLocation).toMatch(/No location yet/);
  });
  it('bottom: orchestrator / admin acknowledge, office waits', () => {
    expect(alertView(open, 'orchestrator', now).bottom).toEqual({ kind: 'acknowledge' });
    expect(alertView(open, 'admin', now).bottom).toEqual({ kind: 'acknowledge' });
    expect(alertView(open, 'office', now).bottom).toEqual({ kind: 'office', text: OFFICE_WAIT_TEXT });
  });
  it('acknowledged: green line with who, when and the note, for every role', () => {
    const acked = { ...open, acknowledgedAt: '2026-12-13T05:15:00Z', acknowledgedByName: 'Rahul Sharma', ackNote: 'Calling him now' };
    for (const role of ['office', 'orchestrator'] as const) {
      expect(alertView(acked, role, now).bottom).toEqual({ kind: 'acknowledged', text: 'Acknowledged by Rahul at 10:45', note: 'Calling him now' });
    }
    expect(alertView({ ...acked, acknowledgedByName: null }, 'office', now).bottom).toMatchObject({ text: 'Acknowledged at 10:45' });
  });
  it('no Call button without a usable phone number', () => {
    expect(alertView({ ...open, fePhone: null }, 'office', now).call).toBeNull();
  });
});

describe('helpers', () => {
  it('accuracy', () => {
    expect(accuracyText(0.4)).toBe('± 1 m');
    expect(accuracyText(1500)).toBe('± 1.5 km');
    expect(accuracyText(25_000)).toBe('± 25 km');
    expect(accuracyText(null)).toBeNull();
  });
  it('note is trimmed, capped at 500, empty → null', () => {
    expect(cleanNote('  Calling him now ')).toBe('Calling him now');
    expect(cleanNote('   ')).toBeNull();
    expect(cleanNote('x'.repeat(600))).toHaveLength(500);
  });
  it('recent row', () => {
    expect(recentRow(open, now)).toEqual({ id: A, name: 'Feroz Khan', when: '10:41', open: true, state: 'Open' });
    expect(recentRow({ ...open, acknowledgedAt: '2026-12-13T05:15:00Z', acknowledgedByName: 'Rahul Sharma' }, now).state)
      .toBe('Acknowledged by Rahul');
  });
  it('switcher only with two or more open SOS', () => {
    expect(switcher([open], A)).toEqual([]);
    const other = { ...open, id: B, feName: 'Ravi Patil', raisedAt: '2026-12-13T05:12:00Z' };
    expect(switcher([other, open], A)).toEqual([
      { id: B, label: 'Ravi Patil · 10:42', current: false },
      { id: A, label: 'Feroz Khan · 10:41', current: true },
    ]);
  });
});
