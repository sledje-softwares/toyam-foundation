// location-trail edge function (D89): request flow against a fake gateway (device check, batch caps, per-device
// rate limit, answers). Lives here because this workspace runs the Node tests for supabase/functions/_shared.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createDeviceLimit, DEVICE_CALLS_PER_MINUTE, type Gateway, handleLocationTrail, MAX_BODY_BYTES, MAX_POINTS, parseRequest,
} from '../../../supabase/functions/_shared/location-trail/handler.ts';

const DEV = '89000000-0000-4000-8000-000000000001';
const PROFILE = '89000000-0000-4000-8000-0000000000f1';
const SECRET = 'ab'.repeat(32);
const NOW = () => new Date('2026-12-11T10:00:00Z');
const point = (n: number) => ({
  client_point_id: `89100000-0000-4000-8000-${String(n).padStart(12, '0')}`, kind: 'fix',
  recorded_at: '2026-12-11T15:20:00.000+05:30', lat: 18.52043, lon: 73.85674, accuracy_m: 12.5, mocked: false, battery_pct: 64,
});

type Result = { data: unknown; error: { code?: string; message?: string } | null };
function fakeGateway(results: Partial<Record<string, Result>> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const gw: Gateway = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (results[fn]) return results[fn]!;
      if (fn === 'location_device_check') return { data: [{ result: 'ok', profile_id: PROFILE, retry_after_seconds: null }], error: null };
      if (fn === 'record_location_points') {
        const pts = args.p_points as { client_point_id: string }[];
        return { data: { accepted: pts.map((p) => p.client_point_id), rejected: 0, stored: pts.length }, error: null };
      }
      return { data: null, error: { code: 'XX000', message: 'unexpected' } };
    },
    logError(msg) {
      logs.push(msg);
    },
  };
  return { gw, calls, logs };
}
const post = (gw: Gateway, body: unknown, limit = createDeviceLimit()) =>
  handleLocationTrail('POST', typeof body === 'string' ? body : JSON.stringify(body), gw, limit, NOW);

describe('location-trail: request shape', () => {
  it('needs a UUID device id, a 64-hex secret and a points array of at most 500', () => {
    assert.equal(parseRequest({ device_id: 'x', secret: SECRET, points: [] }).ok, false);
    assert.equal(parseRequest({ device_id: DEV, secret: 'short', points: [] }).ok, false);
    assert.equal(parseRequest({ device_id: DEV, secret: SECRET.toUpperCase(), points: [] }).ok, false);
    assert.equal(parseRequest({ device_id: DEV, secret: SECRET, points: {} }).ok, false);
    assert.equal(parseRequest({ device_id: DEV, secret: SECRET, points: Array(MAX_POINTS + 1).fill({}) }).ok, false);
    assert.equal(parseRequest([]).ok, false);
    const ok = parseRequest({ device_id: DEV.toUpperCase(), secret: SECRET, points: [point(1)] });
    assert.ok(ok.ok);
    if (ok.ok) assert.equal(ok.value.device_id, DEV);
  });

  it('answers 405 to anything but POST, 400 to bad JSON', async () => {
    const { gw, calls } = fakeGateway();
    assert.equal((await handleLocationTrail('GET', '', gw, createDeviceLimit(), NOW)).status, 405);
    const r = await post(gw, '{not json');
    assert.equal(r.status, 400);
    assert.deepEqual((r.body.error as { code: string }).code, 'invalid_body');
    assert.equal(calls.length, 0);
  });

  it('refuses a body over 256 KB before parsing it (413)', async () => {
    const { gw, calls } = fakeGateway();
    const big = JSON.stringify({ device_id: DEV, secret: SECRET, points: [{ pad: 'x'.repeat(MAX_BODY_BYTES) }] });
    const r = await post(gw, big);
    assert.equal(r.status, 413);
    assert.equal(calls.length, 0);
  });

  it('counts the body in UTF-8 bytes, not characters', async () => {
    const { gw } = fakeGateway();
    // 100k three-byte characters: under the cap in characters, over it in bytes
    const big = JSON.stringify({ device_id: DEV, secret: SECRET, points: [], pad: 'ह'.repeat(100_000) });
    assert.ok(big.length < MAX_BODY_BYTES);
    assert.equal((await post(gw, big)).status, 413);
  });

  it('refuses more than 500 points (400) without touching the database', async () => {
    const { gw, calls } = fakeGateway();
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: Array.from({ length: 501 }, (_, i) => ({ client_point_id: String(i) })) });
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });
});

describe('location-trail: device credential', () => {
  it('stores the points and answers the accepted ids', async () => {
    const { gw, calls } = fakeGateway();
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [point(1), point(2)] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, accepted: [point(1).client_point_id, point(2).client_point_id], rejected: 0 });
    assert.deepEqual(calls.map((c) => c.fn), ['location_device_check', 'record_location_points']);
    assert.deepEqual(calls[0].args, { p_device_id: DEV, p_secret: SECRET });
    assert.equal(calls[1].args.p_profile_id, PROFILE);
    assert.equal(calls[1].args.p_device_id, DEV);
    assert.deepEqual(calls[1].args.p_points, [point(1), point(2)]);
  });

  it('passes the rejected count through', async () => {
    const { gw } = fakeGateway({
      record_location_points: { data: { accepted: ['a', 'b', 3], rejected: 2, stored: 0 }, error: null },
    });
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [point(1), point(2)] });
    assert.deepEqual(r.body, { ok: true, accepted: ['a', 'b'], rejected: 2 });
  });

  it('an empty batch only checks the credential', async () => {
    const { gw, calls } = fakeGateway();
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, accepted: [], rejected: 0 });
    assert.deepEqual(calls.map((c) => c.fn), ['location_device_check']);
  });

  it('401 for an unknown device or wrong secret, 403 for an inactive user or another role', async () => {
    for (const [result, status, code] of [['device_unknown', 401, 'device_unknown'], ['not_allowed', 403, 'not_allowed']] as const) {
      const { gw, calls } = fakeGateway({ location_device_check: { data: [{ result, profile_id: null, retry_after_seconds: null }], error: null } });
      const r = await post(gw, { device_id: DEV, secret: SECRET, points: [point(1)] });
      assert.equal(r.status, status);
      assert.equal((r.body.error as { code: string }).code, code);
      assert.equal(calls.length, 1, 'nothing is stored');
    }
  });

  it('429 with Retry-After for a locked or rate-limited device', async () => {
    const locked = fakeGateway({ location_device_check: { data: [{ result: 'device_locked', profile_id: null, retry_after_seconds: 1800 }], error: null } });
    const r1 = await post(locked.gw, { device_id: DEV, secret: SECRET, points: [] });
    assert.equal(r1.status, 429);
    assert.equal(r1.retryAfter, 1800);
    const limited = fakeGateway({ location_device_check: { data: [{ result: 'rate_limited', profile_id: null, retry_after_seconds: null }], error: null } });
    const r2 = await post(limited.gw, { device_id: DEV, secret: SECRET, points: [] });
    assert.equal(r2.status, 429);
    assert.equal(r2.retryAfter, 60);
  });

  it('403 when the device loses its right between the check and the insert (42501)', async () => {
    const { gw } = fakeGateway({ record_location_points: { data: null, error: { code: '42501', message: 'This device cannot send locations' } } });
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [point(1)] });
    assert.equal(r.status, 403);
  });

  it('500 on a database failure, logged without the secret', async () => {
    const { gw, logs } = fakeGateway({ location_device_check: { data: null, error: { code: '08006', message: `connection lost ${SECRET}` } } });
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [point(1)] });
    assert.equal(r.status, 500);
    assert.equal(logs.length, 1);
    assert.ok(!logs.some((l) => l.includes(SECRET)), 'the secret is never logged');
    assert.ok(!JSON.stringify(r.body).includes(SECRET), 'nor answered');
  });

  it('500 when the check says ok without a profile', async () => {
    const { gw } = fakeGateway({ location_device_check: { data: [{ result: 'ok', profile_id: null }], error: null } });
    assert.equal((await post(gw, { device_id: DEV, secret: SECRET, points: [point(1)] })).status, 500);
  });
});

describe('location-trail: per-device rate limit', () => {
  it(`allows ${DEVICE_CALLS_PER_MINUTE} requests a minute per device, then 429 before the database`, async () => {
    const { gw, calls } = fakeGateway();
    const limit = createDeviceLimit();
    for (let i = 0; i < DEVICE_CALLS_PER_MINUTE; i++) {
      assert.equal((await post(gw, { device_id: DEV, secret: SECRET, points: [] }, limit)).status, 200);
    }
    const before = calls.length;
    const r = await post(gw, { device_id: DEV, secret: SECRET, points: [] }, limit);
    assert.equal(r.status, 429);
    assert.ok((r.retryAfter ?? 0) >= 1);
    assert.equal(calls.length, before);
    // another device is not affected
    const other = await post(gw, { device_id: '89000000-0000-4000-8000-000000000002', secret: SECRET, points: [] }, limit);
    assert.equal(other.status, 200);
  });
});
