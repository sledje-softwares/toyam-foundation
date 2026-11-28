/**
 * Case flow guidance (case header stepper, "Next step" card, default field operator). Pure: no React, no Next,
 * no Supabase, so it is unit-tested. Case status stays the fixed list (rule 1); "approved" is derived from the
 * latest report approval while the case is in orchestrator_review (same split as lib/reports.ts reportStage).
 */
import type { Enums } from "@/lib/database.types";
import { newTaskHref } from "./cases";

type CaseStatus = Enums<"case_status">;
type UserRole = Enums<"user_role">;
type ApprovalDecision = Enums<"approval_decision">;

// ---------------------------------------------------------------------
// Stepper
// ---------------------------------------------------------------------
export const FLOW_STEPS = [
  { key: "received", label: "Received" },
  { key: "assigned", label: "Assigned" },
  { key: "field", label: "In the field" },
  { key: "office_review", label: "Office review" },
  { key: "awaiting_approval", label: "Awaiting approval" },
  { key: "approved", label: "Approved" },
  { key: "submitted", label: "Submitted" },
] as const;

export type FlowStepKey = (typeof FLOW_STEPS)[number]["key"];
export type StepState = "done" | "current" | "upcoming";

export type Stepper = {
  steps: { key: FlowStepKey; label: string; state: StepState }[];
  /** Index of the current step (0-based); -1 when the case was cancelled. */
  current: number;
  /** "Closed" once acknowledged / closed, "Cancelled" when stopped; null while the case is open or submitted. */
  ended: "closed" | "cancelled" | null;
};

/** Where a case status sits on the stepper. orchestrator_review is "Approved" once the latest approval says so. */
export function stepIndex(status: CaseStatus, latestDecision: ApprovalDecision | null | undefined): number {
  switch (status) {
    case "received":
    case "intake_confirmed":
      return 0;
    case "assigned":
      return 1;
    case "field_in_progress":
      return 2;
    case "office_review":
      return 3;
    case "orchestrator_review":
      return latestDecision === "approved" ? 5 : 4;
    case "submitted":
    case "closed":
      return 6;
    case "cancelled":
      return -1;
  }
}

export function caseStepper(status: CaseStatus, latestDecision?: ApprovalDecision | null): Stepper {
  const current = stepIndex(status, latestDecision);
  const closed = status === "closed";
  const steps = FLOW_STEPS.map((s, i) => ({
    key: s.key,
    label: s.label,
    state: (closed || i < current ? "done" : i === current ? "current" : "upcoming") as StepState,
  }));
  return { steps, current, ended: closed ? "closed" : status === "cancelled" ? "cancelled" : null };
}

/** "3 of 7" for the compact (phone) stepper. */
export function stepCountLabel(s: Stepper): string {
  return s.current < 0 ? "" : `${s.current + 1} of ${s.steps.length}`;
}

// ---------------------------------------------------------------------
// Next step
// ---------------------------------------------------------------------
export type FlowTask = {
  id: string;
  title: string;
  status: Enums<"task_status">;
  due_at: string | null;
  assignee: string | null;
  /** Checklist progress (null when the task has no checklist). */
  checklist: { done: number; total: number; mandatoryMissing: number } | null;
  /** Files received on this task. */
  files: number;
};

export type NextStepInput = {
  caseRef: string;
  status: CaseStatus;
  role: UserRole;
  hasOwner: boolean;
  /** The caller owns the case (office staff act only on their own cases, D44). */
  isOwner: boolean;
  latestDecision: ApprovalDecision | null;
  tasks: FlowTask[];
  /** Files still waiting on operators' phones for this case. */
  filesOnPhones: number;
  /** From dueState(): overdue / soon get a warning. */
  due: { kind: "done" | "none" | "overdue" | "soon" | "on_track"; label: string };
  now: Date;
};

export type NextAction =
  | { kind: "link"; label: string; href: string; variant: "primary" | "secondary" }
  /** Marks the task complete from the card (confirm first). */
  | { kind: "complete_task"; label: string; taskId: string; taskTitle: string; mandatoryMissing: number; variant: "primary" | "secondary" };

export type NextStep = {
  tone: "primary" | "info" | "success" | "warning" | "neutral";
  title: string;
  description: string;
  actions: NextAction[];
  /** Short progress lines (checklist, files) for the field-work state. */
  progress: { label: string; done: number; total: number }[];
  warnings: string[];
};

const APPROVERS: readonly UserRole[] = ["orchestrator", "admin"];

export function reportHref(ref: string): string {
  return `/reports/${encodeURIComponent(ref)}`;
}

export function taskHref(id: string): string {
  return `/tasks/${id}`;
}

const isOpenTask = (t: FlowTask) => t.status === "pending" || t.status === "in_progress";

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Open tasks first by due time (no due last), then oldest first as given. */
function byDue(a: FlowTask, b: FlowTask): number {
  const da = a.due_at ? Date.parse(a.due_at) : Number.POSITIVE_INFINITY;
  const db = b.due_at ? Date.parse(b.due_at) : Number.POSITIVE_INFINITY;
  return da - db;
}

/**
 * What the user should do next on a case, from its status, its tasks, the latest report approval and the user's role.
 * The database still decides; this only points at the right page.
 */
export function nextStep(input: NextStepInput): NextStep {
  const { caseRef, status, role, tasks, now } = input;
  const approver = APPROVERS.includes(role);
  const canAct = approver || input.isOwner;
  const open = tasks.filter(isOpenTask).sort(byDue);
  const completed = tasks.filter((t) => t.status === "completed");
  const warnings: string[] = [];

  if (input.due.kind === "overdue") warnings.push(`${input.due.label} against the insurer's turnaround time.`);
  else if (input.due.kind === "soon") warnings.push(`${input.due.label} — close to the insurer's turnaround time.`);
  if (input.filesOnPhones > 0)
    warnings.push(`${plural(input.filesOnPhones, "file")} still on an operator's phone; ${input.filesOnPhones === 1 ? "it arrives" : "they arrive"} when the phone is online.`);

  const base = { warnings, progress: [] as NextStep["progress"] };

  if (status === "cancelled") {
    return { ...base, warnings: [], tone: "neutral", title: "This case was cancelled", description: "No further work is expected. The history keeps what happened.", actions: [{ kind: "link", label: "View history", href: `/cases/${encodeURIComponent(caseRef)}/history`, variant: "secondary" }] };
  }
  if (status === "closed") {
    return { ...base, warnings: [], tone: "success", title: "Case closed", description: "The report was submitted and the case is closed.", actions: [{ kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" }] };
  }
  if (status === "submitted") {
    return {
      ...base,
      warnings: [],
      tone: "success",
      title: "Report submitted",
      description: "Record the insurer's acknowledgement in Submissions. If the insurer asks for more, reopen the case there.",
      actions: [
        { kind: "link", label: "Open Submissions", href: "/submissions", variant: "primary" },
        { kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" },
      ],
    };
  }

  if (!input.hasOwner) {
    return {
      ...base,
      tone: "warning",
      title: "Nobody owns this case yet",
      description: approver
        ? "Assign it to an office employee (or run the automatic assignment) so the work can start."
        : "An orchestrator assigns it to an office employee.",
      actions: approver ? [{ kind: "link", label: "Assign an owner", href: "#assign-h", variant: "primary" }] : [],
    };
  }

  if (status === "orchestrator_review") {
    if (input.latestDecision === "approved") {
      return {
        ...base,
        tone: "success",
        title: "Report approved — send it to the insurer",
        description: "Send the approved version on the insurer's email thread, or record a portal submission.",
        actions: canAct ? [{ kind: "link", label: "Send the report", href: reportHref(caseRef), variant: "primary" }] : [{ kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" }],
      };
    }
    if (input.latestDecision === "changes_requested") {
      return {
        ...base,
        tone: "warning",
        title: "Changes requested on the report",
        description: "Read the orchestrator's comments, update the report and generate a new version.",
        actions: [{ kind: "link", label: "Open the report", href: reportHref(caseRef), variant: "primary" }],
      };
    }
    return approver
      ? {
          ...base,
          tone: "primary",
          title: "Review and approve the report",
          description: "The office has asked for approval. Approve it or request changes.",
          actions: [{ kind: "link", label: "Review and approve", href: reportHref(caseRef), variant: "primary" }],
        }
      : {
          ...base,
          tone: "info",
          title: "Waiting for the orchestrator",
          description: "Approval was requested. You are notified when it is approved or changes are requested.",
          actions: [{ kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" }],
        };
  }

  if (open.length > 0) {
    const t = open[0];
    const progress: NextStep["progress"] = [];
    if (t.checklist && t.checklist.total > 0) progress.push({ label: "Checklist", done: t.checklist.done, total: t.checklist.total });
    if (t.checklist && t.checklist.mandatoryMissing > 0)
      warnings.push(`${plural(t.checklist.mandatoryMissing, "required checklist item")} not collected yet.`);
    if (t.due_at && Date.parse(t.due_at) < now.getTime()) warnings.push(`The field task “${t.title}” is past its due time.`);
    const actions: NextAction[] = [{ kind: "link", label: "View task", href: taskHref(t.id), variant: "primary" }];
    if (canAct)
      actions.push({ kind: "complete_task", label: "Mark complete", taskId: t.id, taskTitle: t.title, mandatoryMissing: t.checklist?.mandatoryMissing ?? 0, variant: "secondary" });
    const who = t.assignee ?? "An operator";
    const more = open.length > 1 ? ` (+${open.length - 1} more open ${open.length === 2 ? "task" : "tasks"})` : "";
    return {
      warnings,
      progress,
      tone: "info",
      title: t.status === "pending" ? "Waiting for the operator to start" : "Field work in progress",
      description: `${who} · “${t.title}”${more}. ${plural(t.files, "file")} received so far. The case moves to office review when the operator marks the task done.`,
      actions,
    };
  }

  if (status === "office_review" || completed.length > 0) {
    return {
      ...base,
      tone: "primary",
      title: "Field work is done — write the report",
      description: approver
        ? "Fill the report section by section with the files beside each section, then generate and approve it."
        : "Fill the report section by section with the files beside each section, then generate it and request approval.",
      actions: [
        { kind: "link", label: "Open the report", href: reportHref(caseRef), variant: "primary" },
        ...(canAct ? [{ kind: "link" as const, label: "Request re-investigation", href: newTaskHref(caseRef, "re_investigation"), variant: "secondary" as const }] : []),
      ],
    };
  }

  // received / intake_confirmed / assigned with no field work yet.
  return {
    ...base,
    tone: "primary",
    title: "Assign field work",
    description: canAct
      ? "Choose a field operator for the visit. They get the task on their phone with the checklist."
      : "The case owner assigns field work.",
    actions: canAct
      ? [
          { kind: "link", label: "Assign field work", href: newTaskHref(caseRef), variant: "primary" },
          { kind: "link", label: "Start the report", href: reportHref(caseRef), variant: "secondary" },
        ]
      : [],
  };
}

// ---------------------------------------------------------------------
// Default field operator (assign form)
// ---------------------------------------------------------------------
export type OperatorChoice = { id: string; full_name: string; region: string | null; open_tasks: number; availability: string | null };

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when the operator's region is named in the place text (whole word, any case). */
export function regionMatches(region: string | null | undefined, place: string): boolean {
  const r = (region ?? "").trim();
  if (r.length < 2 || !place) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(r)}($|[^\\p{L}\\p{N}])`, "iu").test(place);
}

/**
 * Suggested operator: available before unavailable, then those whose region is named in the case's place text
 * (location, addresses), then fewest open tasks, then name. "" when there is nobody.
 */
export function defaultOperator(operators: OperatorChoice[], place = ""): string {
  const ranked = [...operators].sort(
    (a, b) =>
      Number(a.availability !== null) - Number(b.availability !== null) ||
      Number(regionMatches(b.region, place)) - Number(regionMatches(a.region, place)) ||
      a.open_tasks - b.open_tasks ||
      a.full_name.localeCompare(b.full_name),
  );
  return ranked[0]?.id ?? "";
}

/** Short reason shown next to the suggested operator. */
export function suggestionReason(op: OperatorChoice, operators: OperatorChoice[], place = ""): string {
  if (op.availability !== null) return "Suggested";
  if (regionMatches(op.region, place)) return `Suggested · in ${op.region}`;
  const fewest = Math.min(...operators.filter((o) => o.availability === null).map((o) => o.open_tasks));
  return op.open_tasks === fewest ? "Suggested · fewest open tasks" : "Suggested";
}
