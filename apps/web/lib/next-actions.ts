/**
 * Dashboard "My next actions": pure grouping of the user's open cases by what they need next.
 * Input rows come from the user's own session (RLS), so nothing here widens access.
 */
import { bucketFor } from "@/lib/dashboard";

export type ActionCase = {
  id: string;
  case_ref: string;
  insurer_claim_no: string;
  status: string;
  due_at: string | null;
  office_owner_id: string | null;
};
export type ActionTask = { case_id: string; status: string };
export type ActionApproval = {
  case_id: string;
  decision: "pending" | "approved" | "changes_requested";
  requested_at: string;
};

export type ActionGroupKey = "approve" | "assign" | "write_report" | "changes" | "submit" | "overdue";

export type ActionRow = { caseRef: string; claimNo: string; dueAt: string | null; href: string; cta: string };
export type ActionGroup = { key: ActionGroupKey; title: string; rows: ActionRow[] };

const enc = encodeURIComponent;

const META: Record<ActionGroupKey, { title: string; cta: string; href: (ref: string) => string }> = {
  approve: { title: "Reports to approve", cta: "Review", href: (r) => `/reports/${enc(r)}` },
  assign: { title: "Assign field work", cta: "Assign", href: (r) => `/tasks/new?case=${enc(r)}` },
  write_report: { title: "Field work done: write the report", cta: "Open report", href: (r) => `/reports/${enc(r)}` },
  changes: { title: "Changes requested on report", cta: "Fix report", href: (r) => `/reports/${enc(r)}` },
  submit: { title: "Approved: ready to submit", cta: "Submit", href: (r) => `/reports/${enc(r)}` },
  overdue: { title: "Overdue vs TAT", cta: "Open case", href: (r) => `/cases/${enc(r)}` },
};

export const GROUP_ORDER: ActionGroupKey[] = ["approve", "changes", "assign", "write_report", "submit", "overdue"];

const TERMINAL = ["submitted", "closed", "cancelled"];

/**
 * Only cases the user owns are considered; orchestrators/admins (`canApprove`) also get every pending approval.
 * Each case lands in one workflow group; "overdue" is additional.
 */
export function groupNextActions(input: {
  me: string;
  canApprove: boolean;
  cases: ActionCase[];
  tasks: ActionTask[];
  approvals: ActionApproval[];
  now?: Date;
}): ActionGroup[] {
  const now = input.now ?? new Date();
  const open = input.cases.filter((c) => !TERMINAL.includes(c.status));
  const mine = open.filter((c) => c.office_owner_id === input.me);

  const tasksBy = new Map<string, string[]>();
  for (const t of input.tasks) {
    const l = tasksBy.get(t.case_id);
    if (l) l.push(t.status);
    else tasksBy.set(t.case_id, [t.status]);
  }
  const latest = new Map<string, ActionApproval>();
  for (const a of input.approvals) {
    const p = latest.get(a.case_id);
    if (!p || Date.parse(a.requested_at) > Date.parse(p.requested_at)) latest.set(a.case_id, a);
  }

  const buckets: Record<ActionGroupKey, ActionCase[]> = {
    approve: [],
    assign: [],
    write_report: [],
    changes: [],
    submit: [],
    overdue: [],
  };
  const taken = new Set<string>();

  if (input.canApprove) {
    for (const c of open) {
      if (latest.get(c.id)?.decision === "pending") {
        buckets.approve.push(c);
        taken.add(c.id);
      }
    }
  }
  for (const c of mine) {
    if (taken.has(c.id)) continue;
    const decision = latest.get(c.id)?.decision;
    const ts = tasksBy.get(c.id) ?? [];
    const openTask = ts.some((s) => s === "pending" || s === "in_progress");
    const done = ts.some((s) => s === "completed");
    let key: ActionGroupKey | null = null;
    if (decision === "changes_requested") key = "changes";
    else if (decision === "approved") key = "submit";
    else if (decision === "pending") key = null; // waiting on the approver
    else if (openTask) key = null; // waiting on the field
    else if (done) key = "write_report";
    else if (["received", "intake_confirmed", "assigned"].includes(c.status)) key = "assign";
    if (key) {
      buckets[key].push(c);
      taken.add(c.id);
    }
  }
  for (const c of mine) {
    const b = bucketFor(c.due_at, now);
    if (b === "1-2" || b === "3plus") buckets.overdue.push(c);
  }

  const byDue = (a: ActionCase, b: ActionCase) =>
    (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity) ||
    a.case_ref.localeCompare(b.case_ref);

  return GROUP_ORDER.filter((k) => buckets[k].length > 0).map((k) => ({
    key: k,
    title: META[k].title,
    rows: buckets[k].sort(byDue).map((c) => ({
      caseRef: c.case_ref,
      claimNo: c.insurer_claim_no,
      dueAt: c.due_at,
      href: META[k].href(c.case_ref),
      cta: META[k].cta,
    })),
  }));
}

export function totalActions(groups: ActionGroup[]): number {
  return groups.reduce((n, g) => n + g.rows.length, 0);
}
