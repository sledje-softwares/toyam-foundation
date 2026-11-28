// SEC-IN-2 helpers: text the database accepts, permanent vs transient failures, Worker-side handling.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clip, safeDeep, safeText, utf8Length, wellFormed } from '../../../supabase/functions/_shared/text-safe.ts';
import { failureMessageId, isPermanentDbError, quickHeaders } from '../../../supabase/functions/_shared/intake/failure.ts';
import { boundedDate, gmailNumber, sha256Hex } from '../../../supabase/functions/_shared/intake/mime.ts';
import { parseAuthResults, senderAuthentication } from '../../../supabase/functions/_shared/intake/auth.ts';
import { handleInbound } from '../worker/email.ts';
import { retryCrashed, type RetryEnv, runRetryQueue } from '../worker/retry.ts';

describe('text-safe', () => {
  it('drops NUL and replaces lone surrogates', () => {
    assert.equal(safeText('a\u0000b'), 'ab');
    assert.equal(wellFormed('x\uD83Dy'), 'x�y');
    assert.equal(wellFormed('x\uDE00'), 'x�');
    assert.ok(safeText('😀').isWellFormed());
  });
  it('clip never ends in half a surrogate pair', () => {
    const s = 'aa😀';
    assert.equal(clip(s, 3), 'aa');
    assert.equal(clip(s, 4), s);
    assert.equal(clip('abc', 10), 'abc');
    assert.ok(clip('a'.repeat(99_999) + '😀', 100_000).isWellFormed());
  });
  it('utf8Length counts bytes', () => {
    assert.equal(utf8Length('a'), 1);
    assert.equal(utf8Length('é'), 2);
    assert.equal(utf8Length('₹'), 3);
    assert.equal(utf8Length('😀'), 4);
  });
  it('safeDeep cleans every string, keys included', () => {
    assert.deepEqual(safeDeep({ 'k\u0000': ['a\u0000', { b: 'x\uD800' }], n: 1, z: null }), { k: ['a', { b: 'x�' }], n: 1, z: null });
  });
});

describe('dates and ids from headers', () => {
  const now = Date.UTC(2026, 10, 29, 6, 0, 0);
  it('accepts a normal date and refuses far past / far future / 5-digit years', () => {
    assert.equal(boundedDate('Sat, 24 Oct 2026 11:15:00 +0530', now).iso, '2026-10-24T05:45:00.000Z');
    for (const d of ['Mon, 01 Jan 9999 00:00:00 +0000', '+099999-01-01T00:00:00.000Z', 'Mon, 01 Jan 1970 00:00:00 +0000', 'Mon, 01 Jan 2101 00:00:00 +0000']) {
      const r = boundedDate(d, now);
      assert.equal(r.iso, new Date(now).toISOString(), d);
      assert.match(r.note ?? '', /out of range/);
    }
    assert.equal(boundedDate('garbage', now).iso, new Date(now).toISOString());
    assert.equal(boundedDate(undefined, now).note, null);
  });
  it('Gmail ids must be decimal', () => {
    assert.equal(gmailNumber('1879908795976617680'), '1879908795976617680');
    assert.equal(gmailNumber('12; drop'), null);
    assert.equal(gmailNumber('1'.repeat(40)), null);
    assert.equal(gmailNumber(null), null);
  });
});

describe('permanent database errors', () => {
  it('data exceptions and limits are permanent; serialization, locks, FK and unknown are not', () => {
    for (const c of ['22P05', '22P02', '22009', '22007', '22001', '22023', '23514', '23502', '54000']) assert.equal(isPermanentDbError(c), true, c);
    for (const c of ['40001', '40P01', '55P03', '57014', '23503', '23505', '08006', 'PGRST301', '', null, undefined]) assert.equal(isPermanentDbError(c), false, String(c));
  });
  it('quickHeaders reads Message-ID / Subject / From without a MIME parser and makes them safe', () => {
    const raw = new TextEncoder().encode('From: "A" <A@Insurer.example>\r\nSubject: x\u0000y\r\n folded\r\nMessage-ID: <m-1@x>\r\n\r\nFrom: body@evil.com\r\n');
    assert.deepEqual(quickHeaders(raw), { messageId: 'm-1@x', subject: 'xy folded', from: 'a@insurer.example' });
    assert.deepEqual(quickHeaders(new TextEncoder().encode('garbage')), { messageId: null, subject: null, from: null });
  });
  it('failureMessageId matches the full path (long ids hashed, else Gmail id, else raw hash)', async () => {
    const sha = 'f'.repeat(64);
    assert.equal(await failureMessageId({ messageId: 'm@x', subject: null, from: null }, '5', sha, sha256Hex), 'm@x');
    assert.match(await failureMessageId({ messageId: 'x'.repeat(700), subject: null, from: null }, null, sha, sha256Hex), /^long-[0-9a-f]{64}$/);
    assert.equal(await failureMessageId({ messageId: null, subject: null, from: null }, '5', sha, sha256Hex), 'gmail-5');
    assert.equal(await failureMessageId({ messageId: null, subject: null, from: null }, null, sha, sha256Hex), `sha-${sha}`);
  });
});

describe('Authentication-Results parsing', () => {
  it('reads authserv-id, results and properties; comments are ignored', () => {
    const p = parseAuthResults('mx.google.com; dkim=pass (2048-bit key; secure) header.i=@a.com header.s=s; spf=softfail (google.com: x) smtp.mailfrom=b@c.com', false);
    assert.equal(p?.authservId, 'mx.google.com');
    assert.deepEqual(p?.results.map((r) => `${r.method}=${r.result}`), ['dkim=pass', 'spf=softfail']);
    assert.equal(p?.results[0].props['header.i'], '@a.com');
    assert.equal(parseAuthResults('i=2; mx.cloudflare.net; arc=pass', true)?.instance, 2);
    assert.equal(parseAuthResults('mx.cloudflare.net; arc=pass', true), null);
  });
  it('a huge or nested-comment header stays cheap and fails closed', () => {
    const t = Date.now();
    const r = senderAuthentication([{ name: 'authentication-results', value: 'mx.google.com; ' + '('.repeat(100_000) }], 'a.com', ['a.com']);
    assert.notEqual(r.result, 'pass');
    assert.ok(Date.now() - t < 200);
  });
});

describe('push path (email.ts) tells the function where the mail came from', () => {
  it('posts with x-intake-via: push', async () => {
    let headers: Record<string, string> = {};
    const post = (async (_u: string, init: RequestInit) => { headers = init.headers as Record<string, string>; return new Response('{}'); }) as typeof fetch;
    await handleInbound({ from: 'shared@gmail.com', to: 'i@in.test', raw: new TextEncoder().encode('x') },
      { INTAKE_URL: 'https://x.test/intake', INTAKE_SECRET: 's', GMAIL_USER: 'shared@gmail.com' }, post);
    assert.equal(headers['x-intake-via'], 'push');
  });
});

describe('retry cron: a retry that crashes the function is closed, transient ones are left to the lease', () => {
  const env: RetryEnv = { INTAKE_URL: 'https://x.supabase.co/functions/v1/intake', INTAKE_SECRET: 's', GMAIL_USER: 'g@gmail.com' };
  it('classifies statuses', () => {
    for (const s of [546, 400, 413, 422, 501]) assert.equal(retryCrashed(s), true, String(s));
    for (const s of [0, 200, 401, 404, 409, 429, 500, 502, 503, 504]) assert.equal(retryCrashed(s), false, String(s));
  });
  for (const [status, closed] of [[546, true], [503, false]] as const) {
    it(`retry answered ${status} → ${closed ? 'retry-failed is called' : 'nothing more is done'}`, async () => {
      const calls: string[] = [];
      const post = (async (url: string) => {
        const u = new URL(url);
        calls.push(u.searchParams.get('op') ?? `retry=${u.searchParams.get('retry')}`);
        if (u.searchParams.get('op') === 'claim-retries') return new Response(JSON.stringify({ items: [{ id: 'e-1', raw_storage_path: 'p' }] }));
        if (u.searchParams.get('op') === 'escalate-retries') return new Response(JSON.stringify({ alerts: [] }));
        if (u.searchParams.get('op') === 'retry-failed') {
          assert.equal(u.searchParams.get('id'), 'e-1');
          return new Response(JSON.stringify({ result: 'failed' }));
        }
        return new Response('{}', { status });
      }) as typeof fetch;
      const r = await runRetryQueue(env, null, post, () => {});
      assert.deepEqual(calls, closed ? ['claim-retries', 'retry=e-1', 'retry-failed', 'escalate-retries'] : ['claim-retries', 'retry=e-1', 'escalate-retries']);
      assert.equal(r.outcomes[0].closed, closed ? true : undefined);
    });
  }
});
