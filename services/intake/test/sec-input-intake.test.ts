// Agent E (hostile input): intake parser and relay. Tests marked `todo` document a real defect (SEC-IN-n);
// they run, fail today, and flip to passing once fixed (then remove the todo flag).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import PostalMime from 'postal-mime';
import { htmlToText, processEmail } from '../../../supabase/functions/_shared/intake/index.ts';
import { findInsurer } from '../../../supabase/functions/_shared/intake/detect.ts';
import { fromPostalMime } from '../../../supabase/functions/_shared/intake/mime.ts';
import { fromCriteria } from '../worker/relay.ts';
import { baseAddress, handleInbound } from '../worker/email.ts';
import { configFromYaml } from '../src/template-config.ts';

const cfg = configFromYaml();
const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const parse = async (raw: string) => fromPostalMime(await PostalMime.parse(raw));
const simple = (headers: string, body = 'hello', ct = 'text/plain; charset=utf-8') =>
  `Message-ID: <sec@test>\r\n${headers}\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: ${ct}\r\n\r\n${body}\r\n`;

/** A real IGI "create_case" mail with one header / the subject replaced. */
const igiWith = (edit: (raw: string) => string) => edit(fixture('igi-new-od.eml'));

describe('sender spoofing against the insurer domain match', () => {
  const notInsurer = [
    'From: x@indusindinsurance.com.evil.com',
    'From: "claims@indusindinsurance.com" <a@evil.com>',
    'From: a@evil.com, b@indusindinsurance.com',
    'From: grp: a@evil.com, b@indusindinsurance.com;',
    'From: <a@indusindinsurance.com@evil.com>',
    'From: a@evil.com\r\nReply-To: c@indusindinsurance.com',
    'From: a@evilindusindinsurance.com',
    'From: evil@evil.com (a@indusindinsurance.com)',
    'From: a@indusindinsurance.com.',
    'From: a@indusindinsurance.com\u200b.evil.com',
  ];
  for (const h of notInsurer) {
    it(`not an insurer: ${JSON.stringify(h)}`, async () => {
      const e = await parse(simple(h));
      assert.equal(findInsurer(e, cfg), null);
      assert.equal(processEmail(e, cfg).action, 'unmatched');
    });
  }
  it('real subdomain and upper-case addresses of the insurer are accepted (by design)', async () => {
    assert.ok(findInsurer(await parse(simple('From: A@MAIL.INDUSINDINSURANCE.COM')), cfg));
  });
  it('a subject / header line cannot be injected through folded whitespace', async () => {
    const e = await parse(simple('From: a@evil.com').replace('Subject: s', 'Subject: s\r\n Bcc: victim@x.com\r\n From: a@indusindinsurance.com'));
    assert.equal(e.from.address, 'a@evil.com');
    assert.equal(findInsurer(e, cfg), null);
  });
  it('ONLY_FROM terms cannot break out of the IMAP quoted string', () => {
    for (const evil of ['x" OR ALL "', 'a\\" ALL']) {
      const c = fromCriteria(evil);
      assert.match(c, /^FROM "[^"\\]*"$/, c); // one term, no quote or backslash inside the value
    }
  });
  it('push path: envelope sender must be the shared mailbox; +tags and case are normalised, look-alikes refused', async () => {
    const env = { INTAKE_URL: 'https://x.test/intake', INTAKE_SECRET: 's', GMAIL_USER: 'Shared@gmail.com' };
    const raw = new TextEncoder().encode('x');
    const post = async () => new Response('{}', { status: 200 });
    assert.equal((await handleInbound({ from: 'shared+caf_=a=b@gmail.com', to: 'i@in.test', raw }, env, post as typeof fetch)).kind, 'relayed');
    for (const from of ['shared@gmail.com.evil.com', 'xshared@gmail.com', 'shared@googlemail.com', 'attacker@evil.com', '', 'shared@gmail.com@evil.com']) {
      const r = await handleInbound({ from, to: 'i@in.test', raw }, env, post as typeof fetch);
      assert.equal(r.kind, 'rejected_sender', from);
    }
    assert.equal(baseAddress('A+b@X.com'), 'a@x.com');
  });
  it('empty ALLOWED_SENDERS / empty GMAIL_USER never allows an empty envelope sender', async () => {
    const env = { INTAKE_URL: 'https://x.test/intake', INTAKE_SECRET: 's', GMAIL_USER: '', ALLOWED_SENDERS: ' , ' };
    const r = await handleInbound({ from: '', to: 'i@in.test', raw: new TextEncoder().encode('x') }, env, (async () => new Response('{}')) as typeof fetch);
    assert.equal(r.kind, 'rejected_sender');
  });
});

describe('SEC-IN-1 no sender authentication: a forged insurer From creates a case without review', () => {
  it('Authentication-Results saying dkim/spf/dmarc FAIL must not allow create_case', { todo: 'SEC-IN-1 intake never reads Authentication-Results / DKIM; D26 auto-create trusts the From header' }, async () => {
    const raw = igiWith((r) => `Authentication-Results: mx.google.com; dkim=fail; spf=fail smtp.mailfrom=evil.com; dmarc=fail header.from=indusindinsurance.com\r\n${r}`);
    const d = processEmail(await parse(raw), cfg);
    assert.notEqual(d.action, 'create_case');
  });
});

describe('SEC-IN-2 header / body values that Postgres cannot store make intake_ingest throw (500, retried forever)', () => {
  // intake/index.ts answers 500 on a database error; relay.ts keeps the UID and retries it every run, so one
  // mail blocks everything behind it. Verified on the local database: \u0000 in jsonb -> 22P05, a lone surrogate
  // -> 22P02, '+099999-…' timestamptz -> 22007, btree index row > 2704 bytes on cases(insurer_id, insurer_claim_no) -> 54000.
  const wellFormed = (s: string) => s.isWellFormed();
  const jsonOf = (d: unknown) => JSON.stringify(d);

  it('received_at from a Date header with a 5-digit year is not passed on as an out-of-range ISO string', { todo: 'SEC-IN-2a Date: year 99999 -> "+099999-01-01T…" which timestamptz rejects' }, async () => {
    const raw = igiWith((r) => r.replace(/^Date:.*$/m, 'Date: Mon, 01 Jan 99999 00:00:00 +0000'));
    const d = processEmail(await parse(raw), cfg);
    assert.match(d.received_at, /^\d{4}-\d{2}-\d{2}T/);
  });
  it('received_at is not accepted from the far future (TAT clock) or before 2000', { todo: 'SEC-IN-2a received_at = Date header verbatim (9999-01-01 accepted)' }, async () => {
    const raw = igiWith((r) => r.replace(/^Date:.*$/m, 'Date: Mon, 01 Jan 9999 00:00:00 +0000'));
    const d = processEmail(await parse(raw), cfg);
    assert.ok(Date.parse(d.received_at) < Date.now() + 3 * 86_400_000, d.received_at);
  });
  it('a NUL byte in the body does not reach the decision JSON', { todo: 'SEC-IN-2b NUL survives postal-mime into body_text; jsonb refuses \\u0000' }, async () => {
    const d = processEmail(await parse(simple('From: a@indusindinsurance.com', 'note\u0000x')), cfg);
    assert.ok(!jsonOf(d).includes('\\u0000'));
  });
  it('a NUL in the subject / display name does not reach the decision JSON', { todo: 'SEC-IN-2b' }, async () => {
    const e = await parse(simple('From: =?utf-8?Q?a=00b?= <a@indusindinsurance.com>').replace('Subject: s', 'Subject: =?utf-8?Q?x=00y?='));
    assert.ok(!jsonOf(processEmail(e, cfg)).includes('\\u0000'));
  });
  it('a NUL in an attachment file name does not reach the decision JSON (variant of 2b)', { todo: 'SEC-IN-2b variant: attachments[].filename / content_id are copied verbatim' }, async () => {
    const raw = `Message-ID: <att@t>\r\nFrom: a@evil.com\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nhi\r\n--B\r\nContent-Type: application/pdf; name="=?utf-8?Q?a=00b.pdf?="\r\nContent-Disposition: attachment; filename="=?utf-8?Q?a=00b.pdf?="\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n--B--\r\n`;
    assert.ok(!jsonOf(processEmail(await parse(raw), cfg)).includes('\\u0000'));
  });
  it('body_text cut at 100 000 characters never ends in half a surrogate pair', { todo: 'SEC-IN-2c slice(0, 100_000) can split an emoji -> lone surrogate -> invalid json for Postgres' }, async () => {
    const body = 'a'.repeat(99_999) + '😀' + 'tail';
    const d = processEmail(await parse(simple('From: a@indusindinsurance.com', body)), cfg);
    assert.ok(wellFormed(d.body_text));
  });
  it('a 3 000-character claim number is refused or shortened before it reaches the unique index', { todo: 'SEC-IN-2d no length cap on claim_no / field values' }, async () => {
    const raw = igiWith((r) => r.replace('3100000001', '9'.repeat(3000)));
    const d = processEmail(await parse(raw), cfg);
    assert.ok(d.action !== 'create_case' || (d.claim_no ?? '').length <= 200, `action=${d.action} claim_no length=${d.claim_no?.length}`);
  });
});

describe('SEC-IN-3 quadratic HTML helpers (CPU bomb in the edge function)', () => {
  // processEmail() calls bodyText() -> htmlToText() for EVERY mail before the sender is checked, so the bomb needs
  // no valid From. 100 KB measured at ~6 s on a laptop (edge CPU limit is about 2 s; 546 -> relay retries forever).
  const budgetMs = 250;
  const time = (f: () => unknown) => {
    const t = Date.now();
    f();
    return Date.now() - t;
  };
  for (const [name, html] of [
    ['unclosed tags "<a<a<a…"', '<a'.repeat(20_000)],
    ['unclosed <style>', '<style>'.repeat(10_000)],
    ['unclosed comments', '<!--'.repeat(15_000)],
    ['unterminated <tr', '<tr '.repeat(15_000)],
  ] as const) {
    it(`htmlToText stays linear on ${name} (40-60 KB)`, { todo: 'SEC-IN-3 regexes with [^>]+ / [\\s\\S]*? restart at every "<" -> O(n^2)' }, () => {
      const ms = time(() => htmlToText(html));
      assert.ok(ms < budgetMs, `${ms} ms for ${html.length} bytes`);
    });
  }
  it('ordinary mail is fast (sanity)', () => {
    assert.ok(time(() => htmlToText(`<table>${'<tr><td>a</td><td>b</td></tr>'.repeat(2000)}</table>`)) < budgetMs);
  });
});

describe('MIME bombs and odd encodings are bounded or rejected cleanly', () => {
  it('3 000-deep nested multipart is rejected by the parser (caught by intake as a recorded failure)', async () => {
    let body = 'x';
    for (let i = 0; i < 3000; i++) body = `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n${body}\r\n--b${i}--\r\n`;
    await assert.rejects(() => parse(`Message-ID: <a@b>\r\nFrom: a@b.com\r\nSubject: s\r\nMIME-Version: 1.0\r\n${body}`), /nesting/i);
  });
  it('5 000 tiny attachments parse in bounded time', async () => {
    let parts = '';
    for (let i = 0; i < 5000; i++) parts += `--B\r\nContent-Type: application/pdf; name="f${i}.pdf"\r\nContent-Disposition: attachment; filename="f${i}.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n`;
    const t = Date.now();
    const e = await parse(`Message-ID: <a@b>\r\nFrom: a@b.com\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n${parts}--B--\r\n`);
    assert.equal(e.attachments.length, 5000);
    assert.ok(Date.now() - t < 5000);
  });
  it('unknown / dangerous charsets do not throw', async () => {
    for (const cs of ['bogus-9', 'utf-7', 'x-user-defined', '"']) {
      const e = await parse(simple('From: a@b.com', 'hello', `text/plain; charset=${cs}`));
      assert.equal(typeof e.text, 'string');
    }
  });
  it('a message without any Message-ID and without a Gmail id is refused (recorded as failed by intake)', async () => {
    await assert.rejects(() => fromPostalMime(await_pm('From: a@b.com\r\nSubject: s\r\n\r\nx')), /Message-ID/);
  });
  it('claim numbers carrying SQL / HTML stay inert data (parameterised rpc; React escapes)', async () => {
    const payload = `3100000001'; drop table cases;--<img src=x onerror=alert(1)>`;
    const d = processEmail(await parse(igiWith((r) => r.replace('3100000001', payload))), cfg);
    // the IGI subject pattern wants digits: the mail goes to review instead of creating a case
    assert.notEqual(d.action, 'create_case');
  });
});

// helper: PostalMime without await at call site for assert.rejects
function await_pm(raw: string) {
  return PostalMime.parse(raw) as unknown as Parameters<typeof fromPostalMime>[0];
}
