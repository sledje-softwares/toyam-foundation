import { describe, expect, it } from 'vitest';
import {
  formatRecordedAt, MAX_POINTS_PER_REQUEST, sendOutcome, trailRequestBody, validatePoint,
} from './point';
import { EXPLANATION, EXPLANATION_VERSION, needsExplanation, runStartDuty, type StartDeps } from './startFlow';
import {
  ALERT_HIDDEN, END_NOTE_MAX, END_REASON_SHEET, dutyAlertView, dutyCardView, dutyProblem, dutyTime, endReasonAnswer, needsEndReason,
  nextAlert, parseStatus, shouldFlush, shouldRestart,
} from './status';
import { OFF_STATUS, type TrailPoint, type TrailStatus } from './types';

// 11 Dec 2026, 10:45 IST = 05:15 UTC
const NOW = Date.parse('2026-12-11T05:15:00Z');
const at = (ist: string) => Date.parse(`2026-12-11T${ist}:00+05:30`);
const on = (o: Partial<TrailStatus> = {}): TrailStatus => ({
  ...OFF_STATUS, onDuty: true, running: true, since: at('09:12'), lastSentAt: at('10:40'), lastFixAt: at('10:40'), lastKind: 'fix', ...o,
});

describe('parseStatus', () => {
  it('reads a full native map', () => {
    const st = parseStatus({
      onDuty: true, running: true, since: 1, lastKind: 'fix', lastPointAt: 2, lastFixAt: 2, lastSentAt: 3, queued: 4,
      locationEnabled: false, permission: 'denied', noFixStreak: 2, stoppedReason: 'forbidden',
    });
    expect(st).toEqual({
      onDuty: true, running: true, since: 1, lastKind: 'fix', lastPointAt: 2, lastFixAt: 2, lastSentAt: 3, queued: 4,
      locationEnabled: false, permission: 'denied', noFixStreak: 2, stoppedReason: 'forbidden',
    });
  });
  it('falls back to off duty for missing or odd values', () => {
    expect(parseStatus(null)).toEqual(OFF_STATUS);
    expect(parseStatus({ onDuty: 'yes', lastKind: 'teleport', queued: -3, since: NaN, stoppedReason: 'x' })).toEqual(OFF_STATUS);
  });
});

describe('dutyProblem', () => {
  it('is null off duty, whatever the phone state', () => {
    expect(dutyProblem({ ...OFF_STATUS, locationEnabled: false, permission: 'denied', noFixStreak: 5 })).toBeNull();
  });
  it('permission first, then location services, then two no_fix in a row', () => {
    expect(dutyProblem(on({ permission: 'denied', locationEnabled: false }))).toBe('permission_off');
    expect(dutyProblem(on({ locationEnabled: false, noFixStreak: 3 }))).toBe('location_off');
    expect(dutyProblem(on({ noFixStreak: 1 }))).toBeNull();
    expect(dutyProblem(on({ noFixStreak: 2 }))).toBe('no_fix');
    expect(dutyProblem(on())).toBeNull();
  });
});

describe('end duty reason', () => {
  it('is asked only while a location problem shows', () => {
    expect(needsEndReason(on())).toBe(false);
    expect(needsEndReason(on({ locationEnabled: false }))).toBe(true);
    expect(needsEndReason(on({ permission: 'denied' }))).toBe(true);
    expect(needsEndReason(on({ noFixStreak: 2 }))).toBe(true);
    expect(needsEndReason({ ...OFF_STATUS, locationEnabled: false })).toBe(false);
  });
  it('offers three reasons; signed_out is never offered', () => {
    expect(END_REASON_SHEET.options.map((o) => o.reason)).toEqual(['work_finished', 'no_signal', 'other']);
  });
  it('needs a choice, and a note for "Other"', () => {
    expect(endReasonAnswer(null, '')).toBeNull();
    expect(endReasonAnswer('no_signal', 'ignored')).toEqual({ reason: 'no_signal' });
    expect(endReasonAnswer('other', '   ')).toBeNull();
    expect(endReasonAnswer('other', '  battery low ')).toEqual({ reason: 'other', note: 'battery low' });
    expect(endReasonAnswer('other', 'x'.repeat(300))?.note).toHaveLength(END_NOTE_MAX);
  });
});

describe('app open decisions', () => {
  it('restarts a duty whose service is gone, only with the permission', () => {
    expect(shouldRestart(on({ running: false }))).toBe(true);
    expect(shouldRestart(on())).toBe(false);
    expect(shouldRestart(on({ running: false, permission: 'denied' }))).toBe(false);
    expect(shouldRestart({ ...OFF_STATUS })).toBe(false);
  });
  it('flushes points left on the phone when no service runs', () => {
    expect(shouldFlush({ ...OFF_STATUS, queued: 3 })).toBe(true);
    expect(shouldFlush({ ...OFF_STATUS, queued: 0 })).toBe(false);
    expect(shouldFlush(on({ queued: 3 }))).toBe(false);
  });
});

describe('dutyTime', () => {
  it('shows the time today and the day before it otherwise', () => {
    expect(dutyTime(at('09:12'), NOW)).toBe('09:12');
    expect(dutyTime(Date.parse('2026-12-10T20:05:00+05:30'), NOW)).toBe('10 Dec, 20:05');
  });
});

describe('dutyCardView', () => {
  it('off duty', () => {
    const v = dutyCardView(OFF_STATUS, NOW);
    expect([v.tone, v.title, v.body, v.primary.label, v.primary.variant]).toEqual(['off', 'Off duty', 'Your location is not shared.', 'Start duty', 'primary']);
  });
  it('off duty with points still on the phone', () => {
    expect(dutyCardView({ ...OFF_STATUS, queued: 2 }, NOW).body).toBe('Your location is not shared. · 2 waiting to send');
  });
  it('permission refused at Start duty', () => {
    const v = dutyCardView(OFF_STATUS, NOW, 'permission');
    expect([v.title, v.primary.action, v.primary.label]).toEqual(['Location permission needed', 'open_settings', 'Open settings']);
  });
  it('on duty, healthy', () => {
    const v = dutyCardView(on(), NOW);
    expect([v.tone, v.title, v.body, v.primary.label, v.primary.variant, v.quietEnd]).toEqual(['ok', 'On duty since 09:12', 'Location sent 10:40', 'End duty', 'secondary', false]);
    expect(dutyCardView(on({ queued: 3 }), NOW).body).toBe('Location sent 10:40 · 3 waiting to send');
  });
  it('on duty, nothing sent yet in this duty', () => {
    expect(dutyCardView(on({ lastSentAt: at('08:00') }), NOW).body).toBe('Getting your location…');
    expect(dutyCardView(on({ lastSentAt: null, queued: 1 }), NOW).body).toBe('1 waiting to send');
  });
  it('location off', () => {
    const v = dutyCardView(on({ locationEnabled: false }), NOW);
    expect([v.tone, v.title, v.body, v.primary.label, v.quietEnd]).toEqual(['alert', 'Location is off', 'The office cannot see your route.', 'Turn on location', true]);
  });
  it('permission removed', () => {
    const v = dutyCardView(on({ permission: 'denied' }), NOW);
    expect([v.tone, v.title, v.primary.label]).toEqual(['alert', 'Location permission removed', 'Open settings']);
  });
  it('no fix since the last fix of this duty, or since duty start', () => {
    const v = dutyCardView(on({ noFixStreak: 2, lastFixAt: at('10:20') }), NOW);
    expect([v.tone, v.title, v.body, v.primary.label]).toEqual(['warn', 'Could not get your location', 'Since 10:20', 'Try again']);
    expect(dutyCardView(on({ noFixStreak: 2, lastFixAt: at('08:00') }), NOW).body).toBe('Since 09:12');
  });
});

describe('alert', () => {
  it('texts per problem', () => {
    expect(dutyAlertView('location_off')).toMatchObject({ title: 'Location is off', body: 'You are on duty. The office cannot see your route.', primary: { label: 'Turn on location' }, secondary: null });
    expect(dutyAlertView('permission_off').primary).toEqual({ action: 'open_settings', label: 'Open settings' });
    expect(dutyAlertView('no_fix')).toMatchObject({
      title: 'Could not get your location', body: 'Go under open sky and keep location on.',
      primary: { action: 'try_again', label: 'Try again' }, secondary: { action: 'location_settings', label: 'Location settings' },
    });
  });
  it('comes back on every foreground while the problem lasts', () => {
    let s = nextAlert(ALERT_HIDDEN, { type: 'foreground', problem: 'location_off' });
    expect(s.visible).toBe(true);
    s = nextAlert(s, { type: 'dismiss' });
    expect(s.visible).toBe(false);
    // same problem, still in the foreground: stays hidden
    expect(nextAlert(s, { type: 'status', problem: 'location_off' }).visible).toBe(false);
    // back from the background: shown again
    expect(nextAlert(s, { type: 'foreground', problem: 'location_off' }).visible).toBe(true);
  });
  it('a new problem while open shows it; the problem going away hides it', () => {
    let s = nextAlert(ALERT_HIDDEN, { type: 'foreground', problem: null });
    expect(s.visible).toBe(false);
    s = nextAlert(s, { type: 'status', problem: 'no_fix' });
    expect(s).toEqual({ visible: true, problem: 'no_fix' });
    s = nextAlert(nextAlert(s, { type: 'dismiss' }), { type: 'status', problem: 'location_off' });
    expect(s).toEqual({ visible: true, problem: 'location_off' });
    expect(nextAlert(s, { type: 'status', problem: null })).toEqual(ALERT_HIDDEN);
  });
  it('the notification tap opens it', () => {
    expect(nextAlert(ALERT_HIDDEN, { type: 'open', problem: 'permission_off' }).visible).toBe(true);
    expect(nextAlert(ALERT_HIDDEN, { type: 'open', problem: null }).visible).toBe(false);
  });
});

describe('point format', () => {
  const id = '3f1c2b4a-8d9e-4f00-a1b2-c3d4e5f60718';
  const fix: TrailPoint = {
    client_point_id: id, kind: 'fix', recorded_at: '2026-12-11T10:40:02.123+05:30',
    lat: 18.52043, lon: 73.85674, accuracy_m: 12.5, mocked: false, battery_pct: 64,
  };
  it('formats device time with its offset', () => {
    expect(formatRecordedAt(Date.parse('2026-12-11T05:10:02.123Z'), 330)).toBe('2026-12-11T10:40:02.123+05:30');
    expect(formatRecordedAt(Date.parse('2026-12-11T05:10:02.005Z'), -150)).toBe('2026-12-11T02:40:02.005-02:30');
  });
  it('a reason belongs on duty_end only, and must be known', () => {
    const end: TrailPoint = { client_point_id: id, kind: 'duty_end', recorded_at: '2026-12-11T10:52:00.000+05:30', end_reason: 'no_signal' };
    expect(validatePoint(end, NOW)).toEqual([]);
    expect(validatePoint({ ...end, end_reason: 'other', end_note: 'battery low' }, NOW)).toEqual([]);
    expect(validatePoint({ ...end, end_reason: 'gone_home' }, NOW)).toEqual(['end_reason']);
    expect(validatePoint({ ...fix, end_reason: 'no_signal' }, NOW)).toEqual(['end_reason']);
  });
  it('accepts the spec example and event points', () => {
    expect(validatePoint(fix, NOW)).toEqual([]);
    expect(validatePoint({ client_point_id: id, kind: 'duty_start', recorded_at: '2026-12-11T09:12:00.000+05:30', battery_pct: 90 }, NOW)).toEqual([]);
    expect(validatePoint({ client_point_id: id, kind: 'location_off', recorded_at: '2026-12-11T04:00:00.000Z' }, NOW)).toEqual([]);
  });
  it('names what the server would skip', () => {
    expect(validatePoint({ ...fix, kind: 'teleport' as never }, NOW)).toContain('kind');
    expect(validatePoint({ ...fix, client_point_id: 'abc' }, NOW)).toContain('client_point_id');
    expect(validatePoint({ ...fix, lat: 91 }, NOW)).toContain('lat');
    expect(validatePoint({ ...fix, lon: -181 }, NOW)).toContain('lon');
    expect(validatePoint({ client_point_id: id, kind: 'fix', recorded_at: fix.recorded_at }, NOW)).toContain('fix_without_location');
    expect(validatePoint({ client_point_id: id, kind: 'duty_start', recorded_at: fix.recorded_at, lat: 1, lon: 1 }, NOW)).toContain('location_on_event');
    expect(validatePoint({ ...fix, recorded_at: '2026-12-11T10:56:00.000+05:30' }, NOW)).toContain('future');
    expect(validatePoint({ ...fix, recorded_at: '2026-12-11T10:54:00.000+05:30' }, NOW)).toEqual([]);
    expect(validatePoint({ ...fix, recorded_at: '2026-11-10T10:40:00.000+05:30' }, NOW)).toContain('too_old');
    expect(validatePoint({ ...fix, recorded_at: '2026-12-11 10:40' }, NOW)).toContain('recorded_at');
    expect(validatePoint({ ...fix, battery_pct: 101 }, NOW)).toContain('battery_pct');
    expect(validatePoint({ ...fix, accuracy_m: -1 }, NOW)).toContain('accuracy_m');
  });
  it('request body: oldest first, at most 500', () => {
    const many = Array.from({ length: 600 }, (_, i): TrailPoint => ({
      client_point_id: `p${i}`, kind: 'no_fix', recorded_at: new Date(NOW - i * 60_000).toISOString(),
    }));
    const b = trailRequestBody('dev', 'sec', many);
    expect(b.points).toHaveLength(MAX_POINTS_PER_REQUEST);
    expect(b.points[0]!.client_point_id).toBe('p599');
    expect([b.device_id, b.secret]).toEqual(['dev', 'sec']);
  });
  it('server answers: only accepted ids we sent are removed; 401/403 stop; the rest retries', () => {
    expect(sendOutcome(200, { accepted: ['a', 'x', 3], rejected: 1 }, ['a', 'b'])).toEqual({ kind: 'accepted', remove: ['a'] });
    expect(sendOutcome(401, {}, ['a'])).toEqual({ kind: 'blocked', reason: 'unauthorized' });
    expect(sendOutcome(403, {}, ['a'])).toEqual({ kind: 'blocked', reason: 'forbidden' });
    expect(sendOutcome(500, {}, ['a'])).toEqual({ kind: 'retry' });
    expect(sendOutcome(429, {}, ['a'])).toEqual({ kind: 'retry' });
    expect(sendOutcome(null, null, ['a'])).toEqual({ kind: 'retry' });
    expect(sendOutcome(200, { ok: true }, ['a'])).toEqual({ kind: 'retry' });
  });
});

describe('start duty flow', () => {
  function deps(o: Partial<Record<keyof StartDeps, unknown>> = {}) {
    const calls: string[] = [];
    const d: StartDeps = {
      locationPermission: async () => { calls.push('perm?'); return (o.locationPermission as { granted: boolean; canAskAgain: boolean }) ?? { granted: true, canAskAgain: true }; },
      requestLocationPermission: async () => { calls.push('perm!'); return (o.requestLocationPermission as boolean) ?? true; },
      notificationsGranted: async () => { calls.push('notif?'); return (o.notificationsGranted as boolean) ?? true; },
      requestNotifications: async () => { calls.push('notif!'); return (o.requestNotifications as boolean) ?? true; },
      locationServicesOn: async () => { calls.push('loc?'); return (o.locationServicesOn as boolean) ?? true; },
      enableLocationServices: async () => { calls.push('loc!'); return (o.enableLocationServices as boolean) ?? true; },
      start: async () => { calls.push('start'); if (o.start === 'throw') throw new Error('boom'); },
    };
    return { d, calls };
  }
  it('everything already allowed: straight to the service', async () => {
    const { d, calls } = deps();
    expect(await runStartDuty(d)).toEqual({ started: true, blocked: null, warnNotifications: false, locationOff: false, error: null });
    expect(calls).toEqual(['perm?', 'notif?', 'loc?', 'start']);
  });
  it('asks in order: permission, notifications, location dialog', async () => {
    const { d, calls } = deps({ locationPermission: { granted: false, canAskAgain: true }, notificationsGranted: false, locationServicesOn: false });
    expect((await runStartDuty(d)).started).toBe(true);
    expect(calls).toEqual(['perm?', 'perm!', 'notif?', 'notif!', 'loc?', 'loc!', 'start']);
  });
  it('permission denied: duty does not start', async () => {
    const { d, calls } = deps({ locationPermission: { granted: false, canAskAgain: true }, requestLocationPermission: false });
    expect(await runStartDuty(d)).toMatchObject({ started: false, blocked: 'permission' });
    expect(calls).toEqual(['perm?', 'perm!']);
  });
  it('permission blocked for good: no prompt, straight to "needed"', async () => {
    const { d, calls } = deps({ locationPermission: { granted: false, canAskAgain: false } });
    expect((await runStartDuty(d)).blocked).toBe('permission');
    expect(calls).toEqual(['perm?']);
  });
  it('notifications denied: starts, warns', async () => {
    const { d } = deps({ notificationsGranted: false, requestNotifications: false });
    expect(await runStartDuty(d)).toMatchObject({ started: true, warnNotifications: true });
  });
  it('location dialog declined: starts anyway with location off', async () => {
    const { d } = deps({ locationServicesOn: false, enableLocationServices: false });
    expect(await runStartDuty(d)).toMatchObject({ started: true, locationOff: true });
  });
  it('native start fails', async () => {
    const { d } = deps({ start: 'throw' });
    expect(await runStartDuty(d)).toMatchObject({ started: false, error: 'boom' });
  });
});

describe('explanation', () => {
  it('shown until this version was seen', () => {
    expect(needsExplanation(null)).toBe(true);
    expect(needsExplanation('0')).toBe(true);
    expect(needsExplanation(String(EXPLANATION_VERSION))).toBe(false);
  });
  it('carries the spec text', () => {
    expect(EXPLANATION.body).toContain('every 10 minutes, also when the app is closed');
    expect(EXPLANATION.body).toContain('deleted 30 days after those cases are closed');
  });
});
