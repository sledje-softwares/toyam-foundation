import { describe, expect, it } from "vitest";
import { badgeText, canUseValue, findingHeadline, findingValueText, visibleFindingForField, checkedLabel, runErrorMessage, stateAfter, stateFindings, type CrosscheckState } from "./model";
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

describe("readable findings", () => {
  it("formats dates, datetimes and amounts for people", () => {
    expect(findingValueText("date", "2026-11-21")).toBe("21/11/2026");
    expect(findingValueText("datetime", "2026-11-21 21:30")).toBe("21/11/2026 21:30");
    expect(findingValueText("datetime", "2026-11-21T21:30")).toBe("21/11/2026 21:30");
    expect(findingValueText("amount", "185000")).toBe("₹1,85,000");
    expect(findingValueText("amount", "Rs. 1,85,000")).toBe("₹1,85,000");
    expect(findingValueText("reg_no", "MH 12 AB 1234")).toBe("MH 12 AB 1234");
  });
  it("words the headline without keys or raw values", () => {
    const one = { status: "unconfirmed", decided_by: "rule", values: [{}] } as never;
    expect(findingHeadline(one)).toMatch(/nothing to compare/);
    expect(findingHeadline({ status: "mismatch", decided_by: "rule", values: [{}, {}] } as never)).toBe("These values differ.");
  });
  it("drops 'not confirmed' under an empty report field but keeps mismatches", () => {
    const v = (value: string) => [{ source: "report", field_key: "loss_datetime", value }, { source: "intake", field_key: "x", value: "2026-11-21 21:30" }];
    const unconf = (value: string) => ({ status: "unconfirmed", field_keys: ["loss_datetime"], values: v(value) }) as never;
    expect(visibleFindingForField(unconf(""), "loss_datetime")).toBeNull();
    expect(visibleFindingForField(unconf("2026-11-21T21:30"), "loss_datetime")).not.toBeNull();
    const mm = { status: "mismatch", field_keys: ["loss_datetime"], values: v("") } as never;
    expect(visibleFindingForField(mm, "loss_datetime")).toBe(mm);
    expect(visibleFindingForField(null, "a")).toBeNull();
  });
});
