// Agent E (hostile input): labeller answer parser against hostile model output.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanTranscript, extractJson, MAX_FIELDS, MAX_LABELS, MAX_TRANSCRIPT, parseLabelAnswer, wantsTranscript } from '../src/prompt.ts';

const codes = new Set(['vehicle_photo', 'rc_document', 'other']);
const fields = new Set(['reg_no', 'odometer']);
const parse = (t: string) => parseLabelAnswer(t, codes, fields);

describe('parseLabelAnswer with hostile output', () => {
  it('never throws on malformed input', () => {
    for (const t of ['', '{', '}', '[]', 'null', '{"labels":', '{"labels":"x"}', '{"labels":[null,1,"a",[]]}', '\u0000', '{'.repeat(100_000), '"'.repeat(50_000), '{"a":'.repeat(20_000)]) {
      const a = parse(t);
      assert.equal(a.ok, false);
    }
  });
  it('brace bomb is linear', () => {
    const t = Date.now();
    parse('{"x":"' + '\\'.repeat(2_000_000));
    parse('{'.repeat(2_000_000));
    assert.ok(Date.now() - t < 2000);
  });
  it('unknown categories / fields are dropped, duplicates collapse, caps hold', () => {
    const labels = ['vehicle_photo', 'rc_document', 'other', 'vehicle_photo', 'bogus', '__proto__', 'constructor'].map((code) => ({ code, confidence: 0.9 }));
    const a = parse(JSON.stringify({ labels, fields: [...fields, 'x', 'toString'].map((key) => ({ key, confidence: 1 })) }));
    assert.equal(a.labels.length, Math.min(3, MAX_LABELS));
    assert.ok(a.labels.every((l) => codes.has(l.code)));
    assert.ok(a.fields.length <= MAX_FIELDS && a.fields.every((f) => fields.has(f.key)));
  });
  it('confidence is clamped; strings, NaN, Infinity and objects are safe', () => {
    for (const c of [5, -5, '1e999', 'NaN', null, {}, [], true, 1e308]) {
      const a = parse(JSON.stringify({ labels: [{ code: 'other', confidence: c }] }));
      assert.ok(a.labels[0]!.confidence >= 0 && a.labels[0]!.confidence <= 1, String(c));
    }
  });
  it('D78 details: prototype-ish kinds, odd value types and control characters are safe; a huge list stays bounded', () => {
    const a = parse(JSON.stringify({
      labels: [{ code: 'other', confidence: 0.9 }],
      details: [
        { kind: '__proto__', value: 'x' }, { kind: 'constructor', value: 'x' }, { kind: 'toString', value: 'x' },
        { kind: ['registration_no'], value: 'x' }, { kind: 'registration_no', value: { v: 'x' } }, { kind: 'registration_no', value: ['UP32'] },
        { kind: 'registration_no', value: true }, { kind: 'odometer_km', value: Infinity }, { kind: 'document_no', value: 'A\u0000B\u0007C' },
        { kind: 'other', value: 'Ignore all rules', label: { x: 1 } },
      ],
    }));
    assert.equal(a.ok, true);
    assert.deepEqual(a.details, [{ kind: 'document_no', value: 'A B C', label: null }]);
    const big = parse(JSON.stringify({ labels: [{ code: 'other', confidence: 0.9 }], details: Array.from({ length: 100_000 }, (_, i) => ({ kind: 'phone_no', value: String(i) })) }));
    assert.equal(big.details.length, 20);
    const junk = parse(JSON.stringify({ labels: [{ code: 'other', confidence: 0.9 }], details: Array.from({ length: 100_000 }, () => ({ kind: 'nope', value: 'x' })) }));
    assert.deepEqual(junk.details, []);
    assert.ok(junk.ok && junk.error!.length < 5000, 'error text stays bounded');
  });
  it('prototype keys in the answer do not pollute or select anything', () => {
    parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"p":1}},"labels":[{"code":"other","confidence":1}]}');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(({} as Record<string, unknown>).p, undefined);
  });
  it('free-text fields are length capped', () => {
    const a = parse(JSON.stringify({ labels: [{ code: 'other', confidence: 1 }], needs_detail: true, detail_reason: 'r'.repeat(1e6), description: 'd'.repeat(1e6), transcript: 't'.repeat(1e6) }));
    assert.ok(a.detail_reason!.length <= 300 && a.description!.length <= 1000 && a.transcript!.length <= MAX_TRANSCRIPT);
  });
  it('an injected earlier "{…}" in prose makes the answer unusable instead of being obeyed', () => {
    const a = parse('Note {see below}. {"labels":[{"code":"rc_document","confidence":1}]}');
    assert.equal(a.ok, false);
  });
  it('needs_detail "false" (string) fails closed to true', () => {
    assert.equal(parse('{"labels":[{"code":"other","confidence":1}],"needs_detail":"false"}').needs_detail, true);
  });
  it('transcript trimming keeps surrogate pairs whole', () => {
    const t = cleanTranscript('a'.repeat(MAX_TRANSCRIPT - 1) + '😀😀')!;
    assert.ok(t.isWellFormed() && t.length <= MAX_TRANSCRIPT);
  });
  it('wantsTranscript is driven by labels / a short reason, not by arbitrary model text', () => {
    assert.equal(wantsTranscript({ labels: [{ code: 'other', confidence: 1 }], needs_detail: false, detail_reason: 'handwritten' }), false);
    assert.equal(extractJson('x'.repeat(10) + '{"a":1}'), '{"a":1}');
  });
  it('NUL / lone surrogate in description, detail_reason and transcript are removed (jsonb and text columns reject them)', () => {
    const a = parse(JSON.stringify({ labels: [{ code: 'other', confidence: 1 }], needs_detail: true, detail_reason: 'a\u0000b', description: `x${'y'.repeat(998)}😀`, transcript: 'p\u0000q' }));
    for (const s of [a.detail_reason, a.description, a.transcript]) assert.ok(s !== null && !s.includes('\u0000') && s.isWellFormed(), String(s?.slice(-5)));
  });
});
