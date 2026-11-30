import { describe, expect, it } from "vitest";
import { badgeText, canUseValue, checkedLabel, runErrorMessage, stateAfter, stateFindings, type CrosscheckState } from "./model";
import type { CrosscheckFinding } from "@/lib/report-workspace";

const finding = { id: "x", status: "mismatch", values: [] } as unknown as CrosscheckFinding;
const ready: CrosscheckState = { status: "ready", findings: [finding], checkedAt: "2026-11-30T08:00:00Z", namesFailed: 0 };

describe("stateAfter", () => {
  it("takes a good run", () => {
    const s = stateAfter({ status: "idle" }, { ok: true, findings: [finding], checkedAt: "t", namesFailed: 1 });
    expect(s).toEqual({ status: "ready", findings: [finding], checkedAt: "t", namesFailed: 1 });
  });
  it("switches the check off on assist_disabled", () => {
    expect(stateAfter(ready, { ok: false, code: "assist_disabled", message: "" })).toEqual({ status: "disabled" });
    expect(stateFindings({ status: "disabled" })).toEqual([]);
  });
  it("keeps earlier findings when rate limited or failed", () => {
    const now = new Date("2026-11-30T10:00:00Z");
    const l = stateAfter(ready, { ok: false, code: "rate_limited", message: "m", retryAfter: 60 }, now);
    expect(l).toMatchObject({ status: "limited", findings: [finding], retryAt: "2026-11-30T10:01:00.000Z" });
    const e = stateAfter(ready, { ok: false, code: "internal", message: "boom" });
    expect(e).toMatchObject({ status: "error", findings: [finding], message: "boom" });
  });
});

describe("labels", () => {
  it("words the errors for people", () => {
    expect(runErrorMessage("rate_limited")).toMatch(/too often/);
    expect(runErrorMessage("weird")).toMatch(/could not run/);
  });
  it("shows the time of today's check and the date otherwise", () => {
    const now = new Date(2026, 10, 30, 12, 0);
    expect(checkedLabel(new Date(2026, 10, 30, 9, 5).toISOString(), now)).toBe("09:05");
    expect(checkedLabel(new Date(2026, 10, 29, 9, 5).toISOString(), now)).toBe("29 Nov, 09:05");
    expect(checkedLabel(null)).toBeNull();
  });
  it("offers Use this value only for typed identifiers and names", () => {
    expect(canUseValue("reg_no")).toBe(true);
    expect(canUseValue("date")).toBe(false);
    expect(canUseValue("amount")).toBe(false);
  });
  it("names the badge by status", () => {
    expect(badgeText({ status: "mismatch", values: [] })).toBe("Check · values differ");
    expect(badgeText({ status: "unconfirmed", values: [] })).toBe("Not confirmed");
    expect(badgeText({ status: "acknowledged", values: [] })).toBe("Checked · fine");
  });
});
