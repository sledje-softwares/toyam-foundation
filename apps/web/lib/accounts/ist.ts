/** IST calendar helpers for accounting (no dependency; Asia/Kolkata has no daylight saving). */
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });

/** IST calendar day of an instant, YYYY-MM-DD. */
export function istDayKey(d: Date): string {
  return fmt.format(d);
}

/** IST month of an instant, YYYY-MM. */
export function istMonthKey(d: Date): string {
  return istDayKey(d).slice(0, 7);
}

/** Month before a YYYY-MM key. */
export function previousMonthKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole days from one YYYY-MM-DD key to another (b - a); null when either is not a real date. */
export function daysBetween(a: string, b: string): number | null {
  const ma = DAY_RE.exec(a);
  const mb = DAY_RE.exec(b);
  if (!ma || !mb) return null;
  const ta = Date.UTC(+ma[1], +ma[2] - 1, +ma[3]);
  const tb = Date.UTC(+mb[1], +mb[2] - 1, +mb[3]);
  if (new Date(ta).getUTCDate() !== +ma[3] || new Date(tb).getUTCDate() !== +mb[3]) return null;
  return Math.round((tb - ta) / 86_400_000);
}

/** First 10 characters of a date or timestamp string as an IST day key (timestamps are converted). */
export function toDayKey(value: string): string | null {
  if (DAY_RE.test(value)) return value;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : istDayKey(new Date(t));
}
