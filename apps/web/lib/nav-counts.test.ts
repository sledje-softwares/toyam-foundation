import { describe, expect, it } from "vitest";
import { navCounts, type NavCountCase } from "@/lib/nav-counts";
import { navItemsFor } from "@/lib/nav";

const ME = "u-me";
const OTHER = "u-other";

function c(id: string, status: string, over: Partial<NavCountCase> = {}): NavCountCase {
  return { id, case_ref: id, insurer_claim_no: id, status, due_at: null, office_owner_id: ME, tasks: [], report_approvals: [], ...over };
}
const ap = (decision: "pending" | "approved" | "changes_requested") => [{ decision, requested_at: "2026-11-01T00:00:00Z" }];

describe("navCounts", () => {
  it("is empty with no cases", () => {
    expect(navCounts({ me: ME, canApprove: false, cases: [] })).toEqual({});
  });

  it("counts my cases whose next step is mine, per menu item", () => {
    const cases = [
      c("a", "assigned"), // assign
      c("b", "field_in_progress", { tasks: [{ status: "in_progress" }] }), // waiting on the field: not mine
      c("d", "office_review", { tasks: [{ status: "completed" }] }), // write report
      c("e", "office_review", { tasks: [{ status: "completed" }], report_approvals: ap("changes_requested") }), // changes
      c("f", "orchestrator_review", { report_approvals: ap("approved") }), // submit
      c("g", "orchestrator_review", { report_approvals: ap("pending") }), // waiting on approver
    ];
    expect(navCounts({ me: ME, canApprove: false, cases })).toEqual({ cases: 4, reports: 2, submissions: 1 });
  });

  it("ignores other people's cases and closed cases", () => {
    const cases = [c("a", "assigned", { office_owner_id: OTHER }), c("b", "submitted"), c("d", "cancelled")];
    expect(navCounts({ me: ME, canApprove: false, cases })).toEqual({});
  });

  it("gives approvers every pending approval, not only their own cases", () => {
    const cases = [c("a", "orchestrator_review", { office_owner_id: OTHER, report_approvals: ap("pending") }), c("b", "orchestrator_review", { report_approvals: ap("pending") })];
    expect(navCounts({ me: ME, canApprove: true, cases })).toEqual({ approvals: 2 });
    expect(navCounts({ me: ME, canApprove: false, cases })).toEqual({});
  });

  it("uses the latest approval decision", () => {
    const cases = [
      c("a", "orchestrator_review", {
        report_approvals: [
          { decision: "changes_requested", requested_at: "2026-11-01T00:00:00Z" },
          { decision: "pending", requested_at: "2026-11-02T00:00:00Z" },
        ],
      }),
    ];
    expect(navCounts({ me: ME, canApprove: false, cases })).toEqual({});
  });

  it("tolerates missing embeds", () => {
    expect(navCounts({ me: ME, canApprove: false, cases: [c("a", "assigned", { tasks: null, report_approvals: undefined })] })).toEqual({ cases: 1 });
  });
});

describe("nav menu per role", () => {
  const labels = (r: "admin" | "orchestrator" | "office") => navItemsFor(r).map((i) => i.label);
  it("office", () => {
    expect(labels("office")).toEqual(["Dashboard", "Cases", "Tasks", "FE tracks", "Reports", "Submissions", "Intake review", "Failed mail", "SOS"]);
  });
  it("orchestrator adds Approvals", () => {
    expect(labels("orchestrator")).toContain("Approvals");
    expect(labels("orchestrator")).not.toContain("Users");
    expect(labels("orchestrator")).toContain("FE agreements");
    expect(labels("office")).not.toContain("FE agreements");
    expect(labels("orchestrator")).toContain("Accounts");
    expect(labels("office")).not.toContain("Accounts"); // D93: office employees never see money
  });
  it("admin adds Approvals and the Admin group", () => {
    expect(labels("admin")).toEqual([
      "Dashboard", "Accounts", "Cases", "Tasks", "FE tracks", "Reports", "Approvals", "Submissions", "Intake review", "Failed mail", "SOS", "FE agreements", "Users", "Insurers", "Checklists", "Audit log",
    ]);
  });
  it("uses at most two groups", () => {
    expect(new Set(navItemsFor("admin").map((i) => i.group))).toEqual(new Set(["Work", "Admin"]));
  });
});
