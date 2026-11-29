// Name rules (docs/17 D63): titles, punctuation, token sets, initials. Anything the rules cannot
// settle is returned as 'unsettled' for the name model; nothing here calls a model.
import { sha256Hex } from './sha256.ts';

export interface NameToken {
  t: string;
  initial: boolean;
}

export type NameScript = 'latin' | 'devanagari' | 'other' | 'none';

export interface ParsedName {
  tokens: NameToken[];
  script: NameScript;
  /** Tokens joined by single spaces, lower case; '' when nothing readable. */
  normalised: string;
}

export interface NameResult {
  verdict: 'match' | 'mismatch' | 'unsettled' | 'unreadable';
  detail: string;
}

const TITLES_LATIN = new Set([
  'mr', 'mrs', 'ms', 'miss', 'mx', 'shri', 'shree', 'sri', 'sh', 'smt', 'shrimati', 'srimati',
  'kumari', 'kum', 'dr', 'late', 'er', 'adv', 'prof',
]);
const TITLES_DEVANAGARI = new Set(['श्री', 'श्रीमती', 'श्रीमान', 'कुमारी', 'सुश्री', 'डॉ', 'स्व', 'स्वर्गीय', 'श्रीयुत']);
const RELATION = /(?:\b(?:s\s*\/\s*o|w\s*\/\s*o|d\s*\/\s*o|c\s*\/\s*o|h\s*\/\s*o|son of|wife of|daughter of|husband of)\b|पुत्र\s+श्री|सुपुत्र|पत्नी\s+श्री|पुत्री\s+श्री)/iu;

const isLatin = (s: string) => /\p{Script=Latin}/u.test(s);
const isDev = (s: string) => /\p{Script=Devanagari}/u.test(s);

export function parseName(raw: string): ParsedName {
  let s = raw.normalize('NFC').replace(/[​-‍﻿]/g, '');
  // "Ramesh Kumar S/o Ram Singh": the name is what comes before the relation marker.
  const rel = RELATION.exec(s);
  if (rel) s = rel.index > 0 ? s.slice(0, rel.index) : s.slice(rel[0].length);
  s = s.replace(/['’`]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  let words = s.split(' ').filter(Boolean);
  const hasLatin = isLatin(s);
  const hasDev = isDev(s);
  const script: NameScript = hasLatin ? 'latin' : hasDev ? 'devanagari' : /\p{L}/u.test(s) ? 'other' : 'none';
  if (script === 'latin') words = words.filter((w) => isLatin(w));
  const tokens: NameToken[] = [];
  for (const w of words) {
    // "RK", "SKP": upper-case, no vowel -> separate initials. Real words keep their form.
    if (script === 'latin' && /^[A-Z]{2,3}$/.test(w) && !/[AEIOU]/.test(w)) {
      for (const ch of w) tokens.push({ t: ch.toLowerCase(), initial: true });
    } else if (script === 'latin' && /^\p{L}$/u.test(w)) {
      tokens.push({ t: w.toLowerCase(), initial: true });
    } else if (/\p{L}/u.test(w)) {
      tokens.push({ t: w.toLowerCase(), initial: false });
    }
  }
  const titles = script === 'devanagari' ? TITLES_DEVANAGARI : TITLES_LATIN;
  // Titles are only stripped at the front ("Sunita Kumari" keeps its surname Kumari).
  while (tokens.length > 1 && titles.has(tokens[0].t)) tokens.shift();
  if (tokens.length === 1 && titles.has(tokens[0].t)) tokens.shift();
  return { tokens, script, normalised: tokens.map((x) => x.t).join(' ') };
}

export function normaliseName(raw: string): string {
  return parseName(raw).normalised;
}

/** SHA-256 over the two normalised names, sorted, so (a, b) and (b, a) share one cache row. */
export function namePairHash(a: string, b: string): string {
  const [x, y] = [normaliseName(a), normaliseName(b)].sort();
  return sha256Hex(`${x}\n${y}`);
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

const skeleton = (s: string) => s.replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1');

function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
}

/** Two different tokens that look like spellings of one name (Mohammed / Muhammad / Mohd). */
function similar(a: string, b: string): boolean {
  if (a === b) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 3 && l.startsWith(s)) return true;
  const d = distance(a, b);
  if (l.length >= 4 && d <= 1) return true;
  if (l.length >= 7 && d <= 2) return true;
  const ka = skeleton(a);
  const kb = skeleton(b);
  if (ka.length >= 2 && ka === kb) return true;
  const [ks, kl] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return ks.length >= 3 && ks[0] === kl[0] && isSubsequence(ks, kl);
}

function compareLatin(A: NameToken[], B: NameToken[]): NameResult {
  const keyOf = (x: NameToken) => (x.initial ? '.' : '') + x.t;
  if (A.map(keyOf).sort().join(' ') === B.map(keyOf).sort().join(' ')) {
    return { verdict: 'match', detail: 'same name parts (order and punctuation ignored)' };
  }
  const remA = [...A];
  const remB = [...B];
  let commonFull = 0;
  for (let i = remA.length - 1; i >= 0; i--) {
    const j = remB.findIndex((x) => keyOf(x) === keyOf(remA[i]));
    if (j >= 0) {
      if (!remA[i].initial) commonFull++;
      remA.splice(i, 1);
      remB.splice(j, 1);
    }
  }
  let explained = 0;
  const explain = (from: NameToken[], into: NameToken[]) => {
    for (let i = from.length - 1; i >= 0; i--) {
      if (!from[i].initial) continue;
      const j = into.findIndex((x) => !x.initial && x.t[0] === from[i].t);
      if (j >= 0) {
        from.splice(i, 1);
        into.splice(j, 1);
        explained++;
      }
    }
  };
  explain(remA, remB);
  explain(remB, remA);
  if (remA.length === 0 && remB.length === 0) {
    return commonFull >= 1
      ? { verdict: 'match', detail: 'initials stand for the other name\'s parts and the full parts agree' }
      : { verdict: 'unsettled', detail: 'only initials overlap' };
  }
  const fullA = remA.filter((x) => !x.initial);
  const fullB = remB.filter((x) => !x.initial);
  if (fullA.some((x) => fullB.some((y) => similar(x.t, y.t)))) {
    return { verdict: 'unsettled', detail: 'the parts differ in spelling only, possibly' };
  }
  if (commonFull === 0 && explained === 0) {
    return { verdict: 'mismatch', detail: 'no name part in common' };
  }
  return { verdict: 'unsettled', detail: 'some name parts agree and others differ or are missing' };
}

export function compareNames(a: string, b: string): NameResult {
  const pa = parseName(a);
  const pb = parseName(b);
  if (pa.tokens.length === 0 || pb.tokens.length === 0) {
    return { verdict: 'unreadable', detail: 'a name could not be read' };
  }
  if (pa.script === 'latin' && pb.script === 'latin') return compareLatin(pa.tokens, pb.tokens);
  if (pa.script === 'devanagari' && pb.script === 'devanagari') {
    return pa.tokens.map((x) => x.t).sort().join(' ') === pb.tokens.map((x) => x.t).sort().join(' ')
      ? { verdict: 'match', detail: 'same name parts' }
      : { verdict: 'unsettled', detail: 'both in Devanagari but spelled differently' };
  }
  return { verdict: 'unsettled', detail: 'written in different scripts' };
}
