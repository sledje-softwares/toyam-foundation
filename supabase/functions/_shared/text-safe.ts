// Text that Postgres stores: no dependencies, runs in Deno and Node (SEC-IN-2).
//
// JavaScript strings may hold things that Postgres text / jsonb refuses:
//   U+0000                    -> 22P05 (untranslatable character)
//   a lone UTF-16 surrogate   -> 22P02 (invalid input syntax for type json)
// and a cut made with String#slice can split a surrogate pair. Everything that comes from
// outside (mail, files, model output) goes through `safeText` before it is sent to the database.

/** Unicode code points that are never useful in stored text: NUL only (other controls are kept). */
const NUL = /\u0000/g;

/** Replaces lone surrogates with U+FFFD (String#toWellFormed, with a fallback for older runtimes). */
export function wellFormed(s: string): string {
  const w = (s as unknown as { toWellFormed?: () => string }).toWellFormed;
  if (typeof w === 'function') return w.call(s);
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

/**
 * At most `max` UTF-16 code units, never ending in the first half of a surrogate pair.
 * (A pair that would straddle the cut is dropped whole.)
 */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = Math.max(0, max);
  const c = s.charCodeAt(end - 1);
  if (end > 0 && c >= 0xd800 && c <= 0xdbff) end -= 1;
  return s.slice(0, end);
}

/** Well-formed, NUL-free text, optionally clipped to `max` code units. */
export function safeText(s: string, max?: number): string {
  const t = wellFormed(s).replace(NUL, '');
  return max === undefined ? t : clip(t, max);
}

/** `safeText` for optional values: null / undefined stay null. */
export function safeTextOrNull(s: string | null | undefined, max?: number): string | null {
  return s === null || s === undefined ? null : safeText(s, max);
}

/** UTF-8 byte length (for btree limits: an index row must stay under ~2 700 bytes). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/**
 * Every string inside a JSON-like value made safe (object keys too). A last line of defence before
 * a payload goes to a jsonb parameter; caps per field belong at the field.
 */
export function safeDeep<T>(v: T): T {
  if (typeof v === 'string') return safeText(v) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => safeDeep(x)) as unknown as T;
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[safeText(k)] = safeDeep(x);
    return out as T;
  }
  return v;
}
