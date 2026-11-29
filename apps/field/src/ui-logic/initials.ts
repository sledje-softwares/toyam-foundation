// Avatar initials (pure): "Feroz Khan" → "FK", "feroz" → "F", "rahul.sharma@x.in" → "RS", "" → "?".

export function initials(name: string | null | undefined): string {
  const raw = (name ?? '').trim();
  if (!raw) return '?';
  const local = raw.includes('@') ? raw.slice(0, raw.indexOf('@')) : raw;
  const words = local.split(/[\s._-]+/u).filter((w) => /\p{L}|\p{N}/u.test(w));
  if (words.length === 0) return '?';
  const first = (w: string | undefined) => (w?.match(/[\p{L}\p{N}]/u)?.[0] ?? '').toLocaleUpperCase('en-IN');
  if (words.length === 1) return first(words[0]) || '?';
  return `${first(words[0])}${first(words.at(-1))}` || '?';
}

/** First name for a greeting ("Good morning, Feroz"); null when nothing usable. */
export function firstName(name: string | null | undefined): string | null {
  const raw = (name ?? '').trim();
  if (!raw || raw.includes('@')) return null;
  const w = raw.split(/\s+/u)[0];
  return w ? w : null;
}
