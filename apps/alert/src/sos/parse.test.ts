import { describe, expect, it } from 'vitest';
import { parseLocation, parseRegistration, parseSos, parseSosList, rows } from './parse';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('parseSos', () => {
  it('reads an active_sos() row with spec names', () => {
    const s = parseSos({
      sos_id: A, profile_id: 'p1', full_name: 'Feroz Khan', phone: '+919876543210', raised_at: '2026-12-13T05:11:00Z',
      battery_pct: 34, acknowledged_at: null, ack_note: null,
      locations: [
        { client_point_id: 'l1', source: 'sos_fix', recorded_at: '2026-12-13T05:11:00Z', lat: 18.5, lon: 73.8, accuracy_m: 12, mocked: false },
        { client_point_id: 'l2', source: 'update', recorded_at: '2026-12-13T05:13:00Z', lat: '18.51', lon: '73.81', accuracy_m: '8', mocked: true, battery_pct: 33 },
      ],
    });
    expect(s).toMatchObject({ id: A, feName: 'Feroz Khan', fePhone: '+919876543210', batteryPct: 34, acknowledgedAt: null });
    expect(s?.locations.map((l) => l.key)).toEqual(['l2', 'l1']); // newest first
    expect(s?.locations[0]).toMatchObject({ lat: 18.51, lon: 73.81, accuracyM: 8, mocked: true, batteryPct: 33 });
  });
  it('accepts alternative names (id, fe_name, fe_phone, latest_locations as JSON text, embedded people)', () => {
    const s = parseSos({
      id: A, fe_name: 'Ravi', fe_phone: '98765', raised_at: '2026-12-13T05:11:00Z',
      latest_locations: JSON.stringify([{ id: 9, recorded_at: '2026-12-13T05:12:00Z', lat: 1, lon: 2 }]),
    });
    expect(s).toMatchObject({ feName: 'Ravi', fePhone: '98765' });
    expect(s?.locations).toHaveLength(1);
    const t = parseSos({
      id: A, raised_at: '2026-12-13T05:11:00Z', acknowledged_at: '2026-12-13T05:15:00Z', ack_note: ' Calling him now ',
      fe: { full_name: 'Feroz Khan', phone: '+91 98765 43210' }, acker: { full_name: 'Rahul Sharma' },
    });
    expect(t).toMatchObject({ feName: 'Feroz Khan', acknowledgedByName: 'Rahul Sharma', ackNote: 'Calling him now' });
  });
  it('merges extra locations (detail query) and drops duplicates and bad points', () => {
    const s = parseSos(
      { id: A, raised_at: '2026-12-13T05:11:00Z', locations: [{ client_point_id: 'x', recorded_at: '2026-12-13T05:12:00Z', lat: 1, lon: 2 }] },
      [
        { client_point_id: 'x', recorded_at: '2026-12-13T05:12:00Z', lat: 1, lon: 2 },
        { client_point_id: 'y', recorded_at: 'bad', lat: 1, lon: 2 },
        { client_point_id: 'z', recorded_at: '2026-12-13T05:14:00Z', lat: 200, lon: 2 },
      ],
    );
    expect(s?.locations.map((l) => l.key)).toEqual(['x']);
  });
  it('refuses rows without a uuid id or a time; unknown name becomes "Field operator"', () => {
    expect(parseSos({ id: 'x', raised_at: '2026-12-13T05:11:00Z' })).toBeNull();
    expect(parseSos({ id: A })).toBeNull();
    expect(parseSos({ id: A, raised_at: '2026-12-13T05:11:00Z' })?.feName).toBe('Field operator');
  });
});

describe('parseLocation', () => {
  it('battery out of range and negative accuracy are dropped', () => {
    expect(parseLocation({ recorded_at: '2026-12-13T05:12:00Z', lat: 1, lon: 2, battery_pct: 140, accuracy_m: -1 }))
      .toMatchObject({ batteryPct: null, accuracyM: null, mocked: false });
  });
});

describe('lists', () => {
  it('parseSosList sorts newest first and skips junk', () => {
    const list = parseSosList([
      { id: A, raised_at: '2026-12-13T05:11:00Z' },
      { id: B, raised_at: '2026-12-13T06:00:00Z' },
      'junk',
      { id: 'no' },
    ]);
    expect(list.map((s) => s.id)).toEqual([B, A]);
  });
  it('rows() unwraps arrays, wrapper objects, single objects and JSON text', () => {
    expect(rows({ sos: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(rows('[{"a":2}]')).toEqual([{ a: 2 }]);
    expect(rows({ a: 3 })).toEqual([{ a: 3 }]);
    expect(rows(null)).toEqual([]);
  });
  it('parseRegistration reads { device_id, secret } as object or one-row array', () => {
    expect(parseRegistration({ device_id: A, secret: 's3cret' })).toEqual({ deviceId: A, secret: 's3cret' });
    expect(parseRegistration([{ device_id: A, secret: 's3cret' }])).toEqual({ deviceId: A, secret: 's3cret' });
    expect(parseRegistration({ device_id: A })).toBeNull();
    expect(parseRegistration({ device_id: 'x', secret: 's' })).toBeNull();
  });
});

describe('server shapes (20261213100000_sos.sql)', () => {
  it('active_sos() / sos_history() row: numeric location ids, acknowledger name', () => {
    const [s] = parseSosList([{
      sos_id: A, profile_id: 'p1', fe_name: 'Feroz Khan', fe_phone: '919876543210', raised_at: '2026-12-13T05:11:00+00:00',
      received_at: '2026-12-13T05:11:02+00:00', battery_pct: 34, source: 'notification',
      acknowledged_at: '2026-12-13T05:15:00+00:00', acknowledged_by: 'p9', acknowledged_by_name: 'Rahul Sharma',
      ack_note: 'Calling him now', dispatch_count: 4,
      locations: [
        { id: 12, source: 'update', recorded_at: '2026-12-13T05:13:00+00:00', received_at: '2026-12-13T05:13:01+00:00', lat: 18.51, lon: 73.81, accuracy_m: 12.5, mocked: null, battery_pct: 33 },
        { id: 11, source: 'sos_fix', recorded_at: '2026-12-13T05:11:00+00:00', received_at: '2026-12-13T05:11:01+00:00', lat: 18.5, lon: 73.8, accuracy_m: null, mocked: true, battery_pct: null },
      ],
    }]);
    expect(s).toMatchObject({ feName: 'Feroz Khan', fePhone: '919876543210', acknowledgedByName: 'Rahul Sharma', ackNote: 'Calling him now' });
    expect(s?.locations.map((l) => [l.key, l.mocked])).toEqual([['12', false], ['11', true]]);
  });
  it('the detail query (table rows with id) and the list row dedupe on the same location id', () => {
    const s = parseSos(
      { sos_id: A, raised_at: '2026-12-13T05:11:00Z', locations: [{ id: 12, recorded_at: '2026-12-13T05:13:00Z', lat: 1, lon: 2 }] },
      [{ id: 12, recorded_at: '2026-12-13T05:13:00Z', lat: 1, lon: 2 }, { id: 13, recorded_at: '2026-12-13T05:14:00Z', lat: 1, lon: 2 }],
    );
    expect(s?.locations.map((l) => l.key)).toEqual(['13', '12']);
  });
  it('acknowledge_sos() status object', () => {
    const [s] = parseSosList({
      sos_id: A, raised_at: '2026-12-13T05:11:00Z', received_at: '2026-12-13T05:11:01Z', acknowledged: true,
      acknowledged_at: '2026-12-13T05:15:00Z', acknowledged_by_name: 'Rahul Sharma', ack_note: null, already_acknowledged: false,
    });
    expect(s).toMatchObject({ id: A, acknowledgedAt: '2026-12-13T05:15:00Z', acknowledgedByName: 'Rahul Sharma' });
  });
});
