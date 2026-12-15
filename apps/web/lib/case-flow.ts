/**
 * Case flow guidance (case header stepper, "Next step" card, default field operator). Pure: no React, no Next,
 * no Supabase, so it is unit-tested. Case status stays the fixed list (rule 1); "approved" is derived from the
 * latest report approval while the case is in orchestrator_review (same split as lib/reports.ts reportStage).
 */
import type { Enums } from "@/lib/database.types";
import { caseHref, isTerminal, newTaskHref } from "./cases";
import { canonicalState, statesInText } from "./india-states";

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
  /** The orchestrator's comment on the latest approval, shown when changes were requested. */
  changesReason?: string | null;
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
    return { ...base, warnings: [], tone: "neutral", title: "This case was cancelled", description: "No further work is expected. The history keeps what happened.", actions: [] };
  }
  if (status === "closed") {
    return { ...base, warnings: [], tone: "success", title: "Case closed", description: "The report was submitted and the case is closed.", actions: [{ kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" }] };
  }
  if (status === "submitted") {
    return {
      ...base,
      warnings: [],
      tone: "success",
      title: "Record the insurer's acknowledgement",
      description: "The report was submitted. Record the acknowledgement in Submissions; if the insurer asks for more, reopen the case there.",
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
      title: approver ? "Assign an owner" : "Nobody owns this case yet",
      description: approver
        ? "Assign it to an office employee (or run the automatic assignment) so the work can start."
        : "An orchestrator assigns it to an office employee.",
      actions: approver ? [{ kind: "link", label: "Assign an owner", href: `${caseHref(caseRef)}#assignment`, variant: "primary" }] : [],
    };
  }

  if (status === "orchestrator_review") {
    if (input.latestDecision === "approved") {
      return {
        ...base,
        tone: "success",
        title: "Send the report to the insurer",
        description: "The report is approved. Send the approved version on the insurer's email thread, or record a portal submission.",
        actions: canAct ? [{ kind: "link", label: "Send to insurer", href: reportHref(caseRef), variant: "primary" }] : [{ kind: "link", label: "View report", href: reportHref(caseRef), variant: "secondary" }],
      };
    }
    if (input.latestDecision === "changes_requested") {
      const reason = input.changesReason?.trim();
      if (reason) warnings.push(`Changes requested: “${reason}”`);
      return {
        ...base,
        tone: "warning",
        title: "Make the requested changes",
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
    const who = t.assignee ?? "the operator";
    const more = open.length > 1 ? ` (+${open.length - 1} more open ${open.length === 2 ? "task" : "tasks"})` : "";
    return {
      warnings,
      progress,
      tone: "info",
      title: t.status === "pending" ? `Waiting for ${who} to start` : `${who.charAt(0).toUpperCase()}${who.slice(1)} is collecting evidence`,
      description: `“${t.title}”${more}. ${plural(t.files, "file")} received so far. The case moves to office review when the task is marked done.`,
      actions,
    };
  }

  if (status === "office_review" || completed.length > 0) {
    return {
      ...base,
      tone: "primary",
      title: "Write the report",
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
// Case header: the stage's action and the ⋮ menu
// ---------------------------------------------------------------------
export type LinkAction = Extract<NextAction, { kind: "link" }>;
export type MenuItem = { label: string; href: string };

/**
 * The button in the case header: the first link of the Next step (Assign field work, View task, Open the report,
 * Review and approve / View report, Send to insurer, Open Submissions). It keeps the step's variant, so a step that
 * only lets the user look (office waiting for approval) is not a primary button. null when there is none.
 */
export function headerAction(step: NextStep): LinkAction | null {
  return step.actions.find((a): a is LinkAction => a.kind === "link") ?? null;
}

/**
 * The case header's ⋮ menu: the secondary case actions (more field work, re-investigation, reassign), minus whatever
 * the header button already does. Empty when the user cannot act on the case.
 */
export function caseMenuItems(
  input: Pick<NextStepInput, "caseRef" | "status" | "role" | "isOwner"> & { hasTasks: boolean },
  primary: LinkAction | null,
): MenuItem[] {
  const approver = APPROVERS.includes(input.role);
  const canAct = approver || input.isOwner;
  const items: MenuItem[] = [];
  // Same rule as lib/tasks canRaiseTask / create_field_task (D46): no new field work once submitted.
  if (canAct && !isTerminal(input.status)) {
    items.push({ label: input.hasTasks ? "Assign another field task" : "Assign field task", href: newTaskHref(input.caseRef) });
    if (input.hasTasks) items.push({ label: "Request re-investigation", href: newTaskHref(input.caseRef, "re_investigation") });
  }
  if (approver && !isTerminal(input.status)) items.push({ label: "Reassign owner", href: `${caseHref(input.caseRef)}#assignment` });
  return items.filter((i) => i.href !== primary?.href);
}

/** The Next step card's buttons without those already in the header (its button and the ⋮ menu): say it once. */
export function cardActions(step: NextStep, primary: LinkAction | null, menu: readonly MenuItem[]): NextAction[] {
  const taken = new Set([primary?.href, ...menu.map((m) => m.href)].filter(Boolean));
  return step.actions.filter((a) => a.kind !== "link" || !taken.has(a.href));
}

/**
 * Whether the Overview shows the Next step card: only when it adds something beyond the header's stage button (say it
 * once) — progress (field work), warnings (overdue, required items missing, files on phones, the reason changes were
 * requested) or a button of its own (Mark complete). With no header button at all the card is the only guidance (an
 * unowned case for office staff), so it stays; a cancelled case says so in the stepper.
 */
export function showNextStepCard(step: NextStep, actions: readonly NextAction[], primary: LinkAction | null, status: CaseStatus): boolean {
  if (step.progress.length > 0 || step.warnings.length > 0 || actions.length > 0) return true;
  return primary === null && status !== "cancelled";
}

// ---------------------------------------------------------------------
// Default field operator (assign form)
// ---------------------------------------------------------------------
export type OperatorChoice = {
  id: string;
  full_name: string;
  region: string | null;
  open_tasks: number;
  availability: string | null;
  /** D85: true when the joining agreement is not signed yet (a warning only, never a block). */
  agreement_unsigned?: boolean;
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when the operator works where the case is. An operator's location is a state: it matches when the place
 * text (the case's addresses, the task location) names that state or has a PIN code in it. A region saved before
 * that is not a state (a city) still matches when it is named in the place text (whole word, any case).
 */
export function regionMatches(region: string | null | undefined, place: string): boolean {
  const r = (region ?? "").trim();
  if (r.length < 2 || !place) return false;
  const state = canonicalState(r);
  if (state) return statesInText(place).has(state);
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

export type PlaceSplit<T> = {
  /** Operators listed first: region named in the case's place text, then any kept operator that is not. */
  near: T[];
  /** Everyone else, behind "Show more". Empty when nobody matches (then `near` is the whole list). */
  others: T[];
  /** The distinct regions that matched, in list order (for the heading). */
  regions: string[];
};

/**
 * Splits the operators for the picker by the case's location: those whose region is named in the place text
 * (addresses, task location) come first and the others wait behind "Show more". Operators in `keep` (the chosen
 * and the suggested one) stay in the first group whatever their region, so a choice is never hidden. When no
 * region matches, nothing is hidden.
 */
export function splitByPlace<T extends Pick<OperatorChoice, "id" | "region">>(operators: T[], place: string, keep: readonly string[] = []): PlaceSplit<T> {
  const matched = operators.filter((o) => regionMatches(o.region, place));
  if (matched.length === 0) return { near: operators, others: [], regions: [] };
  const regions: string[] = [];
  for (const o of matched) {
    const r = canonicalState(o.region) ?? (o.region ?? "").trim();
    if (!regions.some((x) => x.toLowerCase() === r.toLowerCase())) regions.push(r);
  }
  const kept = operators.filter((o) => keep.includes(o.id) && !matched.includes(o));
  return { near: [...matched, ...kept], others: operators.filter((o) => !matched.includes(o) && !kept.includes(o)), regions };
}

function fold(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Operators matching a search typed in the picker: every word must appear in the name or the region (any case,
 * accents ignored, "ram jai" finds Ram Kumar in Jaipur). Operators where every word starts a word come first;
 * otherwise the list keeps its order. An empty search returns the list unchanged.
 */
export function searchOperators<T extends Pick<OperatorChoice, "full_name" | "region">>(operators: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return operators;
  const hits: { op: T; prefix: boolean; i: number }[] = [];
  operators.forEach((op, i) => {
    const hay = fold(`${op.full_name} ${op.region ?? ""}`);
    if (!words.every((w) => hay.includes(w))) return;
    const starts = hay.split(/[^\p{L}\p{N}]+/u);
    hits.push({ op, prefix: words.every((w) => starts.some((s) => s.startsWith(w))), i });
  });
  return hits.sort((a, b) => Number(b.prefix) - Number(a.prefix) || a.i - b.i).map((h) => h.op);
}

/** Short reason shown next to the suggested operator. */
export function suggestionReason(op: OperatorChoice, operators: OperatorChoice[], place = ""): string {
  if (op.availability !== null) return "Suggested";
  if (regionMatches(op.region, place)) return `Suggested · in ${canonicalState(op.region) ?? op.region}`;
  const fewest = Math.min(...operators.filter((o) => o.availability === null).map((o) => o.open_tasks));
  return op.open_tasks === fewest ? "Suggested · fewest open tasks" : "Suggested";
}
