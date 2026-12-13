/**
 * D89 FE location trail (docs/25-fe-location-trail.md): pure logic behind /tracks — the query (FE, day or task
 * window), the FE picker lines, the day summary, the problems-only timeline (location off, no updates, late, fake
 * location) and the map lines (fixes joined in time order, dashed across a gap of more than 25 minutes, never across
 * an end of duty). No DOM, no Leaflet: unit-tested in location-trail.test.ts. All times shown in India time.
 */
import type { Database } from "@/lib/database.types";

export type PointKind = Database["public"]["Enums"]["location_point_kind"];

/** A row of location_trail(); lat / lon / accuracy / mocked / battery are null on event points. */
export type TrailPoint = {
  id: number;
  kind: PointKind;
  recorded_at: string;
  received_at: string;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  mocked: boolean | null;
  battery_pct: number | null;
  received_late: boolean;
  /** duty_end only: why the FE ended duty (asked when ending during a location problem; signed_out on sign-out) */
  end_reason?: string | null;
  end_note?: string | null;
};

const END_REASON_TEXT: Record<string, string> = {
  work_finished: "Work finished",
  no_signal: "No signal here",
  other: "Other",
  signed_out: "Signed out of the app",
};

/** "Duty ended · No signal here", "Duty ended · Other: battery low"; null without a reason. */
export function dutyEndText(reason: string | null | undefined, note: string | null | undefined): string | null {
  if (!reason) return null;
  const label = END_REASON_TEXT[reason] ?? reason;
  const n = note?.trim();
  return `Duty ended · ${label}${n ? `: ${n}` : ""}`;
}

export type Fix = TrailPoint & { lat: number; lon: number };

/** A row of location_trail_people(). */
export type TrailPerson = {
  profile_id: string;
  full_name: string;
  region: string | null;
  on_duty: boolean;
  last_point_at: string | null;
  last_kind: PointKind | null;
};

/** A gap between two fixes longer than this is drawn dashed and, while on duty with no event, listed as "No updates". */
export const GAP_MINUTES = 25;
const GAP_MS = GAP_MINUTES * 60_000;
const TZ = "Asia/Kolkata";
const DAY_MS = 86_400_000;
/** A window opened from a task is cut to this many days (location_trail returns at most 5 000 points). */
export const MAX_RANGE_DAYS = 31;

// ---------------------------------------------------------------------------
// Formatting (India time)
// ---------------------------------------------------------------------------

const ms = (iso: string) => new Date(iso).getTime();

function parts(d: Date, opts: Intl.DateTimeFormatOptions) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...opts }).formatToParts(d);
  return (t: string) => p.find((x) => x.type === t)?.value ?? "";
}

/** "10:40". */
export function timeHm(iso: string): string {
  const g = parts(new Date(iso), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${g("hour")}:${g("minute")}`;
}

/** "10:40:02, Thu 11 Dec". */
export function popupWhen(iso: string): string {
  const g = parts(new Date(iso), {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short", day: "numeric", month: "short",
  });
  return `${g("hour")}:${g("minute")}:${g("second")}, ${g("weekday")} ${g("day")} ${g("month")}`;
}

/** "11 Dec". */
export function dayShort(iso: string): string {
  const g = parts(new Date(iso), { day: "numeric", month: "short" });
  return `${g("day")} ${g("month")}`;
}

/** India date "yyyy-mm-dd" of an instant. */
export function istDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "11 Dec 10:40", or "10:40" when `withDay` is false. */
function stamp(iso: string, withDay: boolean): string {
  return withDay ? `${dayShort(iso)} ${timeHm(iso)}` : timeHm(iso);
}

/** Shareable Google Maps link, coordinates with 5 decimals (about 1 m). */
export function googleMapsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(5)},${lon.toFixed(5)}`;
}

// ---------------------------------------------------------------------------
// Query: /tracks?fe=<uuid>&date=yyyy-mm-dd  or  /tracks?fe=<uuid>&from=<iso>&to=<iso> (from a task)
// ---------------------------------------------------------------------------

export type TrailRange = { from: string; to: string };
export type TracksQuery = {
  fe: string | null;
  /** India date shown in the date control: the day, or the day the task window starts. */
  date: string;
  /** "range" when opened from a task with a valid from / to. */
  mode: "day" | "range";
  range: TrailRange;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** [00:00, 24:00) India time of a "yyyy-mm-dd" day. */
export function istDayRange(ymd: string): TrailRange {
  const from = new Date(`${ymd}T00:00:00+05:30`);
  return { from: from.toISOString(), to: new Date(from.getTime() + DAY_MS).toISOString() };
}

/** "yyyy-mm-dd" plus n days. */
export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function validYmd(v: string | undefined): v is string {
  if (!v) return false;
  const m = YMD.exec(v);
  if (!m) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function parseTracksQuery(sp: Record<string, string | string[] | undefined>, now: Date): TracksQuery {
  const feRaw = first(sp.fe);
  const fe = feRaw && UUID.test(feRaw) ? feRaw.toLowerCase() : null;
  const fromRaw = first(sp.from);
  const toRaw = first(sp.to);
  if (fromRaw && toRaw) {
    const f = Date.parse(fromRaw);
    let t = Date.parse(toRaw);
    if (Number.isFinite(f) && Number.isFinite(t) && f < t) {
      t = Math.min(t, f + MAX_RANGE_DAYS * DAY_MS);
      const from = new Date(f);
      return { fe, date: istDate(from), mode: "range", range: { from: from.toISOString(), to: new Date(t).toISOString() } };
    }
  }
  const dateRaw = first(sp.date);
  const date = validYmd(dateRaw) ? dateRaw : istDate(now);
  return { fe, date, mode: "day", range: istDayRange(date) };
}

/** URL of the page for an FE and a day. */
export function tracksHref(fe: string | null, date?: string): string {
  const q = new URLSearchParams();
  if (fe) q.set("fe", fe);
  if (date) q.set("date", date);
  const s = q.toString();
  return s ? `/tracks?${s}` : "/tracks";
}

/** "Route during this task" link of a task hold. */
export function taskRouteHref(profileId: string, heldFrom: string, heldUntil: string | null, now: Date): string {
  const q = new URLSearchParams({ fe: profileId, from: heldFrom, to: heldUntil ?? now.toISOString() });
  return `/tracks?${q.toString()}`;
}

// ---------------------------------------------------------------------------
// FE picker
// ---------------------------------------------------------------------------

/** On-duty FEs first, then by name. */
export function sortPeople(people: TrailPerson[]): TrailPerson[] {
  return [...people].sort((a, b) => Number(b.on_duty) - Number(a.on_duty) || a.full_name.localeCompare(b.full_name));
}

/** "On duty · last 10:40" / "Off duty · last seen 11 Dec" (a time when it was today). */
export function personStatus(p: TrailPerson, now: Date): string {
  if (!p.last_point_at) return p.on_duty ? "On duty" : "Off duty";
  const today = istDate(new Date(p.last_point_at)) === istDate(now);
  const when = today ? timeHm(p.last_point_at) : dayShort(p.last_point_at);
  return p.on_duty ? `On duty · last ${when}` : `Off duty · last seen ${when}`;
}

// ---------------------------------------------------------------------------
// The trail
// ---------------------------------------------------------------------------

export type ProblemKind = "location_off" | "permission_off" | "no_fix" | "no_updates" | "duty_ended" | "late" | "mocked";
export type Problem = {
  kind: ProblemKind;
  /** Start of the span (first late / fake point for the counts). */
  from: string;
  /** End of the span; null while it lasts. */
  to: string | null;
  /** "10:50 – 12:10" or "" for the counts. */
  when: string;
  text: string;
  /** Points to fit the map to when the line is clicked. */
  focus: Fix[];
};
export type DutySpan = { start: string | null; end: string | null };
export type MapLine = { coords: [number, number][]; dashed: boolean };
export type OffMarker = { lat: number; lon: number; from: string; to: string | null; kind: "location_off" | "permission_off" };

export type TrailAnalysis = {
  fixes: Fix[];
  duty: DutySpan[];
  /** "On duty 09:12 – 18:40 · 48 locations". */
  summary: string;
  problems: Problem[];
  lines: MapLine[];
  offMarkers: OffMarker[];
  /** "no_points": nothing at all in the window (not on duty); "no_fixes": events but no location. */
  empty: "no_points" | "no_fixes" | null;
};

const isFix = (p: TrailPoint): p is Fix => p.kind === "fix" && p.lat !== null && p.lon !== null;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Walks the points in time order. On duty from duty_start / duty_resumed to duty_end; a window that starts with any
 * other point began on duty. Location off / permission off last until the next fix, location_on or duty_end.
 * "No updates" = more than 25 minutes without any point while on duty and location is not off (also at the end,
 * up to now or the end of the window).
 */
export function analyseTrail(input: TrailPoint[], range: TrailRange, now: Date): TrailAnalysis {
  const points = [...input].sort((a, b) => ms(a.recorded_at) - ms(b.recorded_at) || a.id - b.id);
  const withDay = ms(range.to) - ms(range.from) > DAY_MS || istDate(new Date(range.from)) !== istDate(new Date(ms(range.to) - 1));
  const span = (from: string, to: string | null) => `${stamp(from, withDay)} – ${to ? stamp(to, withDay) : "now"}`;

  const fixes = points.filter(isFix);
  const duty: DutySpan[] = [];
  const problems: Problem[] = [];
  const offMarkers: OffMarker[] = [];
  const lines: MapLine[] = [];

  let onDuty = points.length > 0 && points[0].kind !== "duty_start" && points[0].kind !== "duty_resumed";
  if (onDuty) duty.push({ start: null, end: null });
  let lastFix: Fix | null = null;
  let lastAt: string | null = null;
  let off: { kind: "location_off" | "permission_off"; from: string; anchor: Fix | null } | null = null;
  let noFix: TrailPoint[] = [];
  // map lines: the current solid run; a gap ends it with a dashed link, an end of duty with no link
  let run: Fix[] = [];
  let prevFix: Fix | null = null;

  const nextFixAfter = (iso: string) => fixes.find((f) => ms(f.recorded_at) >= ms(iso)) ?? null;
  const focusAround = (from: string, to: string | null, anchor: Fix | null): Fix[] => {
    const after = to ? nextFixAfter(to) : null;
    return [anchor, after].filter((f): f is Fix => f !== null);
  };
  const closeOff = (at: string) => {
    if (!off) return;
    problems.push({
      kind: off.kind, from: off.from, to: at, when: span(off.from, at),
      text: off.kind === "location_off" ? "Location off" : "Location permission removed",
      focus: focusAround(off.from, at, off.anchor),
    });
    if (off.anchor) offMarkers.push({ lat: off.anchor.lat, lon: off.anchor.lon, from: off.from, to: at, kind: off.kind });
    off = null;
  };
  const closeNoFix = (at: string) => {
    if (noFix.length >= 2) {
      const from = noFix[0].recorded_at;
      problems.push({ kind: "no_fix", from, to: at, when: span(from, at), text: "Could not get a location", focus: focusAround(from, at, lastFix) });
    }
    noFix = [];
  };
  const flushRun = () => {
    if (run.length > 1) lines.push({ coords: run.map((f) => [f.lat, f.lon]), dashed: false });
    run = [];
  };

  for (const p of points) {
    if (lastAt && onDuty && !off && ms(p.recorded_at) - ms(lastAt) > GAP_MS && p.kind !== "duty_start") {
      problems.push({
        kind: "no_updates", from: lastAt, to: p.recorded_at, when: span(lastAt, p.recorded_at),
        text: "No updates (phone off or app stopped)", focus: focusAround(lastAt, p.recorded_at, lastFix),
      });
    }
    switch (p.kind) {
      case "duty_start":
      case "duty_resumed":
        if (!onDuty) {
          onDuty = true;
          duty.push({ start: p.recorded_at, end: null });
        }
        break;
      case "duty_end": {
        const ended = dutyEndText(p.end_reason, p.end_note);
        if (ended) problems.push({ kind: "duty_ended", from: p.recorded_at, to: null, when: stamp(p.recorded_at, withDay), text: ended, focus: lastFix ? [lastFix] : [] });
        closeOff(p.recorded_at);
        closeNoFix(p.recorded_at);
        if (onDuty && duty.length) duty[duty.length - 1].end = p.recorded_at;
        onDuty = false;
        flushRun();
        prevFix = null;
        break;
      }
      case "location_off":
      case "permission_off":
        if (!off) off = { kind: p.kind, from: p.recorded_at, anchor: lastFix };
        break;
      case "location_on":
        closeOff(p.recorded_at);
        break;
      case "no_fix":
        noFix.push(p);
        break;
      case "fix":
        if (isFix(p)) {
          closeOff(p.recorded_at);
          closeNoFix(p.recorded_at);
          if (prevFix && ms(p.recorded_at) - ms(prevFix.recorded_at) > GAP_MS) {
            flushRun();
            lines.push({ coords: [[prevFix.lat, prevFix.lon], [p.lat, p.lon]], dashed: true });
          }
          run.push(p);
          prevFix = p;
          lastFix = p;
        }
        break;
    }
    lastAt = p.recorded_at;
  }
  flushRun();

  // still open at the end of the window
  const endRef = Math.min(now.getTime(), ms(range.to));
  if (off) {
    const o = off as { kind: "location_off" | "permission_off"; from: string; anchor: Fix | null };
    const to = ms(range.to) < now.getTime() ? range.to : null;
    problems.push({
      kind: o.kind, from: o.from, to, when: span(o.from, to),
      text: o.kind === "location_off" ? "Location off" : "Location permission removed", focus: focusAround(o.from, null, o.anchor),
    });
    if (o.anchor) offMarkers.push({ lat: o.anchor.lat, lon: o.anchor.lon, from: o.from, to, kind: o.kind });
  } else if (onDuty && lastAt && endRef - ms(lastAt) > GAP_MS) {
    const to = ms(range.to) < now.getTime() ? range.to : null;
    problems.push({
      kind: "no_updates", from: lastAt, to, when: span(lastAt, to), text: "No updates (phone off or app stopped)",
      focus: lastFix ? [lastFix] : [],
    });
  }
  if (noFix.length >= 2) {
    const from = noFix[0].recorded_at;
    problems.push({ kind: "no_fix", from, to: null, when: span(from, null), text: "Could not get a location", focus: lastFix ? [lastFix] : [] });
  }
  problems.sort((a, b) => ms(a.from) - ms(b.from));

  const late = points.filter((p) => p.received_late);
  if (late.length) {
    problems.push({
      kind: "late", from: late[0].recorded_at, to: late[late.length - 1].recorded_at, when: "",
      text: `Received late: ${plural(late.length, "location")} (sent when the phone was back online)`,
      focus: late.filter(isFix),
    });
  }
  const fake = fixes.filter((f) => f.mocked);
  if (fake.length) {
    problems.push({
      kind: "mocked", from: fake[0].recorded_at, to: fake[fake.length - 1].recorded_at, when: "",
      text: `Fake location (mock app): ${plural(fake.length, "location")}`, focus: fake,
    });
  }

  // summary
  const nowInRange = now.getTime() >= ms(range.from) && now.getTime() <= ms(range.to);
  const spanText = (d: DutySpan, isLast: boolean) => {
    if (d.start && d.end) return `${stamp(d.start, withDay)} – ${stamp(d.end, withDay)}`;
    if (d.start && !d.end) return isLast && nowInRange ? `since ${stamp(d.start, withDay)}` : `from ${stamp(d.start, withDay)}`;
    if (!d.start && d.end) return `until ${stamp(d.end, withDay)}`;
    return "throughout";
  };
  const dutyText = duty.map((d, i) => spanText(d, i === duty.length - 1)).join(", ");
  const summary = points.length === 0 ? "" : `${duty.length ? `On duty ${dutyText}` : "Off duty"} · ${plural(fixes.length, "location")}`;

  return {
    fixes, duty, summary, problems, lines, offMarkers,
    empty: points.length === 0 ? "no_points" : fixes.length === 0 ? "no_fixes" : null,
  };
}

/** Empty-state sentence: "This FE was not on duty on 11 Dec." / "No locations for this FE during this task." */
export function emptyText(empty: "no_points" | "no_fixes", when: string): string {
  return empty === "no_points" ? `This FE was not on duty ${when}.` : `No locations for this FE ${when}.`;
}

/** "on 11 Dec" (a day) or "between 10 Dec 22:00 and 11 Dec 13:00" (a task window). */
export function windowPhrase(q: Pick<TracksQuery, "mode" | "range" | "date">): string {
  if (q.mode === "day") return `on ${dayShort(istDayRange(q.date).from)}`;
  return `between ${dayShort(q.range.from)} ${timeHm(q.range.from)} and ${dayShort(q.range.to)} ${timeHm(q.range.to)}`;
}

/** Popup facts of a fix, in display order. */
export function popupLines(f: Fix): { when: string; sent: string | null; accuracy: string | null; battery: string | null; fake: boolean; url: string } {
  return {
    when: popupWhen(f.recorded_at),
    sent: f.received_late ? `Sent ${timeHm(f.received_at)} (phone was offline)` : null,
    accuracy: f.accuracy_m !== null ? `± ${Math.round(f.accuracy_m)} m` : null,
    battery: f.battery_pct !== null ? `Battery ${f.battery_pct}%` : null,
    fake: f.mocked === true,
    url: googleMapsUrl(f.lat, f.lon),
  };
}

/** True when an RPC failed because it does not exist yet (migration not pushed): the page says so instead of failing. */
export function missingRpc(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message ?? "");
}
