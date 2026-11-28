/**
 * Orchestrator / admin dashboard: pure shaping of firm-wide figures (they see every case, D44).
 * No React, no Supabase, so it is unit-tested.
 */
import { ageingByInsurer, casesLink, CLOSED_STATUSES, operatorTasksLink, OWNER_NONE, totalBuckets, workload, type AgeingRow, type BucketCounts } from "@/lib/dashboard";
import { groupNextActions, type ActionApproval, type ActionCase, type ActionGroup, type ActionTask } from "@/lib/next-actions";
import { dateLabelFor, greetingFor, stagesFor, type Person, type Stage } from "@/lib/office-dashboard";

export type AttentionKey = "overdue" | "unassigned" | "approvals" | "intake" | "failed";
export type Attention = { key: AttentionKey; label: string; hint: string; count: number | null; href: string; tone: "danger" | "warning" | "info" };

export type BarRow = { id: string | null; name: string; count: number; href: string };

export type FirmCase = ActionCase & { insurer_id: string };

export type FirmDashboardData = {
  greeting: string;
  firstName: string;
  dateLabel: string;
  openCount: number;
  attention: Attention[];
  attentionTotal: number;
  stages: Stage[];
  decisions: ActionGroup[];
  decisionsTotal: number;
  overdueRefs: string[];
  office: BarRow[];
  field: BarRow[];
  ageing: AgeingRow[];
  ageingTotals: BucketCounts;
};

export function buildFirmDashboard(input: {
  me: Person;
  cases: FirmCase[];
  tasks: (ActionTask & { assignee_id?: string | null })[];
  approvals: ActionApproval[];
  officeStaff: Person[];
  operators: Person[];
  insurers: { id: string; name: string }[];
  submittedThisMonth: number;
  /** null = the count could not be read. */
  intakePending: number | null;
  failedMail: number | null;
  now?: Date;
}): FirmDashboardData {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const closed = CLOSED_STATUSES as readonly string[];
  const open = input.cases.filter((c) => !closed.includes(c.status));
  const overdueRefs = open.filter((c) => c.due_at && Date.parse(c.due_at) < nowMs).map((c) => c.case_ref);

  // Latest approval per case decides "pending".
  const latest = new Map<string, ActionApproval>();
  for (const a of input.approvals) {
    const p = latest.get(a.case_id);
    if (!p || Date.parse(a.requested_at) > Date.parse(p.requested_at)) latest.set(a.case_id, a);
  }
  const approvalsPending = open.filter((c) => latest.get(c.id)?.decision === "pending").length;

  const attention: Attention[] = [
    { key: "overdue", label: "Overdue", hint: "Past the insurer's due date", count: overdueRefs.length, href: casesLink({ due: "overdue" }), tone: "danger" },
    { key: "unassigned", label: "Unassigned", hint: "No office owner yet", count: open.filter((c) => !c.office_owner_id).length, href: casesLink({ owner: OWNER_NONE }), tone: "warning" },
    { key: "approvals", label: "Approvals waiting", hint: "Reports to review", count: approvalsPending, href: "/reports?approval=pending", tone: "warning" },
    { key: "intake", label: "Intake review", hint: "Emails to confirm", count: input.intakePending, href: "/intake", tone: "info" },
    { key: "failed", label: "Failed mail", hint: "Could not be processed", count: input.failedMail, href: "/intake/failed", tone: "danger" },
  ];

  const decisions = groupNextActions({ me: input.me.id, canApprove: true, cases: open, tasks: input.tasks, approvals: input.approvals, now }).filter(
    (g) => g.key !== "overdue",
  );

  const openTasks = input.tasks.filter((t) => t.status === "pending" || t.status === "in_progress");
  const office: BarRow[] = workload(open.map((c) => c.office_owner_id), input.officeStaff, "Unassigned").map((r) => ({
    ...r,
    href: casesLink({ owner: r.id ?? OWNER_NONE }),
  }));
  const field: BarRow[] = workload(openTasks.map((t) => t.assignee_id ?? null), input.operators).map((r) => ({ ...r, href: operatorTasksLink(r.id) }));

  const ageing = ageingByInsurer(open, input.insurers, now);

  return {
    greeting: greetingFor(now),
    firstName: input.me.full_name.trim().split(/\s+/)[0] ?? input.me.full_name,
    dateLabel: dateLabelFor(now),
    openCount: open.length,
    attention,
    attentionTotal: attention.reduce((n, a) => n + (a.count ?? 0), 0),
    stages: stagesFor(open, input.submittedThisMonth),
    decisions,
    decisionsTotal: decisions.reduce((n, g) => n + g.rows.length, 0),
    overdueRefs,
    office,
    field,
    ageing,
    ageingTotals: totalBuckets(ageing),
  };
}
