/**
 * D77: field-work items the AI suggests from the insurer's mail (public.mail_field_suggestions, staff only). Pure: how
 * each suggestion is offered on the case page, on /tasks/new (ticked into the task being created) and on /tasks/[id]
 * (added to that task), and the links recorded after create_field_task(p_items). The database re-checks everything
 * (scope, undecided, same case, item already on the task).
 *
 * Nothing here adds or dismisses on its own (rule 5, D70): every decision is a click.
 */
import { isGuid } from "./tasks";

export type MailDecision = "added" | "dismissed";

/** The checklist item (standard or extra) a suggestion repeats, per the model. */
export type DuplicateOf = { id: string; description: string; is_extra: boolean; checklist_id: string };

export type MailSuggestion = {
  id: string;
  action: string;
  reason: string;
  category_id: string | null;
  category_name: string | null;
  duplicate_of: DuplicateOf | null;
  decision: MailDecision | null;
  /** Task it was added to (decision = added). */
  task_id: string | null;
  task_title: string | null;
  email_id: string;
  email_subject: string | null;
  email_received_at: string | null;
};

export type MailJobState = "none" | "pending" | "failed" | "done";

/**
 * One state for all the mail jobs of a case: pending while any is queued or running (without a model key jobs stay
 * queued, so the wording never promises a time), failed when one failed and none finished, done when one finished,
 * none when there is no job (case not from an insurer mail) or every job was skipped.
 */
export function mailJobState(jobs: readonly { status: string }[]): MailJobState {
  if (jobs.some((j) => j.status === "queued" || j.status === "running")) return "pending";
  if (jobs.some((j) => j.status === "done")) return "done";
  if (jobs.some((j) => j.status === "failed")) return "failed";
  return "none";
}

export const open = (s: MailSuggestion) => s.decision === null;

/** "2 added · 1 dismissed" (empty when nothing was decided). */
export function decidedSummary(suggestions: readonly MailSuggestion[]): string {
  const added = suggestions.filter((s) => s.decision === "added").length;
  const dismissed = suggestions.filter((s) => s.decision === "dismissed").length;
  return [added ? `${added} added` : "", dismissed ? `${dismissed} dismissed` : ""].filter(Boolean).join(" · ");
}

/** True when the suggestions came from more than one mail (then each row names its mail). */
export function fromSeveralMails(suggestions: readonly MailSuggestion[]): boolean {
  return new Set(suggestions.map((s) => s.email_id)).size > 1;
}

/** A checklist item on a task of the case, with the template item it was copied from. */
export type ItemOnTask = { task_id: string; task_title: string; source_template_item_id: string | null; description: string };

/**
 * Case page and /tasks/[id]: an open suggestion is either offered (Add / Dismiss) or already covered by an item copied
 * from the checklist item it repeats on one of the given tasks (Dismiss only; Add would be refused).
 */
export type OpenRow = { s: MailSuggestion; covered: { task_id: string; task_title: string; description: string } | null };

export function openRows(suggestions: readonly MailSuggestion[], itemsOnTasks: readonly ItemOnTask[]): OpenRow[] {
  const rows = suggestions.filter(open).map((s) => {
    const dup = s.duplicate_of?.id;
    const hit = dup ? itemsOnTasks.find((i) => i.source_template_item_id === dup) : undefined;
    return { s, covered: hit ? { task_id: hit.task_id, task_title: hit.task_title, description: hit.description } : null };
  });
  // Offered first (they need a decision), covered ones last.
  return [...rows.filter((r) => !r.covered), ...rows.filter((r) => r.covered)];
}

/** Item of the checklist chosen on /tasks/new, with whether it is ticked. */
export type PickedItem = { id: string; description: string; is_extra: boolean; checked: boolean };

/**
 * /tasks/new: how an open suggestion shows in the item editor.
 * - `custom`: its own item (ticking adds its text as a custom item; linked after create).
 * - `item`: it repeats an item of the chosen checklist that is not ticked (or an extra item): ticking it ticks that
 *   item, so the same thing is never offered twice. Extra items are linked after create; standard ones cannot be
 *   (link_mail_suggestions takes office / extra items), so the suggestion stays open.
 * - `on_checklist`: it repeats a ticked standard item: shown as "Already on the checklist", not offered.
 */
export type NewTaskRow =
  | { kind: "custom"; s: MailSuggestion }
  | { kind: "item"; s: MailSuggestion; item: PickedItem }
  | { kind: "on_checklist"; s: MailSuggestion; item: PickedItem };

export function newTaskRows(suggestions: readonly MailSuggestion[], chosenItems: readonly PickedItem[]): NewTaskRow[] {
  return suggestions.filter(open).map((s): NewTaskRow => {
    const item = s.duplicate_of ? chosenItems.find((i) => i.id === s.duplicate_of!.id) : undefined;
    if (!item) return { kind: "custom", s };
    if (!item.is_extra && item.checked) return { kind: "on_checklist", s, item };
    return { kind: "item", s, item };
  });
}

/** Key of a suggestion's own row in the item payload (custom kind). */
export const suggestionRowKey = (id: string) => `mail-${id}`;

/** A link sent with the form: the suggestion and the index of its entry in `items_json`. */
export type LinkRef = { suggestion_id: string; index: number };

/**
 * Links for the form: a suggestion's own (custom) entry, and every ticked extra item that suggestions map to.
 * `entries` are the payload rows in order (rowKey = checklist item id, custom key or suggestionRowKey).
 */
export function linkRefs(entries: readonly { rowKey: string }[], rows: readonly NewTaskRow[]): LinkRef[] {
  const out: LinkRef[] = [];
  entries.forEach((e, index) => {
    for (const r of rows) {
      if (r.kind === "custom" && e.rowKey === suggestionRowKey(r.s.id)) out.push({ suggestion_id: r.s.id, index });
      else if (r.kind === "item" && r.item.is_extra && e.rowKey === r.item.id) out.push({ suggestion_id: r.s.id, index });
    }
  });
  return out;
}

export const LINKS_MAX = 60;

/** Parses `mail_links_json` (the form's links). Bad input yields [] (the task is still created; nothing is linked). */
export function parseLinkRefs(raw: unknown, itemCount: number): LinkRef[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(v) || v.length > LINKS_MAX) return [];
  const out: LinkRef[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const id = typeof o.suggestion_id === "string" ? o.suggestion_id : "";
    const index = o.index;
    if (!isGuid(id) || seen.has(id) || typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= itemCount) continue;
    seen.add(id);
    out.push({ suggestion_id: id, index });
  }
  return out;
}

/**
 * After create_field_task(p_items): the item at payload index i is stored at position i + 1 (WITH ORDINALITY).
 * Only office / extra items can be linked (link_mail_suggestions refuses the rest), so others are dropped.
 */
export function resolveLinks(
  refs: readonly LinkRef[],
  items: readonly { id: string; position: number; origin: string }[],
): { suggestion_id: string; checklist_item_id: string }[] {
  const byPos = new Map(items.map((i) => [i.position, i]));
  return refs.flatMap((r) => {
    const item = byPos.get(r.index + 1);
    return item && (item.origin === "office" || item.origin === "extra") ? [{ suggestion_id: r.suggestion_id, checklist_item_id: item.id }] : [];
  });
}

/** "Field investigation · Farid Khan" for the task picker. */
export function taskOptionLabel(t: { title: string; assignee: string | null }): string {
  return t.assignee ? `${t.title} · ${t.assignee}` : t.title;
}
