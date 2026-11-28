// Text that Postgres (jsonb / text) can always store: well-formed UTF-16, no NUL. Used for every string
// that comes from outside the app (file names, EXIF, OCR, device info) before it goes into a payload.

/** Replaces lone surrogates (U+FFFD) and removes NUL. */
export function safeText(s: string): string {
  const w = typeof s.toWellFormed === 'function' ? s.toWellFormed() : s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�');
  return w.replace(/\u0000/g, '');
}

/** Safe text cut to at most `max` UTF-16 units without splitting a surrogate pair. */
export function safeClip(s: string, max: number): string {
  const t = safeText(s);
  if (t.length <= max) return t;
  let end = max;
  const c = t.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1; // high surrogate at the cut: drop it with its pair
  return t.slice(0, end);
}

// C0/C1 controls, line / paragraph separators, bidi embeddings, overrides and isolates, zero-width marks
const CONTROL_OR_BIDI = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g');

/** A display name: no control or bidi characters, collapsed spaces, cut to `max`. */
export function safeName(s: string, max: number): string {
  return safeClip(safeText(s).replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim(), max).trim();
}
