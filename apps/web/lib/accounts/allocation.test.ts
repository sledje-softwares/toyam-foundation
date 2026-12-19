import { describe, expect, it } from "vitest";
import { autoFillOldestFirst, computeAllocation, type AllocationCase } from "./allocation";

const cases: AllocationCase[] = [
  { case_id: "a", outstanding_paise: 1000, has_bill: true },
  { case_id: "b", outstanding_paise: 2000, has_bill: true },
  { case_id: "c", outstanding_paise: 0, has_bill: false },
];

describe("autoFillOldestFirst", () => {
  it("fills oldest first and leaves the rest on account", () => {
    expect(autoFillOldestFirst(2500, cases).map((l) => l.amount_paise)).toEqual([1000, 1500, 0]);
    expect(autoFillOldestFirst(9000, cases).map((l) => l.amount_paise)).toEqual([1000, 2000, 0]);
    expect(autoFillOldestFirst(0, cases).map((l) => l.amount_paise)).toEqual([0, 0, 0]);
  });
});

describe("computeAllocation", () => {
  it("totals include TDS and the remainder is on account", () => {
    const r = computeAllocation({ credited_paise: 2700, tds_paise: 300, lines: autoFillOldestFirst(2000, cases) });
    expect(r.total_paise).toBe(3000);
    expect(r.allocated_paise).toBe(2000);
    expect(r.on_account_paise).toBe(1000);
    expect(r.ok).toBe(true);
  });
  it("flags over-allocation", () => {
    const r = computeAllocation({ credited_paise: 1000, tds_paise: 0, lines: [{ ...cases[0], amount_paise: 1000 }, { ...cases[1], amount_paise: 500 }] });
    expect(r.over_paise).toBe(500);
    expect(r.on_account_paise).toBe(0);
    expect(r.ok).toBe(false);
  });
  it("errors when a line exceeds the case's outstanding", () => {
    const r = computeAllocation({ credited_paise: 5000, tds_paise: 0, lines: [{ ...cases[0], amount_paise: 1500 }] });
    expect(r.issues).toEqual([expect.objectContaining({ case_id: "a", kind: "exceeds_outstanding", severity: "error" })]);
    expect(r.ok).toBe(false);
  });
  it("only warns when the case has no bill", () => {
    const r = computeAllocation({ credited_paise: 5000, tds_paise: 0, lines: [{ ...cases[2], amount_paise: 800 }] });
    expect(r.issues[0]).toMatchObject({ kind: "no_bill", severity: "warning" });
    expect(r.ok).toBe(true);
  });
  it("needs a credited amount and rejects negatives", () => {
    expect(computeAllocation({ credited_paise: 0, tds_paise: 0, lines: [] }).ok).toBe(false);
    const r = computeAllocation({ credited_paise: 100, tds_paise: 0, lines: [{ ...cases[0], amount_paise: -5 }] });
    expect(r.ok).toBe(false);
    expect(r.allocated_paise).toBe(0);
  });
});
