/**
 * Office employee dashboard: pure shaping of the user's own cases (RLS already limits an office user to the
 * cases assigned to them, D44). No React, no Supabase, so it is unit-tested.
 */
import { casesLink, CLOSED_STATUSES } from "@/lib/dashboard";
import { SOON_HOURS } from "@/lib/cases";
import { groupNextActions, type ActionApproval, type ActionCase, type ActionGroup } from "@/lib/next-actions";

const TZ = "Asia/Kolkata";
const HOUR = 3_600_000;

export type OfficeTask = { case_id: string; assignee_id: string | null; status: string; due_at: string | null };
export type Person = { id: string; full_name: string };

export type StageKey = "new" | "field" | "report" | "approval" | "submitted";
export type Stage = { key: StageKey; label: string; hint: string; count: number; href: string };

export type DueSummary = {
  overdue: number;
  soon: number;
  later: number;
  none: number;
  links: { overdue: string; soon: string; later: string; none: string };
};

export type DueCase = { ref: string; claimNo: string; status: string; dueAt: string; href: string };
export type CalendarDay = {
  /** IST calendar day, YYYY-MM-DD. */
  key: string;
  weekday: string;
  day: number;
  month: string;
  isToday: boolean;
  isWeekend: boolean;
  /** Today, tomorrow or the day after: the "due within 2 days" window, shown amber. */
  soon: boolean;
  cases: DueCase[];
};
export type DueCalendar = { overdue: DueCase[]; days: CalendarDay[]; later: number; none: number; links: { later: string; none: string } };

/** Days shown on the dashboard's due-date strip, starting today. */
export const CALENDAR_DAYS = 14;

export type FieldRow = { id: string; name: string; openTasks: number; overdueTasks: number; caseRefs: string[]; href: string };

export type OfficeDashboardData = {
  greeting: string;
  firstName: string;
  dateLabel: string;
  openCount: number;
  queue: ActionGroup[];
  queueTotal: number;
  /** Case refs in the queue that are past their due date. */
  overdueRefs: string[];
  waiting: { field: number; approval: number };
  stages: Stage[];
  due: DueSummary;
  calendar: DueCalendar;
  field: FieldRow[];
};

const STAGE_OF: Record<string, StageKey | undefined> = {
  received: "new",
  intake_confirmed: "new",
  assigned: "new",
  field_in_progress: "field",
  office_review: "report",
  orchestrator_review: "approval",
};

const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
/** IST calendar day of an instant, as YYYY-MM-DD. */
export function istDayKey(d: Date): string {
  return DAY_KEY.format(d);
}

/** The next `n` IST calendar days starting today (noon UTC of each, so labels never slip a day). */
export function nextDays(now: Date, n: number): { key: string; weekday: string; day: number; month: string; isWeekend: boolean }[] {
  const [y, m, d] = istDayKey(now).split("-").map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = new Date(Date.UTC(y, m - 1, d + i, 12));
    const dow = t.getUTCDay();
    out.push({
      key: t.toISOString().slice(0, 10),
      weekday: new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" }).format(t),
      day: t.getUTCDate(),
      month: new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(t),
      isWeekend: dow === 0 || dow === 6,
    });
  }
  return out;
}

/** Open cases counted into the dashboard stages (New, In the field, Report, Approval) plus "Submitted this month". */
export function stagesFor(open: { status: string }[], submittedThisMonth: number): Stage[] {
  const n: Record<StageKey, number> = { new: 0, field: 0, report: 0, approval: 0, submitted: submittedThisMonth };
  for (const c of open) {
    const k = STAGE_OF[c.status];
    if (k) n[k] += 1;
  }
  return [
    { key: "new", label: "New", hint: "Received, not yet in the field", count: n.new, href: casesLink() },
    { key: "field", label: "In the field", hint: "Field work under way", count: n.field, href: casesLink({ status: "field_in_progress" }) },
    { key: "report", label: "Report", hint: "Being written in the office", count: n.report, href: casesLink({ status: "office_review" }) },
    { key: "approval", label: "Approval", hint: "Waiting for approval", count: n.approval, href: casesLink({ status: "orchestrator_review" }) },
    { key: "submitted", label: "Submitted", hint: "This month", count: n.submitted, href: "/cases?status=submitted" },
  ];
}

/** IST midnight on the 1st of the current month, as an ISO string. */
export function istMonthStart(now: Date): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - 5.5 * HOUR).toISOString();
}

export function greetingFor(now: Date): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(now));
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function dateLabelFor(now: Date): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(now);
}

export function buildOfficeDashboard(input: {
  me: Person;
  cases: ActionCase[];
  tasks: OfficeTask[];
  approvals: ActionApproval[];
  operators: Person[];
  submittedThisMonth: number;
  now?: Date;
}): OfficeDashboardData {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const soonMs = nowMs + SOON_HOURS * HOUR;
  const closed = CLOSED_STATUSES as readonly string[];
  const mine = input.cases.filter((c) => c.office_owner_id === input.me.id && !closed.includes(c.status));
  const mineIds = new Set(mine.map((c) => c.id));
  const refOf = new Map(mine.map((c) => [c.id, c.case_ref]));

  // Queue: the shared next-actions grouping without its "overdue" group (the due card covers that);
  // overdue rows are flagged instead.
  const queue = groupNextActions({
    me: input.me.id,
    canApprove: false,
    cases: mine,
    tasks: input.tasks.filter((t) => mineIds.has(t.case_id)),
    approvals: input.approvals,
    now,
  }).filter((g) => g.key !== "overdue");
  const overdueRefs = mine.filter((c) => c.due_at && Date.parse(c.due_at) < nowMs).map((c) => c.case_ref);

  // Waiting on others.
  const latest = new Map<string, ActionApproval>();
  for (const a of input.approvals) {
    const p = latest.get(a.case_id);
    if (!p || Date.parse(a.requested_at) > Date.parse(p.requested_at)) latest.set(a.case_id, a);
  }
  const openTaskCases = new Set(
    input.tasks.filter((t) => mineIds.has(t.case_id) && (t.status === "pending" || t.status === "in_progress")).map((t) => t.case_id),
  );
  const approval = mine.filter((c) => latest.get(c.id)?.decision === "pending").length;
  const field = mine.filter((c) => openTaskCases.has(c.id) && latest.get(c.id)?.decision !== "pending").length;

  const stages = stagesFor(mine, input.submittedThisMonth);

  // Due dates (same windows as the case list's `due` filter).
  const due: DueSummary = {
    overdue: 0,
    soon: 0,
    later: 0,
    none: 0,
    links: {
      overdue: casesLink({ due: "overdue" }),
      soon: casesLink({ due: "soon" }),
      later: casesLink({ due: "on_track" }),
      none: casesLink({ due: "none" }),
    },
  };
  for (const c of mine) {
    const t = c.due_at ? Date.parse(c.due_at) : NaN;
    if (Number.isNaN(t)) due.none += 1;
    else if (t < nowMs) due.overdue += 1;
    else if (t <= soonMs) due.soon += 1;
    else due.later += 1;
  }

  // Field operators working on my cases.
  const names = new Map(input.operators.map((p) => [p.id, p.full_name]));
  const byOp = new Map<string, FieldRow>();
  for (const t of input.tasks) {
    if (!t.assignee_id || !mineIds.has(t.case_id)) continue;
    if (t.status !== "pending" && t.status !== "in_progress") continue;
    let r = byOp.get(t.assignee_id);
    if (!r) {
      r = {
        id: t.assignee_id,
        name: names.get(t.assignee_id) ?? "Former user",
        openTasks: 0,
        overdueTasks: 0,
        caseRefs: [],
        href: `/tasks?operator=${encodeURIComponent(t.assignee_id)}`,
      };
      byOp.set(t.assignee_id, r);
    }
    r.openTasks += 1;
    if (t.due_at && Date.parse(t.due_at) < nowMs) r.overdueTasks += 1;
    const ref = refOf.get(t.case_id);
    if (ref && !r.caseRefs.includes(ref)) r.caseRefs.push(ref);
  }
  const fieldRows = [...byOp.values()].sort((a, b) => b.overdueTasks - a.overdueTasks || b.openTasks - a.openTasks || a.name.localeCompare(b.name));

  // Due-date strip: overdue, then the next CALENDAR_DAYS IST days, then a count of later / undated cases.
  const toDue = (c: ActionCase): DueCase => ({
    ref: c.case_ref,
    claimNo: c.insurer_claim_no,
    status: c.status,
    dueAt: c.due_at ?? "",
    href: `/cases/${encodeURIComponent(c.case_ref)}`,
  });
  const byDue = (a: DueCase, b: DueCase) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.ref.localeCompare(b.ref);
  const days: CalendarDay[] = nextDays(now, CALENDAR_DAYS).map((d, i) => ({ ...d, isToday: i === 0, soon: i <= 2, cases: [] }));
  const dayIndex = new Map(days.map((d, i) => [d.key, i]));
  const calendar: DueCalendar = { overdue: [], days, later: 0, none: 0, links: due.links };
  for (const c of mine) {
    const t = c.due_at ? Date.parse(c.due_at) : NaN;
    if (Number.isNaN(t)) {
      calendar.none += 1;
      continue;
    }
    if (t < nowMs) {
      calendar.overdue.push(toDue(c));
      continue;
    }
    const i = dayIndex.get(istDayKey(new Date(t)));
    if (i === undefined) calendar.later += 1;
    else days[i].cases.push(toDue(c));
  }
  calendar.overdue.sort(byDue);
  for (const d of days) d.cases.sort(byDue);

  return {
    greeting: greetingFor(now),
    firstName: input.me.full_name.trim().split(/\s+/)[0] ?? input.me.full_name,
    dateLabel: dateLabelFor(now),
    openCount: mine.length,
    queue,
    queueTotal: queue.reduce((n, g) => n + g.rows.length, 0),
    overdueRefs,
    waiting: { field, approval },
    stages,
    due,
    calendar,
    field: fieldRows,
  };
}
