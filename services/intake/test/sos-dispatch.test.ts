// SOS dispatcher (D90): plan parsing, who gets ring vs stop, UNREGISTERED handling, what is recorded, the secret
// check, fcm_not_configured, counts-only logging. Fakes for the database, FCM and the token source.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  authorizeDispatch, checkDispatchSecret, type DispatchDeps, type DispatchPlan, mapLimited, MIN_SECRET_LENGTH, parsePlan, planMessages,
  runDispatch, summarise,
} from '../../../supabase/functions/_shared/sos/dispatch.ts';
import type { AccessTokenSource, FetchLike, ServiceAccount } from '../../../supabase/functions/_shared/sos/fcm.ts';

const ACCOUNT: ServiceAccount = { project_id: 'toyam-alert-test', client_email: 'x@y.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----' };
const SECRET = 's'.repeat(40);
const ring = (id: string) => ({ sos_id: id, kind: 'ring', fe_name: 'Feroz Khan', raised_at: '2026-12-13T10:41:00+05:30', acknowledged_at: null, lat: 18.5, lon: 73.8, accuracy_m: 9 });
const stop = (id: string) => ({ ...ring(id), kind: 'stop', acknowledged_at: '2026-12-13T10:45:00+05:30' });
const dev = (n: number) => ({ device_id: `dev-${n}`, fcm_token: `token-${n}-abcdefghijklmnop` });

function tokens(): AccessTokenSource & { invalidated: number; gets: number } {
  const t = {
    invalidated: 0,
    gets: 0,
    async get() {
      t.gets++;
      return 'ya29.test';
    },
    invalidate() {
      t.invalidated++;
    },
  };
  return t;
}

/** FCM fake: answers by token (default 200). */
function fcm(byToken: Record<string, { status: number; body?: string }> = {}) {
  const sent: { token: string; type: string; sos_id: string; ttl: string }[] = [];
  const fetchFn: FetchLike = async (_url, init) => {
    const m = JSON.parse(init.body).message;
    sent.push({ token: m.token, type: m.data.type, sos_id: m.data.sos_id, ttl: m.android.ttl });
    const a = byToken[m.token] ?? { status: 200 };
    return { status: a.status, text: async () => a.body ?? '{}' };
  };
  return { fetchFn, sent };
}

function deps(plan: unknown, opts: { fetch?: FetchLike; account?: ServiceAccount | null; planError?: boolean; doneError?: boolean; tokens?: AccessTokenSource | null } = {}) {
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const logs: Record<string, unknown>[] = [];
  const d: DispatchDeps = {
    async rpc(fn, args) {
      rpcs.push({ fn, args });
      if (fn === 'sos_dispatch_plan') return opts.planError ? { data: null, error: { code: '57014' } } : { data: plan, error: null };
      if (fn === 'sos_dispatch_done') return opts.doneError ? { data: null, error: { code: '40001' } } : { data: null, error: null };
      return { data: null, error: { code: 'XX000' } };
    },
    fetch: opts.fetch ?? fcm().fetchFn,
    account: opts.account === undefined ? ACCOUNT : opts.account,
    tokens: opts.tokens === undefined ? tokens() : opts.tokens,
    log(e) {
      logs.push(e);
    },
  };
  return { d, rpcs, logs };
}

describe('sos dispatch: plan', () => {
  it('parses alerts and devices, drops malformed ones and duplicate tokens', () => {
    const p = parsePlan({
      alerts: [ring('a'), stop('b'), { sos_id: 'c', kind: 'maybe' }, { kind: 'ring' }, null],
      devices: [dev(1), dev(1), { device_id: 'x' }, { device_id: 'y', fcm_token: '' }, dev(2)],
    });
    assert.deepEqual(p.alerts.map((a) => `${a.kind}:${a.sos_id}`), ['ring:a', 'stop:b']);
    assert.deepEqual(p.devices.map((d) => d.device_id), ['dev-1', 'dev-2']);
    assert.deepEqual(parsePlan(null), { alerts: [], devices: [] });
    const nulls = parsePlan({ alerts: [{ ...ring('a'), lat: null, lon: 'x', accuracy_m: undefined }], devices: [] });
    assert.deepEqual([nulls.alerts[0].lat, nulls.alerts[0].lon, nulls.alerts[0].accuracy_m], [null, null, null]);
  });

  it('every SOS goes to every phone: ring for open, stop for acknowledged', () => {
    const p = parsePlan({ alerts: [ring('a'), stop('b')], devices: [dev(1), dev(2), dev(3)] });
    const m = planMessages(p);
    assert.equal(m.length, 6);
    assert.deepEqual(m.filter((x) => x.alert.kind === 'stop').map((x) => x.device.device_id), ['dev-1', 'dev-2', 'dev-3']);
  });

  it('records: every ring; a stop unless all its messages failed; a stop with no phone; unregistered phones once', () => {
    const p = parsePlan({ alerts: [ring('a'), stop('b'), stop('c'), stop('d')], devices: [dev(1), dev(2)] }) as DispatchPlan;
    const res = planMessages(p).map((m) => ({
      ...m,
      outcome: m.alert.sos_id === 'c' ? ('failed' as const)
        : m.device.device_id === 'dev-2' ? ('unregistered' as const) : ('sent' as const),
    }));
    const noPhones = parsePlan({ alerts: [stop('d')], devices: [] });
    assert.deepEqual(summarise(p, res), { ringIds: ['a'], stopIds: ['b', 'd'], unregisteredDeviceIds: ['dev-2'] });
    assert.deepEqual(summarise(noPhones, []).stopIds, ['d']);
  });

  it('mapLimited keeps order and never exceeds the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
    assert.ok(peak <= 3);
    assert.deepEqual(await mapLimited([], 3, async (n: number) => n), []);
  });
});

describe('sos dispatch: run', () => {
  it('sends ring and stop messages and records the run', async () => {
    const f = fcm();
    const { d, rpcs, logs } = deps({ alerts: [ring('a'), stop('b')], devices: [dev(1), dev(2)] }, { fetch: f.fetchFn });
    const s = await runDispatch(d);
    assert.deepEqual(s, { status: 'sent', ring: 1, stop: 1, devices: 2, sent: 4, failed: 0, unregistered: 0 });
    assert.deepEqual(f.sent.map((x) => `${x.type}:${x.sos_id}:${x.token.slice(0, 7)}:${x.ttl}`).sort(), [
      'sos_ring:a:token-1:60s', 'sos_ring:a:token-2:60s', 'sos_stop:b:token-1:600s', 'sos_stop:b:token-2:600s',
    ]);
    assert.deepEqual(rpcs.map((r) => r.fn), ['sos_dispatch_plan', 'sos_dispatch_done']);
    assert.deepEqual(rpcs[1].args, { p_ring_ids: ['a'], p_stop_ids: ['b'], p_unregistered_device_ids: [] });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].event, 'sos_dispatch');
  });

  it('UNREGISTERED / 404 finishes that phone; the others still get the message', async () => {
    const unreg = JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } });
    const f = fcm({ [dev(2).fcm_token]: { status: 404, body: unreg }, [dev(3).fcm_token]: { status: 400, body: JSON.stringify({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }) } });
    const { d, rpcs } = deps({ alerts: [ring('a')], devices: [dev(1), dev(2), dev(3)] }, { fetch: f.fetchFn });
    const s = await runDispatch(d);
    assert.equal(s.sent, 1);
    assert.equal(s.unregistered, 2);
    assert.deepEqual((rpcs[1].args.p_unregistered_device_ids as string[]).sort(), ['dev-2', 'dev-3']);
  });

  it('a stop whose every message failed stays pending; a 401 drops the cached access token', async () => {
    const t = tokens();
    const f = fcm({ [dev(1).fcm_token]: { status: 401, body: '{"error":{"status":"UNAUTHENTICATED"}}' }, [dev(2).fcm_token]: { status: 503 } });
    const { d, rpcs } = deps({ alerts: [ring('a'), stop('b')], devices: [dev(1), dev(2)] }, { fetch: f.fetchFn, tokens: t });
    const s = await runDispatch(d);
    assert.equal(s.failed, 4);
    assert.deepEqual(rpcs[1].args, { p_ring_ids: ['a'], p_stop_ids: [], p_unregistered_device_ids: [] });
    assert.equal(t.invalidated, 1);
  });

  it('no open or pending SOS: idle, no token, no message, nothing recorded', async () => {
    const t = tokens();
    const { d, rpcs } = deps({ alerts: [], devices: [dev(1)] }, { tokens: t });
    assert.equal((await runDispatch(d)).status, 'idle');
    assert.deepEqual(rpcs.map((r) => r.fn), ['sos_dispatch_plan']);
    assert.equal(t.gets, 0);
  });

  it('no phone registered: nothing sent, the run is still recorded (stops done)', async () => {
    const t = tokens();
    const { d, rpcs } = deps({ alerts: [ring('a'), stop('b')], devices: [] }, { tokens: t });
    const s = await runDispatch(d);
    assert.equal(s.sent, 0);
    assert.equal(t.gets, 0);
    assert.deepEqual(rpcs[1].args, { p_ring_ids: ['a'], p_stop_ids: ['b'], p_unregistered_device_ids: [] });
  });

  it('without FCM_SERVICE_ACCOUNT_JSON: fcm_not_configured, nothing loaded', async () => {
    const { d, rpcs, logs } = deps({ alerts: [ring('a')], devices: [dev(1)] }, { account: null, tokens: null });
    assert.equal((await runDispatch(d)).status, 'fcm_not_configured');
    assert.equal(rpcs.length, 0);
    assert.equal(logs[0].status, 'fcm_not_configured');
  });

  it('OAuth refused: oauth_failed, nothing recorded (the next minute retries)', async () => {
    const t: AccessTokenSource = { get: async () => { throw Object.assign(new Error('x'), { status: 400 }); }, invalidate() {} };
    const { d, rpcs, logs } = deps({ alerts: [stop('b')], devices: [dev(1)] }, { tokens: t });
    assert.equal((await runDispatch(d)).status, 'oauth_failed');
    assert.deepEqual(rpcs.map((r) => r.fn), ['sos_dispatch_plan']);
    assert.equal(logs[0].http_status, 400);
  });

  it('plan or record failure is reported as such', async () => {
    assert.equal((await runDispatch(deps({}, { planError: true }).d)).status, 'plan_failed');
    assert.equal((await runDispatch(deps({ alerts: [ring('a')], devices: [dev(1)] }, { doneError: true }).d)).status, 'record_failed');
  });

  it('logs counts only: no FCM token, access token or name', async () => {
    const { d, logs } = deps({ alerts: [ring('a')], devices: [dev(1)] });
    await runDispatch(d);
    const line = JSON.stringify(logs);
    for (const secret of [dev(1).fcm_token, 'ya29.test', 'Feroz']) assert.ok(!line.includes(secret), secret);
  });
});

describe('sos dispatch: secret', () => {
  it('constant-time comparison; a missing or short configured secret refuses everything', async () => {
    assert.equal(await checkDispatchSecret(SECRET, SECRET), true);
    assert.equal(await checkDispatchSecret(`${SECRET}x`, SECRET), false);
    assert.equal(await checkDispatchSecret(null, SECRET), false);
    assert.equal(await checkDispatchSecret('', ''), false);
    const short = 'a'.repeat(MIN_SECRET_LENGTH - 1);
    assert.equal(await checkDispatchSecret(short, short), false);
  });

  it('authorizeDispatch: 405 / 503 / 401 / ok', async () => {
    assert.equal((await authorizeDispatch('GET', SECRET, SECRET) as { status: number }).status, 405);
    assert.equal((await authorizeDispatch('POST', SECRET, undefined) as { status: number }).status, 503);
    assert.equal((await authorizeDispatch('POST', 'wrong', SECRET) as { status: number }).status, 401);
    assert.equal((await authorizeDispatch('POST', null, SECRET) as { status: number }).status, 401);
    assert.deepEqual(await authorizeDispatch('POST', SECRET, SECRET), { ok: true });
  });
});
