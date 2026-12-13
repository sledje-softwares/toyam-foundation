import { describe, expect, it } from "vitest";
import {
  addDays,
  analyseTrail,
  dutyEndText,
  emptyText,
  googleMapsUrl,
  istDayRange,
  missingRpc,
  parseTracksQuery,
  personStatus,
  popupLines,
  popupWhen,
  sortPeople,
  taskRouteHref,
  tracksHref,
  windowPhrase,
  type Fix,
  type PointKind,
  type TrailPerson,
  type TrailPoint,
} from "./location-trail";

// 11 Dec 2026 in India time; "h(9, 12)" = 09:12 IST that day.
const DAY = "2026-12-11";
const RANGE = istDayRange(DAY);
const h = (hh: number, mm = 0, ss = 0) => new Date(Date.UTC(2026, 11, 11, hh, mm, ss) - 330 * 60_000).toISOString();
const NOW = new Date(h(19));
let seq = 0;
function pt(kind: PointKind, at: string, extra: Partial<TrailPoint> = {}): TrailPoint {
  const fix = kind === "fix";
  return {
    id: ++seq, kind, recorded_at: at, received_at: at, lat: fix ? 18.5 + seq / 1000 : null, lon: fix ? 73.8 + seq / 1000 : null,
    accuracy_m: fix ? 12.5 : null, mocked: fix ? false : null, battery_pct: 60, received_late: false, ...extra,
  };
}
/** Fixes every 10 minutes from a to b (inclusive), India time. */
function fixes(a: [number, number], b: [number, number], extra: Partial<TrailPoint> = {}): TrailPoint[] {
  const out: TrailPoint[] = [];
  for (let t = a[0] * 60 + a[1]; t <= b[0] * 60 + b[1]; t += 10) out.push(pt("fix", h(Math.floor(t / 60), t % 60), extra));
  return out;
}

describe("query", () => {
  it("defaults to today in India and a full India day", () => {
    const q = parseTracksQuery({}, new Date("2026-12-10T20:00:00Z")); // 01:30 IST on 11 Dec
    expect(q).toMatchObject({ fe: null, date: "2026-12-11", mode: "day" });
    expect(q.range).toEqual({ from: "2026-12-10T18:30:00.000Z", to: "2026-12-11T18:30:00.000Z" });
  });

  it("reads fe and date, ignores bad values", () => {
    const fe = "A0000000-0000-4000-8000-000000000011";
    expect(parseTracksQuery({ fe, date: "2026-12-09" }, NOW)).toMatchObject({ fe: fe.toLowerCase(), date: "2026-12-09" });
    expect(parseTracksQuery({ fe: "nope", date: "2026-02-30" }, NOW)).toMatchObject({ fe: null, date: DAY });
  });

  it("opens a task window from from / to, capped at 31 days, and falls back to the day when invalid", () => {
    const q = parseTracksQuery({ from: h(10), to: h(13) }, NOW);
    expect(q.mode).toBe("range");
    expect(q.range).toEqual({ from: h(10), to: h(13) });
    expect(q.date).toBe(DAY);
    const long = parseTracksQuery({ from: "2026-10-01T00:00:00Z", to: "2026-12-11T00:00:00Z" }, NOW);
    expect(Date.parse(long.range.to) - Date.parse(long.range.from)).toBe(31 * 86_400_000);
    expect(parseTracksQuery({ from: h(13), to: h(10) }, NOW).mode).toBe("day");
    expect(parseTracksQuery({ from: "x", to: h(10) }, NOW).mode).toBe("day");
  });

  it("builds links", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(tracksHref("abc", DAY)).toBe("/tracks?fe=abc&date=2026-12-11");
    expect(tracksHref(null)).toBe("/tracks");
    const href = taskRouteHref("p1", h(10), null, NOW);
    expect(new URL(href, "http://x").searchParams.get("to")).toBe(NOW.toISOString());
    expect(new URL(taskRouteHref("p1", h(10), h(13), NOW), "http://x").searchParams.get("to")).toBe(h(13));
  });

  it("describes the window", () => {
    expect(windowPhrase({ mode: "day", date: DAY, range: RANGE })).toBe("on 11 Dec");
    expect(windowPhrase({ mode: "range", date: DAY, range: { from: h(10), to: h(13) } })).toBe("between 11 Dec 10:00 and 11 Dec 13:00");
    expect(emptyText("no_points", "on 11 Dec")).toBe("This FE was not on duty on 11 Dec.");
    expect(emptyText("no_fixes", "on 11 Dec")).toBe("No locations for this FE on 11 Dec.");
  });
});

describe("FE picker", () => {
  const p = (name: string, onDuty: boolean, last: string | null): TrailPerson => ({
    profile_id: name, full_name: name, region: "Maharashtra", on_duty: onDuty, last_point_at: last, last_kind: "fix",
  });
  it("lists on-duty FEs first, then by name", () => {
    expect(sortPeople([p("Zed", false, null), p("Bina", true, h(10)), p("Amar", false, h(9)), p("Chetan", true, h(9))]).map((x) => x.full_name))
      .toEqual(["Bina", "Chetan", "Amar", "Zed"]);
  });
  it("says when they were last seen (time today, else the date)", () => {
    expect(personStatus(p("A", true, h(10, 40)), NOW)).toBe("On duty · last 10:40");
    expect(personStatus(p("A", false, h(10, 40)), NOW)).toBe("Off duty · last seen 10:40");
    expect(personStatus(p("A", false, "2026-12-09T08:00:00Z"), NOW)).toBe("Off duty · last seen 9 Dec");
    expect(personStatus(p("A", false, null), NOW)).toBe("Off duty");
  });
});

describe("popup", () => {
  it("shows time, late sending, accuracy, battery, fake and a 5-decimal Google Maps link", () => {
    const f = pt("fix", h(10, 40, 2), {
      lat: 18.520434, lon: 73.856741, accuracy_m: 12.5, battery_pct: 64, mocked: true, received_late: true, received_at: h(12, 5),
    }) as Fix;
    expect(popupWhen(f.recorded_at)).toBe("10:40:02, Fri 11 Dec");
    expect(popupLines(f)).toEqual({
      when: "10:40:02, Fri 11 Dec", sent: "Sent 12:05 (phone was offline)", accuracy: "± 13 m", battery: "Battery 64%", fake: true,
      url: "https://www.google.com/maps?q=18.52043,73.85674",
    });
    expect(googleMapsUrl(-1.5, 2)).toBe("https://www.google.com/maps?q=-1.50000,2.00000");
  });
});

describe("analyseTrail", () => {
  it("a clean day: summary, one solid line, no problems", () => {
    const pts = [pt("duty_start", h(9, 12)), ...fixes([9, 12], [18, 32]), pt("duty_end", h(18, 40))];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.summary).toBe("On duty 09:12 – 18:40 · 57 locations");
    expect(a.problems).toEqual([]);
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0].dashed).toBe(false);
    expect(a.lines[0].coords).toHaveLength(57);
    expect(a.empty).toBeNull();
  });

  it("a duty ended with a reason gets its own line; a plain end does not", () => {
    const pts = [
      pt("duty_start", h(9)), ...fixes([9, 0], [10, 40]), pt("location_off", h(10, 45)),
      pt("duty_end", h(10, 52), { end_reason: "no_signal" }),
    ];
    const a = analyseTrail(pts, RANGE, NOW);
    const ended = a.problems.find((p) => p.kind === "duty_ended");
    expect(ended?.when).toBe("10:52");
    expect(ended?.text).toBe("Duty ended · No signal here");
    expect(ended?.focus).toHaveLength(1);
    expect(a.problems.find((p) => p.kind === "location_off")?.when).toBe("10:45 – 10:52");
  });

  it("duty end text", () => {
    expect(dutyEndText(null, null)).toBeNull();
    expect(dutyEndText("work_finished", null)).toBe("Duty ended · Work finished");
    expect(dutyEndText("other", "  battery low ")).toBe("Duty ended · Other: battery low");
    expect(dutyEndText("signed_out", "")).toBe("Duty ended · Signed out of the app");
  });

  it("still on duty today: 'since'", () => {
    const a = analyseTrail([pt("duty_start", h(9, 12)), ...fixes([9, 12], [18, 52])], RANGE, NOW);
    expect(a.summary).toBe("On duty since 09:12 · 59 locations");
    expect(a.problems).toEqual([]);
  });

  it("location off between two fixes: one timeline line, a marker at the last fix, a dashed link", () => {
    const pts = [
      pt("duty_start", h(9)), ...fixes([9, 0], [10, 40]),
      pt("location_off", h(10, 50)), pt("location_off", h(11, 0)), pt("location_off", h(11, 10)), pt("location_off", h(11, 20)),
      pt("location_off", h(11, 30)), pt("location_off", h(11, 40)), pt("location_off", h(11, 50)), pt("location_off", h(12, 0)),
      pt("location_on", h(12, 10)), ...fixes([12, 10], [13, 0]), pt("duty_end", h(13, 5)),
    ];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.problems.map((p) => `${p.when} ${p.text}`)).toEqual(["10:50 – 12:10 Location off"]);
    expect(a.offMarkers).toHaveLength(1);
    const lastBefore = a.fixes.filter((f) => f.recorded_at <= h(10, 40)).at(-1)!;
    expect(a.offMarkers[0]).toMatchObject({ lat: lastBefore.lat, lon: lastBefore.lon, from: h(10, 50), to: h(12, 10) });
    expect(a.lines.map((l) => l.dashed)).toEqual([false, true, false]);
    expect(a.problems[0].focus.map((f) => f.recorded_at)).toEqual([h(10, 40), h(12, 10)]);
  });

  it("no points for more than 25 minutes while on duty: 'No updates', drawn dashed", () => {
    const pts = [pt("duty_start", h(9)), ...fixes([9, 0], [13, 20]), pt("duty_resumed", h(15, 0)), ...fixes([15, 0], [16, 0]), pt("duty_end", h(16, 5))];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.problems.map((p) => `${p.when} ${p.text}`)).toEqual(["13:20 – 15:00 No updates (phone off or app stopped)"]);
    expect(a.lines.filter((l) => l.dashed)).toHaveLength(1);
    expect(a.summary).toBe("On duty 09:00 – 16:05 · 34 locations");
  });

  it("a 20-minute gap is not a problem and stays solid", () => {
    const pts = [pt("duty_start", h(9)), pt("fix", h(9)), pt("no_fix", h(9, 10)), pt("fix", h(9, 20)), pt("duty_end", h(9, 25))];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.problems).toEqual([]);
    expect(a.lines).toEqual([{ coords: [[a.fixes[0].lat, a.fixes[0].lon], [a.fixes[1].lat, a.fixes[1].lon]], dashed: false }]);
  });

  it("two or more 'no fix' in a row are listed", () => {
    const pts = [pt("duty_start", h(9)), pt("fix", h(9)), pt("no_fix", h(9, 10)), pt("no_fix", h(9, 20)), pt("fix", h(9, 30)), pt("duty_end", h(9, 35))];
    expect(analyseTrail(pts, RANGE, NOW).problems.map((p) => `${p.when} ${p.text}`)).toEqual(["09:10 – 09:30 Could not get a location"]);
  });

  it("off duty between two duties: no line, no 'No updates', two spans", () => {
    const pts = [
      pt("duty_start", h(9)), ...fixes([9, 0], [10, 0]), pt("duty_end", h(10, 5)),
      pt("duty_start", h(14)), ...fixes([14, 0], [15, 0]), pt("duty_end", h(15, 5)),
    ];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.problems).toEqual([]);
    expect(a.lines.map((l) => l.dashed)).toEqual([false, false]);
    expect(a.summary).toBe("On duty 09:00 – 10:05, 14:00 – 15:05 · 14 locations");
  });

  it("the phone stopped sending and nothing came since: open 'No updates' until now", () => {
    const a = analyseTrail([pt("duty_start", h(9)), ...fixes([9, 0], [10, 0])], RANGE, NOW);
    expect(a.problems.map((p) => `${p.when} ${p.text}`)).toEqual(["10:00 – now No updates (phone off or app stopped)"]);
  });

  it("location still off at the end: open span; permission off is named", () => {
    const a = analyseTrail([pt("duty_start", h(9)), pt("fix", h(9)), pt("permission_off", h(9, 10)), pt("permission_off", h(9, 20))], RANGE, NOW);
    expect(a.problems.map((p) => `${p.when} ${p.text}`)).toEqual(["09:10 – now Location permission removed"]);
    expect(a.offMarkers[0].to).toBeNull();
  });

  it("a past day: open spans end at midnight, the window began on duty", () => {
    const y = istDayRange("2026-12-10");
    const late = new Date(Date.parse(y.to) - 15 * 60_000).toISOString(); // 23:45 IST
    const a = analyseTrail([pt("fix", late)], y, NOW);
    expect(a.summary).toBe("On duty throughout · 1 location");
    expect(a.problems.map((p) => p.text)).toEqual([]);
  });

  it("counts late and fake points at the end", () => {
    const pts = [
      pt("duty_start", h(9)), ...fixes([9, 0], [9, 30]),
      pt("fix", h(9, 40), { received_late: true, received_at: h(12) }), pt("fix", h(9, 50), { received_late: true, received_at: h(12), mocked: true }),
      pt("duty_end", h(9, 55)),
    ];
    const a = analyseTrail(pts, RANGE, NOW);
    expect(a.problems.map((p) => p.text)).toEqual([
      "Received late: 2 locations (sent when the phone was back online)",
      "Fake location (mock app): 1 location",
    ]);
    expect(a.problems[1].focus).toHaveLength(1);
  });

  it("empty windows", () => {
    expect(analyseTrail([], RANGE, NOW).empty).toBe("no_points");
    const a = analyseTrail([pt("duty_start", h(9)), pt("location_off", h(9, 1)), pt("duty_end", h(9, 30))], RANGE, NOW);
    expect(a.empty).toBe("no_fixes");
    expect(a.problems.map((p) => `${p.when} ${p.text}`)).toEqual(["09:01 – 09:30 Location off"]);
    expect(a.summary).toBe("On duty 09:00 – 09:30 · 0 locations");
  });

  it("a window across midnight shows the day with each time", () => {
    const r = { from: h(-2), to: h(3) };
    const a = analyseTrail([pt("fix", h(-1)), pt("fix", h(1))], r, NOW);
    expect(a.problems[0].when).toBe("10 Dec 23:00 – 11 Dec 01:00");
  });

  it("knows a missing RPC", () => {
    expect(missingRpc({ code: "PGRST202", message: "Could not find the function public.location_trail_people" })).toBe(true);
    expect(missingRpc({ code: "42501", message: "permission denied" })).toBe(false);
    expect(missingRpc(null)).toBe(false);
  });
});
