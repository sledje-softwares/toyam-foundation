// Cross-check entry point (docs/17 D63). Pure and synchronous: the caller collects the values
// (report, intake extraction, OCR suggestions), passes cached name verdicts, and gets findings
// plus the name pairs the rules could not settle. Two-pass use by `report-assist`:
//
//   const first = crosscheck({ groups, verdicts: cached, acknowledged });
//   // ask the name model about first.unsettled (<= MAX_NAME_PAIRS_PER_CALL per call), store verdicts
//   const final = crosscheck({ groups, verdicts: { ...cached, ...fresh }, acknowledged });
//
// With the model off, skip the second call: unsettled names stay `unconfirmed` ("not confirmed").
import {
  compareAmounts,
  compareDates,
  compareRefs,
  compareRegLike,
  normaliseAmount,
  normaliseDate,
  normaliseRef,
  normaliseRegLike,
} from './normalise.ts';
import type { PairResult } from './normalise.ts';
import { compareNames, namePairHash, normaliseName } from './names.ts';
import { sha256Hex } from './sha256.ts';
import type {
  CheckGroupInput,
  CheckKind,
  CheckValue,
  CrosscheckInput,
  CrosscheckResult,
  Finding,
  FindingStatus,
  FindingValue,
  NamePair,
} from './types.ts';

export * from './types.ts';
export { compareNames, namePairHash, normaliseName, parseName } from './names.ts';
export {
  compareAmounts,
  compareDates,
  compareRefs,
  compareRegLike,
  normaliseAmount,
  normaliseDate,
  normaliseRef,
  normaliseRegLike,
  parseDateTime,
  toAsciiDigits,
} from './normalise.ts';
export { sha256Hex } from './sha256.ts';

/** Comparable form of one value; '' when it cannot be read. */
export function normaliseValue(kind: CheckKind, raw: string): string {
  switch (kind) {
    case 'date': return normaliseDate(raw, false);
    case 'datetime': return normaliseDate(raw, true);
    case 'amount': return normaliseAmount(raw);
    case 'reg_no':
    case 'chassis_no':
    case 'engine_no': return normaliseRegLike(raw);
    case 'policy_no':
    case 'claim_no': return normaliseRef(raw);
    case 'name': return normaliseName(raw);
  }
}

type PairVerdict = PairResult['verdict'] | 'unsettled';

function comparePair(kind: CheckKind, a: string, b: string): { verdict: PairVerdict; detail: string } {
  switch (kind) {
    case 'date': return compareDates(a, b, false);
    case 'datetime': return compareDates(a, b, true);
    case 'amount': return compareAmounts(a, b);
    case 'reg_no':
    case 'chassis_no':
    case 'engine_no': return compareRegLike(kind, a, b);
    case 'policy_no':
    case 'claim_no': return compareRefs(a, b);
    case 'name': return compareNames(a, b);
  }
}

const SOURCE_LABEL = { report: 'report', intake: 'intake mail', ocr: 'file' } as const;
function label(v: CheckValue): string {
  if (v.source === 'report') return `report (${v.field_key})`;
  if (v.source === 'ocr') return `file${v.evidence_id ? ' ' + v.evidence_id : ''} (${v.field_key})`;
  return `${SOURCE_LABEL[v.source]} (${v.field_key})`;
}
const quote = (s: string) => `"${s.length > 80 ? s.slice(0, 77) + '...' : s}"`;

interface PairOutcome {
  verdict: 'match' | 'mismatch' | 'unconfirmed';
  by: 'rule' | 'model';
  reason: string;
  /** hash of a name pair still waiting for the model */
  pending?: { hash: string; a: string; b: string; why: string };
}

/** Evaluate one group. Pure; `verdicts` and `ack` are lookups, not I/O. */
function evaluateGroup(g: CheckGroupInput, input: CrosscheckInput, pairs: Map<string, NamePair>): Finding | null {
  const items = g.values.filter((v) => typeof v.value === 'string' && v.value.trim() !== '');
  if (items.length === 0) return null;
  const values: FindingValue[] = items.map((v) => {
    const normalised = normaliseValue(g.kind, v.value);
    const fv: FindingValue = { source: v.source, field_key: v.field_key, value: v.value, normalised };
    if (v.evidence_id) fv.evidence_id = v.evidence_id;
    return fv;
  });
  // The id changes when any compared value changes; the same value from another source does not reopen it.
  const distinct = [...new Set(values.map((v) => v.normalised || v.value.trim().toLowerCase()))].sort();
  const id = sha256Hex(`${g.group}\n${g.kind}\n${distinct.join('\n')}`);

  let status: FindingStatus;
  let reason: string;
  let decidedBy: 'rule' | 'model' = 'rule';

  if (items.length === 1) {
    status = 'unconfirmed';
    reason = `Only one value so far, from ${label(items[0])}: ${quote(items[0].value)}. Nothing to compare it with.`;
  } else {
    const outcomes: PairOutcome[] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const who = `${label(a)} ${quote(a.value)} and ${label(b)} ${quote(b.value)}`;
        const r = comparePair(g.kind, a.value, b.value);
        if (r.verdict === 'unsettled') {
          const hash = namePairHash(a.value, b.value);
          const cached = input.verdicts?.[hash];
          if (cached) {
            const why = cached.reason ? `: ${cached.reason}` : '';
            if (cached.verdict === 'same') outcomes.push({ verdict: 'match', by: 'model', reason: `${who} - name check says same person${why}` });
            else if (cached.verdict === 'different') outcomes.push({ verdict: 'mismatch', by: 'model', reason: `${who} - name check says different${why}` });
            else outcomes.push({ verdict: 'unconfirmed', by: 'model', reason: `${who} - name check is unsure${why}` });
          } else {
            outcomes.push({
              verdict: 'unconfirmed', by: 'rule',
              reason: `${who} - not confirmed (${r.detail}); needs the name check`,
              pending: { hash, a: a.value, b: b.value, why: r.detail },
            });
          }
        } else if (r.verdict === 'unreadable') {
          outcomes.push({ verdict: 'unconfirmed', by: 'rule', reason: `${who} - not confirmed (${r.detail})` });
        } else if (r.verdict === 'mismatch') {
          outcomes.push({ verdict: 'mismatch', by: 'rule', reason: `${who} - differ: ${r.detail}` });
        } else {
          outcomes.push({ verdict: 'match', by: 'rule', reason: r.detail });
        }
      }
    }
    const ruleMismatch = outcomes.filter((o) => o.verdict === 'mismatch' && o.by === 'rule');
    const anyMismatch = outcomes.filter((o) => o.verdict === 'mismatch');
    const unconfirmed = outcomes.filter((o) => o.verdict === 'unconfirmed');
    if (anyMismatch.length > 0) {
      status = 'mismatch';
      const first = ruleMismatch[0] ?? anyMismatch[0];
      decidedBy = ruleMismatch.length > 0 ? 'rule' : 'model';
      reason = first.reason + (anyMismatch.length > 1 ? ` (+${anyMismatch.length - 1} more differing pair${anyMismatch.length > 2 ? 's' : ''})` : '');
    } else if (unconfirmed.length > 0) {
      status = 'unconfirmed';
      decidedBy = unconfirmed.every((o) => o.by === 'model') ? 'model' : 'rule';
      reason = unconfirmed[0].reason;
      for (const o of unconfirmed) {
        if (!o.pending) continue;
        const [x, y] = [normaliseName(o.pending.a), normaliseName(o.pending.b)];
        const swap = x > y;
        const existing = pairs.get(o.pending.hash);
        if (existing) {
          if (!existing.finding_ids.includes(id)) existing.finding_ids.push(id);
        } else {
          pairs.set(o.pending.hash, {
            hash: o.pending.hash,
            a: swap ? o.pending.b : o.pending.a,
            b: swap ? o.pending.a : o.pending.b,
            a_normalised: swap ? y : x,
            b_normalised: swap ? x : y,
            why: o.pending.why,
            finding_ids: [id],
          });
        }
      }
    } else {
      status = 'match';
      decidedBy = outcomes.some((o) => o.by === 'model') ? 'model' : 'rule';
      const notes = [...new Set(outcomes.map((o) => o.reason).filter((r) => !r.startsWith('both ') && !r.startsWith('same ')))];
      reason = `All ${items.length} values agree` + (notes.length ? `: ${notes.join('; ')}` : '.');
    }
  }
  if ((status === 'mismatch' || status === 'unconfirmed') && input.acknowledged?.includes(id)) {
    reason = `Acknowledged by the office. ${reason}`;
    status = 'acknowledged';
  }
  return { id, group: g.group, kind: g.kind, field_keys: [...g.field_keys], status, values, reason, decided_by: decidedBy };
}

export function crosscheck(input: CrosscheckInput): CrosscheckResult {
  const pairs = new Map<string, NamePair>();
  const findings: Finding[] = [];
  for (const g of input.groups) {
    const f = evaluateGroup(g, input, pairs);
    if (f) findings.push(f);
  }
  // A pair waiting on the model matters only if its finding is still open (not acknowledged).
  const open = new Set(findings.filter((f) => f.status === 'unconfirmed').map((f) => f.id));
  const unsettled: NamePair[] = [];
  for (const p of pairs.values()) {
    p.finding_ids = p.finding_ids.filter((id) => open.has(id));
    if (p.finding_ids.length > 0) unsettled.push(p);
  }
  unsettled.sort((x, y) => (x.hash < y.hash ? -1 : 1));
  return { findings, unsettled };
}
