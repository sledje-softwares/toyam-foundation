// Field value rules for model output, ported from `normaliseValue` in apps/web/lib/reports.ts (same limits and
// accepted forms) so a drafted value is exactly what the report form would save. Pure, no npm imports.

export type FieldType = 'text' | 'long_text' | 'number' | 'currency' | 'date' | 'datetime' | 'choice' | 'multi_choice' | 'boolean';
export const FIELD_TYPES: readonly FieldType[] = ['text', 'long_text', 'number', 'currency', 'date', 'datetime', 'choice', 'multi_choice', 'boolean'];
export const isFieldType = (v: unknown): v is FieldType => typeof v === 'string' && (FIELD_TYPES as readonly string[]).includes(v);

export const MAX_TEXT = 4000;
export const MAX_LONG_TEXT = 20000;
export const BOOLEAN_OPTIONS = ['Yes', 'No'] as const;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_DATE = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/;
const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

function validYmd(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const pad2 = (n: number) => String(n).padStart(2, '0');

/** "2026-11-12" or "12/11/2026" (dd/mm/yyyy, Indian order) → "2026-11-12"; else null. */
export function toIsoDate(raw: string): string | null {
  const s = raw.trim();
  let m = ISO_DATE.exec(s);
  if (m) return validYmd(+m[1], +m[2], +m[3]) ? s : null;
  m = DMY_DATE.exec(s);
  if (m && validYmd(+m[3], +m[2], +m[1])) return `${m[3]}-${pad2(+m[2])}-${pad2(+m[1])}`;
  return null;
}

export type Normalised = { value: string | null; error: string | null };

/** Options of a template field (`case_template_fields.options` is a JSON array of strings). */
export function asOptions(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [];
}

/**
 * Validates one value and returns its stored form (null = empty). `raw` is a string, or for multi_choice an array of
 * strings or a JSON array string. Choices must be one of the options (no "already stored" exception here: a model may
 * only pick an option).
 */
export function normaliseFieldValue(type: FieldType, raw: unknown, options: string[]): Normalised {
  const ok = (value: string | null): Normalised => ({ value, error: null });
  const fail = (error: string): Normalised => ({ value: null, error });

  if (type === 'multi_choice') {
    let list: unknown = raw;
    if (typeof raw === 'string') {
      const t = raw.trim();
      if (!t) return ok(null);
      try {
        list = JSON.parse(t);
      } catch {
        return fail('not a JSON array of options');
      }
    }
    if (raw === null || raw === undefined) return ok(null);
    if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) return fail('not a list of options');
    const picked = [...new Set((list as string[]).map((r) => r.trim()).filter(Boolean))];
    if (!picked.length) return ok(null);
    if (options.length && picked.some((p) => !options.includes(p))) return fail('an option is not in the list');
    return ok(JSON.stringify(picked));
  }

  if (raw === null || raw === undefined) return ok(null);
  if (typeof raw === 'number' && (type === 'number' || type === 'currency') && Number.isFinite(raw)) raw = String(raw);
  if (typeof raw === 'boolean' && type === 'boolean') raw = raw ? 'Yes' : 'No';
  if (typeof raw !== 'string') return fail('not text');
  const s = raw.replace(/\r\n/g, '\n').trim();
  if (!s) return ok(null);

  switch (type) {
    case 'text':
      return s.length > MAX_TEXT ? fail(`longer than ${MAX_TEXT} characters`) : ok(s);
    case 'long_text':
      return s.length > MAX_LONG_TEXT ? fail(`longer than ${MAX_LONG_TEXT} characters`) : ok(s);
    case 'number': {
      const n = s.replace(/[,\s]/g, '');
      return /^-?\d+(\.\d+)?$/.test(n) ? ok(n) : fail('not a number');
    }
    case 'currency': {
      const n = s.replace(/[₹,\s]|^rs\.?/gi, '');
      return /^\d+(\.\d{1,2})?$/.test(n) ? ok(n) : fail('not an amount in rupees');
    }
    case 'date': {
      const iso = toIsoDate(s);
      return iso ? ok(iso) : fail('not a date (yyyy-mm-dd)');
    }
    case 'datetime': {
      const m = ISO_DATETIME.exec(s);
      if (!m || toIsoDate(m[1]) !== m[1] || +m[2] > 23 || +m[3] > 59) return fail('not a date and time (yyyy-mm-ddThh:mm)');
      return ok(s);
    }
    case 'boolean':
      return (BOOLEAN_OPTIONS as readonly string[]).includes(s) ? ok(s) : fail('not Yes or No');
    case 'choice':
      return !options.length || options.includes(s) ? ok(s) : fail('not one of the options');
  }
}

/** Comparable form of a stored value (multi_choice: canonical JSON array; else trimmed). */
export function comparableValue(type: FieldType, v: string | null | undefined): string {
  const s = (v ?? '').replace(/\r\n/g, '\n').trim();
  if (type !== 'multi_choice' || !s) return s;
  try {
    const list: unknown = JSON.parse(s);
    if (Array.isArray(list) && list.every((x) => typeof x === 'string')) return JSON.stringify(list.map((x) => x.trim()).filter(Boolean));
  } catch {
    // a single value
  }
  return JSON.stringify([s]);
}
