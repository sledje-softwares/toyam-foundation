/**
 * Sidebar counts: things waiting for this user. Pure, built from ONE read of the user's cases
 * (RLS-scoped) with tasks and approvals embedded, reusing the dashboard's "next actions" rules.
 */
import { groupNextActions, type ActionApproval, type ActionCase, type ActionTask } from "@/lib/next-actions";

export type NavCountCase = ActionCase & {
  tasks: { status: string }[] | null | undefined;
  report_approvals: Omit<ActionApproval, "case_id">[] | null | undefined;
};

/** Select string for the one query (open cases, row-capped by the caller). */
export const NAV_COUNTS_SELECT =
  "id, case_ref, insurer_claim_no, status, due_at, office_owner_id, tasks(status), report_approvals(decision, requested_at)";

export type NavCounts = Partial<Record<"cases" | "reports" | "submissions" | "approvals", number>>;

/**
 * cases        my open cases whose next step is mine (assign, write report, fix changes, submit)
 * reports      my cases with a report to write or changes requested
 * submissions  my approved reports not yet sent
 * approvals    reports awaiting approval (orchestrator / admin only)
 * Zero counts are left out.
 */
export function navCounts(input: { me: string; canApprove: boolean; cases: NavCountCase[]; now?: Date }): NavCounts {
  const tasks: ActionTask[] = [];
  const approvals: ActionApproval[] = [];
  for (const c of input.cases) {
    for (const t of c.tasks ?? []) tasks.push({ case_id: c.id, status: t.status });
    for (const a of c.report_approvals ?? []) approvals.push({ case_id: c.id, decision: a.decision, requested_at: a.requested_at });
  }
  const groups = groupNextActions({ me: input.me, canApprove: input.canApprove, cases: input.cases, tasks, approvals, now: input.now });
  const n = (k: string) => groups.find((g) => g.key === k)?.rows.length ?? 0;
  const out: NavCounts = {};
  const cases = n("assign") + n("write_report") + n("changes") + n("submit");
  const reports = n("write_report") + n("changes");
  if (cases) out.cases = cases;
  if (reports) out.reports = reports;
  if (n("submit")) out.submissions = n("submit");
  if (input.canApprove && n("approve")) out.approvals = n("approve");
  return out;
}
