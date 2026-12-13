import { describe, expect, it } from "vitest";
import {
  ACK_NOTE_MAX,
  accuracyText,
  ago,
  alertView,
  barView,
  canAcknowledgeSos,
  cleanNote,
  clock,
  dayClock,
  mapsUrl,
  newIds,
  openSos,
  parseSos,
  parseSosRows,
  stackBars,
  stateText,
  telUrl,
  OFFICE_WAIT_TEXT,
  NO_LOCATION_TEXT,
} from "./sos";

const NOW = new Date("2026-12-13T05:20:00Z"); // 10:50 IST

const row = (over: Record<string, unknown> = {}) => ({
  sos_id: "s1",
  fe_name: "Feroz Khan",
  fe_phone: "+91 98765-43210",
  raised_at: "2026-12-13T05:11:00Z",
  received_at: "2026-12-13T05:11:02Z",
  battery_pct: 40,
  source: "app",
  acknowledged_at: null,
  acknowledged_by_name: null,
  ack_note: null,
  locations: [
    { id: 1, source: "sos_fix", recorded_at: "2026-12-13T05:11:00Z", lat: 18.5, lon: 73.8, accuracy_m: 20, mocked: false, battery_pct: 40 },
    { id: 3, source: "update", recorded_at: "2026-12-13T05:16:00Z", lat: 18.51, lon: 73.81, accuracy_m: 12.4, mocked: true, battery_pct: 38 },
    { id: 2, source: "trail", recorded_at: "2026-12-13T05:13:00Z", lat: 18.505, lon: 73.805, accuracy_m: null, mocked: null, battery_pct: null },
    { id: 9, source: "trail", recorded_at: "bad", lat: 1, lon: 1 },
    { id: 10, source: "trail", recorded_at: "2026-12-13T05:00:00Z", lat: 95, lon: 1 },
  ],
  ...over,
});

describe("parse", () => {
  it("reads a row, drops unreadable locations, sorts newest first", () => {
    const s = parseSos(row())!;
    expect(s.feName).toBe("Feroz Khan");
    expect(s.locations.map((l) => l.key)).toEqual(["3", "2", "1"]);
    expect(s.locations[0].mocked).toBe(true);
    expect(s.locations[1].mocked).toBe(false);
    expect(s.locations[1].accuracyM).toBeNull();
  });
  it("rejects rows without id or time and non-arrays", () => {
    expect(parseSos({ fe_name: "x" })).toBeNull();
    expect(parseSos(null)).toBeNull();
    expect(parseSosRows(null)).toEqual([]);
    expect(parseSosRows([row(), { nope: 1 }])).toHaveLength(1);
  });
  it("falls back to a generic name", () => {
    expect(parseSos(row({ fe_name: null }))!.feName).toBe("Field operator");
  });
  it("dedupes locations with the same key", () => {
    const l = { id: 1, recorded_at: "2026-12-13T05:11:00Z", lat: 1, lon: 1 };
    expect(parseSos(row({ locations: [l, l] }))!.locations).toHaveLength(1);
  });
});

describe("open list", () => {
  it("keeps open SOS, newest raised first", () => {
    const a = parseSos(row({ sos_id: "a", raised_at: "2026-12-13T05:00:00Z" }))!;
    const b = parseSos(row({ sos_id: "b", raised_at: "2026-12-13T05:10:00Z" }))!;
    const c = parseSos(row({ sos_id: "c", acknowledged_at: "2026-12-13T05:12:00Z" }))!;
    expect(openSos([a, b, c]).map((s) => s.id)).toEqual(["b", "a"]);
  });
  it("stacks at most three bars", () => {
    expect(stackBars([1, 2, 3])).toEqual({ shown: [1, 2, 3], more: 0 });
    expect(stackBars([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], more: 2 });
  });
  it("finds new ids only", () => {
    const a = parseSos(row({ sos_id: "a" }))!;
    const b = parseSos(row({ sos_id: "b" }))!;
    expect(newIds(new Set(["a"]), [a, b])).toEqual(["b"]);
  });
});

describe("links", () => {
  it("maps url", () => expect(mapsUrl(18.5, 73.8)).toBe("https://www.google.com/maps?q=18.500000,73.800000"));
  it("tel url", () => {
    expect(telUrl("+91 98765-43210")).toBe("tel:+919876543210");
    expect(telUrl("12")).toBeNull();
    expect(telUrl(null)).toBeNull();
  });
});

describe("time", () => {
  it("uses India time", () => {
    expect(clock("2026-12-13T05:11:00Z")).toBe("10:41");
    expect(dayClock("2026-12-13T05:11:00Z", NOW)).toBe("10:41");
    expect(dayClock("2026-12-12T16:40:00Z", NOW)).toBe("Yesterday 22:10");
    expect(dayClock("2026-12-01T05:11:00Z", NOW)).toBe("1 Dec 10:41");
    expect(dayClock("2025-12-01T05:11:00Z", NOW)).toBe("1 Dec 2025 10:41");
    expect(clock("nope")).toBe("");
  });
  it("time ago", () => {
    expect(ago("2026-12-13T05:19:40Z", NOW)).toBe("just now");
    expect(ago("2026-12-13T05:17:00Z", NOW)).toBe("3 min ago");
    expect(ago("2026-12-13T03:15:00Z", NOW)).toBe("2 h 5 min ago");
    expect(ago("2026-12-12T03:15:00Z", NOW)).toBe("Yesterday");
    expect(ago("2026-12-10T03:15:00Z", NOW)).toBe("3 days ago");
  });
  it("accuracy", () => {
    expect(accuracyText(12.4)).toBe("± 12 m");
    expect(accuracyText(0.2)).toBe("± 1 m");
    expect(accuracyText(2500)).toBe("± 2.5 km");
    expect(accuracyText(null)).toBeNull();
  });
});

describe("views", () => {
  it("bar shows the latest location", () => {
    const b = barView(parseSos(row())!, NOW);
    expect(b.title).toBe("SOS · Feroz Khan · 10:41");
    expect(b.latestText).toBe("Latest location 10:46 · ± 12 m");
    expect(b.latestMapsUrl).toContain("18.510000,73.810000");
    expect(b.bySms).toBe(false);
  });
  it("bar without location, by SMS", () => {
    const b = barView(parseSos(row({ locations: [], source: "sms" }))!, NOW);
    expect(b.latestText).toBe("No location yet");
    expect(b.latestMapsUrl).toBeNull();
    expect(b.bySms).toBe(true);
  });
  it("who may acknowledge", () => {
    expect(canAcknowledgeSos("orchestrator")).toBe(true);
    expect(canAcknowledgeSos("admin")).toBe(true);
    expect(canAcknowledgeSos("office")).toBe(false);
    expect(canAcknowledgeSos(null)).toBe(false);
  });
  it("dialog: office waits, orchestrator acknowledges", () => {
    const s = parseSos(row())!;
    expect(alertView(s, "office", NOW).bottom).toEqual({ kind: "office", text: OFFICE_WAIT_TEXT });
    expect(alertView(s, "orchestrator", NOW).bottom).toEqual({ kind: "acknowledge" });
    const v = alertView(s, "office", NOW);
    expect(v.call).toEqual({ label: "Call Feroz", url: "tel:+919876543210" });
    expect(v.locations[0]).toMatchObject({ latest: true, fake: true, accuracy: "± 12 m", battery: "Battery 38 %", when: "10:46 · 4 min ago" });
    expect(v.locations[2].label).toBe("At the SOS");
  });
  it("dialog: no location and acknowledged", () => {
    const s = parseSos(row({ locations: [], fe_phone: null, acknowledged_at: "2026-12-13T05:18:00Z", acknowledged_by_name: "Rahul Sharma", ack_note: "Calling" }))!;
    const v = alertView(s, "admin", NOW);
    expect(v.noLocation).toBe(NO_LOCATION_TEXT);
    expect(v.call).toBeNull();
    expect(v.bottom).toEqual({ kind: "acknowledged", text: "Acknowledged by Rahul at 10:48", note: "Calling" });
    expect(stateText(s, NOW)).toBe("Acknowledged by Rahul · 10:48");
    expect(stateText(parseSos(row())!, NOW)).toBe("Open");
  });
  it("note is trimmed and capped", () => {
    expect(cleanNote("  ")).toBeNull();
    expect(cleanNote(" ok ")).toBe("ok");
    expect(cleanNote("x".repeat(600))).toHaveLength(ACK_NOTE_MAX);
  });
});
