/**
 * Task checklist editing (D57) on /tasks/[id]. Pure: labels, who may edit which item, form -> RPC arguments for
 *   public.add_task_checklist_item(p_task_id, p_description, p_category_id, p_is_mandatory, p_source_item_id)
 *   public.update_task_checklist_item(p_item_id, p_description, p_category_id, p_is_mandatory)
 *   public.remove_task_checklist_item(p_item_id)
 * The database re-checks everything (ownership, open task, text length, category in use, item has files).
 */
import { isGuid } from "./tasks";

export const ITEM_DESC_MIN = 3;
export const ITEM_DESC_MAX = 200;
export const MAX_ITEMS_PER_TASK = 60;

export type ItemOrigin = "template" | "extra" | "office" | "field" | string;

/** Badge text for items that did not come from the standard checklist; null for standard items. */
export function originLabel(
  origin: ItemOrigin,
  addedByName: string | null,
): string | null {
  if (origin === "field") return `Added by ${addedByName ?? "the operator"}`;
  if (origin === "extra") return "Extra";
  if (origin === "office") return "Custom";
  return null;
}

/** Why an item cannot be removed, or null when it can (mirrors private.checklist_item_in_use). */
export function removeBlockReason(i: {
  status: string;
  evidence_count: number | null;
}): string | null {
  if ((i.evidence_count ?? 0) > 0)
    return "This item already has files, so it cannot be removed.";
  if (i.status !== "pending")
    return "This item is already ticked, so it cannot be removed.";
  return null;
}

export type ItemFormValues = {
  description: string;
  category_id: string;
  is_mandatory: boolean;
};

export function readItemForm(
  fd: FormData,
): ItemFormValues & {
  item_id: string;
  task_id: string;
  source_item_id: string;
} {
  const s = (k: string) =>
    typeof fd.get(k) === "string" ? (fd.get(k) as string) : "";
  return {
    item_id: s("item_id"),
    task_id: s("task_id"),
    source_item_id: s("source_item_id"),
    description: s("description"),
    category_id: s("category_id"),
    // A checkbox is absent when off; the hidden "is_mandatory_present" marks that the control was on the form.
    is_mandatory: s("is_mandatory") === "on" || s("is_mandatory") === "true",
  };
}

export function validateItemValues(v: ItemFormValues): Record<string, string> {
  const errors: Record<string, string> = {};
  const d = v.description.trim();
  if (d.length < ITEM_DESC_MIN || d.length > ITEM_DESC_MAX) {
    errors.description = `Describe the item in ${ITEM_DESC_MIN} to ${ITEM_DESC_MAX} characters.`;
  }
  if (v.category_id && !isGuid(v.category_id))
    errors.category_id = "Choose an evidence category from the list.";
  return errors;
}

export type AddInput = {
  p_task_id: string;
  p_description: string;
  p_category_id?: string;
  p_is_mandatory: boolean;
  p_source_item_id?: string;
};

export function parseAddForm(fd: FormData): {
  errors: Record<string, string>;
  input: AddInput | null;
} {
  const v = readItemForm(fd);
  const errors = validateItemValues(v);
  if (!isGuid(v.task_id)) errors.task_id = "Reload the page and try again.";
  if (v.source_item_id && !isGuid(v.source_item_id))
    errors.source_item_id = "Choose an item from the list.";
  if (Object.keys(errors).length) return { errors, input: null };
  return {
    errors,
    input: {
      p_task_id: v.task_id,
      p_description: v.description.trim(),
      p_category_id: v.category_id || undefined,
      p_is_mandatory: v.is_mandatory,
      p_source_item_id: v.source_item_id || undefined,
    },
  };
}

export type UpdateInput = {
  p_item_id: string;
  p_description: string;
  p_category_id: string;
  p_is_mandatory: boolean;
};

export function parseUpdateForm(fd: FormData): {
  errors: Record<string, string>;
  input: UpdateInput | null;
} {
  const v = readItemForm(fd);
  const errors = validateItemValues(v);
  if (!isGuid(v.item_id)) errors.item_id = "Reload the page and try again.";
  if (Object.keys(errors).length) return { errors, input: null };
  return {
    errors,
    input: {
      p_item_id: v.item_id,
      p_description: v.description.trim(), // empty = no category: the RPC takes null (the generated type says string)
      p_category_id: (v.category_id || null) as string,
      p_is_mandatory: v.is_mandatory,
    },
  };
}

export type SourceItem = {
  id: string;
  description: string;
  category_id: string | null;
  is_mandatory: boolean;
  is_extra: boolean;
};

/** Template items not on the task yet: extra items first, then standard ones left out (position order inside each). */
export function availableSourceItems<
  T extends SourceItem & { position: number },
>(all: T[], onTaskSourceIds: Iterable<string | null>): T[] {
  const used = new Set(onTaskSourceIds);
  return all
    .filter((i) => !used.has(i.id))
    .sort(
      (a, b) =>
        Number(b.is_extra) - Number(a.is_extra) || a.position - b.position,
    );
}

export function atItemLimit(count: number): boolean {
  return count >= MAX_ITEMS_PER_TASK;
}
