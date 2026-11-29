import { describe, expect, it } from "vitest";
import { buildFirmDashboard, type FirmCase } from "./firm-dashboard";

const now = new Date("2026-11-28T06:00:00Z");
const h = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const c = (id: string, status: string, due: string | null, owner: string | null = "o1", insurer = "i1"): FirmCase => ({
  id,
  case_ref: `INV-${id}`,
  insurer_claim_no: `C${id}`,
  status,
  due_at: due,
  office_owner_id: owner,
  insurer_id: insurer,
});
const base = {
  me: { id: "orch", full_name: "Rahul Sharma" },
  officeStaff: [
    { id: "o1", full_name: "Priya Verma" },
    { id: "o2", full_name: "Rohit Jain" },
  ],
  operators: [{ id: "f1", full_name: "Ravi Kumar" }],
  insurers: [
    { id: "i1", name: "ICICI Lombard" },
    { id: "i2", name: "IndusInd" },
  ],
  submittedThisMonth: 4,
  intakePending: 2,
  failedMail: 1,
  now,
};

describe("buildFirmDashboard", () => {
  it("counts the attention tiles", () => {
    const d = buildFirmDashboard({
      ...base,
      cases: [c("1", "assigned", h(-2)), c("2", "received", h(50), null), c("3", "orchestrator_review", h(100)), c("4", "submitted", h(-50))],
      tasks: [],
      approvals: [{ case_id: "3", decision: "pending", requested_at: h(-1) }],
    });
    const by = Object.fromEntries(d.attention.map((a) => [a.key, a.count]));
    expect(by).toEqual({ overdue: 1, unassigned: 1, approvals: 1, intake: 2, failed: 1 });
    expect(d.attentionTotal).toBe(6);
    expect(d.openCount).toBe(3);
    expect(d.firstName).toBe("Rahul");
  });

  it("keeps an unreadable count as null", () => {
    const d = buildFirmDashboard({ ...base, intakePending: null, cases: [], tasks: [], approvals: [] });
    expect(d.attention.find((a) => a.key === "intake")?.count).toBeNull();
    expect(d.attentionTotal).toBe(1);
  });

  it("puts every pending approval in the decisions queue", () => {
    const d = buildFirmDashboard({
      ...base,
      cases: [c("3", "orchestrator_review", h(100), "o2")],
      tasks: [],
      approvals: [{ case_id: "3", decision: "pending", requested_at: h(-1) }],
    });
    expect(d.decisions.map((g) => g.key)).toEqual(["approve"]);
    expect(d.decisionsTotal).toBe(1);
  });

  it("builds team bars with an Unassigned row and operator tasks", () => {
    const d = buildFirmDashboard({
      ...base,
      cases: [c("1", "assigned", null, "o1"), c("2", "assigned", null, "o1"), c("3", "received", null, null)],
      tasks: [
        { case_id: "1", status: "in_progress", assignee_id: "f1" },
        { case_id: "2", status: "completed", assignee_id: "f1" },
      ],
      approvals: [],
    });
    expect(d.office.map((r) => [r.name, r.count])).toEqual([
      ["Unassigned", 1],
      ["Priya Verma", 2],
      ["Rohit Jain", 0],
    ]);
    expect(d.office[0].href).toContain("owner=none");
    expect(d.field.map((r) => [r.name, r.count])).toEqual([["Ravi Kumar", 1]]);
  });

  it("ages open cases by insurer", () => {
    const d = buildFirmDashboard({
      ...base,
      cases: [c("1", "assigned", h(-80), "o1", "i2"), c("2", "assigned", h(100), "o1", "i1")],
      tasks: [],
      approvals: [],
    });
    expect(d.ageing[0].name).toBe("IndusInd");
    expect(d.ageingTotals["3plus"]).toBe(1);
    expect(d.stages.find((s) => s.key === "submitted")?.count).toBe(4);
  });
});
