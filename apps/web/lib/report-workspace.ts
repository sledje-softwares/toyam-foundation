/**
 * Report workspace UX (sections, progress, readiness, preview stages): pure helpers for the client components in
 * components/reports. No React, no Next, no Supabase, so they are unit-tested (lib/report-workspace.test.ts).
 */
import type { Enums } from "@/lib/database.types";
import type { ApprovalModel, MatchOrigin } from "./reports";
import { intentionGapLabel, type IntentionGap } from "./task-intention";

type CaseStatus = Enums<"case_status">;
type UserRole = Enums<"user_role">;

/** The files beside one section (ids into the workspace's file list) and their field-match scores. */
export type SectionPanel = {
  categories: { id: string; name: string }[];
  matched: string[];
  unlabelled: string[];
  notRelevant: string[];
  scores: Record<string, number>;
  origins: Record<string, MatchOrigin>;
  pendingSuggestions: number;
};

// ---------------------------------------------------------------------
// Section progress
// ---------------------------------------------------------------------
export type SectionCounts = { filled: number; total: number; requiredFilled: number; requiredTotal: number };

export type SectionState = "complete" | "missing" | "partial" | "empty";

export type SectionStatus = {
  state: SectionState;
  /** Required fields still empty. */
  missing: number;
  /** Short text for the badge / screen readers. */
  label: string;
};

/**
 * complete = every required field filled (and something filled); missing = a required field is empty;
 * partial = no required fields, some filled; empty = nothing to show.
 */
export function sectionStatus(s: SectionCounts): SectionStatus {
  const missing = Math.max(0, s.requiredTotal - s.requiredFilled);
  if (missing > 0) return { state: "missing", missing, label: `${missing} required ${missing === 1 ? "field" : "fields"} empty` };
  if (s.total === 0) return { state: "empty", missing: 0, label: "No fields" };
  if (s.requiredTotal > 0 || s.filled === s.total) return { state: "complete", missing: 0, label: "All required fields filled" };
  if (s.filled > 0) return { state: "partial", missing: 0, label: `${s.filled} of ${s.total} filled` };
  return { state: "empty", missing: 0, label: "Nothing filled (all optional)" };
}

/**
 * The quiet line under a section in the section list (docs/17): "x/y filled", plus the required fields left when
 * there are any; nothing for an untouched section with no required field left.
 */
export function sectionNavMeta(s: SectionCounts): { filled: string; missing: number } | null {
  const missing = sectionStatus(s).missing;
  if (missing === 0 && s.filled === 0) return null;
  return { filled: `${s.filled}/${s.total} filled`, missing };
}

export type OverallProgress = SectionCounts & {
  /** 0–100, by required fields (by all fields when the template has no required ones). */
  percent: number;
  /** "12 of 15 required filled". */
  text: string;
};

export function overallProgress(sections: SectionCounts[]): OverallProgress {
  const t = sections.reduce<SectionCounts>(
    (a, s) => ({
      filled: a.filled + s.filled,
      total: a.total + s.total,
      requiredFilled: a.requiredFilled + s.requiredFilled,
      requiredTotal: a.requiredTotal + s.requiredTotal,
    }),
    { filled: 0, total: 0, requiredFilled: 0, requiredTotal: 0 },
  );
  const [num, den] = t.requiredTotal > 0 ? [t.requiredFilled, t.requiredTotal] : [t.filled, t.total];
  const percent = den === 0 ? 100 : Math.round((Math.min(num, den) / den) * 100);
  const text = t.requiredTotal > 0 ? `${t.requiredFilled} of ${t.requiredTotal} required filled` : `${t.filled} of ${t.total} fields filled`;
  return { ...t, percent, text };
}

// ---------------------------------------------------------------------
// Navigation between sections
// ---------------------------------------------------------------------
type Keyed = { key: string };

/** The section before (-1) / after (+1) `key`; null at either end (no wrap-around). */
export function adjacentSectionKey(sections: Keyed[], key: string | null | undefined, dir: 1 | -1): string | null {
  const i = sections.findIndex((s) => s.key === key);
  if (i < 0) return sections[0]?.key ?? null;
  return sections[i + dir]?.key ?? null;
}

export type FieldRef = { sectionKey: string; fieldKey: string };
type SectionWithFields = Keyed & { fields: { key: string; required: boolean; value: string }[] };

/**
 * The next required field that is still empty after the given position (section, and field within it), wrapping
 * around to the start. Without `fromField`, the current section's own empty fields come first. null = none.
 */
export function nextMissingRequired(sections: SectionWithFields[], fromSection: string | null | undefined, fromField?: string | null): FieldRef | null {
  const missing: { s: number; f: number; ref: FieldRef }[] = [];
  sections.forEach((s, si) =>
    s.fields.forEach((f, fi) => {
      if (f.required && f.value.trim() === "") missing.push({ s: si, f: fi, ref: { sectionKey: s.key, fieldKey: f.key } });
    }),
  );
  if (!missing.length) return null;
  const si = sections.findIndex((s) => s.key === fromSection);
  if (si < 0) return missing[0].ref;
  const fi = fromField ? sections[si].fields.findIndex((f) => f.key === fromField) : -1;
  const after = missing.find((m) => m.s > si || (m.s === si && m.f > fi));
  return (after ?? missing[0]).ref;
}

/** The section shown first: the requested one, else the first with a required field missing, else the first. */
export function initialSectionKey(sections: (Keyed & SectionCounts)[], requested: string | null | undefined): string | null {
  return (
    sections.find((s) => s.key === requested)?.key ??
    sections.find((s) => s.requiredFilled < s.requiredTotal)?.key ??
    sections[0]?.key ??
    null
  );
}

/** `?section=` for the workspace URL, keeping other params (e.g. a hash-less shared link stays valid). */
export function sectionSearch(current: string, key: string): string {
  const p = new URLSearchParams(current);
  p.set("section", key);
  return `?${p.toString()}`;
}

// ---------------------------------------------------------------------
// Readiness and the primary action of the versions & approval card
// ---------------------------------------------------------------------
export type ReadinessItem = {
  id: "required" | "tasks" | "fresh";
  ok: boolean;
  label: string;
  detail: string | null;
  /** Section to open to fix it (required fields). */
  sectionKey: string | null;
  /** Page to open to fix it (open field tasks). */
  href: string | null;
};

export type LatestVersionLite = { version: number; created_at: string } | null;

/** True when a value was saved after the latest version was generated (or there is no version). */
export function isStale(latest: LatestVersionLite, lastValueChangeAt: string | null): boolean {
  if (!latest) return true;
  if (!lastValueChangeAt) return false;
  return new Date(lastValueChangeAt).getTime() > new Date(latest.created_at).getTime();
}

/** The newest of the sections' last changes (ISO strings compare by time). */
export function lastChange(stamps: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const s of stamps) if (s && (!best || new Date(s).getTime() > new Date(best).getTime())) best = s;
  return best;
}

export function readinessChecklist(input: {
  requiredMissing: number;
  firstMissingSection: string | null;
  openTasks: number;
  tasksHref: string;
  latest: LatestVersionLite;
  lastValueChangeAt: string | null;
}): ReadinessItem[] {
  const n = input.requiredMissing;
  const t = input.openTasks;
  const stale = isStale(input.latest, input.lastValueChangeAt);
  return [
    {
      id: "required",
      ok: n === 0,
      label: n === 0 ? "All required fields filled" : `${n} required ${n === 1 ? "field is" : "fields are"} empty`,
      detail: n === 0 ? null : "Approval cannot be requested until they are filled.",
      sectionKey: n === 0 ? null : input.firstMissingSection,
      href: null,
    },
    {
      id: "tasks",
      ok: t === 0,
      label: t === 0 ? "No open field task" : `${t} field ${t === 1 ? "task is" : "tasks are"} still open`,
      detail: t === 0 ? null : "Complete or cancel field work before requesting approval.",
      sectionKey: null,
      href: t === 0 ? null : input.tasksHref,
    },
    {
      id: "fresh",
      ok: !stale,
      label: !input.latest
        ? "No version generated yet"
        : stale
          ? `Values changed after version ${input.latest.version} was generated`
          : `Version ${input.latest.version} generated after the last change`,
      detail: !input.latest ? "Generate the report to make the first version." : stale ? "Generate again so the report shows the current values." : null,
      sectionKey: null,
      href: null,
    },
  ];
}

/**
 * The versions & approval card is a slim bar while required fields are still empty and nothing was generated
 * (docs/17): there is nothing to approve yet and the next step is writing. It opens into the full card once every
 * required field is filled or a version exists.
 */
export function approvalCardMode(input: { requiredMissing: number; versions: number }): "slim" | "full" {
  return input.requiredMissing > 0 && input.versions === 0 ? "slim" : "full";
}

export type SlimItem = {
  id: "required" | "tasks";
  text: string;
  /** Opens the section with the first empty required field. */
  section: string | null;
  /** Opens the field tasks. */
  href: string | null;
  actionLabel: string | null;
};

/** What the slim bar says: the required fields left (with a way to the first), and open field work if any. */
export function slimBarItems(input: { requiredMissing: number; firstMissingSection: string | null; openTasks: number; tasksHref: string }): SlimItem[] {
  const items: SlimItem[] = [];
  const n = input.requiredMissing;
  if (n > 0) {
    items.push({
      id: "required",
      text: `${n} required ${n === 1 ? "field" : "fields"} left`,
      section: input.firstMissingSection,
      href: null,
      actionLabel: input.firstMissingSection ? "Go to first" : null,
    });
  }
  const t = input.openTasks;
  if (t > 0) items.push({ id: "tasks", text: `${t} field ${t === 1 ? "task" : "tasks"} open`, section: null, href: input.tasksHref, actionLabel: "See tasks" });
  return items;
}

/** Why Generate is not offered yet in the slim bar (the count is already on the bar). */
export function slimGenerateReason(requiredMissing: number): string {
  return requiredMissing === 1 ? "Fill the required field first." : "Fill the required fields first.";
}

export type PrimaryKind ="generate" | "request" | "approve_own" | "decide" | "waiting" | "send" | "blocked" | "none";

export type PrimaryAction = { kind: PrimaryKind; label: string; hint: string | null };

/**
 * What the card offers first, as the report moves on: Generate → Request approval (or Approve, D47) → Waiting /
 * Approve-or-request-changes → Send. `blocked` = Request approval exists but a rule stops it (hint says why).
 */
export function primaryAction(input: { editable: boolean; approval: ApprovalModel; stale: boolean }): PrimaryAction {
  const a = input.approval;
  if (a.canDecide) return { kind: "decide", label: "Approve or request changes", hint: "The office asked for approval of this version." };
  if (a.state === "pending") return { kind: "waiting", label: "Waiting for approval", hint: "An orchestrator approves it or requests changes." };
  if (a.state === "approved") return { kind: "send", label: "Send to insurer", hint: "The latest version is approved." };
  if (a.state === "not_required" && a.latest && !(input.editable && input.stale)) {
    return { kind: "send", label: "Send to insurer", hint: "This template does not need approval." };
  }
  if (input.editable && (a.state === "no_version" || a.state === "changes_requested" || a.state === "not_required" || input.stale)) {
    const label = a.latest ? "Generate new version" : "Generate report";
    const hint =
      a.state === "changes_requested"
        ? "Changes were requested: edit the values, then generate a new version."
        : a.latest
          ? "Values changed since the latest version."
          : "Builds the PDF / Word files from the current values.";
    return { kind: "generate", label, hint };
  }
  if (a.canRequest) return a.oneStep ? { kind: "approve_own", label: "Approve report", hint: "You approve it yourself (no second person needed)." } : { kind: "request", label: "Request approval", hint: "The values lock until the orchestrator decides." };
  if (a.requestBlocked && a.state !== "not_required") return { kind: "blocked", label: a.oneStep ? "Approve report" : "Request approval", hint: a.requestBlocked };
  return { kind: "none", label: "", hint: null };
}

/** The toast after Generate: the version and what to do next. */
export function generatedToast(version: number, next: PrimaryKind): { message: string; action: string | null } {
  const action = next === "request" ? "Request approval" : next === "approve_own" ? "Approve report" : next === "send" ? "Send to insurer" : null;
  return { message: `Version ${version} generated`, action };
}

// ---------------------------------------------------------------------
// Why the values are locked, and what unlocks them
// ---------------------------------------------------------------------
export type LockBanner = { title: string; body: string; unlock: string | null };

export function lockBanner(input: {
  role: UserRole;
  ownsCase: boolean;
  status: CaseStatus;
  approvalState: ApprovalModel["state"];
  latestVersion: number | null;
  owner: string | null;
}): LockBanner | null {
  const v = input.latestVersion ? `version ${input.latestVersion}` : "the latest version";
  if (input.role !== "admin" && input.role !== "orchestrator" && input.role !== "office") {
    return { title: "Read only", body: "Only office staff edit reports.", unlock: null };
  }
  if (input.role === "office" && !input.ownsCase) {
    return {
      title: "Read only: not your case",
      body: `This case belongs to ${input.owner ?? "nobody yet"}.`,
      unlock: "Ask an orchestrator to reassign it to you if you should work on it.",
    };
  }
  switch (input.status) {
    case "orchestrator_review":
      return input.approvalState === "approved"
        ? { title: "Values locked: approved", body: `${cap(v)} is approved, so its values are fixed.`, unlock: "Send it to the insurer. After sending, the case is reopened only when the insurer asks (from Submissions)." }
        : { title: "Values locked: waiting for approval", body: `${cap(v)} is waiting for an orchestrator, so the values cannot change underneath it.`, unlock: "They unlock when the orchestrator requests changes." };
    case "submitted":
      return { title: "Values locked: sent", body: "The report has been sent to the insurer.", unlock: "Reopen the case from Submissions when the insurer asks for changes." };
    case "closed":
      return { title: "Case closed", body: "The case is closed; a closed case is final.", unlock: null };
    case "cancelled":
      return { title: "Case cancelled", body: "The case is cancelled.", unlock: null };
    default:
      return null;
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------
// Building the report in the browser: progress stages
// ---------------------------------------------------------------------
/** Same shape as Progress in lib/report-build/ui.ts (kept structural so this file stays dependency-free). */
export type BuildProgress =
  | { phase: "preparing" }
  | { phase: "photos"; done: number; total: number }
  | { phase: "pdf" }
  | { phase: "docx" }
  | { phase: "uploading" };

export type StageKey = "values" | "images" | "pdf" | "docx" | "upload";
export type Stage = { key: StageKey; label: string; state: "done" | "active" | "pending"; detail: string | null };

const STAGE_LABELS: Record<StageKey, string> = {
  values: "Loading values",
  images: "Fetching images",
  pdf: "Writing PDF",
  docx: "Writing Word file",
  upload: "Saving the version",
};

const ORDER: Record<BuildProgress["phase"], StageKey> = { preparing: "values", photos: "images", pdf: "pdf", docx: "docx", uploading: "upload" };

/**
 * The stages with their state and an overall percentage for a progress bar. `mode` decides which stages exist
 * (a preview writes only the PDF and stores nothing). `p = "done"` marks everything done.
 */
export function buildStages(p: BuildProgress | "done", mode: "preview" | "generate"): { stages: Stage[]; percent: number } {
  const keys: StageKey[] = mode === "preview" ? ["values", "images", "pdf"] : ["values", "images", "pdf", "docx", "upload"];
  const activeKey = p === "done" ? null : ORDER[p.phase];
  const activeIdx = activeKey ? keys.indexOf(activeKey) : keys.length;
  const stages = keys.map((key, i): Stage => {
    const state = i < activeIdx ? "done" : i === activeIdx ? "active" : "pending";
    let detail: string | null = null;
    if (key === "images" && p !== "done" && p.phase === "photos") detail = `${p.done}/${p.total}`;
    return { key, label: STAGE_LABELS[key], state, detail };
  });
  // Weights: images dominate (cache / network); the writers next.
  const weights: Record<StageKey, number> = mode === "preview" ? { values: 10, images: 60, pdf: 30, docx: 0, upload: 0 } : { values: 8, images: 50, pdf: 20, docx: 12, upload: 10 };
  let percent = 0;
  for (let i = 0; i < keys.length; i++) {
    const w = weights[keys[i]];
    if (i < activeIdx) percent += w;
    else if (i === activeIdx) {
      const frac = p !== "done" && p.phase === "photos" && p.total > 0 ? p.done / p.total : 0.4;
      percent += w * frac;
    }
  }
  return { stages, percent: p === "done" ? 100 : Math.min(99, Math.round(percent)) };
}

// ---------------------------------------------------------------------
// Report warnings → the section that fixes them
// ---------------------------------------------------------------------
type SectionRef = { key: string; title: string; fields: { key: string }[] };

/**
 * The section a writer / photo / masking warning is about, when the text names one: photo warnings carry
 * `(<section title>)`, field warnings `field "<key>"`. null when it cannot be told.
 */
export function warningSection(warning: string, sections: SectionRef[]): string | null {
  const field = /field "([^"]+)"/.exec(warning)?.[1];
  if (field) {
    const s = sections.find((x) => x.fields.some((f) => f.key === field));
    if (s) return s.key;
  }
  // Longest title first, so "Spot" does not win over "Spot visit".
  const byLength = [...sections].sort((a, b) => b.title.length - a.title.length);
  for (const s of byLength) {
    if (s.title && warning.includes(`(${s.title})`)) return s.key;
  }
  for (const s of byLength) {
    if (warning.includes(`(${s.key})`)) return s.key;
  }
  return null;
}

// ---------------------------------------------------------------------
// Cross-check findings (docs/17 D, D63): what the page shows per field
// ---------------------------------------------------------------------
export type CrosscheckStatus = "match" | "mismatch" | "unconfirmed" | "acknowledged";

/** A finding as `report-assist` `crosscheck` returns it (`_shared/crosscheck/types.ts`). */
export type CrosscheckFinding = {
  /** Fingerprint of the compared normalised values: the key of an acknowledgement. */
  id: string;
  group: string;
  kind: string;
  field_keys: string[];
  status: CrosscheckStatus;
  values: { source: "report" | "intake" | "ocr"; field_key: string; value: string; normalised: string; evidence_id?: string }[];
  reason: string;
  decided_by: "rule" | "model";
};

export type CrosscheckCounts = { mismatch: number; unconfirmed: number; acknowledged: number };

export function crosscheckCounts(findings: CrosscheckFinding[]): CrosscheckCounts {
  const c: CrosscheckCounts = { mismatch: 0, unconfirmed: 0, acknowledged: 0 };
  for (const f of findings) if (f.status !== "match") c[f.status]++;
  return c;
}

const STATUS_RANK: Record<CrosscheckStatus, number> = { mismatch: 3, unconfirmed: 2, acknowledged: 1, match: 0 };

/** The finding to show beside a field: the worst one of those that name it (mismatch > not confirmed > acknowledged). */
export function findingForField(findings: CrosscheckFinding[], fieldKey: string): CrosscheckFinding | null {
  let best: CrosscheckFinding | null = null;
  for (const f of findings) {
    if (f.status === "match" || !f.field_keys.includes(fieldKey)) continue;
    if (!best || STATUS_RANK[f.status] > STATUS_RANK[best.status]) best = f;
  }
  return best;
}

/** Open (not acknowledged) mismatches per section, for a count dot. */
export function mismatchBySection(findings: CrosscheckFinding[], sectionOfField: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) {
    if (f.status !== "mismatch") continue;
    const keys = new Set(f.field_keys.map((k) => sectionOfField[k]).filter(Boolean));
    for (const s of keys) out[s] = (out[s] ?? 0) + 1;
  }
  return out;
}

/** The first field of a finding that the report has (where "Check" jumps to). */
export function firstFieldOf(f: CrosscheckFinding, sectionOfField: Record<string, string>): { section: string; field: string } | null {
  for (const k of f.field_keys) if (sectionOfField[k]) return { section: sectionOfField[k], field: k };
  return null;
}

export const SOURCE_LABEL: Record<CrosscheckFinding["values"][number]["source"], string> = {
  report: "Report",
  intake: "Insurer's mail",
  ocr: "File",
};

// ---------------------------------------------------------------------
// Gap checklist (docs/17 E, D64): advisory, rules only, never blocking
// ---------------------------------------------------------------------
export type GapId = "evidence" | "checklist" | "thread" | "crosscheck" | "judgement" | "draft_review" | "placeholders" | "intention";

/** Where the page opens the judgement form / the draft review panel (WP5 gives these elements the ids). */
export const GAP_JUDGEMENT_ANCHOR = "#judgement";
export const GAP_DRAFT_ANCHOR = "#draft-review";

/** Plain data computed on the server (serialisable); the browser adds the cross-check counts. */
export type GapData = {
  /** Sections with categories and no relevant file beside them. */
  evidence: { sectionKey: string; title: string; categories: string[] }[];
  /** Mandatory checklist items still pending, grouped by field task. */
  checklist: { taskId: string; taskTitle: string; count: number }[];
  /** Latest office message to the field that has no later reply; null when nothing waits. */
  thread: { since: string } | null;
  /** The template has a judgement form and none was recorded for this case. */
  judgementMissing: boolean;
  /**
   * Boxes still holding "AI draft · not reviewed" text (case_unreviewed_ai_fields, D71), in template order. The page
   * replaces this with its own list once the office marks boxes reviewed (optimistic).
   */
  aiUnreviewed: { sectionKey: string; fieldKey: string }[];
  /** Saved values that still contain "[to be confirmed". */
  placeholders: { sectionKey: string; fieldKey: string; label: string }[];
  /** D84: tasks whose intention no file answers yet (intentionGaps); absent on old callers. */
  intention?: IntentionGap[];
};

export type GapItem = {
  id: GapId;
  /** One line that says what is missing. */
  label: string;
  /** The words of the link ("Open section"), never "Click here". */
  action: string;
  /** Section (and field) to open in the workspace. */
  sectionKey: string | null;
  fieldKey: string | null;
  /** Page or anchor to open. */
  href: string | null;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The advisory lines, most useful first. `crosscheck` is null until the check has run (no line then).
 * Nothing here blocks approval; the three blockers stay in `readinessChecklist`.
 */
export function gapItems(input: {
  data: GapData;
  crosscheck: { counts: CrosscheckCounts; first: { section: string; field: string } | null } | null;
  casePath: string;
  tasksHref: string;
}): GapItem[] {
  const { data, crosscheck } = input;
  const out: GapItem[] = [];
  if (crosscheck && crosscheck.counts.mismatch > 0) {
    const n = crosscheck.counts.mismatch;
    out.push({
      id: "crosscheck",
      label: `${plural(n, "fact differs", "facts differ")} between the report, the mail and the files`,
      action: "Open the first",
      sectionKey: crosscheck.first?.section ?? null,
      fieldKey: crosscheck.first?.field ?? null,
      href: null,
    });
  }
  if (data.judgementMissing) {
    out.push({ id: "judgement", label: "No judgement recorded yet", action: "Record it", sectionKey: null, fieldKey: null, href: GAP_JUDGEMENT_ANCHOR });
  }
  if (data.aiUnreviewed.length > 0) {
    const first = data.aiUnreviewed[0];
    out.push({
      id: "draft_review",
      label: `${plural(data.aiUnreviewed.length, "AI box", "AI boxes")} not reviewed`,
      action: data.aiUnreviewed.length === 1 ? "Open it" : "Open the first",
      sectionKey: first.sectionKey,
      fieldKey: first.fieldKey,
      href: null,
    });
  }
  for (const e of data.evidence) {
    const cats = e.categories.slice(0, 2).join(", ") + (e.categories.length > 2 ? "…" : "");
    out.push({ id: "evidence", label: `${e.title}: no file yet (${cats})`, action: "Open section", sectionKey: e.sectionKey, fieldKey: null, href: null });
  }
  const mandatory = data.checklist.reduce((a, c) => a + c.count, 0);
  if (mandatory > 0) {
    out.push({
      id: "checklist",
      label: `${plural(mandatory, "mandatory checklist item", "mandatory checklist items")} not done`,
      action: data.checklist.length === 1 ? "Open the task" : "See tasks",
      sectionKey: null,
      fieldKey: null,
      href: data.checklist.length === 1 ? `/tasks/${data.checklist[0].taskId}` : input.tasksHref,
    });
  }
  // D84: per task with an intention that no file answers yet (the notes of partly / no files say what is missing)
  for (const g of data.intention ?? []) {
    out.push({
      id: "intention",
      label: g.notes.length ? `${intentionGapLabel(g)}. AI: “${g.notes[0]}”` : intentionGapLabel(g),
      action: "Open the task",
      sectionKey: null,
      fieldKey: null,
      href: `/tasks/${g.taskId}`,
    });
  }
  if (data.thread) {
    out.push({ id: "thread", label: "The operator has not answered the last request", action: "Open the thread", sectionKey: null, fieldKey: null, href: `${input.casePath}/thread` });
  }
  if (data.placeholders.length > 0) {
    const p = data.placeholders[0];
    out.push({
      id: "placeholders",
      label: `${plural(data.placeholders.length, "field still says", "fields still say")} "[to be confirmed…]"`,
      action: "Open the first",
      sectionKey: p.sectionKey,
      fieldKey: p.fieldKey,
      href: null,
    });
  }
  return out;
}

/** The mandatory pending checklist rows (v_case_checklist) grouped by task, in task order. */
export function groupMandatoryPending(
  rows: { task_id: string; is_mandatory: boolean; status: string }[],
  taskTitles: Record<string, string>,
): GapData["checklist"] {
  const by = new Map<string, number>();
  for (const r of rows) if (r.is_mandatory && r.status === "pending") by.set(r.task_id, (by.get(r.task_id) ?? 0) + 1);
  return [...by].map(([taskId, count]) => ({ taskId, taskTitle: taskTitles[taskId] ?? "Field task", count }));
}

export type ThreadMessageLite = { created_at: string; kind: string; visibility: string; withdrawn: boolean; senderRole: string | null };

/**
 * True when the newest message the field can see from the office (not staff-only, not withdrawn, not a system line) has
 * no later message from a field operator. `messages` in any order.
 */
export function threadAwaitingReply(messages: ThreadMessageLite[]): { since: string } | null {
  const live = messages.filter((m) => !m.withdrawn && m.visibility !== "staff" && m.kind !== "system" && m.senderRole);
  const byTime = [...live].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const lastOffice = byTime.find((m) => m.senderRole !== "field");
  if (!lastOffice) return null;
  const replied = byTime.some((m) => m.senderRole === "field" && new Date(m.created_at).getTime() > new Date(lastOffice.created_at).getTime());
  return replied ? null : { since: lastOffice.created_at };
}
