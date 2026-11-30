/**
 * D71 review of AI pre-fills in the report workspace (docs/17 "Draft pre-fill and review", brief docs/19 §D71):
 * which boxes still hold "AI draft · not reviewed" text, what a box's marker says while the office types, which boxes
 * "Clear unreviewed AI text" may empty, and the "Draft ready" line. Pure; tested in lib/report-review.test.ts.
 */
import { sameValue, type DraftOutput, type DraftRef, type FieldMeta } from "./report-draft";

/** One box holding an unreviewed, unedited AI draft pre-fill (public.case_unreviewed_ai_fields, plus its sources). */
export type UnreviewedItem = {
  fieldKey: string;
  sectionKey: string;
  draftId: string;
  /** Evidence ids the AI cited for this text (case_field_values.source_ref.assist.refs). */
  refs: string[];
};

/** The server's list minus the boxes marked reviewed in this page session (optimistic). */
export function pendingReview(items: UnreviewedItem[], reviewedHere: ReadonlySet<string>): UnreviewedItem[] {
  return items.filter((i) => !reviewedHere.has(i.fieldKey));
}

/** Unreviewed boxes per section key (section nav dots, the section's review line). */
export function reviewCountsBySection(items: UnreviewedItem[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[i.sectionKey] = (out[i.sectionKey] ?? 0) + 1;
  return out;
}

/** The first unreviewed box in template order (the gap line and "Review next" jump there). */
export function firstUnreviewed(items: UnreviewedItem[], sectionOrder: string[], fieldOrder: string[]): UnreviewedItem | null {
  if (!items.length) return null;
  const s = (k: string) => {
    const i = sectionOrder.indexOf(k);
    return i < 0 ? 1e9 : i;
  };
  const f = (k: string) => {
    const i = fieldOrder.indexOf(k);
    return i < 0 ? 1e9 : i;
  };
  return [...items].sort((a, b) => s(a.sectionKey) - s(b.sectionKey) || f(a.fieldKey) - f(b.fieldKey))[0];
}

/** What a box's marker shows. `live` = the form's value now (null = cannot tell, e.g. multi-choice). */
export type MarkerState = "none" | "unreviewed" | "edited";

/**
 * "unreviewed" while the box still holds the AI text as saved; "edited" as soon as the office changes it in the form
 * (on save it becomes their text, D62, and the marker goes); "none" for boxes that are not unreviewed AI text.
 */
export function markerState(unreviewed: boolean, type: string, saved: string, live: string | null): MarkerState {
  if (!unreviewed) return "none";
  if (live !== null && !sameValue(type, live, saved)) return "edited";
  return "unreviewed";
}

/**
 * "Clear unreviewed AI text": the section's boxes that still hold the unreviewed AI text exactly as saved. A box the
 * office typed into (even unsaved) or marked reviewed is left alone; a box whose live value cannot be read counts as
 * unchanged (the saved value decides). The claim number is never cleared (it cannot be empty).
 */
export function clearableKeys(
  sectionFields: { key: string; type: string; value: string }[],
  unreviewed: ReadonlySet<string>,
  getLive: (key: string, type: string) => string | null,
): string[] {
  return sectionFields
    .filter((f) => unreviewed.has(f.key) && f.key !== "insurer_claim_no" && f.value.trim() !== "")
    .filter((f) => {
      const live = getLive(f.key, f.type);
      return live === null || sameValue(f.type, live, f.value);
    })
    .map((f) => f.key);
}

/**
 * What the pre-fill did when a draft finished, from the values the page held just before: boxes that were empty get
 * the AI value (`filled`); boxes with other text keep it and get a suggestion beside them (`beside`).
 */
export function draftReadyCounts(output: DraftOutput | null, fields: FieldMeta[], values: Record<string, string>): { filled: number; beside: number } {
  if (!output) return { filled: 0, beside: 0 };
  const types = new Map(fields.map((f) => [f.key, f.type]));
  let filled = 0;
  let beside = 0;
  for (const f of output.fields) {
    const type = types.get(f.key);
    if (!type || !f.value.trim()) continue;
    const cur = values[f.key] ?? "";
    const empty = cur.trim() === "" || (type === "multi_choice" && cur.replace(/\s/g, "") === "[]");
    if (empty) {
      if (f.key !== "insurer_claim_no") filled += 1;
    } else if (!sameValue(type, cur, f.value)) beside += 1;
  }
  return { filled, beside };
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** "Draft ready — 12 boxes filled, 3 suggestions beside your text." (+ a hint when the open section has unsaved typing). */
export function draftReadyMessage(c: { filled: number; beside: number }, unsavedHere: boolean): string {
  const parts = [
    c.filled ? `${n(c.filled, "box", "boxes")} filled` : "no empty boxes to fill",
    c.beside ? `${n(c.beside, "suggestion", "suggestions")} beside your text` : null,
  ].filter(Boolean);
  const head = `Draft ready — ${parts.join(", ")}.`;
  return unsavedHere && c.filled ? `${head} Save this section to see the filled boxes.` : head;
}

/**
 * Source chips of an AI box: the draft's own refs (handle + label) when the page still has that draft's output, else
 * the evidence ids stored with the value, named by the file's first label. Only files the page loaded.
 */
export function chipRefs(
  evidenceIds: string[],
  draftRefs: DraftRef[] | null,
  files: ReadonlyMap<string, { labels?: { name: string }[]; name?: string }>,
): DraftRef[] {
  if (draftRefs && draftRefs.length) return draftRefs.filter((r) => files.has(r.evidenceId));
  const seen = new Set<string>();
  return evidenceIds.flatMap((id) => {
    const f = files.get(id);
    if (!f || seen.has(id)) return [];
    seen.add(id);
    return [{ handle: "", evidenceId: id, label: f.labels?.[0]?.name ?? f.name ?? "" }];
  });
}

/** `source_ref.assist.refs` of a stored value (evidence ids); [] for anything else. */
export function assistRefIds(sourceRef: unknown): string[] {
  const a = (sourceRef as { assist?: { refs?: unknown } } | null)?.assist;
  const refs = a && typeof a === "object" ? a.refs : null;
  return Array.isArray(refs) ? refs.filter((r): r is string => typeof r === "string").slice(0, 50) : [];
}

/** A place that needs the office: an unreviewed AI box or a suggestion beside their text. */
export type ReviewStop = { sectionKey: string; fieldKey: string };

/**
 * The stop after (section, field) in template order, wrapping round; from no field: the first stop in or after the
 * open section. null when nothing is left. "Next to review" walks unreviewed boxes and suggestions together.
 */
export function nextStop(
  stops: ReviewStop[],
  sectionOrder: string[],
  fieldOrder: string[],
  from: { section: string | null; field: string | null },
): ReviewStop | null {
  const seen = new Set<string>();
  const uniq = stops.filter((s) => !seen.has(s.fieldKey) && !!seen.add(s.fieldKey));
  if (!uniq.length) return null;
  const rank = (k: string, order: string[]) => {
    const i = order.indexOf(k);
    return i < 0 ? 1e9 : i;
  };
  const sorted = [...uniq].sort((a, b) => rank(a.sectionKey, sectionOrder) - rank(b.sectionKey, sectionOrder) || rank(a.fieldKey, fieldOrder) - rank(b.fieldKey, fieldOrder));
  if (from.field) {
    const at = rank(from.field, fieldOrder);
    return sorted.find((s) => rank(s.fieldKey, fieldOrder) > at) ?? sorted[0];
  }
  if (from.section) {
    const here = rank(from.section, sectionOrder);
    return sorted.find((s) => rank(s.sectionKey, sectionOrder) >= here) ?? sorted[0];
  }
  return sorted[0];
}
