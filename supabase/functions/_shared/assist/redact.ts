// Redaction of government ID numbers before any text leaves for a model, and again on model output (D66, rule 7).
// Deterministic and server-side. Removed:
//   - Aadhaar-like numbers: the `findNumbers` rules of ../report/aadhaar.ts (12 digits, first 2-9, plain or 4-4-4 with
//     up to three separators between groups, not inside a longer digit run, a few OCR letter confusions inside the
//     number), plus the pre-D55 "XXXX XXXX 1234" form;
//   - 16-digit Aadhaar VIDs (4-4-4-4 or plain, not inside a longer digit run);
//   - PAN: five letters, four digits, one letter, as a whole token (any case when the 4th letter is a holder type).
// Digits of every Indian script and fullwidth digits count; any Unicode space, zero-width character, dash, `/`, `_`
// counts as a separator (SEC-AS-1, see `foldForIds`). A number broken over two lines is not found (residual risk:
// joining lines would remove columns of 4-digit amounts in OCR text).
// Kept (report facts): DL, registration, chassis, engine, policy and claim numbers. To keep chassis / engine numbers
// whole, a 12-digit run glued to a Latin letter ("MA3…123456789012") is not read as an Aadhaar number. Phone and
// account numbers are not removed (Q25 open); the prompts tell the model never to copy them.
import { findNumbers } from '../report/aadhaar.ts';

export const REDACTED = '[ID number removed]';

const DEVA_ZERO = 0x0966;
const asciiDigits = (s: string): string =>
  s.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - DEVA_ZERO));
const isDigit = (c: string | undefined): boolean => !!c && /[0-9]/.test(c);
const isLatin = (c: string | undefined): boolean => !!c && /[A-Za-z]/.test(c);

// SEC-AS-1: the number is looked for in a same-length copy of the line in which
//   - every decimal digit of the Indian scripts (Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada,
//     Malayalam, Sinhala), Arabic-Indic and fullwidth digits read as ASCII digits (one UTF-16 unit each);
//   - no-break / thin / ideographic spaces, tabs, CR, zero-width characters, the soft hyphen and word joiner read as a space;
//   - Unicode dashes and minus, `/`, `_` and `\` read as a hyphen;
//   - fullwidth Latin letters read as ASCII letters (a PAN typed on a phone keyboard).
// Spans found in the copy are replaced in the original line, so the text sent is the text typed, minus the numbers.
const DIGIT_ZEROS = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0xff10];
const SPACE_LIKE = /[\t\r\u00A0\u00AD\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]/;
const DASH_LIKE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\uFF0F/_\\]/;

function normaliseChar(c: string): string {
  const code = c.charCodeAt(0);
  if (code < 0x80 && c !== '\t' && c !== '\r' && c !== '/' && c !== '_' && c !== '\\') return c;
  for (const z of DIGIT_ZEROS) if (code >= z && code <= z + 9) return String(code - z);
  if (SPACE_LIKE.test(c)) return ' ';
  if (DASH_LIKE.test(c)) return '-';
  if ((code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a)) return String.fromCharCode(code - 0xfee0);
  return c;
}

/** Same length as `line` (UTF-16 units): digits, separators and fullwidth letters folded as described above. */
export function foldForIds(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i++) out += normaliseChar(line[i]);
  return out;
}

// 16 digits as 4-4-4-4 (up to three separators between groups) or plain, on the folded copy.
const VID = /[0-9]{4}[ \-.]{0,3}[0-9]{4}[ \-.]{0,3}[0-9]{4}[ \-.]{0,3}[0-9]{4}/g;
// PAN: five letters, four digits, one letter, as a whole token. Upper case always; any case when the fourth letter
// is a PAN holder-type letter (P person, C company, H HUF, F firm, A AOP, T trust, B BOI, L local body, J juridical,
// G government), so a lower-case "abcpe1234f" typed in a note is removed without catching ordinary words.
const PAN = /(?<![A-Za-z0-9])[A-Za-z]{5}[0-9]{4}[A-Za-z](?![A-Za-z0-9])/g;
const PAN_HOLDER = /[ABCFGHJLPT]/i;

export interface Redacted {
  text: string;
  count: number;
}

interface Span {
  start: number;
  end: number;
}

function replaceSpans(line: string, spans: Span[]): { text: string; count: number } {
  let out = '';
  let at = 0;
  let count = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (s.start < at) continue;
    out += line.slice(at, s.start) + REDACTED;
    at = s.end;
    count++;
  }
  return { text: out + line.slice(at), count };
}

function redactLine(line: string): Redacted {
  const folded = foldForIds(line);
  const spans: Span[] = [];
  // 1. VIDs (before Aadhaar: a VID's last 12 digits would otherwise read as an Aadhaar number)
  VID.lastIndex = 0;
  let m: RegExpExecArray | null;
  let masked = folded;
  while ((m = VID.exec(folded)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (isDigit(folded[s - 1]) || isDigit(folded[e]) || isLatin(folded[s - 1]) || isLatin(folded[e])) {
      VID.lastIndex = s + 1;
      continue;
    }
    spans.push({ start: s, end: e });
    masked = masked.slice(0, s) + '#'.repeat(e - s) + masked.slice(e);
  }
  // 2. Aadhaar (findNumbers works on UTF-16 indices; the folded copy keeps them)
  for (const s of findNumbers(masked)) {
    if (s.premasked) continue;
    // a plain digit run glued to a letter is a chassis / engine number; grouped digits ("x2345 6789 0123") are not
    const glued = isLatin(folded[s.start - 1]) || isLatin(folded[s.end]);
    if (glued && /^[0-9]+$/.test(folded.slice(s.start, s.end))) continue;
    spans.push({ start: s.start, end: s.end });
  }
  // 3. PAN
  PAN.lastIndex = 0;
  while ((m = PAN.exec(folded)) !== null) {
    const t = m[0];
    if (t === t.toUpperCase() || PAN_HOLDER.test(t[3])) spans.push({ start: m.index, end: m.index + t.length });
  }
  if (!spans.length) return { text: line, count: 0 };
  return replaceSpans(line, spans);
}

/** Removes ID numbers from one string; `count` = numbers removed. */
export function redactIds(s: string): Redacted {
  if (!s) return { text: s, count: 0 };
  let count = 0;
  const text = s
    .split('\n')
    .map((line) => {
      const r = redactLine(line);
      count += r.count;
      return r.text;
    })
    .join('\n');
  return { text, count };
}

/** A redaction counter shared by everything that goes into one prompt. */
export interface Redactor {
  (s: string): string;
  readonly count: number;
}

export function createRedactor(): Redactor {
  let n = 0;
  const fn = ((s: string) => {
    const r = redactIds(s);
    n += r.count;
    return r.text;
  }) as Redactor;
  Object.defineProperty(fn, 'count', { get: () => n });
  return fn;
}

/** True when the string still holds something that reads as an ID number (tests, assertions). */
export function hasIdNumber(s: string): boolean {
  return redactIds(s).count > 0;
}

export { asciiDigits };
