// Times for people in India: always India time (UTC+5:30, no daylight saving), whatever the phone's zone setting.
// Pure: tested in time.test.ts.

const IST_MS = 330 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

function ist(t: number): Date {
  // a Date whose UTC fields are the India wall clock
  return new Date(t + IST_MS);
}

const two = (n: number) => String(n).padStart(2, '0');

/** "10:41" (24 h, India time), "" when unreadable */
export function clock(iso: string | null | undefined): string {
  const t = ms(iso);
  if (t === null) return '';
  const d = ist(t);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** "10:41" today, "Yesterday 22:10", "12 Dec 10:41" earlier (India dates) */
export function dayClock(iso: string | null | undefined, now: Date = new Date()): string {
  const t = ms(iso);
  if (t === null) return '';
  const d = ist(t);
  const n = ist(now.getTime());
  const dayIndex = (x: Date) => Math.floor(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) / 86_400_000);
  const diff = dayIndex(n) - dayIndex(d);
  const hm = clock(iso);
  if (diff === 0) return hm;
  if (diff === 1) return `Yesterday ${hm}`;
  const sameYear = d.getUTCFullYear() === n.getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${sameYear ? '' : ` ${d.getUTCFullYear()}`} ${hm}`;
}

/** "just now", "3 min ago", "2 h 5 min ago", "Yesterday", "3 days ago"; "" when unreadable */
export function ago(iso: string | null | undefined, now: Date = new Date()): string {
  const t = ms(iso);
  if (t === null) return '';
  const sec = Math.max(0, Math.floor((now.getTime() - t) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 === 0 ? `${h} h ago` : `${h} h ${min % 60} min ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'Yesterday' : `${d} days ago`;
}
