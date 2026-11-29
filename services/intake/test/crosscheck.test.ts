import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareAmounts,
  compareDates,
  compareNames,
  compareRefs,
  compareRegLike,
  crosscheck,
  namePairHash,
  normaliseAmount,
  normaliseDate,
  normaliseName,
  normaliseRef,
  normaliseRegLike,
  normaliseValue,
  parseName,
  sha256Hex,
} from '../../../supabase/functions/_shared/crosscheck/index.ts';
import type { CheckGroupInput, CheckValue, CheckKind } from '../../../supabase/functions/_shared/crosscheck/index.ts';

test('sha256 known vectors', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  // multi-byte input
  assert.equal(sha256Hex('é').length, 64);
});

// ---------------------------------------------------------------- dates

const DATE_FORMS: Array<[string, string]> = [
  ['05/11/2026', '2026-11-05'],
  ['5/11/26', '2026-11-05'],
  ['05.11.2026', '2026-11-05'],
  ['05-11-26', '2026-11-05'],
  ['05 - 11 - 2026', '2026-11-05'],
  ['2026-11-05', '2026-11-05'],
  ['2026-11-05T14:30:00', '2026-11-05'],
  ['5 Nov 2026', '2026-11-05'],
  ['05-Nov-26', '2026-11-05'],
  ['5th November, 2026', '2026-11-05'],
  ['November 5, 2026', '2026-11-05'],
  ['Nov 5 2026', '2026-11-05'],
  ['०५/११/२०२६', '2026-11-05'],
  ['०५.११.२६', '2026-11-05'],
  ['05/11/2026 02:30 PM', '2026-11-05'],
  ['29/02/2024', '2024-02-29'],
  ['11/05/2026', '2026-05-11'], // day first always
];
for (const [raw, iso] of DATE_FORMS) {
  test(`date normalise ${raw}`, () => assert.equal(normaliseDate(raw, false), iso));
}

for (const raw of ['', 'soon', '31/02/2026', '13/13/2026', '00/01/2026', '29/02/2025', '2026', 'Nov 2026', '5 Foo 2026']) {
  test(`date unreadable ${JSON.stringify(raw)}`, () => assert.equal(normaliseDate(raw, false), ''));
}

test('datetime normalise keeps time, 12h and 24h', () => {
  assert.equal(normaliseDate('05/11/2026 14:30', true), '2026-11-05T14:30');
  assert.equal(normaliseDate('05/11/2026 2:30 pm', true), '2026-11-05T14:30');
  assert.equal(normaliseDate('05/11/2026 12:15 AM', true), '2026-11-05T00:15');
  assert.equal(normaliseDate('05/11/2026 12:15 PM', true), '2026-11-05T12:15');
  assert.equal(normaliseDate('05/11/2026 1430 hrs', true), '2026-11-05T14:30');
  assert.equal(normaliseDate('५/११/२०२६ १४:३०', true), '2026-11-05T14:30');
  assert.equal(normaliseDate('05/11/2026 9 pm', true), '2026-11-05T21:00');
  assert.equal(normaliseDate('05/11/2026', true), '2026-11-05');
  assert.equal(normaliseDate('05/11/2026 25:00', true), '');
  assert.equal(normaliseDate('05/11/2026 14:75', true), '');
});

const DATE_PAIRS: Array<[string, string, boolean, string]> = [
  ['05/11/2026', '5 Nov 2026', false, 'match'],
  ['05/11/2026', '०५.११.२०२६', false, 'match'],
  ['05/11/2026', '2026-11-05', false, 'match'],
  ['05/11/2026', '06/11/2026', false, 'mismatch'],
  ['05/11/2026', '11/05/2026', false, 'mismatch'], // not swapped
  ['05/11/2026 10:00', '05/11/2026 22:00', false, 'match'], // date kind ignores time
  ['05/11/2026 14:30', '05/11/2026 15:30', true, 'match'], // exactly 60
  ['05/11/2026 14:30', '05/11/2026 15:31', true, 'mismatch'],
  ['05/11/2026 23:50', '06/11/2026 00:20', true, 'match'], // across midnight
  ['05/11/2026 14:30', '05/11/2026', true, 'match'],
  ['05/11/2026 14:30', '06/11/2026', true, 'mismatch'],
  ['05/11/2026 2:30 PM', '2026-11-05 14:40', true, 'match'],
  ['05/11/2026', 'unknown', false, 'unreadable'],
];
for (const [a, b, t, want] of DATE_PAIRS) {
  test(`dates ${a} vs ${b} (${t ? 'datetime' : 'date'}) = ${want}`, () => {
    assert.equal(compareDates(a, b, t).verdict, want);
    assert.equal(compareDates(b, a, t).verdict, want);
  });
}

test('datetime mismatch reason shows the times', () => {
  const r = compareDates('05/11/2026 10:00', '05/11/2026 13:15', true);
  assert.match(r.detail, /10:00/);
  assert.match(r.detail, /13:15/);
  assert.match(r.detail, /195 minutes/);
});

// ---------------------------------------------------------------- amounts

const AMOUNTS: Array<[string, string]> = [
  ['₹1,23,456.00', '123456'],
  ['Rs. 1,23,456/-', '123456'],
  ['Rs 123456', '123456'],
  ['INR 1,23,456', '123456'],
  ['123456', '123456'],
  ['1.5 lakh', '150000'],
  ['1.5 Lakhs', '150000'],
  ['2 lac', '200000'],
  ['₹ 2.25 crore', '22500000'],
  ['1 cr', '10000000'],
  ['१,२३,४५६', '123456'],
  ['₹५०,०००/-', '50000'],
  ['0.5 lakh', '50000'],
  ['1000.50', '1001'],
  ['1000.49', '1000'],
  ['Rs. 45,000 only', '45000'],
  ['12,34,567.89', '1234568'],
];
for (const [raw, want] of AMOUNTS) {
  test(`amount ${raw}`, () => assert.equal(normaliseAmount(raw), want));
}
for (const raw of ['', 'abc', 'Rs.', 'one lakh', '1.2.3', '5 thousand', '-500']) {
  test(`amount unreadable ${JSON.stringify(raw)}`, () => assert.equal(normaliseAmount(raw), ''));
}
test('amount pairs', () => {
  assert.equal(compareAmounts('₹1,50,000', '1.5 lakh').verdict, 'match');
  assert.equal(compareAmounts('Rs 1,50,000/-', '150000.00').verdict, 'match');
  assert.equal(compareAmounts('१,५०,०००', '1.5 Lakh').verdict, 'match');
  const m = compareAmounts('₹1,50,000', '₹1,51,000');
  assert.equal(m.verdict, 'mismatch');
  assert.match(m.detail, /1,50,000/);
  assert.match(m.detail, /1,51,000/);
  assert.equal(compareAmounts('₹1', 'x').verdict, 'unreadable');
});

// ---------------------------------------------------------------- reg / chassis / engine

test('reg_no formatting only never mismatches', () => {
  const forms = ['MH12AB1234', 'MH 12 AB 1234', 'MH-12-AB-1234', 'mh12ab1234', 'MH.12.AB.1234', 'MH12 AB-1234', 'MH१२AB१२३४'];
  for (const a of forms) for (const b of forms) assert.equal(compareRegLike('reg_no', a, b).verdict, 'match', `${a} vs ${b}`);
  assert.equal(normaliseRegLike('MH 12 AB 1234'), 'MH12AB1234');
});
test('reg_no real differences', () => {
  assert.equal(compareRegLike('reg_no', 'MH12AB1234', 'MH12AB1235').verdict, 'mismatch');
  assert.equal(compareRegLike('reg_no', 'MH12AB1234', 'MH14AB1234').verdict, 'mismatch');
  assert.equal(compareRegLike('reg_no', 'MH12AB1234', 'MH12AB123').verdict, 'mismatch');
  assert.equal(compareRegLike('reg_no', 'MH12AB1234', '').verdict, 'unreadable');
});
test('reg_no O/0 and I/1 near match is a mismatch that says so', () => {
  for (const [a, b] of [['MH12AB1O34', 'MH12AB1034'], ['MH12AB1234', 'MH12AB1Z34'.replace('Z', '2')], ['MH12AI1234', 'MH12A11234'], ['MH12AB0234', 'MH12ABO234']]) {
    if (a === b) continue;
    const r = compareRegLike('reg_no', a, b);
    assert.equal(r.verdict, 'mismatch', `${a} ${b}`);
    assert.match(r.detail, /near match/);
  }
  // two swaps are not a near match
  const two = compareRegLike('reg_no', 'MH12AB1O3O', 'MH12AB1030');
  assert.equal(two.verdict, 'mismatch');
  assert.doesNotMatch(two.detail, /near match/);
  // only the O/0 and I/1 pairs count
  assert.doesNotMatch(compareRegLike('reg_no', 'MH12AB1234', 'MH12AB1334').detail, /near match/);
  assert.doesNotMatch(compareRegLike('reg_no', 'MH12AB1S34', 'MH12AB1534').detail, /near match/);
});
test('chassis / engine suffix rule', () => {
  assert.equal(compareRegLike('chassis_no', 'MA3EWDE1S00123456', '123456').verdict, 'match');
  assert.equal(compareRegLike('chassis_no', 'MA3EWDE1S00123456', 'E1S00123456').verdict, 'match');
  assert.equal(compareRegLike('engine_no', 'K10BN1234567', 'k10b n1234567').verdict, 'match');
  assert.equal(compareRegLike('engine_no', 'K10BN1234567', '234567').verdict, 'match');
  // too short to trust (< 6)
  assert.equal(compareRegLike('chassis_no', 'MA3EWDE1S00123456', '23456').verdict, 'mismatch');
  // suffix must really be the end
  assert.equal(compareRegLike('chassis_no', 'MA3EWDE1S00123456', '012345').verdict, 'mismatch');
  // reg numbers have no suffix rule
  assert.equal(compareRegLike('reg_no', 'MH12AB1234', 'AB1234').verdict, 'mismatch');
  // near match on chassis too
  assert.match(compareRegLike('chassis_no', 'MA3EWDE1S00123456', 'MA3EWDE1SO0123456').detail, /near match/);
});

test('policy / claim numbers', () => {
  assert.equal(normaliseRef('3001/ 12345678 / 00-000'), '30011234567800-000'.replace('-', ''));
  assert.equal(compareRefs('3001/12345678/00/000', '3001 12345678 00 000').verdict, 'match');
  assert.equal(compareRefs('P-123/456', 'p123456').verdict, 'match');
  assert.equal(compareRefs('३००१/१२३', '3001/123').verdict, 'match');
  assert.equal(compareRefs('3001/123', '3001/124').verdict, 'mismatch');
  assert.equal(compareRefs('', '3001').verdict, 'unreadable');
});

// ---------------------------------------------------------------- names

const NAME_MATCH: Array<[string, string]> = [
  ['Ramesh Kumar Sharma', 'ramesh kumar sharma'],
  ['Ramesh Kumar Sharma', 'Sharma Ramesh Kumar'],
  ['Mr. Ramesh Sharma', 'Ramesh Sharma'],
  ['Shri Ramesh Sharma', 'RAMESH SHARMA'],
  ['Smt. Sunita Devi', 'Sunita Devi'],
  ['Kumari Sunita Devi', 'Sunita Devi'],
  ['Dr. Ramesh Sharma', 'Ramesh Sharma'],
  ['Ramesh Sharma S/o Ram Prasad', 'Ramesh Sharma'],
  ['Sunita W/o Ramesh Sharma', 'Sunita'],
  ['Ramesh Kumar Sharma', 'R. K. Sharma'],
  ['Ramesh Kumar Sharma', 'RK Sharma'],
  ['R K Sharma', 'R.K.Sharma'],
  ['Ramesh K Sharma', 'Ramesh Kumar Sharma'],
  ['R Sharma', 'Ramesh Sharma'],
  ["Anne D'Souza", 'Anne DSouza'],
  ['Mary-Ann Fernandes', 'Mary Ann Fernandes'],
  ['Sunita Kumari', 'sunita kumari'], // trailing Kumari is a surname, kept
  ['राम प्रसाद', 'श्री राम प्रसाद'],
  ['राम प्रसाद', 'प्रसाद राम'],
];
for (const [a, b] of NAME_MATCH) {
  test(`name match: ${a} / ${b}`, () => {
    assert.equal(compareNames(a, b).verdict, 'match', JSON.stringify([parseName(a), parseName(b)]));
    assert.equal(compareNames(b, a).verdict, 'match');
  });
}

const NAME_MISMATCH: Array<[string, string]> = [
  ['Ramesh Sharma', 'Suresh Gupta'],
  ['Mr. Anil Verma', 'Mrs. Pooja Singh'],
  ['R Sharma', 'Suresh Gupta'],
  ['Amit Patel', 'Zubair Khan'],
];
for (const [a, b] of NAME_MISMATCH) {
  test(`name mismatch: ${a} / ${b}`, () => {
    assert.equal(compareNames(a, b).verdict, 'mismatch');
    assert.equal(compareNames(b, a).verdict, 'mismatch');
  });
}

const NAME_UNSETTLED: Array<[string, string, RegExp]> = [
  ['राम प्रसाद', 'Ram Prasad', /script/],
  ['Ram Prasad', 'राम प्रसाद', /script/],
  ['रमेश शर्मा', 'Ramesh Sharma', /script/],
  ['R K', 'Ramesh Kumar', /initials/],
  ['R. S.', 'Ramesh Sharma', /initials/],
  ['Mohammed Ali', 'Muhammad Ali', /spelling/],
  ['Mohd Ali', 'Mohammed Ali', /spelling/],
  ['Mohan Lal', 'Mohan Laal', /spelling/],
  ['Shaikh Imran', 'Sheikh Imran', /spelling/],
  ['Ramesh Kumar', 'Suresh Kumar', /some name parts/],
  ['Ramesh Sharma', 'Ramesh Kumar Sharma', /some name parts/],
  ['Ramesh', 'Ramesh Sharma', /some name parts/],
  ['R Sharma', 'S Sharma', /some name parts/],
  ['राम प्रसाद', 'राम प्रसाद शर्मा', /Devanagari/],
  ['मोहम्मद अली', 'मुहम्मद अली', /Devanagari/],
];
for (const [a, b, why] of NAME_UNSETTLED) {
  test(`name unsettled: ${a} / ${b}`, () => {
    const r = compareNames(a, b);
    assert.equal(r.verdict, 'unsettled');
    assert.match(r.detail, why);
    assert.equal(compareNames(b, a).verdict, 'unsettled');
  });
}

test('name unreadable', () => {
  assert.equal(compareNames('', 'Ramesh').verdict, 'unreadable');
  assert.equal(compareNames('Mr.', 'Ramesh').verdict, 'unreadable');
  assert.equal(compareNames('1234', 'Ramesh').verdict, 'unreadable');
});

test('name parsing details', () => {
  assert.equal(normaliseName('Mr. R.K. SHARMA'), 'r k sharma');
  assert.equal(normaliseName('Shri Late Ram Lal'), 'ram lal');
  assert.equal(normaliseName('Om Prakash'), 'om prakash'); // OM has a vowel: a word, not initials
  assert.deepEqual(parseName('SK Gupta').tokens.map((t) => t.initial), [true, true, false]);
  assert.equal(parseName('Ramesh रमेश').script, 'latin');
  assert.equal(normaliseName('Ramesh रमेश'), 'ramesh');
  assert.equal(normaliseName('Ramesh Sharma son of Ram Lal'), 'ramesh sharma');
  assert.equal(normaliseName('रमेश पुत्र श्री राम लाल'), 'रमेश');
});

test('name pair hash is symmetric and ignores formatting', () => {
  const h = namePairHash('Mr. Ramesh Sharma', 'रमेश शर्मा');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, namePairHash('रमेश शर्मा', 'RAMESH SHARMA'));
  assert.notEqual(h, namePairHash('Mr. Ramesh Sharma', 'रमेश शर्मा जी'));
  assert.equal(h, sha256Hex([normaliseName('Mr. Ramesh Sharma'), normaliseName('रमेश शर्मा')].sort().join('\n')));
});

// ---------------------------------------------------------------- crosscheck()

const rv = (field_key: string, value: string, source: CheckValue['source'] = 'report', evidence_id?: string): CheckValue =>
  ({ source, field_key, value, ...(evidence_id ? { evidence_id } : {}) });
const group = (kind: CheckKind, values: CheckValue[], g = 'g1'): CheckGroupInput =>
  ({ group: g, kind, field_keys: [...new Set(values.map((v) => v.field_key))], values });

test('normaliseValue dispatch', () => {
  assert.equal(normaliseValue('date', '५ Nov 2026'), '2026-11-05');
  assert.equal(normaliseValue('datetime', '05/11/2026 2pm'), '2026-11-05T14:00');
  assert.equal(normaliseValue('amount', '₹ 1 lakh'), '100000');
  assert.equal(normaliseValue('reg_no', 'mh 12 ab 1234'), 'MH12AB1234');
  assert.equal(normaliseValue('chassis_no', 'ma3-e'), 'MA3E');
  assert.equal(normaliseValue('engine_no', 'k10b n1'), 'K10BN1');
  assert.equal(normaliseValue('policy_no', '30/01-2'), '30012');
  assert.equal(normaliseValue('claim_no', 'c/1'), 'C1');
  assert.equal(normaliseValue('name', 'Mr Ram'), 'ram');
});

test('formatting-only differences give a match across all sources', () => {
  const cases: Array<[CheckKind, string[]]> = [
    ['date', ['05/11/2026', '5 Nov 2026', '०५.११.२०२६']],
    ['datetime', ['05/11/2026 14:30', '2026-11-05 2:30 PM', '05-Nov-26 1430 hrs']],
    ['amount', ['₹1,50,000', '1.5 lakh', 'Rs. 150000/-']],
    ['reg_no', ['MH 12 AB 1234', 'MH-12-AB-1234', 'mh12ab1234']],
    ['chassis_no', ['MA3EWDE1S00123456', 'ma3ewde1s00 123456', '123456']],
    ['engine_no', ['K10BN1234567', 'K10B-N1234567']],
    ['policy_no', ['3001/12345/00', '3001 12345 00', '30011234500']],
    ['claim_no', ['CLM/2026/001', 'clm-2026-001']],
    ['name', ['Mr. Ramesh Kumar Sharma', 'RAMESH KUMAR SHARMA', 'Sharma Ramesh Kumar']],
  ];
  for (const [kind, vals] of cases) {
    const srcs: CheckValue['source'][] = ['report', 'intake', 'ocr'];
    const r = crosscheck({ groups: [group(kind, vals.map((v, i) => rv(`f${i}`, v, srcs[i % 3])))] });
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].status, 'match', `${kind}: ${r.findings[0].reason}`);
    assert.equal(r.findings[0].decided_by, 'rule');
    assert.equal(r.unsettled.length, 0);
  }
});

test('mismatch finding explains sources and values, and is deterministic', () => {
  const g = group('date', [rv('loss_date', '05/11/2026'), rv('loss_date_fir', '06/11/2026', 'intake'), rv('x', '5 Nov 2026', 'ocr', 'ev-1')]);
  const a = crosscheck({ groups: [g] });
  const b = crosscheck({ groups: [g] });
  assert.deepEqual(a, b);
  const f = a.findings[0];
  assert.equal(f.status, 'mismatch');
  assert.equal(f.decided_by, 'rule');
  assert.match(f.reason, /report \(loss_date\)/);
  assert.match(f.reason, /intake mail \(loss_date_fir\)/);
  assert.match(f.reason, /"05\/11\/2026"/);
  assert.match(f.reason, /"06\/11\/2026"/);
  assert.equal(f.values.length, 3);
  assert.deepEqual(f.values.map((v) => v.normalised), ['2026-11-05', '2026-11-06', '2026-11-05']);
  assert.equal(f.values[2].evidence_id, 'ev-1');
  assert.deepEqual(f.field_keys, ['loss_date', 'loss_date_fir', 'x']);
  assert.match(f.id, /^[0-9a-f]{64}$/);
});

test('reg near match: mismatch with the reason saying so', () => {
  const r = crosscheck({ groups: [group('reg_no', [rv('reg', 'MH12AB1O34'), rv('reg2', 'MH12AB1034', 'intake')])] });
  assert.equal(r.findings[0].status, 'mismatch');
  assert.match(r.findings[0].reason, /near match/);
});

test('single value and empty values', () => {
  const one = crosscheck({ groups: [group('amount', [rv('a', '₹5,000'), rv('b', '  ')])] });
  assert.equal(one.findings[0].status, 'unconfirmed');
  assert.match(one.findings[0].reason, /Only one value/);
  assert.equal(one.findings[0].values.length, 1);
  const none = crosscheck({ groups: [group('amount', [rv('a', ''), rv('b', '   ')])] });
  assert.equal(none.findings.length, 0);
});

test('unreadable value is unconfirmed, a real mismatch still wins', () => {
  const u = crosscheck({ groups: [group('date', [rv('a', '05/11/2026'), rv('b', 'sometime in Nov', 'intake')])] });
  assert.equal(u.findings[0].status, 'unconfirmed');
  assert.equal(u.findings[0].values[1].normalised, '');
  const m = crosscheck({ groups: [group('date', [rv('a', '05/11/2026'), rv('b', 'sometime', 'intake'), rv('c', '07/11/2026', 'ocr')])] });
  assert.equal(m.findings[0].status, 'mismatch');
});

test('three values: all pairs checked, extra differing pairs counted', () => {
  const r = crosscheck({ groups: [group('amount', [rv('a', '1000'), rv('b', '2000'), rv('c', '3000')])] });
  assert.equal(r.findings[0].status, 'mismatch');
  assert.match(r.findings[0].reason, /\+2 more differing pairs/);
});

test('names the rules cannot settle are returned for the model, deduplicated', () => {
  const g1 = group('name', [rv('insured', 'रमेश शर्मा', 'intake'), rv('insured_name', 'Ramesh Sharma')], 'insured_name');
  const g2 = group('name', [rv('owner', 'Ramesh Sharma'), rv('owner_hi', 'रमेश शर्मा', 'ocr', 'ev-9')], 'owner_name');
  const r = crosscheck({ groups: [g1, g2] });
  assert.equal(r.findings.length, 2);
  assert.ok(r.findings.every((f) => f.status === 'unconfirmed' && f.decided_by === 'rule'));
  assert.match(r.findings[0].reason, /not confirmed/);
  assert.equal(r.unsettled.length, 1);
  const p = r.unsettled[0];
  assert.equal(p.hash, namePairHash('Ramesh Sharma', 'रमेश शर्मा'));
  assert.deepEqual(new Set([p.a, p.b]), new Set(['Ramesh Sharma', 'रमेश शर्मा']));
  assert.ok(p.a_normalised <= p.b_normalised);
  assert.equal(p.finding_ids.length, 2);
  assert.match(p.why, /script/);
  // symmetric: reversed order gives the same pair row
  const rev = crosscheck({ groups: [group('name', [rv('x', 'Ramesh Sharma'), rv('y', 'रमेश शर्मा', 'intake')], 'insured_name')] });
  assert.equal(rev.unsettled[0].a, p.a);
});

test('model verdicts settle unsettled pairs', () => {
  const g = group('name', [rv('insured', 'रमेश शर्मा', 'intake'), rv('insured_name', 'Ramesh Sharma')]);
  const hash = namePairHash('रमेश शर्मा', 'Ramesh Sharma');
  const same = crosscheck({ groups: [g], verdicts: { [hash]: { verdict: 'same', reason: 'transliteration' } } });
  assert.equal(same.findings[0].status, 'match');
  assert.equal(same.findings[0].decided_by, 'model');
  assert.equal(same.unsettled.length, 0);
  const diff = crosscheck({ groups: [g], verdicts: { [hash]: { verdict: 'different', reason: 'other surname' } } });
  assert.equal(diff.findings[0].status, 'mismatch');
  assert.equal(diff.findings[0].decided_by, 'model');
  assert.match(diff.findings[0].reason, /other surname/);
  const unsure = crosscheck({ groups: [g], verdicts: { [hash]: { verdict: 'unsure', reason: 'cannot tell' } } });
  assert.equal(unsure.findings[0].status, 'unconfirmed');
  assert.equal(unsure.findings[0].decided_by, 'model');
  assert.equal(unsure.unsettled.length, 0);
});

test('a rule mismatch in the group means no model call for its other pairs', () => {
  const g = group('name', [rv('a', 'Ramesh Sharma'), rv('b', 'Suresh Gupta', 'intake'), rv('c', 'रमेश शर्मा', 'ocr')]);
  const r = crosscheck({ groups: [g] });
  assert.equal(r.findings[0].status, 'mismatch');
  assert.equal(r.unsettled.length, 0);
});

test('initials and honorifics settle by rule, transliteration never does', () => {
  const r = crosscheck({
    groups: [
      group('name', [rv('a', 'Mr. Ramesh Kumar Sharma'), rv('b', 'R K Sharma', 'intake')], 'n1'),
      group('name', [rv('a', 'Ram Prasad'), rv('b', 'राम प्रसाद', 'intake')], 'n2'),
      group('name', [rv('a', 'R K'), rv('b', 'Ramesh Kumar', 'intake')], 'n3'),
    ],
  });
  assert.deepEqual(r.findings.map((f) => f.status), ['match', 'unconfirmed', 'unconfirmed']);
  assert.equal(r.unsettled.length, 2);
});

test('acknowledgement is keyed by the compared values and reopens when one changes', () => {
  const g = group('amount', [rv('a', '₹1,00,000'), rv('b', '₹1,10,000', 'intake')]);
  const first = crosscheck({ groups: [g] });
  assert.equal(first.findings[0].status, 'mismatch');
  const id = first.findings[0].id;
  const acked = crosscheck({ groups: [g], acknowledged: [id] });
  assert.equal(acked.findings[0].status, 'acknowledged');
  assert.match(acked.findings[0].reason, /^Acknowledged by the office\./);
  // same values written differently: still acknowledged
  const same = crosscheck({ groups: [group('amount', [rv('a', '1 lakh'), rv('b', 'Rs 1,10,000/-', 'intake')])], acknowledged: [id] });
  assert.equal(same.findings[0].status, 'acknowledged');
  // a value changes: reopened
  const changed = crosscheck({ groups: [group('amount', [rv('a', '₹1,00,000'), rv('b', '₹1,20,000', 'intake')])], acknowledged: [id] });
  assert.equal(changed.findings[0].status, 'mismatch');
  // a match is never turned into acknowledged
  const ok = crosscheck({ groups: [group('amount', [rv('a', '5'), rv('b', '5', 'intake')])] });
  const ok2 = crosscheck({ groups: [group('amount', [rv('a', '5'), rv('b', '5', 'intake')])], acknowledged: [ok.findings[0].id] });
  assert.equal(ok2.findings[0].status, 'match');
});

test('acknowledged name finding does not ask the model', () => {
  const g = group('name', [rv('a', 'राम प्रसाद', 'intake'), rv('b', 'Ram Prasad')]);
  const id = crosscheck({ groups: [g] }).findings[0].id;
  const r = crosscheck({ groups: [g], acknowledged: [id] });
  assert.equal(r.findings[0].status, 'acknowledged');
  assert.equal(r.unsettled.length, 0);
});

test('same value from another source does not change the fingerprint; groups and kinds do', () => {
  const a = crosscheck({ groups: [group('amount', [rv('a', '5'), rv('b', '6', 'intake')])] }).findings[0].id;
  const b = crosscheck({ groups: [group('amount', [rv('a', '5'), rv('b', '6', 'intake'), rv('c', '5', 'ocr', 'e1')])] }).findings[0].id;
  assert.equal(a, b);
  assert.notEqual(a, crosscheck({ groups: [group('amount', [rv('a', '5'), rv('b', '6', 'intake')], 'other')] }).findings[0].id);
});

test('input is not mutated', () => {
  const g = group('name', [rv('a', 'राम प्रसाद', 'intake'), rv('b', 'Ram Prasad')]);
  const snap = JSON.stringify(g);
  crosscheck({ groups: [g], acknowledged: [] });
  assert.equal(JSON.stringify(g), snap);
});

test('long values are shortened in the reason but kept in values', () => {
  const long = '9'.repeat(200);
  const r = crosscheck({ groups: [group('policy_no', [rv('a', long), rv('b', '1', 'intake')])] });
  assert.ok(r.findings[0].reason.length < 600);
  assert.equal(r.findings[0].values[0].value, long);
});
