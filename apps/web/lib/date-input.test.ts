import { describe, expect, it } from "vitest";
import {
  calendarKeyTarget,
  displayFieldValue,
  isoLocalToDmyHm,
  isoToDmy,
  maskDateText,
  maskWithCaret,
  monthGrid,
  parseDateText,
  segmentAt,
  stepSegment,
} from "./date-input";

const NOW = new Date("2026-11-20T06:30:00Z"); // 20 Nov 2026, 12:00 IST

describe("maskDateText", () => {
  it("inserts slashes while typing digits", () => {
    expect(maskDateText("2")).toBe("2");
    expect(maskDateText("20")).toBe("20");
    expect(maskDateText("201")).toBe("20/1");
    expect(maskDateText("2011")).toBe("20/11");
    expect(maskDateText("20112026")).toBe("20/11/2026");
    expect(maskDateText("201120267")).toBe("20/11/2026");
  });
  it("pads a segment closed with a typed separator", () => {
    expect(maskDateText("2/")).toBe("02/");
    expect(maskDateText("2/3/2026")).toBe("02/03/2026");
    expect(maskDateText("20-11-2026")).toBe("20/11/2026");
    expect(maskDateText("20.11.26")).toBe("20/11/26");
  });
  it("ignores a separator that closes nothing and drops letters", () => {
    expect(maskDateText("20//")).toBe("20/");
    expect(maskDateText("/20")).toBe("20");
    expect(maskDateText("2a0b1")).toBe("20/1");
  });
  it("converts pasted ISO", () => {
    expect(maskDateText("2026-11-20")).toBe("20/11/2026");
    expect(maskDateText("2026-11-20T14:30", "datetime")).toBe("20/11/2026 14:30");
  });
  it("masks date-time", () => {
    expect(maskDateText("201120261430", "datetime")).toBe("20/11/2026 14:30");
    expect(maskDateText("20/11/2026 9:05", "datetime")).toBe("20/11/2026 09:05");
  });
  it("keeps the caret after the same digits", () => {
    expect(maskWithCaret("201", 3)).toEqual({ text: "20/1", caret: 4 });
    expect(maskWithCaret("20/11/2026", 2)).toEqual({ text: "20/11/2026", caret: 2 });
  });
});

describe("parseDateText", () => {
  it("reads full and short forms", () => {
    expect(parseDateText("20/11/2026").value).toBe("2026-11-20");
    expect(parseDateText("20112026").value).toBe("2026-11-20");
    expect(parseDateText("2/3/26", "date", { now: NOW }).value).toBe("2026-03-02");
    expect(parseDateText("20/11", "date", { now: NOW })).toMatchObject({ value: "2026-11-20", text: "20/11/2026" });
    expect(parseDateText("1/1/95", "date", { now: NOW }).value).toBe("1995-01-01");
  });
  it("rejects dates that do not exist", () => {
    const r = parseDateText("31/02/2026");
    expect(r.value).toBeNull();
    expect(r.error).toMatch(/not a real date/);
    expect(parseDateText("29/02/2028").value).toBe("2028-02-29");
    expect(parseDateText("12/13/2026").error).toMatch(/not a month/);
    expect(parseDateText("20").error).toMatch(/dd\/mm\/yyyy/);
  });
  it("handles empty and required", () => {
    expect(parseDateText("")).toEqual({ value: "", text: "", error: null });
    expect(parseDateText(" ", "date", { required: true }).error).toBe("Enter a date.");
  });
  it("applies min and max", () => {
    expect(parseDateText("01/01/2026", "date", { min: "2026-02-01" }).error).toMatch(/on or after 01\/02\/2026/);
    expect(parseDateText("01/03/2026", "date", { max: "2026-02-01" }).error).toMatch(/on or before/);
  });
  it("reads date-time", () => {
    expect(parseDateText("20/11/2026 14:30", "datetime").value).toBe("2026-11-20T14:30");
    expect(parseDateText("201120261430", "datetime").value).toBe("2026-11-20T14:30");
    expect(parseDateText("20/11/2026", "datetime").error).toMatch(/time/);
    expect(parseDateText("20/11/2026 24:00", "datetime").error).toMatch(/not a time/);
  });
});

describe("display", () => {
  it("formats wire values", () => {
    expect(isoToDmy("2026-11-05")).toBe("05/11/2026");
    expect(isoToDmy("nope")).toBe("");
    expect(isoToDmy("nope", true)).toBe("nope");
    expect(isoLocalToDmyHm("2026-11-05T08:07")).toBe("05/11/2026 08:07");
  });

  it("shows stored template values as dd/mm/yyyy (hh:mm)", () => {
    expect(displayFieldValue("datetime", "2026-11-19 21:30")).toBe("19/11/2026 21:30");
    expect(displayFieldValue("datetime", "2026-11-19T21:30:00")).toBe("19/11/2026 21:30");
    expect(displayFieldValue("datetime", "2026-11-19")).toBe("19/11/2026");
    expect(displayFieldValue("date", "2026-11-19")).toBe("19/11/2026");
    expect(displayFieldValue("date", "2026-11-19 08:05")).toBe("19/11/2026 08:05");
    expect(displayFieldValue("date", "19 Nov, evening")).toBe("19 Nov, evening");
    expect(displayFieldValue("text", "2026-11-19")).toBe("2026-11-19");
    expect(displayFieldValue("date", null)).toBeNull();
  });
});

describe("stepSegment", () => {
  it("finds the segment under the caret", () => {
    expect(segmentAt(0, "date").name).toBe("d");
    expect(segmentAt(3, "date").name).toBe("m");
    expect(segmentAt(10, "date").name).toBe("y");
    expect(segmentAt(12, "datetime").name).toBe("h");
    expect(segmentAt(16, "datetime").name).toBe("min");
  });
  it("moves days, months and years as dates", () => {
    expect(stepSegment("31/01/2026", 1, 1)).toEqual({ text: "01/02/2026", selection: [0, 2] });
    expect(stepSegment("31/01/2026", 4, 1).text).toBe("28/02/2026");
    expect(stepSegment("29/02/2028", 8, 1).text).toBe("28/02/2029");
    expect(stepSegment("01/01/2026", 0, -1).text).toBe("31/12/2025");
  });
  it("starts from today when empty", () => {
    expect(stepSegment("", 0, 1, "date", NOW).text).toBe("20/11/2026");
    expect(stepSegment("", 0, 1, "datetime", NOW).text).toBe("20/11/2026 12:00");
  });
  it("moves hours and minutes across midnight", () => {
    expect(stepSegment("20/11/2026 23:59", 15, 1, "datetime").text).toBe("21/11/2026 00:00");
    expect(stepSegment("20/11/2026 00:30", 12, -1, "datetime").text).toBe("19/11/2026 23:30");
    expect(stepSegment("20/11/2026", 12, 1, "datetime").text).toBe("20/11/2026 09:00");
  });
});

describe("calendar", () => {
  it("builds a Sunday-first 6-week grid", () => {
    const g = monthGrid(2026, 11);
    expect(g).toHaveLength(6);
    expect(g[0][0]).toBe("2026-11-01"); // 1 Nov 2026 is a Sunday
    expect(monthGrid(2026, 12)[0][0]).toBe("2026-11-29");
  });
  it("maps keys to dates", () => {
    expect(calendarKeyTarget("2026-11-20", "ArrowRight")).toBe("2026-11-21");
    expect(calendarKeyTarget("2026-11-20", "ArrowUp")).toBe("2026-11-13");
    expect(calendarKeyTarget("2026-01-31", "PageDown")).toBe("2026-02-28");
    expect(calendarKeyTarget("2026-11-20", "PageUp", true)).toBe("2025-11-20");
    expect(calendarKeyTarget("2026-11-20", "Home")).toBe("2026-11-15");
    expect(calendarKeyTarget("2026-11-20", "End")).toBe("2026-11-21");
    expect(calendarKeyTarget("2026-11-20", "x")).toBeNull();
  });
});
