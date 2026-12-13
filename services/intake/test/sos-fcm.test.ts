// SOS dispatcher's FCM pieces (D90): service-account JSON, RS256 JWT signed with WebCrypto (verified here with a
// generated RSA key), OAuth token exchange + cache, FCM v1 data message, classification of FCM's answers.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  base64url, buildFcmMessage, classifyFcmResponse, createAccessTokenSource, FCM_SCOPE, fcmSendUrl, type FetchLike, GOOGLE_TOKEN_URL,
  googleAssertion, importPrivateKey, OAuthError, parseServiceAccount, pemToDer, sendFcmMessage, type ServiceAccount, signJwtRs256,
} from '../../../supabase/functions/_shared/sos/fcm.ts';

let publicKey: CryptoKey;
let pem: string;

function toPem(der: ArrayBuffer): string {
  const b64 = Buffer.from(der).toString('base64');
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
}
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const decodePart = (s: string) => JSON.parse(fromB64url(s).toString('utf8'));
async function verify(jwt: string): Promise<boolean> {
  const [h, c, sig] = jwt.split('.');
  return await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, publicKey, fromB64url(sig), new TextEncoder().encode(`${h}.${c}`));
}
const account = (): ServiceAccount => ({
  project_id: 'toyam-alert-test', client_email: 'fcm@toyam-alert-test.iam.gserviceaccount.com', private_key: pem, private_key_id: 'kid-1',
});

before(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  publicKey = pair.publicKey;
  pem = toPem(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
});

describe('sos fcm: service account', () => {
  it('parses the fields we use and refuses incomplete JSON', () => {
    const json = JSON.stringify({ type: 'service_account', ...account(), token_uri: 'https://evil.example/token' });
    assert.deepEqual(parseServiceAccount(json), account());
    assert.equal(parseServiceAccount(undefined), null);
    assert.equal(parseServiceAccount('  '), null);
    assert.equal(parseServiceAccount('{not json'), null);
    assert.equal(parseServiceAccount(JSON.stringify({ ...account(), project_id: undefined })), null);
    assert.equal(parseServiceAccount(JSON.stringify({ ...account(), project_id: 'bad/id' })), null);
    assert.equal(parseServiceAccount(JSON.stringify({ ...account(), client_email: 'nobody' })), null);
    assert.equal(parseServiceAccount(JSON.stringify({ ...account(), private_key: 'xyz' })), null);
  });

  it('reads a PEM whose newlines were stored as the two characters \\n', async () => {
    const escaped = pem.replace(/\n/g, '\\n');
    assert.deepEqual(pemToDer(escaped), pemToDer(pem));
    await importPrivateKey(escaped);
  });

  it('refuses a PKCS1 key', async () => {
    await assert.rejects(importPrivateKey('-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----'), /PKCS8/);
  });
});

describe('sos fcm: RS256 JWT', () => {
  it('signs a JWS that the public key verifies', async () => {
    const key = await importPrivateKey(pem);
    const jwt = await signJwtRs256({ alg: 'RS256', typ: 'JWT' }, { hello: 'wörld' }, key);
    assert.equal(jwt.split('.').length, 3);
    assert.ok(!/[+/=]/.test(jwt), 'base64url without padding');
    assert.ok(await verify(jwt));
    assert.deepEqual(decodePart(jwt.split('.')[1]), { hello: 'wörld' });
    const tampered = jwt.replace(/\.([^.]+)\./, `.${base64url(JSON.stringify({ hello: 'x' }))}.`);
    assert.equal(await verify(tampered), false);
  });

  it('the Google assertion: iss, FCM scope, fixed aud, one hour, kid', async () => {
    const key = await importPrivateKey(pem);
    const jwt = await googleAssertion(account(), key, 1_800_000_000);
    const [h, c] = jwt.split('.');
    assert.deepEqual(decodePart(h), { alg: 'RS256', typ: 'JWT', kid: 'kid-1' });
    assert.deepEqual(decodePart(c), {
      iss: account().client_email, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat: 1_800_000_000, exp: 1_800_003_600,
    });
    assert.ok(await verify(jwt));
  });
});

describe('sos fcm: access token source', () => {
  function tokenFetch(answers: { status: number; body: string }[]) {
    const calls: { url: string; body: string }[] = [];
    const fetchFn: FetchLike = async (url, init) => {
      calls.push({ url, body: init.body });
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      return { status: a.status, text: async () => a.body };
    };
    return { fetchFn, calls };
  }

  it('exchanges a signed assertion at the fixed Google endpoint and caches the token', async () => {
    let now = 1_800_000_000_000;
    const { fetchFn, calls } = tokenFetch([{ status: 200, body: JSON.stringify({ access_token: 'ya29.one', expires_in: 3600 }) }]);
    const src = createAccessTokenSource(account(), fetchFn, () => now);
    assert.equal(await src.get(), 'ya29.one');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, GOOGLE_TOKEN_URL);
    const params = new URLSearchParams(calls[0].body);
    assert.equal(params.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    assert.ok(await verify(params.get('assertion')!));
    now += 30 * 60_000;
    assert.equal(await src.get(), 'ya29.one');
    assert.equal(calls.length, 1, 'cached for the token life');
  });

  it('refreshes shortly before expiry and after invalidate(); one exchange for concurrent callers', async () => {
    let now = 1_800_000_000_000;
    let n = 0;
    const fetchFn: FetchLike = async () => {
      n++;
      return { status: 200, text: async () => JSON.stringify({ access_token: `t${n}`, expires_in: 3600 }) };
    };
    const src = createAccessTokenSource(account(), fetchFn, () => now);
    const [a, b, c] = await Promise.all([src.get(), src.get(), src.get()]);
    assert.deepEqual([a, b, c, n], ['t1', 't1', 't1', 1]);
    now += (3600 - 60) * 1000; // within the refresh margin
    assert.equal(await src.get(), 't2');
    src.invalidate();
    assert.equal(await src.get(), 't3');
  });

  it('a refused exchange throws OAuthError with the status and caches nothing', async () => {
    const { fetchFn, calls } = tokenFetch([
      { status: 400, body: '{"error":"invalid_grant"}' },
      { status: 200, body: '{"access_token":"ok-now","expires_in":3600}' },
    ]);
    const src = createAccessTokenSource(account(), fetchFn);
    await assert.rejects(src.get(), (e: unknown) => e instanceof OAuthError && e.status === 400);
    assert.equal(await src.get(), 'ok-now');
    assert.equal(calls.length, 2);
  });
});

describe('sos fcm: messages', () => {
  const alert = { sos_id: 'sos-1', kind: 'ring' as const, fe_name: 'Feroz Khan', raised_at: '2026-12-13T10:41:00+05:30', lat: 18.52043, lon: 73.85674, accuracy_m: 12.5 };

  it('ring: high-priority data message, ttl 60 s, every value a string', () => {
    const m = buildFcmMessage('tok', alert) as { message: { token: string; data: Record<string, unknown>; android: Record<string, unknown>; notification?: unknown } };
    assert.equal(m.message.token, 'tok');
    assert.deepEqual(m.message.android, { priority: 'high', ttl: '60s' });
    assert.deepEqual(m.message.data, {
      type: 'sos_ring', sos_id: 'sos-1', fe_name: 'Feroz Khan', raised_at: '2026-12-13T10:41:00+05:30',
      lat: '18.52043', lon: '73.85674', accuracy_m: '12.5',
    });
    assert.ok(Object.values(m.message.data).every((v) => typeof v === 'string'));
    assert.equal(m.message.notification, undefined, 'data only: the app shows its own alarm');
  });

  it('stop: ttl 600 s; missing location and name become empty strings; long names cut; under 4 KB', () => {
    const m = buildFcmMessage('tok', { ...alert, kind: 'stop', fe_name: 'N'.repeat(500), lat: null, lon: null, accuracy_m: null, raised_at: null }) as {
      message: { data: Record<string, string>; android: Record<string, unknown> };
    };
    assert.equal(m.message.android.ttl, '600s');
    assert.equal(m.message.data.type, 'sos_stop');
    assert.deepEqual([m.message.data.lat, m.message.data.lon, m.message.data.accuracy_m, m.message.data.raised_at], ['', '', '', '']);
    assert.equal(m.message.data.fe_name.length, 100);
    assert.ok(JSON.stringify(m.message.data).length < 4096);
  });

  it('classifies FCM answers', () => {
    const unreg = JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } });
    const unreg400 = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ errorCode: 'UNREGISTERED' }] } });
    const invalid = JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ errorCode: 'INVALID_ARGUMENT' }] } });
    const mismatch = JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } });
    assert.equal(classifyFcmResponse(200, '{"name":"projects/x/messages/1"}'), 'sent');
    assert.equal(classifyFcmResponse(404, unreg), 'unregistered');
    assert.equal(classifyFcmResponse(404, 'not json'), 'unregistered');
    assert.equal(classifyFcmResponse(400, unreg400), 'unregistered');
    assert.equal(classifyFcmResponse(400, invalid), 'failed');
    assert.equal(classifyFcmResponse(401, '{"error":{"status":"UNAUTHENTICATED"}}'), 'auth');
    assert.equal(classifyFcmResponse(403, '{"error":{"status":"PERMISSION_DENIED"}}'), 'auth');
    assert.equal(classifyFcmResponse(403, mismatch), 'failed');
    assert.equal(classifyFcmResponse(429, '{}'), 'failed');
    assert.equal(classifyFcmResponse(503, ''), 'failed');
  });

  it('sends to the project URL with the bearer token; a network error is a failure', async () => {
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const ok: FetchLike = async (url, init) => {
      seen.push({ url, headers: init.headers, body: init.body });
      return { status: 200, text: async () => '{}' };
    };
    assert.equal(await sendFcmMessage(ok, 'toyam-alert-test', 'ya29.x', buildFcmMessage('tok', alert)), 'sent');
    assert.equal(seen[0].url, fcmSendUrl('toyam-alert-test'));
    assert.equal(seen[0].url, 'https://fcm.googleapis.com/v1/projects/toyam-alert-test/messages:send');
    assert.equal(seen[0].headers.authorization, 'Bearer ya29.x');
    assert.equal(JSON.parse(seen[0].body).message.token, 'tok');
    const boom: FetchLike = async () => {
      throw new TypeError('network');
    };
    assert.equal(await sendFcmMessage(boom, 'p', 't', {}), 'failed');
  });
});
