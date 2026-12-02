/**
 * Checklist items chosen when assigning a task (D57). Pure: the form serialises its rows as JSON
 * (`items_json`), the server action validates them against the items of the chosen checklist and the active
 * evidence categories, and passes the result as `p_items` to create_field_task().
 */
import { isGuid } from "./tasks";

export const ITEM_MIN = 3;
export const ITEM_MAX = 200;
export const ITEMS_MAX = 60;

/** One entry of create_field_task(p_items). */
export type PayloadItem = {
  source_item_id: string | null;
  description: string;
  category_id: string | null;
  is_mandatory: boolean;
};

/** An item of a checklist template as the form offers it. */
export type ChecklistItemOption = {
  id: string;
  checklist_id: string;
  description: string;
  category_id: string | null;
  is_mandatory: boolean;
  is_extra: boolean;
};

export type CategoryOption = { id: string; name: string; in_template: boolean };

export type ItemErrors = {
  /** Message per entry, by its index in the submitted (payload) order. */
  rows: Record<number, string>;
  /** Message about the list as a whole. */
  list?: string;
};

export type ItemsContext = {
  /** The checklist chosen on the form ("" for none). */
  checklistId: string;
  /** Items of the chosen checklist (standard and extra), by id. */
  sourceIds: ReadonlySet<string>;
  /** Active evidence categories. */
  categoryIds: ReadonlySet<string>;
};

/** Parses `items_json`. Null when the field is absent (no item editor: the database copies the standard items). */
export function parseItemsField(raw: string | null | undefined): unknown[] | "invalid" | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v : "invalid";
  } catch {
    return "invalid";
  }
}

export function validateItems(raw: unknown[] | "invalid" | null, ctx: ItemsContext): { items: PayloadItem[] | null; errors: ItemErrors } {
  const errors: ItemErrors = { rows: {} };
  if (raw === null) return { items: null, errors };
  if (raw === "invalid") return { items: null, errors: { rows: {}, list: "The items could not be read. Reload the page and try again." } };
  if (raw.length > ITEMS_MAX) return { items: null, errors: { rows: {}, list: `A task can have at most ${ITEMS_MAX} items.` } };

  const out: PayloadItem[] = [];
  const seen = new Set<string>();
  raw.forEach((r, i) => {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const source = typeof o.source_item_id === "string" && o.source_item_id ? o.source_item_id : null;
    const description = typeof o.description === "string" ? o.description.trim() : "";
    const category = typeof o.category_id === "string" && o.category_id ? o.category_id : null;
    if (source !== null) {
      if (!isGuid(source) || !ctx.checklistId || !ctx.sourceIds.has(source)) errors.rows[i] = "This item is not on the chosen checklist. Reload the page and try again.";
      else if (seen.has(source)) errors.rows[i] = "This item is listed twice.";
      seen.add(source);
    }
    if (errors.rows[i] === undefined) {
      if (description.length < ITEM_MIN || description.length > ITEM_MAX) errors.rows[i] = `Describe the item in ${ITEM_MIN} to ${ITEM_MAX} characters.`;
      else if (category !== null && (!isGuid(category) || !ctx.categoryIds.has(category))) errors.rows[i] = "Choose an evidence category from the list, or none.";
      else if (typeof o.is_mandatory !== "boolean") errors.rows[i] = "Reload the page and try again.";
    }
    out.push({ source_item_id: source, description, category_id: category, is_mandatory: o.is_mandatory === true });
  });
  if (Object.keys(errors.rows).length > 0) {
    errors.list = "Check the items marked below.";
    return { items: null, errors };
  }
  return { items: out, errors };
}

/** "6 of 7 items · 1 extra · 2 from the mail · 1 custom" (`fromMail`: AI suggestions ticked as their own items, D77) */
export function itemSummary(c: { standardTotal: number; standardTicked: number; extraTicked: number; custom: number; fromMail?: number }): string {
  const parts = [`${c.standardTicked} of ${c.standardTotal} ${c.standardTotal === 1 ? "item" : "items"}`];
  if (c.extraTicked > 0) parts.push(`${c.extraTicked} extra`);
  if ((c.fromMail ?? 0) > 0) parts.push(`${c.fromMail} from the mail`);
  if (c.custom > 0) parts.push(`${c.custom} custom`);
  return parts.join(" · ");
}

/** Does a database message concern the item list (so it shows beside the items, not only in the banner)? */
export function isItemDbError(message: string): boolean {
  return /checklist item|checklist items|evidence category|\bitems?\b.*\bchecklist\b|at most \d+ items/i.test(message);
}
