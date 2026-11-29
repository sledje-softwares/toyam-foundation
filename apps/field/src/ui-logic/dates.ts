// Date display for field operators: dd/mm/yyyy, 24 h clock, always India time (Asia/Kolkata).
// India has no daylight saving, so a fixed +05:30 offset is exact and avoids relying on Hermes Intl time zones.
// Pure: no React Native imports.

const IST_OFFSET_MS = 330 * 60_000;

type DateInput = string | number | Date | null | undefined;

const pad = (n: number) => String(n).padStart(2, '0');

function toMs(v: DateInput): number | null {
  if (v === null || v === undefined || v === '') return null;
  const t = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Calendar parts of the instant as seen in India. */
export function istParts(v: DateInput): { y: number; m: number; d: number; hh: number; mm: number } | null {
  const t = toMs(v);
  if (t === null) return null;
  const x = new Date(t + IST_OFFSET_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), hh: x.getUTCHours(), mm: x.getUTCMinutes() };
}

/** "29/11/2026"; '' for empty or invalid input. A bare "yyyy-mm-dd" is shown as that calendar day. */
export function formatDmy(v: DateInput): string {
  if (typeof v === 'string') {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (day) return `${day[3]}/${day[2]}/${day[1]}`;
  }
  const p = istParts(v);
  return p ? `${pad(p.d)}/${pad(p.m)}/${p.y}` : '';
}

/** "14:05" (24 h, India time); '' for empty or invalid input. */
export function formatTime24(v: DateInput): string {
  const p = istParts(v);
  return p ? `${pad(p.hh)}:${pad(p.mm)}` : '';
}

/** "29/11/2026 14:05" (24 h, India time); '' for empty or invalid input. */
export function formatDmyTime(v: DateInput): string {
  const p = istParts(v);
  return p ? `${pad(p.d)}/${pad(p.m)}/${p.y} ${pad(p.hh)}:${pad(p.mm)}` : '';
}

/** Typed "dd/mm/yyyy" (also d/m/yyyy, "-" or "." separators) → "yyyy-mm-dd", or null when not a real date. */
export function parseDmy(text: string): string | null {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$/.exec(text);
  if (!m) return null;
  const d = Number(m[1]); const mo = Number(m[2]); const y = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}
