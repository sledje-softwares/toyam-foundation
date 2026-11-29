import { describe, expect, it } from "vitest";
import { buildOfficeDashboard, CALENDAR_DAYS, dateLabelFor, greetingFor, istDayKey, nextDays, type OfficeTask } from "./office-dashboard";
import type { ActionApproval, ActionCase } from "./next-actions";

// 11:30 IST on Sat 28 Nov 2026.
const now = new Date("2026-11-28T06:00:00Z");
const h = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const me = { id: "me", full_name: "Priya Verma" };
const c = (id: string, status: string, due: string | null, owner = "me"): ActionCase => ({
  id,
  case_ref: `INV-${id}`,
  insurer_claim_no: `C${id}`,
  status,
  due_at: due,
  office_owner_id: owner,
});
const build = (cases: ActionCase[], tasks: OfficeTask[] = [], approvals: ActionApproval[] = [], submitted = 0) =>
  buildOfficeDashboard({ me, cases, tasks, approvals, operators: [{ id: "f1", full_name: "Ravi Kumar" }], submittedThisMonth: submitted, now });

describe("greeting and date", () => {
  it("uses the IST hour", () => {
    expect(greetingFor(new Date("2026-11-28T02:00:00Z"))).toBe("Good morning"); // 07:30 IST
    expect(greetingFor(new Date("2026-11-28T08:00:00Z"))).toBe("Good afternoon"); // 13:30 IST
    expect(greetingFor(new Date("2026-11-28T13:00:00Z"))).toBe("Good evening"); // 18:30 IST
  });
  it("labels the IST day", () => {
    expect(dateLabelFor(now)).toMatch(/Saturday.*28.*November/);
  });
});

describe("buildOfficeDashboard", () => {
  it("is empty and caught up with no cases", () => {
    const d = build([]);
    expect(d.firstName).toBe("Priya");
    expect(d.openCount).toBe(0);
    expect(d.queueTotal).toBe(0);
    expect(d.field).toEqual([]);
    expect(d.stages.map((s) => s.count)).toEqual([0, 0, 0, 0, 0]);
  });

  it("counts only the user's own open cases", () => {
    const d = build([c("1", "assigned", h(100)), c("2", "assigned", h(100), "other"), c("3", "submitted", h(-10))]);
    expect(d.openCount).toBe(1);
    expect(d.stages.find((s) => s.key === "new")?.count).toBe(1);
  });

  it("groups statuses into stages and passes the submitted count through", () => {
    const d = build(
      [c("1", "received", null), c("2", "intake_confirmed", null), c("3", "field_in_progress", null), c("4", "office_review", null), c("5", "orchestrator_review", null)],
      [],
      [],
      7,
    );
    expect(Object.fromEntries(d.stages.map((s) => [s.key, s.count]))).toEqual({ new: 2, field: 1, report: 1, approval: 1, submitted: 7 });
  });

  it("buckets due dates with the case list's windows", () => {
    const d = build([c("1", "assigned", h(-1)), c("2", "assigned", h(47)), c("3", "assigned", h(49)), c("4", "assigned", null)]);
    expect([d.due.overdue, d.due.soon, d.due.later, d.due.none]).toEqual([1, 1, 1, 1]);
    expect(d.due.links.overdue).toContain("due=overdue");
  });

  it("drops the overdue group from the queue and flags overdue rows instead", () => {
    const d = build([c("1", "assigned", h(-5)), c("2", "assigned", h(50))]);
    expect(d.queue.map((g) => g.key)).toEqual(["assign"]);
    expect(d.queueTotal).toBe(2);
    expect(d.overdueRefs).toEqual(["INV-1"]);
  });

  it("counts cases waiting on the field and on approval", () => {
    const d = build(
      [c("1", "field_in_progress", null), c("2", "orchestrator_review", null), c("3", "office_review", null)],
      [{ case_id: "1", assignee_id: "f1", status: "in_progress", due_at: null }],
      [{ case_id: "2", decision: "pending", requested_at: h(-2) }],
    );
    expect(d.waiting).toEqual({ field: 1, approval: 1 });
  });

  it("lists operators with open tasks on the user's cases, late ones first", () => {
    const d = build(
      [c("1", "field_in_progress", null), c("2", "field_in_progress", null), c("9", "field_in_progress", null, "other")],
      [
        { case_id: "1", assignee_id: "f1", status: "in_progress", due_at: h(-3) },
        { case_id: "2", assignee_id: "f1", status: "pending", due_at: h(20) },
        { case_id: "2", assignee_id: "f2", status: "pending", due_at: null },
        { case_id: "1", assignee_id: "f2", status: "completed", due_at: null },
        { case_id: "9", assignee_id: "f3", status: "pending", due_at: null },
      ],
    );
    expect(d.field.map((r) => [r.name, r.openTasks, r.overdueTasks, r.caseRefs.join(",")])).toEqual([
      ["Ravi Kumar", 2, 1, "INV-1,INV-2"],
      ["Former user", 1, 0, "INV-2"],
    ]);
  });

  it("places cases on the two-week strip by IST day", () => {
    const d = build([
      c("1", "assigned", h(-1)), // overdue
      c("2", "assigned", "2026-11-28T17:00:00Z"), // 22:30 IST today
      c("3", "assigned", "2026-11-28T19:00:00Z"), // 00:30 IST tomorrow
      c("4", "assigned", h(24 * 20)), // beyond 14 days
      c("5", "assigned", null),
    ]);
    const cal = d.calendar;
    expect(cal.days).toHaveLength(CALENDAR_DAYS);
    expect(cal.days[0]).toMatchObject({ key: "2026-11-28", isToday: true, soon: true, weekday: "Sat", isWeekend: true });
    expect(cal.overdue.map((x) => x.ref)).toEqual(["INV-1"]);
    expect(cal.days[0].cases.map((x) => x.ref)).toEqual(["INV-2"]);
    expect(cal.days[1].cases.map((x) => x.ref)).toEqual(["INV-3"]);
    expect(cal.days[3].soon).toBe(false);
    expect([cal.later, cal.none]).toEqual([1, 1]);
    expect(cal.days[0].cases[0].href).toBe("/cases/INV-2");
  });
});

describe("calendar days", () => {
  it("uses the IST calendar day", () => {
    expect(istDayKey(new Date("2026-11-28T18:40:00Z"))).toBe("2026-11-29"); // 00:10 IST
  });
  it("crosses month ends", () => {
    const days = nextDays(new Date("2026-11-29T06:00:00Z"), 4);
    expect(days.map((x) => `${x.day} ${x.month}`)).toEqual(["29 Nov", "30 Nov", "1 Dec", "2 Dec"]);
  });
});
