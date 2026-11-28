// Agent E (hostile input): intake parser and relay. SEC-IN-1/2/3 were fixed on 2026-11-29 (todo markers
// removed); the tests below now assert the fixed behaviour.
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
/** Gmail's passing verdict for the IGI domain, as the receiving server prepends it (top of the message). */
const gmailPass = (raw: string) =>
  'Authentication-Results: mx.google.com; dkim=pass header.i=@indusindinsurance.com; spf=pass smtp.mailfrom=x@indusindinsurance.com; dmarc=pass header.from=indusindinsurance.com\r\n' + raw;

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
  it('Authentication-Results saying dkim/spf/dmarc FAIL must not allow create_case', async () => {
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

  it('received_at from a Date header with a 5-digit year is not passed on as an out-of-range ISO string', async () => {
    const raw = igiWith((r) => r.replace(/^Date:.*$/m, 'Date: Mon, 01 Jan 99999 00:00:00 +0000'));
    const d = processEmail(await parse(raw), cfg);
    assert.match(d.received_at, /^\d{4}-\d{2}-\d{2}T/);
  });
  it('received_at is not accepted from the far future (TAT clock) or before 2000', async () => {
    const raw = igiWith((r) => r.replace(/^Date:.*$/m, 'Date: Mon, 01 Jan 9999 00:00:00 +0000'));
    const d = processEmail(await parse(raw), cfg);
    assert.ok(Date.parse(d.received_at) < Date.now() + 3 * 86_400_000, d.received_at);
  });
  it('a NUL byte in the body does not reach the decision JSON', async () => {
    const d = processEmail(await parse(simple('From: a@indusindinsurance.com', 'note\u0000x')), cfg);
    assert.ok(!jsonOf(d).includes('\\u0000'));
  });
  it('a NUL in the subject / display name does not reach the decision JSON', async () => {
    const e = await parse(simple('From: =?utf-8?Q?a=00b?= <a@indusindinsurance.com>').replace('Subject: s', 'Subject: =?utf-8?Q?x=00y?='));
    assert.ok(!jsonOf(processEmail(e, cfg)).includes('\\u0000'));
  });
  it('a NUL in an attachment file name does not reach the decision JSON (variant of 2b)', async () => {
    const raw = `Message-ID: <att@t>\r\nFrom: a@evil.com\r\nSubject: s\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nhi\r\n--B\r\nContent-Type: application/pdf; name="=?utf-8?Q?a=00b.pdf?="\r\nContent-Disposition: attachment; filename="=?utf-8?Q?a=00b.pdf?="\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n--B--\r\n`;
    assert.ok(!jsonOf(processEmail(await parse(raw), cfg)).includes('\\u0000'));
  });
  it('body_text cut at 100 000 characters never ends in half a surrogate pair', async () => {
    const body = 'a'.repeat(99_999) + '😀' + 'tail';
    const d = processEmail(await parse(simple('From: a@indusindinsurance.com', body)), cfg);
    assert.ok(wellFormed(d.body_text));
  });
  it('a 3 000-character claim number is refused or shortened before it reaches the unique index', async () => {
    const raw = gmailPass(igiWith((r) => r.replaceAll('3100000001', '9'.repeat(3000))));
    const d = processEmail(await parse(raw), cfg);
    assert.ok(d.action !== 'create_case' || (d.claim_no ?? '').length <= 200, `action=${d.action} claim_no length=${d.claim_no?.length}`);
    assert.ok((d.claim_no ?? '').length <= 100, `claim_no length=${d.claim_no?.length}`);
    assert.equal(d.action, 'review');   // the clipped subject no longer matches the template, or the value is dropped
  });
  it('an over-long claim number in the body table is dropped as a value (review, missing insurer_claim_no)', async () => {
    const { processEmail: pe } = await import('../../../supabase/functions/_shared/intake/index.ts');
    const tpl = cfg.templates.find((t) => t.id === 'tpl-IGI-motor-od')!;
    // same template without the subject group, so the claim number comes from the table only
    const c2 = { ...cfg, templates: cfg.templates.map((t) => (t === tpl ? { ...t, intake_rules: { ...t.intake_rules, subject_groups: { variant: 1 } } } : t)) };
    const ok = pe(await parse(gmailPass(igiWith((r) => r))), c2);
    assert.equal(ok.action, 'create_case');                       // control: the table value alone is enough
    assert.equal(ok.fields.insurer_claim_no?.source, 'table');
    const raw = gmailPass(igiWith((r) => r.replace('<span style="font-size:10pt">3100000001</span>', `<span>${'9'.repeat(3000)}</span>`)));
    const d = pe(await parse(raw), c2);
    assert.equal(d.claim_no, null);
    assert.equal(d.action, 'review');
    assert.ok(d.missing_required.includes('insurer_claim_no'));
    assert.ok(d.notes.some((n) => /insurer_claim_no longer than 100/.test(n)), d.notes.join(' | '));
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
    it(`htmlToText stays linear on ${name} (40-60 KB)`, () => {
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

describe('SEC-IN-1 / SEC-EF-2 sender authentication decides the D26 auto-create', () => {
  const IGI = 'indusindinsurance.com';
  const ar = (id: string, results: string) => `Authentication-Results: ${id}; ${results}\r\n`;
  const decide = async (headers: string, extra: Partial<typeof cfg> = {}) =>
    processEmail(await parse(headers + fixture('igi-new-od.eml')), { ...cfg, ...extra });

  it('Gmail (IMAP path) dmarc=pass for the insurer domain → create_case', async () => {
    const d = await decide(ar('mx.google.com', `dkim=pass header.i=@${IGI}; spf=pass smtp.mailfrom=a@${IGI}; dmarc=pass header.from=${IGI}`));
    assert.equal(d.action, 'create_case');
    assert.equal(d.sender_auth?.result, 'pass');
  });
  it('Cloudflare Email Routing (push path) verdict is trusted as well', async () => {
    const d = await decide(ar('mx.cloudflare.net', `spf=pass smtp.mailfrom=x+caf_@gmail.com; dkim=pass header.d=${IGI}; dmarc=pass header.from=${IGI}`));
    assert.equal(d.action, 'create_case');
  });
  it('no Authentication-Results at all → review (never dropped)', async () => {
    const d = await decide('');
    assert.equal(d.action, 'review');
    assert.equal(d.sender_auth?.result, 'none');
    assert.equal(d.insurer_id, 'ins-IGI');
  });
  it('a forged "pass" written by the sender BELOW the receiving server\'s own header is ignored', async () => {
    const d = await decide(ar('mx.cloudflare.net', `spf=fail smtp.mailfrom=evil.com; dkim=none; dmarc=fail header.from=${IGI}`)
      + ar('mx.google.com', `dkim=pass header.d=${IGI}; dmarc=pass header.from=${IGI}`));
    assert.equal(d.action, 'review');
    assert.equal(d.sender_auth?.result, 'fail');
  });
  it('a topmost header from an untrusted server → review', async () => {
    const d = await decide(ar('mx.evil.example', `dkim=pass header.d=${IGI}; dmarc=pass header.from=${IGI}`));
    assert.equal(d.action, 'review');
    assert.equal(d.sender_auth?.result, 'untrusted');
  });
  it('the trusted list is configurable (push-only list refuses a Gmail header)', async () => {
    const d = await decide(ar('mx.google.com', `dmarc=pass header.from=${IGI}`), { trusted_authserv_ids: ['mx.cloudflare.net'] });
    assert.equal(d.action, 'review');
  });
  it('dkim / spf pass for a DIFFERENT domain does not count', async () => {
    const d = await decide(ar('mx.google.com', `dkim=pass header.d=evil.com; spf=pass smtp.mailfrom=a@evil.com; dmarc=fail header.from=${IGI}`));
    assert.equal(d.action, 'review');
  });
  it('dkim=pass aligned with the insurer domain counts without a dmarc result', async () => {
    const d = await decide(ar('mx.google.com', `dkim=pass (good signature) header.d=mail.${IGI} header.s=s1`));
    assert.equal(d.action, 'create_case');
  });
  it('forwarded mail: Cloudflare fails SPF/DMARC but arc=pass → Gmail\'s sealed ARC verdict of the original delivery is used', async () => {
    const d = await decide(ar('mx.cloudflare.net', `spf=pass smtp.mailfrom=fwd@gmail.com; dkim=none; dmarc=fail header.from=${IGI}; arc=pass`)
      + `ARC-Authentication-Results: i=1; mx.google.com; spf=pass smtp.mailfrom=a@${IGI}; dmarc=pass header.from=${IGI}\r\n`);
    assert.equal(d.action, 'create_case');
    assert.equal(d.sender_auth?.via_arc, true);
  });
  it('arc=pass does not help when the ARC result itself is from an untrusted server or failed', async () => {
    const cf = ar('mx.cloudflare.net', `dmarc=fail header.from=${IGI}; arc=pass`);
    assert.equal((await decide(cf + `ARC-Authentication-Results: i=1; mx.evil.example; dmarc=pass header.from=${IGI}\r\n`)).action, 'review');
    assert.equal((await decide(cf + `ARC-Authentication-Results: i=1; mx.google.com; dmarc=fail header.from=${IGI}\r\n`)).action, 'review');
    // without arc=pass the ARC header is not consulted at all
    assert.equal((await decide(ar('mx.cloudflare.net', `dmarc=fail header.from=${IGI}`)
      + `ARC-Authentication-Results: i=1; mx.google.com; dmarc=pass header.from=${IGI}\r\n`)).action, 'review');
  });
  it('an unauthenticated reply still attaches to its case, with a note for staff', async () => {
    const d = processEmail(await parse(fixture('igi-reply-reminder.eml')), cfg);
    assert.equal(d.action, 'attach_to_case');
    assert.ok(d.notes.some((n) => /Sender not authenticated/.test(n)));
  });
});

describe('SEC-IN-3 the unmatched path never converts more than a bounded slice of HTML', () => {
  it('a 2 MB hostile HTML body from an unknown sender is cheap and stored bounded', async () => {
    const html = '<a'.repeat(1_000_000);
    const e = await parse(simple('From: a@evil.com', html, 'text/html; charset=utf-8'));
    const t = Date.now();
    const d = processEmail(e, cfg);
    assert.equal(d.action, 'unmatched');
    assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
    assert.ok(d.body_text.length <= 100_000);
  });
  it('100 KB of unclosed tags converts well under 50 ms', () => {
    const t = Date.now();
    htmlToText('<a<style><!--<tr '.repeat(6_000));
    assert.ok(Date.now() - t < 50, `${Date.now() - t} ms`);
  });
});
