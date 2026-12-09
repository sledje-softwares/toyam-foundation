// D84: task intention ("what to look for"): limits, pre-fill from checklists, verdict wording, gap lines.
// Pure (shared by the server pages, the client components and the tests).

/** = tasks.intention / checklist_templates.default_intention checks (private.intention_text). */
export const INTENTION_MAX = 1000;
/** Show the character counter only near the limit (it is noise before). */
export const INTENTION_COUNTER_FROM = 800;

export type IntentionVerdict = "yes" | "partly" | "no" | "not_applicable";
const VERDICTS: readonly string[] = ["yes", "partly", "no", "not_applicable"];
export const isIntentionVerdict = (v: unknown): v is IntentionVerdict => typeof v === "string" && VERDICTS.includes(v);

/** Words, not icons (operators and office read the same wording). */
export const VERDICT_LABEL: Record<IntentionVerdict, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  yes: { label: "Answers the task", tone: "success" },
  partly: { label: "Partly answers the task", tone: "warning" },
  no: { label: "Does not show what the task asked", tone: "danger" },
  not_applicable: { label: "Not related to the task", tone: "neutral" },
};

/** Trimmed text with LF line ends, as the database stores it (blank -> ""). */
export function normaliseIntention(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\r\n?/g, "\n").trim();
}

/** Error text for an intention, or null when it can be saved (empty is allowed). */
export function intentionError(raw: string | null | undefined): string | null {
  const t = normaliseIntention(raw);
  return t.length > INTENTION_MAX ? `Use at most ${INTENTION_MAX} characters (now ${t.length}).` : null;
}

/**
 * The pre-fill for a task from its checklists' defaults: one checklist -> its text; several -> the distinct texts in
 * order, separated by a blank line; capped at INTENTION_MAX at a line end when possible.
 */
export function joinIntentions(texts: ReadonlyArray<string | null | undefined>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const t of texts) {
    const n = normaliseIntention(t);
    const key = n.toLowerCase().replace(/\s+/g, " ");
    if (!n || seen.has(key)) continue;
    seen.add(key);
    parts.push(n);
  }
  const all = parts.join("\n\n");
  if (all.length <= INTENTION_MAX) return all;
  const cut = all.slice(0, INTENTION_MAX);
  const nl = cut.lastIndexOf("\n");
  return (nl > INTENTION_MAX * 0.6 ? cut.slice(0, nl) : cut).trim();
}

/** The checklist default for a chosen checklist id ("" when none). */
export function checklistIntention(checklists: ReadonlyArray<{ id: string; intention?: string | null }>, checklistId: string): string {
  return joinIntentions([checklists.find((c) => c.id === checklistId)?.intention]);
}

// ---------------------------------------------------------------------
// Gap checklist (docs/17 E + D84): per task with an intention, advisory only
// ---------------------------------------------------------------------
export type IntentionGapTask = { id: string; title: string; status: string; intention: string | null };
/** One citable file of the case: its task, and the newest LLM verdict (null: none yet / labelled before label-v6). */
export type IntentionGapFile = { taskId: string | null; hasAiLabel: boolean; answered: IntentionVerdict | null; note: string | null };

export type IntentionGap = {
  taskId: string;
  taskTitle: string;
  /** no_files: nothing received yet; waiting: files still waiting for the AI; unanswered: no file answers it. */
  kind: "no_files" | "waiting" | "unanswered";
  waiting: number;
  /** Notes of the files that answer partly or not at all (partly first, at most 3). */
  notes: string[];
};

/**
 * Tasks (not cancelled) whose intention is not answered yet. A task is fine as soon as one of its files says `yes`.
 * `files` must be the citable files only (the caller applies the exclusions: withdrawn, not relevant, deleted).
 */
export function intentionGaps(tasks: IntentionGapTask[], files: IntentionGapFile[]): IntentionGap[] {
  const out: IntentionGap[] = [];
  for (const t of tasks) {
    if (t.status === "cancelled" || !normaliseIntention(t.intention)) continue;
    const own = files.filter((f) => f.taskId === t.id);
    if (own.some((f) => f.answered === "yes")) continue;
    const waiting = own.filter((f) => !f.hasAiLabel).length;
    const notes = own
      .filter((f) => (f.answered === "partly" || f.answered === "no") && f.note)
      .sort((a, b) => (a.answered === b.answered ? 0 : a.answered === "partly" ? -1 : 1))
      .map((f) => f.note as string)
      .slice(0, 3);
    const kind = own.length === 0 ? "no_files" : waiting > 0 && notes.length === 0 ? "waiting" : "unanswered";
    out.push({ taskId: t.id, taskTitle: t.title, kind, waiting, notes });
  }
  return out;
}

/** One gap line in plain words. */
export function intentionGapLabel(g: IntentionGap): string {
  if (g.kind === "no_files") return `${g.taskTitle}: no file yet for what the task asked`;
  if (g.kind === "waiting") return `${g.taskTitle}: ${g.waiting === 1 ? "1 file is" : `${g.waiting} files are`} still being checked by the AI`;
  return `${g.taskTitle}: no file answers what the task asked`;
}
