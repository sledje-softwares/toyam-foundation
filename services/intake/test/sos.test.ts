// sos edge function (D90): request flow against a fake gateway — both auth paths (device credential, field user's
// JWT), request shape, body / location caps, per-device rate limit, error mapping, status answer.
// Lives here because this workspace runs the Node tests for supabase/functions/_shared.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CALLS_PER_MINUTE, createSosLimit, handleSos, MAX_BODY_BYTES, MAX_LOCATIONS, parseCredential, parseSosRequest, type SosGateway,
} from '../../../supabase/functions/_shared/sos/handler.ts';

const DEV = '90000000-0000-4000-8000-000000000001';
const PROFILE = '90000000-0000-4000-8000-0000000000f1';
const USER = '90000000-0000-4000-8000-0000000000f2';
const SOS = '90000000-0000-4000-8000-00000000a005';
const CLIENT = '90000000-0000-4000-8000-00000000c001';
const SECRET = 'cd'.repeat(32);
const JWT = 'header.payload.signature';
const NOW = () => new Date('2026-12-13T05:00:00Z');
const loc = (n: number) => ({
  client_point_id: `90100000-0000-4000-8000-${String(n).padStart(12, '0')}`, source: 'sos_fix',
  recorded_at: '2026-12-13T10:30:00+05:30', lat: 18.52, lon: 73.85, accuracy_m: 9, mocked: false,
});
const status = (extra: Record<string, unknown> = {}) => ({
  sos_id: SOS, raised_at: '2026-12-13T05:00:00+00:00', received_at: '2026-12-13T05:00:01+00:00', acknowledged: false,
  acknowledged_at: null, acknowledged_by_name: null, ack_note: null, stored: 1, rejected: 0, ...extra,
});

type Result = { data: unknown; error: { code?: string; message?: string } | null };
function fake(results: Partial<Record<string, Result>> = {}, user: string | null = USER) {
  const calls: { as: 'service' | 'user'; fn: string; args: Record<string, unknown>; jwt?: string }[] = [];
  const logs: string[] = [];
  const answer = (fn: string): Result => {
    if (results[fn]) return results[fn]!;
    if (fn === 'location_device_check') return { data: [{ result: 'ok', profile_id: PROFILE, retry_after_seconds: null }], error: null };
    if (fn.startsWith('raise_sos')) return { data: status({ created: true, joined: false }), error: null };
    if (fn.startsWith('add_sos_locations')) return { data: status(), error: null };
    return { data: null, error: { code: 'XX000', message: 'unexpected' } };
  };
  const gw: SosGateway = {
    async rpc(fn, args) {
      calls.push({ as: 'service', fn, args });
      return answer(fn);
    },
    async userId(jwt) {
      calls.push({ as: 'service', fn: 'getUser', args: {}, jwt });
      return user;
    },
    async rpcAsUser(jwt, fn, args) {
      calls.push({ as: 'user', fn, args, jwt });
      return answer(fn);
    },
    logError(msg) {
      logs.push(msg);
    },
  };
  return { gw, calls, logs };
}
const post = (gw: SosGateway, body: unknown, bearer: string | null = null, limit = createSosLimit()) =>
  handleSos('POST', typeof body === 'string' ? body : JSON.stringify(body), bearer, gw, limit, NOW);
const raise = (extra: Record<string, unknown> = {}) => ({ action: 'raise', client_sos_id: CLIENT, source: 'notification', raised_at: '2026-12-13T10:30:00+05:30', battery_pct: 64, locations: [loc(1)], ...extra });
const devRaise = (extra: Record<string, unknown> = {}) => raise({ device_id: DEV, secret: SECRET, ...extra });
const code = (r: { body: Record<string, unknown> }) => (r.body.error as { code: string } | undefined)?.code;

describe('sos: request shape', () => {
  it('raise needs a UUID client_sos_id and source notification | app', () => {
    assert.equal(parseSosRequest({ action: 'raise', client_sos_id: 'x', source: 'app' }).ok, false);
    assert.equal(parseSosRequest({ action: 'raise', client_sos_id: CLIENT, source: 'sms' }).ok, false);
    assert.equal(parseSosRequest({ action: 'raise', client_sos_id: CLIENT }).ok, false);
    const ok = parseSosRequest({ action: 'raise', client_sos_id: CLIENT.toUpperCase(), source: 'app' });
    assert.ok(ok.ok);
    if (ok.ok) assert.deepEqual(ok.value, { action: 'raise', client_sos_id: CLIENT, raised_at: null, battery_pct: null, source: 'app', locations: [] });
  });

  it('never refuses a raise for a bad clock or battery value: they become null', () => {
    for (const [raised_at, battery_pct] of [['yesterday', -1], ['2026-12-13 10:00:00', 101], [12345, 'full'], ['2026-13-45T99:99:00Z', Number.NaN]]) {
      const r = parseSosRequest({ action: 'raise', client_sos_id: CLIENT, source: 'app', raised_at, battery_pct });
      assert.ok(r.ok);
      if (r.ok && r.value.action === 'raise') {
        assert.equal(r.value.raised_at, null);
        assert.equal(r.value.battery_pct, null);
      }
    }
    const r = parseSosRequest({ action: 'raise', client_sos_id: CLIENT, source: 'app', raised_at: '2026-12-13T10:30:00.5+05:30', battery_pct: 63.6 });
    assert.ok(r.ok && r.value.action === 'raise' && r.value.raised_at === '2026-12-13T10:30:00.5+05:30' && r.value.battery_pct === 64);
  });

  it('update needs a UUID sos_id; action must be raise or update', () => {
    assert.equal(parseSosRequest({ action: 'update', sos_id: 'nope' }).ok, false);
    assert.equal(parseSosRequest({ action: 'cancel', sos_id: SOS }).ok, false);
    assert.equal(parseSosRequest({ sos_id: SOS }).ok, false);
    const ok = parseSosRequest({ action: 'update', sos_id: SOS });
    assert.ok(ok.ok && ok.value.action === 'update' && ok.value.locations.length === 0);
  });

  it(`locations: an array of at most ${MAX_LOCATIONS}`, () => {
    assert.equal(parseSosRequest({ action: 'update', sos_id: SOS, locations: {} }).ok, false);
    assert.equal(parseSosRequest({ action: 'update', sos_id: SOS, locations: Array(MAX_LOCATIONS + 1).fill(loc(1)) }).ok, false);
    assert.ok(parseSosRequest({ action: 'update', sos_id: SOS, locations: Array(MAX_LOCATIONS).fill(loc(1)) }).ok);
    assert.ok(parseSosRequest({ action: 'update', sos_id: SOS, locations: null }).ok);
  });

  it('credential: both device_id and secret, or neither', () => {
    assert.deepEqual(parseCredential({}), { ok: true, value: { kind: 'none' } });
    assert.equal(parseCredential({ device_id: DEV }).ok, false);
    assert.equal(parseCredential({ secret: SECRET }).ok, false);
    assert.equal(parseCredential({ device_id: DEV, secret: SECRET.toUpperCase() }).ok, false);
    assert.equal(parseCredential({ device_id: 'x', secret: SECRET }).ok, false);
  });

  it('405 to anything but POST, 400 to bad JSON or a non-object, 413 over 64 KB (UTF-8 bytes)', async () => {
    const { gw, calls } = fake();
    assert.equal((await handleSos('GET', '', null, gw, createSosLimit(), NOW)).status, 405);
    assert.equal(code(await post(gw, '{nope')), 'invalid_body');
    assert.equal(code(await post(gw, '[]')), 'invalid_body');
    const big = JSON.stringify({ ...devRaise(), pad: 'ह'.repeat(25_000) });
    assert.ok(big.length < MAX_BODY_BYTES);
    assert.equal((await post(gw, big)).status, 413);
    assert.equal(calls.length, 0, 'nothing reaches the database');
  });

  it('21 locations: 400 before the database', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, devRaise({ locations: Array.from({ length: 21 }, (_, i) => loc(i)) }));
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });
});

describe('sos: device credential path', () => {
  it('raise: checks the device, then raise_sos_for_device with the profile; answers the flat status', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, devRaise());
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, ...status(), created: true, joined: false });
    assert.deepEqual(calls.map((c) => `${c.as}:${c.fn}`), ['service:location_device_check', 'service:raise_sos_for_device']);
    assert.deepEqual(calls[0].args, { p_device_id: DEV, p_secret: SECRET });
    assert.deepEqual(calls[1].args, {
      p_profile_id: PROFILE, p_device_id: DEV, p_client_sos_id: CLIENT, p_raised_at: '2026-12-13T10:30:00+05:30',
      p_battery: 64, p_source: 'notification', p_locations: [loc(1)],
    });
  });

  it('update: add_sos_locations_for_device; the answer carries the acknowledgement', async () => {
    const ack = status({ acknowledged: true, acknowledged_at: '2026-12-13T05:04:00+00:00', acknowledged_by_name: 'Rahul', ack_note: 'Calling him now' });
    const { gw, calls } = fake({ add_sos_locations_for_device: { data: ack, error: null } });
    const r = await post(gw, { action: 'update', device_id: DEV, secret: SECRET, sos_id: SOS, locations: [loc(2)] });
    assert.equal(r.status, 200);
    assert.equal(r.body.acknowledged, true);
    assert.equal(r.body.acknowledged_by_name, 'Rahul');
    assert.equal(r.body.ack_note, 'Calling him now');
    assert.equal('created' in r.body, false);
    assert.deepEqual(calls[1].args, { p_profile_id: PROFILE, p_device_id: DEV, p_sos_id: SOS, p_locations: [loc(2)] });
  });

  it('a device credential wins over a bearer token (the token is not used)', async () => {
    const { gw, calls } = fake();
    await post(gw, devRaise(), JWT);
    assert.ok(calls.every((c) => c.as === 'service' && c.fn !== 'getUser'));
  });

  it('401 / 403 / 429 from the device check; nothing raised', async () => {
    const cases: [string, number, string, number | undefined][] = [
      ['device_unknown', 401, 'device_unknown', undefined],
      ['not_allowed', 403, 'not_allowed', undefined],
      ['device_locked', 429, 'device_locked', 1800],
      ['rate_limited', 429, 'rate_limited', 60],
    ];
    for (const [result, st, c, retry] of cases) {
      const { gw, calls } = fake({ location_device_check: { data: [{ result, profile_id: null, retry_after_seconds: result === 'device_locked' ? 1800 : null }], error: null } });
      const r = await post(gw, devRaise());
      assert.equal(r.status, st);
      assert.equal(code(r), c);
      assert.equal(r.retryAfter, retry);
      assert.equal(calls.length, 1);
    }
  });

  it('500 when the check fails or says ok without a profile; the secret is never logged or answered', async () => {
    const a = fake({ location_device_check: { data: null, error: { code: '08006', message: `lost ${SECRET}` } } });
    const r = await post(a.gw, devRaise());
    assert.equal(r.status, 500);
    assert.ok(!a.logs.some((l) => l.includes(SECRET)));
    assert.ok(!JSON.stringify(r.body).includes(SECRET));
    const b = fake({ location_device_check: { data: [{ result: 'ok', profile_id: null }], error: null } });
    assert.equal((await post(b.gw, devRaise())).status, 500);
  });
});

describe('sos: JWT path (off duty, in the app)', () => {
  it('verifies the token, then raise_sos as the user (no profile / device arguments)', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, raise({ source: 'app' }), JWT);
    assert.equal(r.status, 200);
    assert.equal(r.body.sos_id, SOS);
    assert.deepEqual(calls.map((c) => `${c.as}:${c.fn}`), ['service:getUser', 'user:raise_sos']);
    assert.equal(calls[1].jwt, JWT);
    assert.deepEqual(calls[1].args, {
      p_client_sos_id: CLIENT, p_raised_at: '2026-12-13T10:30:00+05:30', p_battery: 64, p_source: 'app', p_locations: [loc(1)],
    });
  });

  it('update with the JWT: add_sos_locations as the user', async () => {
    const { gw, calls } = fake();
    const r = await post(gw, { action: 'update', sos_id: SOS, locations: [] }, JWT);
    assert.equal(r.status, 200);
    assert.deepEqual(calls[1], { as: 'user', fn: 'add_sos_locations', args: { p_sos_id: SOS, p_locations: [] }, jwt: JWT });
  });

  it('401 without a credential, or with a token auth does not accept', async () => {
    const none = fake();
    const r1 = await post(none.gw, raise(), null);
    assert.equal(r1.status, 401);
    assert.equal(none.calls.length, 0);
    const bad = fake({}, null);
    const r2 = await post(bad.gw, raise(), JWT);
    assert.equal(r2.status, 401);
    assert.deepEqual(bad.calls.map((c) => c.fn), ['getUser']);
  });

  it('maps database errors: 42501 -> 403, 22023 -> 400, P0002 -> 404, expired JWT -> 401, other -> 500', async () => {
    const cases: [string, number, string][] = [
      ['42501', 403, 'not_allowed'], ['22023', 400, 'invalid_input'], ['P0002', 404, 'sos_unknown'],
      ['PGRST301', 401, 'unauthorized'], ['XX000', 500, 'internal'],
    ];
    for (const [c, st, name] of cases) {
      const { gw, logs } = fake({ raise_sos: { data: null, error: { code: c, message: 'm' } } });
      const r = await post(gw, raise(), JWT);
      assert.equal(r.status, st, c);
      assert.equal(code(r), name);
      assert.equal(logs.length, c === 'XX000' ? 1 : 0);
      assert.ok(!logs.some((l) => l.includes(JWT)), 'the token is never logged');
    }
  });

  it('500 when the RPC answers without an SOS id', async () => {
    const { gw } = fake({ raise_sos: { data: { nope: true }, error: null } });
    assert.equal((await post(gw, raise(), JWT)).status, 500);
  });
});

describe('sos: rate limit', () => {
  it(`allows ${CALLS_PER_MINUTE} requests a minute per device, then 429 before the database; others unaffected`, async () => {
    const { gw, calls } = fake();
    const limit = createSosLimit();
    for (let i = 0; i < CALLS_PER_MINUTE; i++) assert.equal((await post(gw, devRaise(), null, limit)).status, 200);
    const before = calls.length;
    const r = await post(gw, devRaise(), null, limit);
    assert.equal(r.status, 429);
    assert.ok((r.retryAfter ?? 0) >= 1);
    assert.equal(calls.length, before);
    assert.equal((await post(gw, devRaise({ device_id: '90000000-0000-4000-8000-000000000002' }), null, limit)).status, 200);
    // the JWT path has its own key per user
    assert.equal((await post(gw, raise(), JWT, limit)).status, 200);
  });

  it('per user on the JWT path', async () => {
    const { gw } = fake();
    const limit = createSosLimit();
    for (let i = 0; i < CALLS_PER_MINUTE; i++) assert.equal((await post(gw, raise(), JWT, limit)).status, 200);
    assert.equal((await post(gw, raise(), JWT, limit)).status, 429);
  });
});
