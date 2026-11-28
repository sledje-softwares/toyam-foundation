import { describe, expect, it } from "vitest";
import { groupNextActions, totalActions, type ActionCase } from "./next-actions";

const now = new Date("2026-11-28T06:00:00Z");
const c = (id: string, status: string, extra: Partial<ActionCase> = {}): ActionCase => ({
  id,
  case_ref: `INV-${id}`,
  insurer_claim_no: `C${id}`,
  status,
  due_at: "2026-12-30T00:00:00Z",
  office_owner_id: "me",
  ...extra,
});
const keys = (g: ReturnType<typeof groupNextActions>) => g.map((x) => `${x.key}:${x.rows.map((r) => r.caseRef).join(",")}`);

describe("groupNextActions", () => {
  it("returns nothing when all caught up", () => {
    const g = groupNextActions({ me: "me", canApprove: false, cases: [c("1", "field_in_progress")], tasks: [{ case_id: "1", status: "pending" }], approvals: [], now });
    expect(g).toEqual([]);
    expect(totalActions(g)).toBe(0);
  });

  it("assign: no tasks yet; write report: task completed, none open", () => {
    const g = groupNextActions({
      me: "me",
      canApprove: false,
      cases: [c("1", "assigned"), c("2", "field_in_progress"), c("3", "field_in_progress")],
      tasks: [{ case_id: "2", status: "completed" }, { case_id: "3", status: "completed" }, { case_id: "3", status: "in_progress" }],
      approvals: [],
      now,
    });
    expect(keys(g)).toEqual(["assign:INV-1", "write_report:INV-2"]);
    expect(g[0].rows[0].href).toBe("/tasks/new?case=INV-1");
  });

  it("uses the latest approval for changes / submit and ignores others' cases", () => {
    const g = groupNextActions({
      me: "me",
      canApprove: false,
      cases: [c("1", "office_review"), c("2", "orchestrator_review"), c("3", "office_review", { office_owner_id: "other" })],
      tasks: [],
      approvals: [
        { case_id: "1", decision: "changes_requested", requested_at: "2026-11-20T00:00:00Z" },
        { case_id: "1", decision: "pending", requested_at: "2026-11-10T00:00:00Z" },
        { case_id: "2", decision: "approved", requested_at: "2026-11-21T00:00:00Z" },
        { case_id: "3", decision: "changes_requested", requested_at: "2026-11-21T00:00:00Z" },
      ],
      now,
    });
    expect(keys(g)).toEqual(["changes:INV-1", "submit:INV-2"]);
  });

  it("approvers see pending approvals of any case; overdue is additional and skips closed cases", () => {
    const late = "2026-11-20T00:00:00Z";
    const g = groupNextActions({
      me: "me",
      canApprove: true,
      cases: [c("1", "orchestrator_review", { office_owner_id: "other" }), c("2", "assigned", { due_at: late }), c("3", "submitted", { due_at: late })],
      tasks: [],
      approvals: [{ case_id: "1", decision: "pending", requested_at: "2026-11-21T00:00:00Z" }],
      now,
    });
    expect(keys(g)).toEqual(["approve:INV-1", "assign:INV-2", "overdue:INV-2"]);
  });

  it("sorts rows by due date", () => {
    const g = groupNextActions({
      me: "me",
      canApprove: false,
      cases: [c("1", "assigned", { due_at: "2026-12-30T00:00:00Z" }), c("2", "assigned", { due_at: "2026-12-01T00:00:00Z" }), c("3", "assigned", { due_at: null })],
      tasks: [],
      approvals: [],
      now,
    });
    expect(g[0].rows.map((r) => r.caseRef)).toEqual(["INV-2", "INV-1", "INV-3"]);
  });
});
