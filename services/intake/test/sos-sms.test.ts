// SOS by SMS (D90 decision 9): phone normalisation and masking, the body parser (edge cases), fix-time resolution,
// the generic provider adapter, and the sos-sms request flow (key check, always 200 after a valid key, 500 on a
// database failure, masked logs) against a fake gateway.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatSosSms, maskPhone, normaliseIndianPhone, parseSosSms, resolveFixTime } from '../../../supabase/functions/_shared/sos/sms.ts';
import { genericAdapter, getSmsAdapter } from '../../../supabase/functions/_shared/sos/sms-adapters.ts';
import { handleSosSms, keyMatches, MIN_WEBHOOK_KEY_LENGTH, type SosSmsGateway } from '../../../supabase/functions/_shared/sos/sms-handler.ts';

const RECEIVED = new Date('2026-12-13T04:45:30Z');
const KEY = 'k'.repeat(32);
const URL_OK = `https://x.supabase.co/functions/v1/sos-sms?key=${KEY}`;

describe('sos sms: phone numbers', () => {
  it('normalises Indian numbers to +91 and keeps international ones (same rules as SQL phone_e164)', () => {
    const cases: [string | null, string | null][] = [
      ['+91 98700 00001', '+919870000001'], ['09870000001', '+919870000001'], ['9870000001', '+919870000001'],
      ['919870000001', '+919870000001'], ['0091 9870000001', '+919870000001'], ['(987) 000-0001', '+919870000001'],
      ['98700.00001', '+919870000001'], ['+44 20 7946 0958', '+442079460958'], ['TOYAM', null], ['12345', null],
      ['+0123456789', null], ['', null], [null, null],
    ];
    for (const [input, want] of cases) assert.equal(normaliseIndianPhone(input), want, String(input));
  });

  it('masks all but the last 4 characters', () => {
    assert.equal(maskPhone('+919870000001'), '*********0001');
    assert.equal(maskPhone('98 70 00 00 01'), '******0001');
    assert.equal(maskPhone('1234'), '****');
    assert.equal(maskPhone(null), '');
  });
});

describe('sos sms: body parser', () => {
  it('reads the full body', () => {
    const p = parseSosSms('TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z', RECEIVED);
    assert.deepEqual(p, {
      isSos: true, shortId: '7f3a9c2e', noFix: false, battery_pct: 64,
      location: { lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 64, recorded_at: '2026-12-13T04:41:00.000Z' },
    });
  });

  it('is tolerant of case, extra spaces, "lat, lon" and another order', () => {
    const p = parseSosSms('  toyam   Sos   7F3A9C2E  b5%  T0441z  18.52043 ,  73.85674   A12M ', RECEIVED);
    assert.equal(p.shortId, '7f3a9c2e');
    assert.equal(p.battery_pct, 5);
    assert.deepEqual(p.location, { lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 5, recorded_at: '2026-12-13T04:41:00.000Z' });
  });

  it('nofix: no location; missing parts are just missing', () => {
    const p = parseSosSms('TOYAM SOS 7f3a9c2e nofix b64', RECEIVED);
    assert.deepEqual([p.isSos, p.noFix, p.location, p.battery_pct], [true, true, null, 64]);
    const q = parseSosSms('TOYAM SOS 7f3a9c2e 18.5,73.8', RECEIVED);
    assert.deepEqual(q.location, { lat: 18.5, lon: 73.8, recorded_at: RECEIVED.toISOString() }, 'no fix time: the receive time');
    assert.deepEqual(parseSosSms('TOYAM SOS', RECEIVED), { isSos: true, shortId: null, noFix: false, location: null, battery_pct: null });
  });

  it('anything after TOYAM SOS that does not parse still raises, without a location', () => {
    for (const text of ['TOYAM SOS help me', 'TOYAM SOS 7f3a9c2e 99.1,73.8 b250 t2599Z a-1', 'TOYAM SOS 123,456', 'TOYAM SOS zzzzzzzz 1,2,3']) {
      const p = parseSosSms(text, RECEIVED);
      assert.equal(p.isSos, true, text);
      assert.equal(p.location, null, text);
    }
    const p = parseSosSms('TOYAM SOS 7f3a9c2e 99.1,73.8 b250 t2599Z', RECEIVED);
    assert.deepEqual([p.shortId, p.battery_pct], ['7f3a9c2e', null]);
  });

  it('the short id is only the first token after TOYAM SOS', () => {
    assert.equal(parseSosSms('TOYAM SOS 18.5,73.8 7f3a9c2e', RECEIVED).shortId, null);
    assert.equal(parseSosSms('TOYAM SOS 7f3a9c2', RECEIVED).shortId, null, '7 hex is not an id');
  });

  it('text that does not start with TOYAM SOS is not an SOS', () => {
    for (const text of ['Hello', 'SOS TOYAM 7f3a9c2e', 'TOYAMSOS 7f3a9c2e', 'please TOYAM SOS', '']) {
      assert.equal(parseSosSms(text, RECEIVED).isSos, false, text);
    }
  });

  it('fix time: the most recent HH:MM UTC at or before receipt (10 min skew), within 24 h', () => {
    assert.equal(resolveFixTime(4, 41, RECEIVED).toISOString(), '2026-12-13T04:41:00.000Z');
    assert.equal(resolveFixTime(4, 50, RECEIVED).toISOString(), '2026-12-13T04:50:00.000Z', 'clock 5 min ahead: same day');
    assert.equal(resolveFixTime(4, 56, RECEIVED).toISOString(), '2026-12-12T04:56:00.000Z', 'more than 10 min ahead: yesterday');
    assert.equal(resolveFixTime(23, 59, RECEIVED).toISOString(), '2026-12-12T23:59:00.000Z', 'across midnight UTC');
    const p = parseSosSms('TOYAM SOS 7f3a9c2e 18.5,73.8 t2359Z', RECEIVED);
    assert.equal(p.location?.recorded_at, '2026-12-12T23:59:00.000Z');
  });

  it('formatSosSms writes what parseSosSms reads, within 160 characters', () => {
    const text = formatSosSms({ shortId: '7F3A9C2E-0000', lat: 18.520431, lon: 73.856741, accuracy_m: 12.4, battery_pct: 64, fixAt: new Date('2026-12-13T04:41:20Z') });
    assert.equal(text, 'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z');
    assert.ok(text.length <= 160);
    assert.equal(formatSosSms({ shortId: 'abcdef12' }), 'TOYAM SOS abcdef12 nofix');
    assert.deepEqual(parseSosSms(text, RECEIVED).location?.lat, 18.52043);
  });
});

describe('sos sms: generic adapter', () => {
  it('reads JSON and form bodies', async () => {
    const j = await genericAdapter.parse({ contentType: 'application/json', bodyText: JSON.stringify({ from: '+919870000001', text: 'TOYAM SOS', id: 'p-1', received_at: '2026-12-13T10:15:30+05:30' }) }, RECEIVED);
    assert.deepEqual(j, { from: '+919870000001', text: 'TOYAM SOS', received_at: '2026-12-13T04:45:30.000Z', provider_message_id: 'p-1' });
    const f = await genericAdapter.parse({ contentType: 'application/x-www-form-urlencoded; charset=utf-8', bodyText: 'from=%2B919870000001&text=TOYAM+SOS+7f3a9c2e&id=p-2' }, RECEIVED);
    assert.deepEqual(f, { from: '+919870000001', text: 'TOYAM SOS 7f3a9c2e', received_at: null, provider_message_id: 'p-2' });
    const unknownType = await genericAdapter.parse({ contentType: '', bodyText: 'from=98700&text=hi' }, RECEIVED);
    assert.equal(unknownType?.text, 'hi');
  });

  it('without an id: a hash of sender + text + minute (same minute = same id)', async () => {
    const a = await genericAdapter.parse({ contentType: 'application/json', bodyText: JSON.stringify({ from: '1', text: 'TOYAM SOS' }) }, new Date('2026-12-13T04:45:01Z'));
    const b = await genericAdapter.parse({ contentType: 'application/json', bodyText: JSON.stringify({ from: '1', text: 'TOYAM SOS' }) }, new Date('2026-12-13T04:45:59Z'));
    const c = await genericAdapter.parse({ contentType: 'application/json', bodyText: JSON.stringify({ from: '1', text: 'TOYAM SOS' }) }, new Date('2026-12-13T04:46:00Z'));
    assert.match(a!.provider_message_id, /^h:[0-9a-f]{40}$/);
    assert.equal(a!.provider_message_id, b!.provider_message_id);
    assert.notEqual(a!.provider_message_id, c!.provider_message_id);
  });

  it('null without from or text; bad received_at ignored; long values cut', async () => {
    assert.equal(await genericAdapter.parse({ contentType: 'application/json', bodyText: '{"text":"x"}' }, RECEIVED), null);
    assert.equal(await genericAdapter.parse({ contentType: 'application/json', bodyText: '{"from":"1"}' }, RECEIVED), null);
    assert.equal(await genericAdapter.parse({ contentType: 'application/json', bodyText: 'not json' }, RECEIVED), null);
    const r = await genericAdapter.parse({ contentType: 'application/json', bodyText: JSON.stringify({ from: '1', text: 'x'.repeat(2000), id: 'i', received_at: 'yesterday' }) }, RECEIVED);
    assert.equal(r!.received_at, null);
    assert.equal(r!.text.length, 1000);
  });

  it('getSmsAdapter: generic by default, null for an unknown name', () => {
    assert.equal(getSmsAdapter(undefined)?.name, 'generic');
    assert.equal(getSmsAdapter(' Generic ')?.name, 'generic');
    assert.equal(getSmsAdapter('msg91'), null);
    assert.equal(getSmsAdapter('__proto__'), null);
  });
});

describe('sos sms: webhook', () => {
  type Result = { data: unknown; error: { code?: string } | null };
  function fake(result: Result = { data: { outcome: 'raised', duplicate: false, sos_id: 'sos-1', acknowledged: false }, error: null }) {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const logs: Record<string, unknown>[] = [];
    const gw: SosSmsGateway = {
      async rpc(fn, args) {
        calls.push({ fn, args });
        return result;
      },
      log(e) {
        logs.push(e);
      },
    };
    return { gw, calls, logs };
  }
  const env = { key: KEY, adapter: genericAdapter };
  const req = (body: unknown, url = URL_OK, extra: Record<string, unknown> = {}) => ({
    method: 'POST', url, contentType: 'application/json', bodyText: typeof body === 'string' ? body : JSON.stringify(body), ...extra,
  });
  const SMS = { from: '+91 98700 00001', text: 'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z', id: 'p-9', received_at: '2026-12-13T04:45:30Z' };

  it('key: constant-time compare; missing / wrong -> 401; not configured -> 503', async () => {
    assert.equal(await keyMatches(KEY, KEY), true);
    assert.equal(await keyMatches(`${KEY}x`, KEY), false);
    assert.equal(await keyMatches(null, KEY), false);
    const short = 'k'.repeat(MIN_WEBHOOK_KEY_LENGTH - 1);
    assert.equal(await keyMatches(short, short), false);
    const { gw, calls } = fake();
    assert.equal((await handleSosSms(req(SMS, 'https://x/functions/v1/sos-sms'), env, gw)).status, 401);
    assert.equal((await handleSosSms(req(SMS, 'https://x/functions/v1/sos-sms?key=nope'), env, gw)).status, 401);
    assert.equal((await handleSosSms(req(SMS), { key: undefined, adapter: genericAdapter }, gw)).status, 503);
    assert.equal((await handleSosSms(req(SMS), { key: KEY, adapter: null }, gw)).status, 503);
    assert.equal((await handleSosSms({ ...req(SMS), method: 'GET' }, env, gw)).status, 405);
    assert.equal(calls.length, 0);
  });

  it('parses the SMS and calls raise_sos_by_sms with the parsed parts', async () => {
    const { gw, calls } = fake();
    const r = await handleSosSms(req(SMS), env, gw);
    assert.deepEqual([r.status, r.body], [200, { ok: true, outcome: 'raised', duplicate: false, sos_id: 'sos-1', acknowledged: false }]);
    assert.deepEqual(calls, [{
      fn: 'raise_sos_by_sms',
      args: {
        p_provider: 'generic', p_provider_message_id: 'p-9', p_from: '+91 98700 00001', p_body: SMS.text,
        p_received_at: '2026-12-13T04:45:30.000Z', p_is_sos: true, p_short_id: '7f3a9c2e',
        p_location: { lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 64, recorded_at: '2026-12-13T04:41:00.000Z' },
        p_battery: 64,
      },
    }]);
  });

  it('not an SOS is still sent to the RPC (recorded as not_sos); 200', async () => {
    const { gw, calls } = fake({ data: { outcome: 'not_sos', duplicate: false, sos_id: null }, error: null });
    const r = await handleSosSms(req({ ...SMS, text: 'Hi, call me' }), env, gw);
    assert.deepEqual([r.status, r.body.outcome], [200, 'not_sos']);
    assert.equal(calls[0].args.p_is_sos, false);
  });

  it('no usable SMS or an oversized body: 200 invalid, nothing stored', async () => {
    const { gw, calls } = fake();
    assert.deepEqual((await handleSosSms(req({ text: 'TOYAM SOS' }), env, gw)).body, { ok: true, outcome: 'invalid' });
    assert.equal((await handleSosSms(req(SMS, URL_OK, { declaredTooLarge: true }), env, gw)).body.outcome, 'invalid');
    assert.equal((await handleSosSms(req({ ...SMS, pad: 'x'.repeat(17_000) }), env, gw)).body.outcome, 'invalid');
    assert.equal(calls.length, 0);
  });

  it('a database failure is 500 (the provider retries; idempotent on the message id)', async () => {
    const { gw, logs } = fake({ data: null, error: { code: '08006' } });
    const r = await handleSosSms(req(SMS), env, gw);
    assert.equal(r.status, 500);
    assert.equal(logs[0].outcome, 'db_error');
  });

  it('unknown / ambiguous senders are logged as sos_sms_unknown_sender; numbers are masked; the key never logged', async () => {
    for (const outcome of ['unknown_sender', 'ambiguous_sender']) {
      const { gw, logs } = fake({ data: { outcome, duplicate: false, sos_id: null }, error: null });
      const r = await handleSosSms(req(SMS), env, gw);
      assert.deepEqual([r.status, r.body.outcome, r.body.sos_id], [200, outcome, null]);
      assert.equal(logs[0].event, 'sos_sms_unknown_sender');
      assert.equal(logs[0].from, '*********0001');
      const line = JSON.stringify(logs);
      assert.ok(!line.includes('9870000001') && !line.includes(KEY));
    }
  });

  it('a duplicate answers 200 with duplicate: true', async () => {
    const { gw } = fake({ data: { outcome: 'raised', duplicate: true, sos_id: 'sos-1', acknowledged: true }, error: null });
    const r = await handleSosSms(req(SMS), env, gw);
    assert.deepEqual(r.body, { ok: true, outcome: 'raised', duplicate: true, sos_id: 'sos-1', acknowledged: true });
  });
});
