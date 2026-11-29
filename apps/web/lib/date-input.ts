/**
 * Pure logic behind <DateField> / <DateTimeField>: Indian dd/mm/yyyy (and dd/mm/yyyy hh:mm, 24 h) typing masks,
 * parsing, formatting and ArrowUp / ArrowDown segment steps. No DOM, no React: unit-tested in date-input.test.ts.
 *
 * Wire formats (what the hidden input submits, unchanged from the old native inputs):
 *   date      "yyyy-mm-dd"
 *   datetime  "yyyy-mm-ddThh:mm"  (India time, no offset; lib/tasks-form.ts parseIstDateTime reads it)
 */

export type DateKind = "date" | "datetime";

export type Ymd = { y: number; m: number; d: number };
export type YmdHm = Ymd & { h: number; min: number };

const pad2 = (n: number) => String(n).padStart(2, "0");
const pad4 = (n: number) => String(n).padStart(4, "0");

export function isValidYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// ---------------------------------------------------------------------------
// ISO <-> display
// ---------------------------------------------------------------------------

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_LOCAL_DT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

export function parseIsoDate(iso: string | null | undefined): Ymd | null {
  const m = ISO_DATE.exec((iso ?? "").trim());
  if (!m) return null;
  const v = { y: +m[1], m: +m[2], d: +m[3] };
  return isValidYmd(v.y, v.m, v.d) ? v : null;
}

export function parseIsoLocalDateTime(v: string | null | undefined): YmdHm | null {
  const m = ISO_LOCAL_DT.exec((v ?? "").trim());
  if (!m) return null;
  const r = { y: +m[1], m: +m[2], d: +m[3], h: +m[4], min: +m[5] };
  return isValidYmd(r.y, r.m, r.d) && r.h <= 23 && r.min <= 59 ? r : null;
}

export const toIso = (v: Ymd) => `${pad4(v.y)}-${pad2(v.m)}-${pad2(v.d)}`;
export const toIsoLocal = (v: YmdHm) => `${toIso(v)}T${pad2(v.h)}:${pad2(v.min)}`;
export const toDmy = (v: Ymd) => `${pad2(v.d)}/${pad2(v.m)}/${pad4(v.y)}`;
export const toDmyHm = (v: YmdHm) => `${toDmy(v)} ${pad2(v.h)}:${pad2(v.min)}`;

/** "2026-11-20" -> "20/11/2026"; anything else -> "" (or the input itself when `keepUnknown`). */
export function isoToDmy(iso: string | null | undefined, keepUnknown = false): string {
  const v = parseIsoDate(iso);
  return v ? toDmy(v) : keepUnknown ? (iso ?? "") : "";
}

/** "2026-11-20T14:30" -> "20/11/2026 14:30"; anything else -> "" (or the input when `keepUnknown`). */
export function isoLocalToDmyHm(v: string | null | undefined, keepUnknown = false): string {
  const p = parseIsoLocalDateTime(v);
  return p ? toDmyHm(p) : keepUnknown ? (v ?? "") : "";
}

/** Display text for a wire value of either kind. */
export function wireToText(kind: DateKind, wire: string | null | undefined): string {
  return kind === "date" ? isoToDmy(wire, true) : isoLocalToDmyHm(wire, true);
}

/**
 * Read-only display of a stored template field value: dates as dd/mm/yyyy, datetimes as dd/mm/yyyy hh:mm. Stored
 * datetimes may use a space instead of the "T" ("2026-11-19 21:30", intake parser and seed data); a date field holding
 * a datetime keeps its time and a datetime field holding a bare date shows the date. Anything else is shown as stored.
 */
export function displayFieldValue(type: string | null | undefined, value: string | null | undefined): string | null {
  if (value == null) return null;
  if (type !== "date" && type !== "datetime") return value;
  const v = value.trim();
  const dt = parseIsoLocalDateTime(v.replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/, "$1T"));
  if (dt) return toDmyHm(dt);
  const d = parseIsoDate(v);
  return d ? toDmy(d) : value;
}

// ---------------------------------------------------------------------------
// Typing mask
// ---------------------------------------------------------------------------

type SegSpec = { len: number; sep: string };
const SEGS: Record<DateKind, SegSpec[]> = {
  // sep = the separator printed BEFORE this segment
  date: [
    { len: 2, sep: "" },
    { len: 2, sep: "/" },
    { len: 4, sep: "/" },
  ],
  datetime: [
    { len: 2, sep: "" },
    { len: 2, sep: "/" },
    { len: 4, sep: "/" },
    { len: 2, sep: " " },
    { len: 2, sep: ":" },
  ],
};

const SEPARATOR = /[/.\-: ,T]/;

/**
 * Formats free typing into the mask. Digits fill dd, mm, yyyy (, hh, mm) in turn; a typed separator ends the current
 * segment early and pads it ("2/" -> "02/"). A trailing separator is kept only when the user typed one, so Backspace
 * over an auto-inserted slash is never undone. "2026-11-20" (ISO, pasted) is converted.
 */
export function maskDateText(raw: string, kind: DateKind = "date"): string {
  const s = raw.replace(/^\s+/, "");
  // Pasted ISO forms.
  const iso = kind === "date" ? parseIsoDate(s.slice(0, 10)) : parseIsoLocalDateTime(s.replace(" ", "T").slice(0, 16));
  if (iso && /^\d{4}-/.test(s)) return kind === "date" ? toDmy(iso as Ymd) : toDmyHm(iso as YmdHm);

  const specs = SEGS[kind];
  const parts: string[] = [""];
  let trailingSep = false;
  for (const ch of s) {
    const i = parts.length - 1;
    if (/\d/.test(ch)) {
      trailingSep = false;
      if (parts[i].length >= specs[i].len) {
        if (i + 1 >= specs.length) break;
        parts.push(ch);
      } else parts[i] += ch;
    } else if (SEPARATOR.test(ch)) {
      if (parts[i].length === 0) continue; // nothing to close (e.g. the slash after an auto-completed segment)
      if (i + 1 >= specs.length) continue;
      // The year segment is never padded ("26" stays "26" and is read as 2026 on parse).
      if (specs[i].len === 2) parts[i] = parts[i].padStart(2, "0");
      parts.push("");
      trailingSep = true;
    }
    // other characters are dropped
  }
  let out = "";
  parts.forEach((p, i) => {
    if (i > 0 && (p.length > 0 || (trailingSep && i === parts.length - 1))) out += specs[i].sep;
    out += p;
  });
  return out;
}

/** The mask applied to `raw` with the caret kept after the same number of digits. */
export function maskWithCaret(raw: string, caret: number, kind: DateKind = "date"): { text: string; caret: number } {
  const text = maskDateText(raw, kind);
  if (caret >= raw.length) return { text, caret: text.length };
  const prefix = maskDateText(raw.slice(0, caret), kind);
  return { text, caret: Math.min(prefix.length, text.length) };
}

// ---------------------------------------------------------------------------
// Parsing what was typed
// ---------------------------------------------------------------------------

export type ParseResult = {
  /** Wire value: "" when empty, the ISO form when valid, null when invalid. */
  value: string | null;
  /** Canonical display text when valid (e.g. "20/11" completed to "20/11/2026"). */
  text: string;
  error: string | null;
};

/** Two-digit years: up to ten years ahead of `now` is 20yy, else 19yy. */
function expandYear(raw: string, nowYear: number): number {
  if (raw.length === 4) return +raw;
  if (raw.length === 2) {
    const yy = +raw;
    const century = Math.floor(nowYear / 100) * 100;
    return yy <= (nowYear % 100) + 10 ? century + yy : century - 100 + yy;
  }
  return NaN;
}

function splitSegments(text: string, kind: DateKind): string[] {
  // Re-mask first so "20112026" and "20/11/2026" read the same.
  const masked = maskDateText(text, kind);
  return masked.split(/[/ :]/);
}

/** India-time calendar date of `now`. */
export function istToday(now: Date = new Date()): Ymd {
  const t = new Date(now.getTime() + 5.5 * 3_600_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function istNow(now: Date = new Date()): YmdHm {
  const t = new Date(now.getTime() + 5.5 * 3_600_000);
  return { ...istToday(now), h: t.getUTCHours(), min: t.getUTCMinutes() };
}

export type ParseOptions = { now?: Date; required?: boolean; min?: string; max?: string };

/**
 * Reads typed text. Accepts "20/11/2026", "20112026", "20-11-2026", "20.11.26", "2/11/2026" and "20/11" (current
 * year); datetime adds " 14:30" / "1430" / "9:05". Errors are sentences ready to show.
 */
export function parseDateText(text: string, kind: DateKind = "date", opts: ParseOptions = {}): ParseResult {
  const trimmed = text.trim();
  if (!trimmed) return { value: "", text: "", error: opts.required ? (kind === "date" ? "Enter a date." : "Enter a date and time.") : null };
  const fmt = kind === "date" ? "dd/mm/yyyy" : "dd/mm/yyyy hh:mm";
  const bad = (error: string): ParseResult => ({ value: null, text: trimmed, error });
  const today = istToday(opts.now);
  const seg = splitSegments(trimmed, kind);
  if (seg.length < 2 || !seg[0] || !seg[1]) return bad(`Enter the date as ${fmt}.`);
  const d = +seg[0];
  const m = +seg[1];
  const y = seg[2] ? expandYear(seg[2], today.y) : today.y;
  if (Number.isNaN(y)) return bad(`Enter the year with 4 digits (${fmt}).`);
  if (m < 1 || m > 12) return bad(`${pad2(m)} is not a month. Enter the date as ${fmt}.`);
  if (!isValidYmd(y, m, d)) return bad(`${pad2(d)}/${pad2(m)}/${y} is not a real date.`);
  const ymd = { y, m, d };
  let value: string;
  let canon: string;
  if (kind === "date") {
    value = toIso(ymd);
    canon = toDmy(ymd);
  } else {
    if (!seg[3]) return bad("Enter the time as hh:mm (24 hour).");
    const h = +seg[3];
    const min = seg[4] ? +seg[4] : 0;
    if (h > 23 || min > 59) {
      return bad(`${pad2(h)}:${pad2(min)} is not a time. Use hh:mm, 24 hour (e.g. 14:30).`);
    }
    const v = { ...ymd, h, min };
    value = toIsoLocal(v);
    canon = toDmyHm(v);
  }
  const dayPart = value.slice(0, 10);
  if (opts.min && dayPart < opts.min.slice(0, 10)) return bad(`Enter a date on or after ${isoToDmy(opts.min.slice(0, 10))}.`);
  if (opts.max && dayPart > opts.max.slice(0, 10)) return bad(`Enter a date on or before ${isoToDmy(opts.max.slice(0, 10))}.`);
  return { value, text: canon, error: null };
}

// ---------------------------------------------------------------------------
// ArrowUp / ArrowDown on a segment
// ---------------------------------------------------------------------------

export type SegmentName = "d" | "m" | "y" | "h" | "min";
export type SegmentRange = { name: SegmentName; start: number; end: number };

/** Positions of the segments in the canonical text ("dd/mm/yyyy hh:mm"). */
export function segmentRanges(kind: DateKind): SegmentRange[] {
  const base: SegmentRange[] = [
    { name: "d", start: 0, end: 2 },
    { name: "m", start: 3, end: 5 },
    { name: "y", start: 6, end: 10 },
  ];
  return kind === "date" ? base : [...base, { name: "h", start: 11, end: 13 }, { name: "min", start: 14, end: 16 }];
}

/** Segment under the caret (a caret right after a separator belongs to the next segment). */
export function segmentAt(caret: number, kind: DateKind): SegmentRange {
  const ranges = segmentRanges(kind);
  return ranges.find((r) => caret <= r.end) ?? ranges[ranges.length - 1];
}

function addDays(v: Ymd, n: number): Ymd {
  const t = new Date(Date.UTC(v.y, v.m - 1, v.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function addMonths(v: Ymd, n: number): Ymd {
  const idx = v.y * 12 + (v.m - 1) + n;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return { y, m, d: Math.min(v.d, daysInMonth(y, m)) };
}

export function addDaysIso(iso: string, n: number): string {
  const v = parseIsoDate(iso);
  return v ? toIso(addDays(v, n)) : iso;
}

/**
 * Steps the segment under `caret` by `delta` and returns the new text with that segment selected.
 * Days, months and years move the whole date (31/01 + 1 day = 01/02; 31/01 + 1 month = 28/02 or 29/02); hours and
 * minutes move the whole date-time. Empty or unreadable text becomes today (datetime: now, minutes as is).
 */
export function stepSegment(
  text: string,
  caret: number,
  delta: number,
  kind: DateKind = "date",
  now: Date = new Date(),
): { text: string; selection: [number, number] } {
  const parsed = parseDateText(text, kind, { now });
  const seg = segmentAt(caret, kind);
  const sel = (t: string): { text: string; selection: [number, number] } => ({ text: t, selection: [seg.start, seg.end] });
  if (parsed.value === null || parsed.value === "") {
    // A date-time with a valid date but no time yet starts from 09:00 on that date.
    if (kind === "datetime" && parsed.value === null) {
      const dOnly = parseDateText(text.split(" ")[0] ?? "", "date", { now });
      if (dOnly.value) {
        const v = parseIsoDate(dOnly.value)!;
        return sel(toDmyHm({ ...v, h: 9, min: 0 }));
      }
    }
    return sel(kind === "date" ? toDmy(istToday(now)) : toDmyHm(istNow(now)));
  }
  if (kind === "date") {
    const v = parseIsoDate(parsed.value)!;
    const next = seg.name === "d" ? addDays(v, delta) : seg.name === "m" ? addMonths(v, delta) : addMonths(v, delta * 12);
    return sel(toDmy(next));
  }
  const v = parseIsoLocalDateTime(parsed.value)!;
  let next: YmdHm;
  if (seg.name === "h" || seg.name === "min") {
    const ms = Date.UTC(v.y, v.m - 1, v.d, v.h, v.min) + delta * (seg.name === "h" ? 60 : 1) * 60_000;
    const t = new Date(ms);
    next = { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), min: t.getUTCMinutes() };
  } else {
    const dv = seg.name === "d" ? addDays(v, delta) : seg.name === "m" ? addMonths(v, delta) : addMonths(v, delta * 12);
    next = { ...dv, h: v.h, min: v.min };
  }
  return sel(toDmyHm(next));
}

// ---------------------------------------------------------------------------
// Calendar grid
// ---------------------------------------------------------------------------

/** 6 x 7 grid of ISO dates for the month view, weeks starting on Sunday (India). */
export function monthGrid(y: number, m: number): string[][] {
  const first = new Date(Date.UTC(y, m - 1, 1));
  const start = addDays({ y, m, d: 1 }, -first.getUTCDay());
  const weeks: string[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: string[] = [];
    for (let i = 0; i < 7; i++) row.push(toIso(addDays(start, w * 7 + i)));
    weeks.push(row);
  }
  return weeks;
}

/** Calendar key handling: the ISO date that `key` moves focus to from `iso`, or null for keys it ignores. */
export function calendarKeyTarget(iso: string, key: string, shift = false): string | null {
  const v = parseIsoDate(iso);
  if (!v) return null;
  switch (key) {
    case "ArrowLeft":
      return toIso(addDays(v, -1));
    case "ArrowRight":
      return toIso(addDays(v, 1));
    case "ArrowUp":
      return toIso(addDays(v, -7));
    case "ArrowDown":
      return toIso(addDays(v, 7));
    case "PageUp":
      return toIso(addMonths(v, shift ? -12 : -1));
    case "PageDown":
      return toIso(addMonths(v, shift ? 12 : 1));
    case "Home": {
      const dow = new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay();
      return toIso(addDays(v, -dow));
    }
    case "End": {
      const dow = new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay();
      return toIso(addDays(v, 6 - dow));
    }
    default:
      return null;
  }
}

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAY_SHORT = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
export const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Friday, 20 November 2026" (for calendar day buttons' accessible names). */
export function longDateLabel(iso: string): string {
  const v = parseIsoDate(iso);
  if (!v) return iso;
  const dow = new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay();
  return `${WEEKDAY_LONG[dow]}, ${v.d} ${MONTH_NAMES[v.m - 1]} ${v.y}`;
}
