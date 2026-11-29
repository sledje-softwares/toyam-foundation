// Normalisers and pair comparison for dates, amounts and identifiers (docs/17 D63 rules table).

/** Devanagari, Arabic-Indic and Extended Arabic-Indic digits to ASCII. */
export function toAsciiDigits(s: string): string {
  return s.replace(/[०-९٠-٩۰-۹]/g, (c) => {
    const cp = c.charCodeAt(0);
    if (cp >= 0x966 && cp <= 0x96f) return String(cp - 0x966);
    if (cp >= 0x660 && cp <= 0x669) return String(cp - 0x660);
    return String(cp - 0x6f0);
  });
}

export interface PairResult {
  verdict: 'match' | 'mismatch' | 'unreadable';
  detail: string;
}

// ---------------------------------------------------------------- dates

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface ParsedDate {
  y: number;
  m: number;
  d: number;
  /** minutes after midnight, null when no time was written */
  min: number | null;
}

function validDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function year(s: string): number {
  const n = Number(s);
  return s.length === 2 ? 2000 + n : n;
}

function parseTime(rest: string): { min: number | null; bad: boolean } {
  const s = rest.trim();
  let m = /(\d{1,2})\s*[:.]\s*(\d{2})(?:\s*[:.]\s*\d{2})?\s*(a\.?m\.?|p\.?m\.?)?/.exec(s);
  let h: number;
  let mi: number;
  let ap: string | undefined;
  if (m) {
    h = Number(m[1]); mi = Number(m[2]); ap = m[3];
  } else if ((m = /(?<!\d)(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/.exec(s))) {
    h = Number(m[1]); mi = 0; ap = m[2];
  } else if ((m = /(?<!\d)([01]\d|2[0-3])([0-5]\d)\s*(?:hrs|hours|hr|h)\b/.exec(s))) {
    h = Number(m[1]); mi = Number(m[2]); ap = undefined;
  } else {
    return { min: null, bad: false };
  }
  if (mi > 59) return { min: null, bad: true };
  if (ap) {
    if (h < 1 || h > 12) return { min: null, bad: true };
    h = (h % 12) + (ap.startsWith('p') ? 12 : 0);
  } else if (h > 23) {
    return { min: null, bad: true };
  }
  return { min: h * 60 + mi, bad: false };
}

/** Day first always: 05/11/2026 is 5 November. Returns null when no valid date can be read. */
export function parseDateTime(raw: string): ParsedDate | null {
  let s = toAsciiDigits(raw).toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  let y = 0;
  let m = 0;
  let d = 0;
  let hit: RegExpExecArray | null = null;
  if ((hit = /(?<!\d)(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})(?!\d)/.exec(s))) {
    y = Number(hit[1]); m = Number(hit[2]); d = Number(hit[3]);
  } else if ((hit = /(?<!\d)(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4}|\d{2})(?!\d)/.exec(s))) {
    d = Number(hit[1]); m = Number(hit[2]); y = year(hit[3]);
  } else if ((hit = /(?<!\d)(\d{1,2})[\s\-.,/]*([a-z]{3,9})\.?[\s\-.,/]*(\d{4}|\d{2})(?!\d)/.exec(s)) && MONTHS[hit[2]]) {
    d = Number(hit[1]); m = MONTHS[hit[2]]; y = year(hit[3]);
  } else if ((hit = /(?<![a-z])([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4}|\d{2})(?!\d)/.exec(s)) && MONTHS[hit[1]]) {
    m = MONTHS[hit[1]]; d = Number(hit[2]); y = year(hit[3]);
  } else {
    return null;
  }
  if (!validDay(y, m, d)) return null;
  s = s.slice(0, hit.index) + ' ' + s.slice(hit.index + hit[0].length);
  const t = parseTime(s);
  if (t.bad) return null;
  return { y, m, d, min: t.min };
}

const p2 = (n: number) => String(n).padStart(2, '0');
export const isoDay = (p: ParsedDate) => `${p.y}-${p2(p.m)}-${p2(p.d)}`;
const humanDay = (p: ParsedDate) => `${p.d} ${MONTH_NAMES[p.m - 1]} ${p.y}`;
const humanTime = (min: number) => `${p2(Math.floor(min / 60))}:${p2(min % 60)}`;
const human = (p: ParsedDate) => humanDay(p) + (p.min === null ? '' : ` ${humanTime(p.min)}`);

export function normaliseDate(raw: string, withTime: boolean): string {
  const p = parseDateTime(raw);
  if (!p) return '';
  return isoDay(p) + (withTime && p.min !== null ? `T${humanTime(p.min)}` : '');
}

const epochMin = (p: ParsedDate) => Date.UTC(p.y, p.m - 1, p.d) / 60000 + (p.min ?? 0);

export function compareDates(a: string, b: string, withTime: boolean): PairResult {
  const pa = parseDateTime(a);
  const pb = parseDateTime(b);
  if (!pa || !pb) return { verdict: 'unreadable', detail: 'a date could not be read' };
  if (!withTime) {
    return isoDay(pa) === isoDay(pb)
      ? { verdict: 'match', detail: `same day, ${humanDay(pa)}` }
      : { verdict: 'mismatch', detail: `${humanDay(pa)} is not ${humanDay(pb)}` };
  }
  if (pa.min === null || pb.min === null) {
    return isoDay(pa) === isoDay(pb)
      ? { verdict: 'match', detail: `same day, ${humanDay(pa)} (time given on one side only)` }
      : { verdict: 'mismatch', detail: `${humanDay(pa)} is not ${humanDay(pb)}` };
  }
  const diff = Math.abs(epochMin(pa) - epochMin(pb));
  if (diff > 60) {
    return { verdict: 'mismatch', detail: `${human(pa)} and ${human(pb)} are ${diff} minutes apart (limit 60)` };
  }
  return { verdict: 'match', detail: diff === 0 ? `same time, ${human(pa)}` : `${diff} minutes apart, within 60` };
}

// ---------------------------------------------------------------- amounts

/** Rupees as a digit string (rounded to the rupee), or '' when not an amount. */
export function normaliseAmount(raw: string): string {
  let s = toAsciiDigits(raw).toLowerCase();
  s = s.replace(/₹|\brs\.?|\binr\b|\brupees?\b|\/-|\bonly\b/g, ' ').replace(/,/g, '').replace(/\s+/g, ' ').trim();
  const m = /^(\d+)(?:\.(\d+))?\s*(lakhs?|lacs?|crores?|cr\.?)?$/.exec(s);
  if (!m) return '';
  const frac = m[2] ?? '';
  let mult = 1n;
  if (m[3]) mult = m[3].startsWith('cr') ? 10000000n : 100000n;
  const num = BigInt(m[1] + frac) * mult;
  const den = 10n ** BigInt(frac.length);
  const rupees = (num * 2n + den) / (den * 2n);
  return rupees.toString();
}

function formatInr(digits: string): string {
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return 'Rs ' + (rest ? rest + ',' : '') + last3;
}

export function compareAmounts(a: string, b: string): PairResult {
  const na = normaliseAmount(a);
  const nb = normaliseAmount(b);
  if (!na || !nb) return { verdict: 'unreadable', detail: 'an amount could not be read' };
  return na === nb
    ? { verdict: 'match', detail: `both ${formatInr(na)}` }
    : { verdict: 'mismatch', detail: `${formatInr(na)} is not ${formatInr(nb)}` };
}

// ---------------------------------------------------------------- identifiers

/** Upper case, digits to ASCII, spaces / dashes / dots / slashes dropped. */
export function normaliseRegLike(raw: string): string {
  return toAsciiDigits(raw).toUpperCase().replace(/[\s\-._/\\]/g, '');
}

/** Policy / claim numbers: strip spaces, slashes, dashes; upper case; Devanagari digits. */
export function normaliseRef(raw: string): string {
  return toAsciiDigits(raw).toUpperCase().replace(/[\s\-/\\]/g, '');
}

const CONFUSABLE: Record<string, string> = { O: '0', '0': 'O', I: '1', '1': 'I' };

/** Position of the single O/0 or I/1 difference, or -1. */
function oneConfusableSwap(a: string, b: string): number {
  if (a.length !== b.length) return -1;
  let at = -1;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (at >= 0 || CONFUSABLE[a[i]] !== b[i]) return -1;
    at = i;
  }
  return at;
}

export function compareRegLike(kind: 'reg_no' | 'chassis_no' | 'engine_no', a: string, b: string): PairResult {
  const na = normaliseRegLike(a);
  const nb = normaliseRegLike(b);
  if (!na || !nb) return { verdict: 'unreadable', detail: 'a number could not be read' };
  if (na === nb) return { verdict: 'match', detail: `both ${na}` };
  if (kind !== 'reg_no') {
    const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
    if (short.length >= 6 && short.length < long.length && long.endsWith(short)) {
      return { verdict: 'match', detail: `${short} is the end of ${long} (last digits only)` };
    }
  }
  const at = oneConfusableSwap(na, nb);
  if (at >= 0) {
    return {
      verdict: 'mismatch',
      detail: `near match: ${na} and ${nb} differ only at position ${at + 1} ('${na[at]}' vs '${nb[at]}', a common misreading)`,
    };
  }
  return { verdict: 'mismatch', detail: `${na} is not ${nb}` };
}

export function compareRefs(a: string, b: string): PairResult {
  const na = normaliseRef(a);
  const nb = normaliseRef(b);
  if (!na || !nb) return { verdict: 'unreadable', detail: 'a number could not be read' };
  return na === nb ? { verdict: 'match', detail: `both ${na}` } : { verdict: 'mismatch', detail: `${na} is not ${nb}` };
}
