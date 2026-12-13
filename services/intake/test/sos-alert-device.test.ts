// alert-device edge function (D90): Toyam Alert phones poll the SOS state / send a new FCM token with the alert
// device credential. Request flow against a fake gateway.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALERT_CALLS_PER_MINUTE, type AlertDeviceGateway, createAlertDeviceLimit, handleAlertDevice, parseAlertDeviceRequest, validFcmToken,
} from '../../../supabase/functions/_shared/sos/alert-device.ts';

const DEV = '90200000-0000-4000-8000-000000000001';
const SECRET = 'ef'.repeat(32);
const TOKEN = 'dGVzdC10b2tlbg:APA91bH-fake_token-0123456789';
const NOW = () => new Date('2026-12-13T05:00:00Z');
const SOS_ROW = {
  sos_id: '90200000-0000-4000-8000-00000000a001', fe_name: 'Feroz Khan', fe_phone: '919800000001', raised_at: 't', received_at: 't',
  acknowledged: false, acknowledged_at: null, acknowledged_by_name: null, ack_note: null,
  latest: { lat: 18.5, lon: 73.8, accuracy_m: 10, mocked: false, recorded_at: 't', source: 'sos_fix' },
};

type Result = { data: unknown; error: { code?: string; message?: string } | null };
function fake(results: Partial<Record<string, Result>> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const gw: AlertDeviceGateway = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (results[fn]) return results[fn]!;
      if (fn === 'alert_device_state') return { data: { result: 'ok', sos: [SOS_ROW] }, error: null };
      if (fn === 'alert_device_token') return { data: { result: 'ok' }, error: null };
      return { data: null, error: { code: 'XX000' } };
    },
    logError(msg) {
      logs.push(msg);
    },
  };
  return { gw, calls, logs };
}
const post = (gw: AlertDeviceGateway, body: unknown, limit = createAlertDeviceLimit()) =>
  handleAlertDevice('POST', typeof body === 'string' ? body : JSON.stringify(body), gw, limit, NOW);
const code = (r: { body: Record<string, unknown> }) => (r.body.error as { code: string } | undefined)?.code;

describe('alert-device: request shape', () => {
  it('state needs device_id + secret; token also a valid fcm_token', () => {
    assert.ok(parseAlertDeviceRequest({ action: 'state', device_id: DEV, secret: SECRET }).ok);
    assert.equal(parseAlertDeviceRequest({ action: 'ring', device_id: DEV, secret: SECRET }).ok, false);
    assert.equal(parseAlertDeviceRequest({ action: 'state', device_id: 'x', secret: SECRET }).ok, false);
    assert.equal(parseAlertDeviceRequest({ action: 'state', device_id: DEV, secret: 'short' }).ok, false);
    assert.equal(parseAlertDeviceRequest({ action: 'token', device_id: DEV, secret: SECRET }).ok, false);
    assert.ok(parseAlertDeviceRequest({ action: 'token', device_id: DEV, secret: SECRET, fcm_token: TOKEN }).ok);
  });

  it('a token is 16-4096 characters without whitespace or control characters (same rule as SQL)', () => {
    assert.ok(validFcmToken(TOKEN));
    assert.equal(validFcmToken('short'), false);
    assert.equal(validFcmToken('a'.repeat(4097)), false);
    assert.equal(validFcmToken('token with spaces in it'), false);
    assert.equal(validFcmToken('token-with-newline\n-0123'), false);
    assert.equal(validFcmToken(12345678901234567), false);
  });

  it('405 / 400 / 413 before the database', async () => {
    const { gw, calls } = fake();
    assert.equal((await handleAlertDevice('GET', '', gw, createAlertDeviceLimit(), NOW)).status, 405);
    assert.equal(code(await post(gw, 'not json')), 'invalid_body');
    assert.equal((await post(gw, { action: 'state', device_id: DEV, secret: SECRET, pad: 'x'.repeat(17_000) })).status, 413);
    assert.equal(calls.length, 0);
  });
});

describe('alert-device: answers', () => {
  it('state: 200 with the SOS list from alert_device_state', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, { action: 'state', device_id: DEV.toUpperCase(), secret: SECRET });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, sos: [SOS_ROW] });
    assert.deepEqual(calls, [{ fn: 'alert_device_state', args: { p_device_id: DEV, p_secret: SECRET } }]);
  });

  it('token: 200 after alert_device_token', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, { action: 'token', device_id: DEV, secret: SECRET, fcm_token: TOKEN });
    assert.deepEqual([r.status, r.body], [200, { ok: true }]);
    assert.deepEqual(calls[0].args, { p_device_id: DEV, p_secret: SECRET, p_fcm_token: TOKEN });
  });

  it('maps credential results: device_unknown 401, not_allowed 403, locked / limited 429 with Retry-After', async () => {
    const cases: [string, number, number | undefined][] = [
      ['device_unknown', 401, undefined], ['not_allowed', 403, undefined], ['device_locked', 429, 3600], ['rate_limited', 429, 42],
    ];
    for (const [result, st, retry] of cases) {
      const { gw } = fake({ alert_device_state: { data: { result, retry_after_seconds: result === 'rate_limited' ? 42 : null }, error: null } });
      const r = await post(gw, { action: 'state', device_id: DEV, secret: SECRET });
      assert.equal(r.status, st, result);
      assert.equal(code(r), result);
      assert.equal(r.retryAfter, retry);
    }
  });

  it('22023 from the token RPC is 400; any other failure 500, logged without the secret or token', async () => {
    const a = fake({ alert_device_token: { data: null, error: { code: '22023' } } });
    assert.equal((await post(a.gw, { action: 'token', device_id: DEV, secret: SECRET, fcm_token: TOKEN })).status, 400);
    const b = fake({ alert_device_token: { data: null, error: { code: '08006', message: `${SECRET} ${TOKEN}` } } });
    const r = await post(b.gw, { action: 'token', device_id: DEV, secret: SECRET, fcm_token: TOKEN });
    assert.equal(r.status, 500);
    assert.ok(!b.logs.some((l) => l.includes(SECRET) || l.includes(TOKEN)));
    const c = fake({ alert_device_state: { data: { result: 'weird' }, error: null } });
    assert.equal((await post(c.gw, { action: 'state', device_id: DEV, secret: SECRET })).status, 500);
    assert.equal(c.logs.length, 1);
  });

  it(`${ALERT_CALLS_PER_MINUTE} requests a minute per device, then 429 before the database`, async () => {
    const { gw, calls } = fake();
    const limit = createAlertDeviceLimit();
    for (let i = 0; i < ALERT_CALLS_PER_MINUTE; i++) {
      assert.equal((await post(gw, { action: 'state', device_id: DEV, secret: SECRET }, limit)).status, 200);
    }
    const before = calls.length;
    assert.equal((await post(gw, { action: 'state', device_id: DEV, secret: SECRET }, limit)).status, 429);
    assert.equal(calls.length, before);
  });
});
