// Day separators and times of the thread (pure; local phone time). Dates are dd/mm/yyyy everywhere in the app.
// The thread list is inverted (newest first), so separators are placed on the chronological order and the
// result is reversed by the caller.

const pad = (n: number) => String(n).padStart(2, '0');

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "29/11/2026" in the phone's time zone; '' for a missing or bad value. */
export function dmy(iso: string | null | undefined): string {
  const d = toDate(iso);
  return d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '';
}

/** Calendar day in the phone's time zone ("2026-11-29"); '' for a missing or bad value. */
export function dayKey(iso: string | null | undefined): string {
  const d = toDate(iso);
  return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '';
}

/** "Today", "Yesterday", else dd/mm/yyyy. */
export function dayLabel(iso: string | null | undefined, now: Date): string {
  const k = dayKey(iso);
  if (!k) return '';
  if (k === dayKey(now.toISOString())) return 'Today';
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  if (k === dayKey(y.toISOString())) return 'Yesterday';
  return dmy(iso);
}

/** Bubble time: "just now" under a minute, otherwise the clock time "2:05 pm" (the day is on the separator). */
export function clockTime(iso: string | null | undefined, now: Date): string {
  const d = toDate(iso);
  if (!d) return '';
  const sec = (now.getTime() - d.getTime()) / 1000;
  if (sec >= 0 && sec < 60) return 'just now';
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${pad(d.getMinutes())} ${h < 12 ? 'am' : 'pm'}`;
}

export type DayEntry<T> =
  | { type: 'row'; key: string; row: T }
  | { type: 'day'; key: string; label: string };

/**
 * Rows oldest first → the same rows with a day separator before the first row of every day (and wherever the
 * display order moves to another day). Separator keys follow the row they head, so they stay stable.
 */
export function withDaySeparators<T extends { key: string; at: string }>(rows: readonly T[], now: Date): DayEntry<T>[] {
  const out: DayEntry<T>[] = [];
  let last: string | null = null;
  for (const row of rows) {
    const k = dayKey(row.at);
    if (k && k !== last) {
      out.push({ type: 'day', key: `day:${row.key}`, label: dayLabel(row.at, now) });
      last = k;
    }
    out.push({ type: 'row', key: row.key, row });
  }
  return out;
}
