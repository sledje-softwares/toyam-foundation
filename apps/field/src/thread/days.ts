// Day separators and times of the thread (pure). Dates are dd/mm/yyyy, times 24 h, India time, like the rest of the
// app (src/ui-logic/dates.ts). The thread list is inverted (newest first), so separators are placed on the
// chronological order and the result is reversed by the caller.
import { formatDmy, formatTime24 } from '../ui-logic/dates';

const DAY_MS = 86_400_000;

/** Calendar day in India ("29/11/2026"); '' for a missing or bad value. */
export const dayKey = (iso: string | null | undefined): string => (iso ? formatDmy(new Date(iso)) : '');

/** "Today", "Yesterday", else dd/mm/yyyy. India has no daylight saving, so "yesterday" is exactly 24 h back. */
export function dayLabel(iso: string | null | undefined, now: Date): string {
  const k = dayKey(iso);
  if (!k) return '';
  if (k === formatDmy(now)) return 'Today';
  if (k === formatDmy(now.getTime() - DAY_MS)) return 'Yesterday';
  return k;
}

/** Bubble time: "just now" under a minute, otherwise "14:05" (the day is on the separator). */
export function clockTime(iso: string | null | undefined, now: Date): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const sec = (now.getTime() - t) / 1000;
  if (sec >= 0 && sec < 60) return 'just now';
  return formatTime24(t);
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
