import { describe, expect, it } from "vitest";
import { ageInDays, bucketForDays, bucketOutstanding } from "./ageing";
import { daysBetween, istDayKey, istMonthKey, previousMonthKey } from "./ist";

// 00:30 IST on 1 Jan 2027 is still 31 Dec 2026 in UTC.
const now = new Date("2026-12-31T19:00:00Z");

describe("IST helpers", () => {
  it("uses the IST day", () => {
    expect(istDayKey(now)).toBe("2027-01-01");
    expect(istMonthKey(now)).toBe("2027-01");
    expect(istDayKey(new Date("2026-12-31T18:29:00Z"))).toBe("2026-12-31");
  });
  it("previous month crosses years", () => {
    expect(previousMonthKey("2027-01")).toBe("2026-12");
    expect(previousMonthKey("2026-03")).toBe("2026-02");
  });
  it("daysBetween validates", () => {
    expect(daysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(daysBetween("2026-02-30", "2026-03-01")).toBeNull();
    expect(daysBetween("nope", "2026-03-01")).toBeNull();
  });
});

describe("ageing", () => {
  it("counts IST days from the invoice date", () => {
    expect(ageInDays("2027-01-01", null, now)).toBe(0);
    expect(ageInDays("2026-12-02", null, now)).toBe(30);
  });
  it("falls back, converting timestamps to IST", () => {
    expect(ageInDays(null, "2026-11-30T19:00:00Z", now)).toBe(31); // 1 Dec IST
    expect(ageInDays(null, null, now)).toBeNull();
    expect(ageInDays("garbage", null, now)).toBeNull();
  });
  it("never goes negative", () => {
    expect(ageInDays("2027-02-01", null, now)).toBe(0);
  });
  it("bucket edges", () => {
    expect([0, 30, 31, 60, 61, 90, 91].map(bucketForDays)).toEqual(["0_30", "0_30", "31_60", "31_60", "61_90", "61_90", "90_plus"]);
  });
  it("sums outstanding by bucket and skips settled items", () => {
    const r = bucketOutstanding(
      [
        { outstanding_paise: 100, invoice_date: "2026-12-25" },
        { outstanding_paise: 200, invoice_date: "2026-10-01" },
        { outstanding_paise: 400, invoice_date: null, fallback_date: "2026-08-01" },
        { outstanding_paise: 0, invoice_date: "2026-01-01" },
        { outstanding_paise: 50 },
      ],
      now,
    );
    expect(r.buckets["0_30"]).toEqual({ paise: 150, count: 2 });
    expect(r.buckets["90_plus"]).toEqual({ paise: 600, count: 2 });
    expect(r.total_paise).toBe(750);
    expect(r.undated).toBe(1);
  });
});
