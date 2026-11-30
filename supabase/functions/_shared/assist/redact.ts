// Redaction of government ID numbers before any text leaves for a model, and again on model output (D66, rule 7).
// Deterministic and server-side. Removed:
//   - Aadhaar-like numbers: the `findNumbers` rules of ../report/aadhaar.ts (12 digits, first 2-9, plain or 4-4-4 with
//     up to three spaces / hyphens / dots between groups, not inside a longer digit run, Devanagari digits count, a few
//     OCR letter confusions inside the number), plus the pre-D55 "XXXX XXXX 1234" form;
//   - 16-digit Aadhaar VIDs (4-4-4-4 or plain, not inside a longer digit run);
//   - PAN: five letters, four digits, one letter, as a whole token.
// Kept (report facts): DL, registration, chassis, engine, policy and claim numbers. To keep chassis / engine numbers
// whole, a 12-digit run glued to a Latin letter ("MA3…123456789012") is not read as an Aadhaar number. Phone and
// account numbers are not removed (Q25 open); the prompts tell the model never to copy them.
import { findNumbers } from '../report/aadhaar.ts';

export const REDACTED = '[ID number removed]';

const DEVA_ZERO = 0x0966;
const asciiDigits = (s: string): string =>
  s.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - DEVA_ZERO));
const isDigit = (c: string | undefined): boolean => !!c && /[0-9०-९]/.test(c);
const isLatin = (c: string | undefined): boolean => !!c && /[A-Za-z]/.test(c);

// 16 digits as 4-4-4-4 (one space / hyphen / dot between groups) or plain; ASCII or Devanagari digits.
const D = '[0-9\\u0966-\\u096F]';
const VID = new RegExp(`${D}{4}[ \\-.]?${D}{4}[ \\-.]?${D}{4}[ \\-.]?${D}{4}`, 'g');
const PAN = /(?<![A-Za-z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Za-z0-9])/g;

export interface Redacted {
  text: string;
  count: number;
}

function replaceSpans(line: string, spans: { start: number; end: number }[]): string {
  let out = '';
  let at = 0;
  for (const s of spans.sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue;
    out += line.slice(at, s.start) + REDACTED;
    at = s.end;
  }
  return out + line.slice(at);
}

function redactLine(line: string): Redacted {
  let count = 0;
  // 1. VIDs (before Aadhaar: a VID's last 12 digits would otherwise read as an Aadhaar number)
  let text = line.replace(VID, (m: string, offset: number, whole: string) => {
    if (isDigit(whole[offset - 1]) || isDigit(whole[offset + m.length])) return m;
    if (isLatin(whole[offset - 1]) || isLatin(whole[offset + m.length])) return m;
    count++;
    return REDACTED;
  });
  // 2. Aadhaar (findNumbers works on UTF-16 indices; Devanagari digits are one unit each)
  const spans = findNumbers(text).filter((s) => !s.premasked && !isLatin(text[s.start - 1]) && !isLatin(text[s.end]));
  if (spans.length) {
    count += spans.length;
    text = replaceSpans(text, spans);
  }
  // 3. PAN (ASCII letters only; Devanagari digits are not part of a PAN)
  text = text.replace(PAN, () => {
    count++;
    return REDACTED;
  });
  return { text, count };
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
