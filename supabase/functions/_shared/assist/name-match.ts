// Name check (docs/17 §D, D63): the name pairs the cross-check rules could not settle go to the name model in one
// JSON call (≤ MAX_NAME_PAIRS_PER_CALL). Pure: request building and answer reading. Verdicts are cached per case and
// pair by `report_assist_finish` (name_match_verdicts, set-once).
import { MAX_NAME_PAIRS_PER_CALL, type NamePair, type NameVerdict } from '../crosscheck/index.ts';
import type { TextRequest } from './provider.ts';
import { NAME_SCHEMA, NAME_SYSTEM, nameUser } from './prompts.ts';
import { redactIds } from './redact.ts';
import { clip, isRecord, stripControls } from './text.ts';
import { parseJsonObject } from './draft-validate.ts';

export const NAME_MAX_TOKENS = 600;
export const MAX_NAME_CHARS = 200;
export const MAX_REASON = 200;

export interface PreparedNames {
  request: TextRequest;
  /** id sent to the model → pair */
  byId: Map<number, NamePair>;
  redactions: number;
}

/** Up to MAX_NAME_PAIRS_PER_CALL pairs, each name ≤ 200 characters, all names together ≤ `maxChars`. */
export function prepareNames(pairs: NamePair[], timeoutMs: number, maxChars = 8_000): PreparedNames | null {
  let redactions = 0;
  let chars = 0;
  const byId = new Map<number, NamePair>();
  const sent: { id: number; a: string; b: string }[] = [];
  for (const p of pairs.slice(0, MAX_NAME_PAIRS_PER_CALL)) {
    const a = redactIds(clip(p.a, MAX_NAME_CHARS));
    const b = redactIds(clip(p.b, MAX_NAME_CHARS));
    if (chars + a.text.length + b.text.length > maxChars) break;
    chars += a.text.length + b.text.length;
    redactions += a.count + b.count;
    const id = sent.length + 1;
    byId.set(id, p);
    sent.push({ id, a: a.text, b: b.text });
  }
  if (!sent.length) return null;
  return {
    byId,
    redactions,
    request: {
      feature: 'name_match',
      system: NAME_SYSTEM,
      turns: [{ role: 'user', text: nameUser(sent) }],
      json: { name: 'name_verdicts', schema: NAME_SCHEMA },
      maxTokens: NAME_MAX_TOKENS,
      timeoutMs,
      // stub: never decides (unsure), so local dev shows "not confirmed" and nothing wrong is cached as settled
      stub: () => JSON.stringify({ pairs: sent.map((s) => ({ id: s.id, verdict: 'unsure', reason: 'stub provider' })) }),
    },
  };
}

/** Verdicts by pair hash; answers for unknown ids, bad verdicts and duplicates are ignored. */
export function readNameAnswer(raw: string, byId: Map<number, NamePair>): Map<string, NameVerdict> | null {
  const j = parseJsonObject(raw);
  if (!j || !Array.isArray(j.pairs)) return null;
  const out = new Map<string, NameVerdict>();
  for (const x of j.pairs) {
    if (!isRecord(x) || typeof x.id !== 'number') continue;
    const p = byId.get(x.id);
    if (!p || out.has(p.hash)) continue;
    if (x.verdict !== 'same' && x.verdict !== 'different' && x.verdict !== 'unsure') continue;
    const reason = typeof x.reason === 'string' ? clip(redactIds(stripControls(x.reason).replace(/\s+/g, ' ').trim()).text, MAX_REASON) : '';
    out.set(p.hash, { verdict: x.verdict, reason });
  }
  return out;
}
