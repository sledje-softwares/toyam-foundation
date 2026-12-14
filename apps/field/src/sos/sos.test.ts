import { beforeAll, describe, expect, it } from 'vitest';
import { parseSosAnswer, raiseBody, RETRY_MS, updateBody } from './api';
import {
  applyAnswer, finishFix, finishSms, FIX_EVERY_MS, jobSnapshot, MAX_SMS, newJob, NOTHING, onNetworkBack, planSos, POLL_MS,
  restoreJob, SMS_RETRY_MS, sosLocation, startFix, startSend, startSms, type PlanEnv, type SosJob,
} from './job';
import { decodeNumbersCache, effectiveSmsNumbers, encodeNumbersCache, parseSmsNumbers, roundResult, smsBackupLine } from './numbers';
import { fitsOneSmsPart, sosShortId, sosSmsBody } from './sms';
import {
  CONFIRM_WAIT_MS, parseNativeSos, pickSos, SMS_OFF_WARNING, smsBackupHint, sosIsOpen, sosPhase, sosTexts, sosView,
} from './status';
import { runStartDuty, type StartDeps } from '../trail/startFlow';
import type { SosLocation, SosSnapshot } from './types';

// The server's own code (supabase/functions/_shared/sos): the phone's requests and SMS must be what the server accepts
// (D90). Loaded at run time by path, so `tsc` of the field app does not type-check the server files (they are checked
// by their own workspace with other compiler options).
interface ServerStatus { status: number; body: Record<string, unknown> }
interface SosGateway {
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string } | null }>;
  userId(jwt: string): Promise<string | null>;
  rpcAsUser(jwt: string, fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string } | null }>;
  logError(msg: string): void;
}
interface ServerSos {
  handleSos(method: string, body: string, bearer: string | null, gw: SosGateway, limit: unknown, now: () => Date): Promise<ServerStatus>;
  createSosLimit(): unknown;
}
interface ServerSms {
  parseSosSms(text: string, receivedAt: Date): Record<string, unknown> & { location: Record<string, unknown> | null };
  formatSosSms(p: { shortId: string; lat?: number; lon?: number; accuracy_m?: number; battery_pct?: number; fixAt?: Date }): string;
}
const SERVER = new URL('../../../../supabase/functions/_shared/sos/', import.meta.url).pathname;
let handleSos: ServerSos['handleSos'];
let createSosLimit: ServerSos['createSosLimit'];
let parseSosSms: ServerSms['parseSosSms'];
let formatSosSms: ServerSms['formatSosSms'];
beforeAll(async () => {
  const handler = (await import(/* @vite-ignore */ `${SERVER}handler.ts`)) as ServerSos;
  const sms = (await import(/* @vite-ignore */ `${SERVER}sms.ts`)) as ServerSms;
  ({ handleSos, createSosLimit } = handler);
  ({ parseSosSms, formatSosSms } = sms);
});

// 13 Dec 2026, 10:41 IST = 05:11 UTC
const T0 = Date.parse('2026-12-13T05:11:00Z');
const CLIENT = '7f3a9c2e-1b2c-4d3e-8f40-0123456789ab';
const SOS = '90000000-0000-4000-8000-00000000a005';
const DEV = '90000000-0000-4000-8000-000000000001';
const SECRET = 'cd'.repeat(32);
const RECEIVED = new Date('2026-12-13T04:45:30Z');

const loc = (n: number, at: number, source: SosLocation['source'] = 'update'): SosLocation => sosLocation({
  id: `90100000-0000-4000-8000-${String(n).padStart(12, '0')}`, source, at, offsetMinutes: 330, lat: 18.52043, lon: 73.85674,
  accuracy: 12, mocked: false, batteryPct: 64,
})!;
const job = (o: Partial<SosJob> = {}): SosJob => ({
  ...newJob({ clientSosId: CLIENT, source: 'app', now: T0, nowIso: '2026-12-13T10:41:00.000+05:30', batteryPct: 64 }), ...o,
});
const ON: PlanEnv = { online: true, smsBackup: 'on', appActive: true };
const snap = (o: Partial<SosSnapshot> = {}): SosSnapshot => ({ ...jobSnapshot(job(), 'on'), ...o });

describe('SMS body (mirrors the server parser)', () => {
  it('writes the spec example exactly, like the server formatSosSms', () => {
    const fixAt = Date.parse('2026-12-13T04:41:20Z');
    const body = sosSmsBody({ clientSosId: CLIENT, fix: { lat: 18.520431, lon: 73.856741, accuracy_m: 12.4, at: fixAt }, batteryPct: 64 });
    expect(body).toBe('TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z');
    expect(body).toBe(formatSosSms({ shortId: CLIENT, lat: 18.520431, lon: 73.856741, accuracy_m: 12.4, battery_pct: 64, fixAt: new Date(fixAt) }));
  });

  it('the server reads back what the phone wrote', () => {
    const body = sosSmsBody({ clientSosId: CLIENT, fix: { lat: 18.520431, lon: 73.856741, accuracy_m: 12.4, at: Date.parse('2026-12-13T04:41:20Z') }, batteryPct: 64 });
    expect(parseSosSms(body, RECEIVED)).toEqual({
      isSos: true, shortId: '7f3a9c2e', noFix: false, battery_pct: 64,
      location: { lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 64, recorded_at: '2026-12-13T04:41:00.000Z' },
    });
  });

  it('no fix: "nofix", battery kept; the server raises without a location', () => {
    const body = sosSmsBody({ clientSosId: CLIENT, fix: null, batteryPct: 5 });
    expect(body).toBe('TOYAM SOS 7f3a9c2e nofix b5');
    expect(parseSosSms(body, RECEIVED)).toMatchObject({ isSos: true, shortId: '7f3a9c2e', noFix: true, location: null, battery_pct: 5 });
    expect(sosSmsBody({ clientSosId: 'ABCDEF12-0000-4000-8000-000000000000' })).toBe(formatSosSms({ shortId: 'abcdef12' }));
  });

  it('negative coordinates, unknown battery / accuracy / time, bad coordinates', () => {
    const body = sosSmsBody({ clientSosId: CLIENT, fix: { lat: -33.8688, lon: -151.2093 } });
    expect(body).toBe('TOYAM SOS 7f3a9c2e -33.86880,-151.20930');
    expect(parseSosSms(body, RECEIVED).location).toMatchObject({ lat: -33.8688, lon: -151.2093 });
    expect(sosSmsBody({ clientSosId: CLIENT, fix: { lat: 99, lon: 10 }, batteryPct: 101 })).toBe('TOYAM SOS 7f3a9c2e nofix');
  });

  it('always one GSM-7 part (no division): extreme values stay ≤ 160 plain characters', () => {
    const body = sosSmsBody({ clientSosId: CLIENT, fix: { lat: -89.999999, lon: -179.999999, accuracy_m: 999999, at: T0 }, batteryPct: 100 });
    expect(fitsOneSmsPart(body)).toBe(true);
    expect(body.length).toBeLessThan(80);
    expect(fitsOneSmsPart('TOYAM SOS ₹')).toBe(false);
    expect(fitsOneSmsPart('x'.repeat(161))).toBe(false);
    expect(sosShortId('7F3A9C2E-1b2c')).toBe('7f3a9c2e');
  });
});

describe('requests are what the server handler accepts', () => {
  function gateway() {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const status = (extra: Record<string, unknown> = {}) => ({
      sos_id: SOS, raised_at: '2026-12-13T05:11:00+00:00', received_at: '2026-12-13T05:11:01+00:00', acknowledged: false,
      acknowledged_at: null, acknowledged_by_name: null, ack_note: null, stored: 2, rejected: 0, ...extra,
    });
    const gw: SosGateway = {
      async rpc(fn, args) {
        calls.push({ fn, args });
        if (fn === 'location_device_check') return { data: [{ result: 'ok', profile_id: '90000000-0000-4000-8000-0000000000f1' }], error: null };
        return { data: status(fn.startsWith('add') ? { acknowledged: true, acknowledged_at: '2026-12-13T05:15:00+00:00', acknowledged_by_name: 'Rahul Sharma', ack_note: 'Calling him now' } : {}), error: null };
      },
      async userId() { return '90000000-0000-4000-8000-0000000000f2'; },
      async rpcAsUser(_jwt, fn, args) { calls.push({ fn, args }); return { data: status(), error: null }; },
      logError() {},
    };
    return { gw, calls };
  }
  const now = () => new Date(T0 + 1000);

  it('device raise → raise_sos_for_device with the locations, answer read as ok', async () => {
    const { gw, calls } = gateway();
    const body = raiseBody({ clientSosId: CLIENT, raisedAt: '2026-12-13T10:41:00.000+05:30', batteryPct: 64, source: 'notification', locations: [loc(1, T0 - 60_000, 'trail'), loc(2, T0, 'sos_fix')] }, { device_id: DEV, secret: SECRET });
    const reply = await handleSos('POST', JSON.stringify(body), null, gw, createSosLimit(), now);
    expect(reply.status).toBe(200);
    const raise = calls.find((c) => c.fn === 'raise_sos_for_device');
    expect(raise?.args).toMatchObject({ p_client_sos_id: CLIENT, p_source: 'notification', p_battery: 64, p_raised_at: '2026-12-13T10:41:00.000+05:30' });
    // newest first
    expect((raise?.args.p_locations as SosLocation[]).map((l) => l.source)).toEqual(['sos_fix', 'trail']);
    const a = parseSosAnswer(reply.status, reply.body);
    expect(a).toMatchObject({ kind: 'ok', status: { sos_id: SOS, acknowledged: false } });
  });

  it('JWT update → add_sos_locations as the user; empty locations = status poll; acknowledgement read', async () => {
    const { gw, calls } = gateway();
    const jwtReply = await handleSos('POST', JSON.stringify(updateBody(SOS, [])), 'a.b.c', gw, createSosLimit(), now);
    expect(jwtReply.status).toBe(200);
    expect(calls.at(-1)).toEqual({ fn: 'add_sos_locations', args: { p_sos_id: SOS, p_locations: [] } });
    const dev = await handleSos('POST', JSON.stringify(updateBody(SOS, [loc(3, T0)], { device_id: DEV, secret: SECRET })), null, gw, createSosLimit(), now);
    expect(parseSosAnswer(dev.status, dev.body)).toEqual({
      kind: 'ok',
      status: { sos_id: SOS, acknowledged: true, acknowledged_at: '2026-12-13T05:15:00+00:00', acknowledged_by_name: 'Rahul Sharma', ack_note: 'Calling him now', stored: 2, rejected: 0 },
    });
  });

  it('at most 20 locations per request (the server refuses 21)', () => {
    const many = Array.from({ length: 25 }, (_, i) => loc(i, T0 - i * 60_000));
    expect((raiseBody({ clientSosId: CLIENT, raisedAt: 'x', batteryPct: null, source: 'app', locations: many }).locations as unknown[]).length).toBe(20);
    expect(raiseBody({ clientSosId: CLIENT, raisedAt: 'x', batteryPct: null, source: 'app', locations: [] })).not.toHaveProperty('battery_pct');
  });
});

describe('server answers', () => {
  it('maps the README table', () => {
    expect(parseSosAnswer(null, null)).toEqual({ kind: 'retry', retryMs: RETRY_MS });
    expect(parseSosAnswer(200, { ok: true })).toEqual({ kind: 'retry', retryMs: RETRY_MS });
    expect(parseSosAnswer(401, { ok: false, error: { code: 'unauthorized' } })).toEqual({ kind: 'reauth' });
    expect(parseSosAnswer(401, { ok: false, error: { code: 'device_unknown' } })).toEqual({ kind: 'blocked', reason: 'unauthorized' });
    expect(parseSosAnswer(403, { ok: false, error: { code: 'not_allowed' } })).toEqual({ kind: 'blocked', reason: 'forbidden' });
    expect(parseSosAnswer(404, { ok: false, error: { code: 'sos_unknown' } })).toEqual({ kind: 'unknown_sos' });
    expect(parseSosAnswer(400, null)).toEqual({ kind: 'bad_request' });
    expect(parseSosAnswer(413, null)).toEqual({ kind: 'bad_request' });
    expect(parseSosAnswer(429, null, 30)).toEqual({ kind: 'retry', retryMs: 30_000 });
    expect(parseSosAnswer(429, null, 3600)).toEqual({ kind: 'retry', retryMs: 60_000 });
    expect(parseSosAnswer(500, null)).toEqual({ kind: 'retry', retryMs: RETRY_MS });
  });
});

describe('SOS job: internet path', () => {
  it('raises at once, retries every 15 s until confirmed', () => {
    let j = job({ pending: [loc(1, T0)] });
    expect(planSos(j, T0, ON).send).toBe('raise');
    const s = startSend(j, T0);
    expect(s.kind).toBe('raise');
    expect(planSos(s.job, T0 + 1000, ON).send).toBeNull();
    j = applyAnswer(s.job, { kind: 'retry', retryMs: RETRY_MS }, T0 + 2000);
    expect(planSos(j, T0 + 16_000, ON).send).toBeNull();
    expect(planSos(j, T0 + 17_000, ON).send).toBe('raise');
  });

  it('confirmed: pending accepted, then polls every 60 s with update', () => {
    const s = startSend(job({ pending: [loc(1, T0)] }), T0);
    const j = applyAnswer(s.job, { kind: 'ok', status: { sos_id: SOS, acknowledged: false, acknowledged_at: null, acknowledged_by_name: null, ack_note: null, stored: 1, rejected: 0 } }, T0 + 1000);
    expect(j).toMatchObject({ sosId: SOS, confirmedAt: T0 + 1000, pending: [] });
    expect(planSos(j, T0 + 30_000, ON).send).toBeNull();
    expect(planSos(j, T0 + 1000 + POLL_MS, ON).send).toBe('update');
  });

  it('a fix while confirmed is sent at once; a fix taken during a request stays pending', () => {
    const confirmed = job({ sosId: SOS, confirmedAt: T0, nextSendAt: T0 + POLL_MS, lastSendAt: T0 });
    const j = finishFix(startFix(confirmed, T0 + 5000), loc(2, T0 + 5000), T0 + 6000);
    expect(planSos(j, T0 + 6000, ON).send).toBe('update');
    const inFlight = startSend(job({ sosId: SOS, confirmedAt: T0, pending: [loc(1, T0)] }), T0 + 1000).job;
    const withFix = finishFix(inFlight, loc(2, T0 + 2000), T0 + 2000);
    const after = applyAnswer(withFix, { kind: 'ok', status: { sos_id: SOS, acknowledged: false, acknowledged_at: null, acknowledged_by_name: null, ack_note: null, stored: 1, rejected: 0 } }, T0 + 3000);
    expect(after.pending.map((l) => l.client_point_id)).toEqual([loc(2, 0).client_point_id]);
    expect(after.nextSendAt).toBe(T0 + 3000);
  });

  it('acknowledged: everything stops', () => {
    const s = startSend(job({ sosId: SOS, confirmedAt: T0 }), T0);
    const j = applyAnswer(s.job, { kind: 'ok', status: { sos_id: SOS, acknowledged: true, acknowledged_at: '2026-12-13T05:15:00Z', acknowledged_by_name: 'Rahul', ack_note: 'Calling him now', stored: 0, rejected: 0 } }, T0 + 1000);
    expect(j.acknowledgedAt).toBe(Date.parse('2026-12-13T05:15:00Z'));
    expect(planSos(j, T0 + 10 * 60_000, { ...ON, online: false })).toEqual(NOTHING);
  });

  it('no network: no request; network back: at once', () => {
    const s = startSend(job(), T0);
    const j = applyAnswer(s.job, { kind: 'retry', retryMs: RETRY_MS }, T0 + 1000);
    expect(planSos(j, T0 + 20_000, { ...ON, online: false }).send).toBeNull();
    expect(planSos(onNetworkBack(j, T0 + 3000), T0 + 3000, ON).send).toBe('raise');
  });

  it('blocked (403 / device unknown) stops the internet path; 404 raises again; 400 drops the locations', () => {
    const s = startSend(job({ pending: [loc(1, T0)] }), T0);
    expect(planSos(applyAnswer(s.job, { kind: 'blocked', reason: 'forbidden' }, T0), T0 + 60_000, ON).send).toBeNull();
    const u = startSend(job({ sosId: SOS, confirmedAt: T0 }), T0);
    expect(planSos(applyAnswer(u.job, { kind: 'unknown_sos' }, T0), T0, ON).send).toBe('raise');
    expect(applyAnswer(s.job, { kind: 'bad_request' }, T0).pending).toEqual([]);
  });

  it('restore after an app kill: nothing in flight, send at once', () => {
    const inFlight = startSms(startSend(job(), T0).job, T0);
    const r = restoreJob(JSON.parse(JSON.stringify({ ...inFlight, nextSendAt: T0 + 60_000 })), T0 + 5000)!;
    expect(r).toMatchObject({ sendInFlight: false, smsInFlight: false, fixInFlight: false, nextSendAt: T0 + 5000, smsCount: 1 });
    expect(restoreJob({ nope: 1 }, T0)).toBeNull();
    expect(restoreJob(job(), T0 + 25 * 60 * 60_000)).toBeNull();
    expect(restoreJob(job({ acknowledgedAt: T0 + 1000 }), T0 + 25 * 60 * 60_000)).not.toBeNull();
  });
});

describe('SOS job: SMS path', () => {
  it('waits 20 s for the server, then sends an SMS by itself', () => {
    const j = startSend(job(), T0).job;
    expect(planSos(j, T0 + CONFIRM_WAIT_MS - 1, ON).sms).toBe(false);
    expect(planSos(j, T0 + CONFIRM_WAIT_MS, ON).sms).toBe(true);
  });

  it('no network at all: SMS at once', () => {
    expect(planSos(job(), T0, { ...ON, online: false }).sms).toBe(true);
    expect(planSos(job({ blocked: 'unauthorized' }), T0, ON).sms).toBe(true);
  });

  it('failed SMS: again every 60 s, at most 3; a sent SMS is not repeated', () => {
    let j = startSms(job(), T0);
    expect(planSos(j, T0 + 1000, { ...ON, online: false }).sms).toBe(false); // in flight
    j = finishSms(j, 'failed', T0 + 5000);
    expect(planSos(j, T0 + SMS_RETRY_MS - 1, { ...ON, online: false }).sms).toBe(false);
    expect(planSos(j, T0 + SMS_RETRY_MS, { ...ON, online: false }).sms).toBe(true);
    j = finishSms(startSms(j, T0 + SMS_RETRY_MS), 'failed', T0 + SMS_RETRY_MS + 1);
    j = finishSms(startSms(j, T0 + 2 * SMS_RETRY_MS), 'failed', T0 + 2 * SMS_RETRY_MS + 1);
    expect(j.smsCount).toBe(MAX_SMS);
    expect(planSos(j, T0 + 10 * SMS_RETRY_MS, { ...ON, online: false }).sms).toBe(false);
    const sent = finishSms(startSms(job(), T0), 'sent', T0 + 3000);
    expect(sent.smsSentAt).toBe(T0 + 3000);
    expect(planSos(sent, T0 + 5 * SMS_RETRY_MS, { ...ON, online: false }).sms).toBe(false);
  });

  it('no SMS once the server confirmed, or with the SMS backup off', () => {
    expect(planSos(job({ confirmedAt: T0, sosId: SOS }), T0 + 60_000, { ...ON, online: false }).sms).toBe(false);
    for (const smsBackup of ['no_number', 'no_permission', 'unavailable'] as const) {
      expect(planSos(job(), T0 + 60_000, { ...ON, online: false, smsBackup }).sms).toBe(false);
    }
  });

  it('internet keeps trying in parallel after the SMS', () => {
    const j = applyAnswer(startSend(finishSms(startSms(job(), T0), 'sent', T0), T0).job, { kind: 'retry', retryMs: RETRY_MS }, T0 + 1000);
    expect(planSos(j, T0 + 16_000, ON).send).toBe('raise');
  });
});

describe('SOS job: fixes (off duty, app open)', () => {
  it('a fix at once and every minute, only while the app is open', () => {
    expect(planSos(job(), T0, ON).fix).toBe(true);
    const j = startFix(job(), T0);
    expect(planSos(j, T0 + 1000, ON).fix).toBe(false);
    const done = finishFix(j, null, T0 + 20_000);
    expect(planSos(done, T0 + FIX_EVERY_MS - 1, ON).fix).toBe(false);
    expect(planSos(done, T0 + FIX_EVERY_MS, ON).fix).toBe(true);
    expect(planSos(done, T0 + FIX_EVERY_MS, { ...ON, appActive: false }).fix).toBe(false);
  });

  it('keeps the newest 20 locations; the newest fix feeds the SMS body', () => {
    let j = job();
    for (let i = 0; i < 25; i += 1) j = finishFix(startFix(j, T0 + i * 60_000), loc(i, T0 + i * 60_000), T0 + i * 60_000);
    expect(j.pending).toHaveLength(20);
    expect(j.pending[0]?.client_point_id).toBe(loc(24, 0).client_point_id);
    expect(j.lastFix).toMatchObject({ lat: 18.52043, lon: 73.85674, accuracy_m: 12, at: T0 + 24 * 60_000 });
  });

  it('sosLocation: server format with offset; unusable coordinates → null', () => {
    expect(loc(1, T0)).toEqual({
      client_point_id: '90100000-0000-4000-8000-000000000001', source: 'update', recorded_at: '2026-12-13T10:41:00.000+05:30',
      lat: 18.52043, lon: 73.85674, accuracy_m: 12, mocked: false, battery_pct: 64,
    });
    expect(sosLocation({ id: 'x', source: 'update', at: T0, offsetMinutes: 0, lat: NaN, lon: 1 })).toBeNull();
  });
});

describe('status words', () => {
  it('phases', () => {
    expect(sosPhase(snap(), T0 + 1000, true)).toBe('sending');
    expect(sosPhase(snap(), T0 + 1000, false)).toBe('not_sent');
    expect(sosPhase(snap({ smsInFlight: true }), T0 + 1000, false)).toBe('sending');
    expect(sosPhase(snap(), T0 + CONFIRM_WAIT_MS, true)).toBe('not_sent');
    expect(sosPhase(snap({ smsSentAt: T0 + 2000 }), T0 + CONFIRM_WAIT_MS, false)).toBe('sms_sent');
    expect(sosPhase(snap({ confirmedAt: T0 + 1000, smsSentAt: T0 }), T0 + 60_000, true)).toBe('sent');
    expect(sosPhase(snap({ confirmedAt: T0, acknowledgedAt: T0 + 4 * 60_000 }), T0 + 5 * 60_000, true)).toBe('acknowledged');
  });

  it('the spec words', () => {
    const s = { acknowledgedByName: 'Rahul', ackNote: 'Calling him now', smsBackup: 'on' } as const;
    expect(sosTexts('sent', s)).toEqual({ title: 'SOS sent · office phones are ringing', body: 'Waiting for an orchestrator' });
    expect(sosTexts('sms_sent', s)).toEqual({ title: 'SOS sent by SMS', body: 'Trying the internet too' });
    expect(sosTexts('not_sent', s)).toEqual({ title: 'SOS not sent yet · no signal', body: 'Trying again' });
    expect(sosTexts('not_sent', { ...s, smsBackup: 'no_permission' }).body).toBe('Trying again · SMS backup off');
    expect(sosTexts('acknowledged', s)).toEqual({ title: 'SOS acknowledged by Rahul', body: 'Calling him now' });
    expect(sosTexts('acknowledged', { ...s, acknowledgedByName: null, ackNote: '  ' })).toEqual({ title: 'SOS acknowledged', body: 'The office has your SOS.' });
  });

  it('view: tone and time line', () => {
    const v = sosView(snap({ confirmedAt: T0 + 1000 }), T0 + 60_000, true);
    expect(v).toMatchObject({ phase: 'sent', tone: 'alert', time: 'Sent 10:41' });
    const a = sosView(snap({ confirmedAt: T0, acknowledgedAt: T0 + 4 * 60_000, acknowledgedByName: 'Rahul' }), T0 + 5 * 60_000, true);
    expect(a).toMatchObject({ tone: 'done', time: 'Sent 10:41 · Acknowledged 10:45' });
    expect(smsBackupHint('no_permission')).toMatch(/SMS backup off/);
    expect(smsBackupHint('no_number')).toBeNull();
  });
});

describe('native status bridge', () => {
  it('reads the native map; no SOS → null', () => {
    expect(parseNativeSos(null)).toBeNull();
    expect(parseNativeSos({ exists: false })).toBeNull();
    const s = parseNativeSos({
      exists: true, clientSosId: CLIENT, sosId: SOS, raisedAt: T0, confirmedAt: T0 + 900, acknowledgedAt: '2026-12-13T05:15:00.123456+00:00',
      acknowledgedByName: 'Rahul', ackNote: 'Calling him now', smsCount: 1, smsSentAt: null, smsInFlight: false, smsBackup: 'no_permission',
      lastFixAt: T0 + 30_000, blocked: null,
    });
    expect(s).toMatchObject({ via: 'native', acknowledgedAt: Date.parse('2026-12-13T05:15:00.123Z'), smsBackup: 'no_permission', smsCount: 1 });
    expect(parseNativeSos({ exists: true, clientSosId: CLIENT, raisedAt: T0, smsBackup: 'weird' })?.smsBackup).toBe('unavailable');
  });

  it('pickSos: an open SOS first, the native one when both are open, else the newest', () => {
    const n = { ...snap(), via: 'native' as const };
    const a = snap({ raisedAt: T0 + 1000 });
    const acked = (s: SosSnapshot) => ({ ...s, acknowledgedAt: T0 + 2000 });
    expect(pickSos(n, null)).toBe(n);
    expect(pickSos(null, a)).toBe(a);
    expect(pickSos(n, a)).toBe(n);
    expect(pickSos(acked(n), a)).toBe(a);
    expect(pickSos(acked(n), acked(a))).toEqual(acked(a));
    expect(sosIsOpen(null)).toBe(false);
  });
});

describe('Start duty asks for SMS (D90)', () => {
  const deps = (o: Partial<StartDeps> = {}): StartDeps => ({
    locationPermission: async () => ({ granted: true, canAskAgain: true }),
    requestLocationPermission: async () => true,
    notificationsGranted: async () => true,
    requestNotifications: async () => true,
    locationServicesOn: async () => true,
    enableLocationServices: async () => true,
    start: async () => {},
    ...o,
  });

  it('refused: duty still starts, "SMS backup off"', async () => {
    expect(await runStartDuty(deps({ smsPermission: async () => false }))).toMatchObject({ started: true, smsBackupOff: true });
    expect(await runStartDuty(deps({ smsPermission: async () => { throw new Error('x'); } }))).toMatchObject({ started: true, smsBackupOff: true });
  });

  it('granted, or no SOS number (not asked): no warning', async () => {
    expect(await runStartDuty(deps({ smsPermission: async () => true }))).toMatchObject({ started: true, smsBackupOff: false });
    expect(await runStartDuty(deps())).not.toHaveProperty('smsBackupOff');
  });

  it('not asked when duty cannot start (no location permission)', async () => {
    let asked = false;
    const r = await runStartDuty(deps({
      locationPermission: async () => ({ granted: false, canAskAgain: false }), smsPermission: async () => { asked = true; return true; },
    }));
    expect(r.blocked).toBe('permission');
    expect(asked).toBe(false);
    expect(SMS_OFF_WARNING).toMatch(/SMS backup off/);
  });
});

describe('SOS SMS numbers (decision 11)', () => {
  it('reads sos_sms_numbers() rows: slot order, valid E.164 only, no duplicates, at most 2', () => {
    expect(parseSmsNumbers([
      { slot: 2, e164: '+919999900002', label: 'B' },
      { slot: 1, e164: '+919999900001', label: 'A' },
    ])).toEqual(['+919999900001', '+919999900002']);
    expect(parseSmsNumbers([
      { slot: 1, e164: '9999900001' }, { slot: 2, e164: '+919999900002' }, { slot: 3, e164: '+919999900002' },
    ])).toEqual(['+919999900002']);
    expect(parseSmsNumbers([
      { slot: 1, e164: '+919999900001' }, { slot: 2, e164: '+919999900002' }, { slot: 3, e164: '+919999900003' },
    ])).toHaveLength(2);
    expect(parseSmsNumbers([])).toEqual([]);
    expect(parseSmsNumbers(null)).toBeNull();
    expect(parseSmsNumbers({ e164: '+919999900001' })).toBeNull();
  });

  it('cache round trip; unreadable cache is nothing', () => {
    const raw = encodeNumbersCache(['+919999900001', '+919999900002', '+919999900003'], T0);
    expect(decodeNumbersCache(raw)).toEqual({ numbers: ['+919999900001', '+919999900002'], at: T0 });
    expect(decodeNumbersCache(encodeNumbersCache([], T0))).toEqual({ numbers: [], at: T0 });
    expect(decodeNumbersCache('not json')).toBeNull();
    expect(decodeNumbersCache(null)).toBeNull();
  });

  it('cached server numbers win; the build-time number only when nothing is cached', () => {
    expect(effectiveSmsNumbers(['+919999900001', '+919999900002'], '+919999900009')).toEqual(['+919999900001', '+919999900002']);
    expect(effectiveSmsNumbers([], '+919999900009')).toEqual(['+919999900009']);
    expect(effectiveSmsNumbers(null, ' +919999900009 ')).toEqual(['+919999900009']);
    expect(effectiveSmsNumbers(null, '')).toEqual([]);
  });

  it('a round counts as sent when one number was taken by the network', () => {
    expect(roundResult(['failed', 'sent'])).toBe('sent');
    expect(roundResult(['sent'])).toBe('sent');
    expect(roundResult(['failed', 'failed'])).toBe('failed');
    expect(roundResult(['no_permission', 'no_permission'])).toBe('no_permission');
    expect(roundResult(['unavailable', 'failed'])).toBe('failed');
    expect(roundResult([])).toBe('failed');
    // the job treats a sent round like one sent SMS: no further rounds
    const j = finishSms(startSms(job(), T0 + CONFIRM_WAIT_MS), roundResult(['failed', 'sent']), T0 + CONFIRM_WAIT_MS + 3_000);
    expect(j.smsSentAt).not.toBeNull();
    expect(planSos(j, T0 + 5 * 60_000, { ...ON, online: false }).sms).toBe(false);
  });

  it('the screens say where the SMS goes only as a count', () => {
    expect(smsBackupLine('on', 2)).toBe('SMS backup on (2 numbers)');
    expect(smsBackupLine('on', 1)).toBe('SMS backup on (1 number)');
    expect(smsBackupLine('on', 0)).toBeNull();
    expect(smsBackupLine('no_permission', 2)).toBeNull();
    expect(smsBackupHint('no_permission')).toMatch(/^SMS backup off/);
  });
});
