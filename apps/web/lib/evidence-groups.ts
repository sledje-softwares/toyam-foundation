/**
 * Supporting photos grouped by meaning (docs/17 "Supporting photos"): the case Evidence tab and the report's
 * "Files for this section" panel group files by evidence category in the template's order, show the checklist's
 * required categories that have no file yet, stack near-duplicates (same normalised file-name stem inside a category)
 * and fold "not relevant" / unlabelled files at the end. Pure helpers: no React, no server imports.
 */
import { isPersonLabel, primaryLabel, type EvidenceItem } from "@/lib/evidence-item";
import type { Enums } from "@/lib/database.types";

export type CategoryRef = { id: string; name: string };

/** A label below this confidence (AI / rules only) asks the office to check it. */
export const LOW_CONFIDENCE = 0.7;

/** Fields the grouping reads (EvidenceItem and the report panel's PanelFile both have them). */
export type GroupableItem = Pick<EvidenceItem, "id" | "type" | "name" | "source" | "server_received_at" | "relevance" | "labels" | "withdrawn">;

// ---------------------------------------------------------------------
// Exceptions shown on a tile
// ---------------------------------------------------------------------
/** The primary label was set by AI or a rule with a confidence below 70 %: show "Check label". */
export function needsLabelCheck(f: Pick<EvidenceItem, "labels">): boolean {
  const p = primaryLabel(f.labels);
  return !!p && !isPersonLabel(p.source) && p.confidence !== null && p.confidence < LOW_CONFIDENCE;
}

/** The section match score only when it is low (report panel): whole percent, else null. */
export function lowMatchPercent(score: number | null | undefined): number | null {
  if (score === null || score === undefined || score >= LOW_CONFIDENCE) return null;
  return Math.round(Math.max(0, score) * 100);
}

// ---------------------------------------------------------------------
// Near-duplicates
// ---------------------------------------------------------------------
/**
 * The file name reduced to what a person would call "the same picture": no extension, lower case, without a trailing
 * copy counter ("Chassis(3).png", "chassis (1).PNG", "Chassis - Copy.png", "chassis copy 2.png" → "chassis"),
 * separators collapsed. Camera serials ("IMG_9912") are kept: two different shots must not merge. "" for no name.
 */
export function fileStem(name: string | null | undefined): string {
  let s = (name ?? "").trim().toLowerCase();
  s = s.replace(/\.[a-z0-9]{1,5}$/i, "");
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s
      .replace(/\s*\(\d{1,3}\)$/, "") // "(3)"
      .replace(/(^|[\s_-]+)\(?copy(\s*\d{1,3})?\)?$/, "") // " - Copy", "_copy", " copy 2", "(copy)"
      .trim();
    if (s === before) break;
  }
  return s.replace(/[\s_.-]+/g, " ").trim();
}

/** One tile: the newest file of a stem (lead) and its near-duplicates (rest), in list order. */
export type Stack<E> = { key: string; lead: E; rest: E[] };

/**
 * Stacks files with the same non-empty stem; the order of first appearance is kept (lead = first in the list, so the
 * newest when the list is newest first). Notes and files without a name never stack.
 */
export function stackNearDuplicates<E extends Pick<GroupableItem, "id" | "name" | "type">>(items: readonly E[]): Stack<E>[] {
  const out: Stack<E>[] = [];
  const byStem = new Map<string, Stack<E>>();
  for (const it of items) {
    const stem = it.type === "note" ? "" : fileStem(it.name);
    const existing = stem ? byStem.get(stem) : undefined;
    if (existing) {
      existing.rest.push(it);
      continue;
    }
    const s: Stack<E> = { key: stem ? `stem:${stem}` : `id:${it.id}`, lead: it, rest: [] };
    out.push(s);
    if (stem) byStem.set(stem, s);
  }
  return out;
}

/** Files of stacks in display order, expanding only the stacks whose key is in `expanded`. */
export function visibleFiles<E>(stacks: readonly Stack<E>[], expanded: ReadonlySet<string> = new Set()): E[] {
  return stacks.flatMap((s) => (expanded.has(s.key) ? [s.lead, ...s.rest] : [s.lead]));
}

// ---------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------
export type FromFilter = "all" | "field" | "shared" | "email" | "office";
export type ShowFilter = "all" | "relevant" | "not_relevant";
export type ViewMode = "grid" | "list";

const FROM: Record<Exclude<FromFilter, "all">, Enums<"capture_source">[]> = {
  field: ["camera", "gallery"],
  shared: ["share"],
  email: ["email_attachment"],
  office: ["web_upload"],
};

export const FROM_LABELS: Record<FromFilter, string> = { all: "All", field: "Field", shared: "Shared", email: "Insurer email", office: "Office upload" };
export const SHOW_LABELS: Record<ShowFilter, string> = { all: "All", relevant: "Relevant", not_relevant: "Not relevant" };

export function parseFrom(v: string | null | undefined): FromFilter {
  return v === "field" || v === "shared" || v === "email" || v === "office" ? v : "all";
}
export function parseShow(v: string | null | undefined): ShowFilter {
  return v === "relevant" || v === "not_relevant" ? v : "all";
}
export function parseView(v: string | null | undefined): ViewMode {
  return v === "list" ? "list" : "grid";
}

/** "From" options worth offering: All plus the sources that occur in the files (no empty choices). */
export function fromOptions(items: readonly Pick<GroupableItem, "source">[]): FromFilter[] {
  const present = new Set(items.map((i) => i.source));
  return ["all", ...(Object.keys(FROM) as Exclude<FromFilter, "all">[]).filter((k) => FROM[k].some((s) => present.has(s)))];
}

/** Withdrawn or marked not relevant: out of "Relevant", the only thing in "Not relevant". */
export const isSetAside = (f: Pick<GroupableItem, "relevance" | "withdrawn">) => f.relevance === "not_relevant" || Boolean(f.withdrawn);

export function filterEvidence<E extends GroupableItem>(items: readonly E[], from: FromFilter, show: ShowFilter): E[] {
  return items.filter((f) => {
    if (from !== "all" && !FROM[from].includes(f.source)) return false;
    if (show === "relevant") return !isSetAside(f);
    if (show === "not_relevant") return isSetAside(f);
    return true;
  });
}

// ---------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------
export type GroupKind = "category" | "other_match" | "notes" | "unlabelled" | "not_relevant" | "withdrawn";

export type EvidenceGroupModel<E> = {
  key: string;
  title: string;
  kind: GroupKind;
  /** Newest first. */
  items: E[];
  /** Folded by default (not relevant, withdrawn; the report panel's other matches). */
  folded: boolean;
  /** The tiles show their label (the group title is not the label). */
  showLabels: boolean;
};

const newestFirst = <E extends Pick<GroupableItem, "server_received_at">>(a: E, b: E) =>
  a.server_received_at < b.server_received_at ? 1 : a.server_received_at > b.server_received_at ? -1 : 0;

/** Category ids in order, first occurrence wins (template order: sections, then checklist). */
export function orderedCategories(...lists: readonly (readonly CategoryRef[])[]): CategoryRef[] {
  const seen = new Set<string>();
  const out: CategoryRef[] = [];
  for (const l of lists)
    for (const c of l)
      if (!seen.has(c.id)) {
        seen.add(c.id);
        out.push(c);
      }
  return out;
}

/**
 * Required categories with no usable file (relevant, not withdrawn, any active label in the category), in the
 * required list's order.
 */
export function missingCategories(items: readonly GroupableItem[], required: readonly CategoryRef[]): CategoryRef[] {
  const have = new Set<string>();
  for (const f of items) if (!isSetAside(f)) for (const l of f.labels) have.add(l.categoryId);
  return orderedCategories(required).filter((c) => !have.has(c.id));
}

/**
 * The case Evidence tab: one group per primary-label category (template order first, then the rest by name), then
 * notes, unlabelled, and, folded, not relevant and withdrawn. `foldSetAside: false` (the "Not relevant" view) groups
 * set-aside files by category like the others.
 */
export function caseEvidenceGroups<E extends GroupableItem>(items: readonly E[], order: readonly CategoryRef[], opts: { foldSetAside?: boolean } = {}): EvidenceGroupModel<E>[] {
  const fold = opts.foldSetAside ?? true;
  const rank = new Map(order.map((c, i) => [c.id, i]));
  const cats = new Map<string, EvidenceGroupModel<E>>();
  const notes: E[] = [];
  const unlabelled: E[] = [];
  const notRelevant: E[] = [];
  const withdrawn: E[] = [];
  for (const f of items) {
    if (fold && f.withdrawn) withdrawn.push(f);
    else if (fold && f.relevance === "not_relevant") notRelevant.push(f);
    else if (f.type === "note") notes.push(f);
    else {
      const p = primaryLabel(f.labels);
      if (!p) unlabelled.push(f);
      else {
        let g = cats.get(p.categoryId);
        if (!g) cats.set(p.categoryId, (g = { key: `cat:${p.categoryId}`, title: order.find((c) => c.id === p.categoryId)?.name ?? p.name, kind: "category", items: [], folded: false, showLabels: false }));
        g.items.push(f);
      }
    }
  }
  const catGroups = [...cats.entries()]
    .sort(([a, ga], [b, gb]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || ga.title.localeCompare(gb.title))
    .map(([, g]) => g);
  const tail = (key: string, title: string, kind: GroupKind, list: E[], folded: boolean, showLabels: boolean): EvidenceGroupModel<E>[] =>
    list.length ? [{ key, title, kind, items: list, folded, showLabels }] : [];
  const out = [
    ...catGroups,
    ...tail("notes", "Notes", "notes", notes, false, false),
    ...tail("unlabelled", "Not labelled", "unlabelled", unlabelled, false, false),
    ...tail("not_relevant", "Not relevant", "not_relevant", notRelevant, true, true),
    ...tail("withdrawn", "Withdrawn", "withdrawn", withdrawn, true, true),
  ];
  for (const g of out) g.items.sort(newestFirst);
  return out;
}

/**
 * The report panel: matched files grouped by the first of the section's categories they carry (section order); files
 * placed by a field match only go to "Other matches"; then unlabelled; then, folded, other matches (weaker) and not
 * relevant. The panel's own
 * order inside each list (best match first) is kept. `empty`: section categories with no file, for a quiet slot.
 */
export function panelEvidenceGroups<E extends GroupableItem>(
  panel: { matched: readonly E[]; unlabelled: readonly E[]; notRelevant: readonly E[] },
  categories: readonly CategoryRef[],
): { groups: EvidenceGroupModel<E>[]; empty: CategoryRef[] } {
  const byCat = new Map<string, E[]>(categories.map((c) => [c.id, []]));
  const other: E[] = [];
  for (const f of panel.matched) {
    const ids = new Set(f.labels.map((l) => l.categoryId));
    const cat = categories.find((c) => ids.has(c.id));
    if (cat) byCat.get(cat.id)!.push(f);
    else other.push(f);
  }
  const groups: EvidenceGroupModel<E>[] = [];
  for (const c of categories) {
    const list = byCat.get(c.id)!;
    if (list.length) groups.push({ key: `cat:${c.id}`, title: c.name, kind: "category", items: list, folded: false, showLabels: false });
  }
  if (panel.unlabelled.length) groups.push({ key: "unlabelled", title: "Not labelled", kind: "unlabelled", items: [...panel.unlabelled], folded: false, showLabels: false });
  // Weaker matches (field match only): folded behind their count, like "Not relevant".
  if (other.length) groups.push({ key: "other_match", title: "Other matches", kind: "other_match", items: other, folded: true, showLabels: true });
  if (panel.notRelevant.length) groups.push({ key: "not_relevant", title: "Not relevant", kind: "not_relevant", items: [...panel.notRelevant], folded: true, showLabels: true });
  return { groups, empty: categories.filter((c) => byCat.get(c.id)!.length === 0) };
}

// ---------------------------------------------------------------------
// Flowing layout (case Evidence tab, grid view)
// ---------------------------------------------------------------------
/**
 * The Evidence tab packs small groups side by side: the groups sit in one grid of tile columns (more columns as the
 * container widens: 2 on a phone, 6 at a 1440 px desktop) and each group spans as many columns as it shows tiles, so
 * "Driving licence · 1" and "FIR · 1" share a row. A group with at least a row's worth of tiles spans the full row and
 * wraps inside it (its tiles use the same columns through subgrid). Below 32rem every group takes the full row (one
 * column of groups on phones). Order stays the template's: no dense packing. No row gap: each group spans two rows
 * (heading, tiles) and spaces itself, so neighbours' tiles line up under headings of different heights.
 */
export const FLOW_GRID = "grid grid-cols-2 gap-x-2 @lg:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5 @5xl:grid-cols-6 @7xl:grid-cols-7 lg:gap-x-3";

// Literal class names (Tailwind reads them from this file). Index = tiles shown; a span never exceeds the columns at
// that width, since the narrower containers keep col-span-full.
const FLOW_SPAN = [
  "col-span-full",
  "col-span-full @lg:col-span-1",
  "col-span-full @lg:col-span-2",
  "col-span-full @lg:col-span-3",
  "col-span-full @2xl:col-span-4",
  "col-span-full @4xl:col-span-5",
  "col-span-full @5xl:col-span-6",
] as const;

/** The column span of a group showing `tiles` tiles in FLOW_GRID (full row from 7 tiles, the widest row). */
export function flowSpan(tiles: number): string {
  return FLOW_SPAN[Math.max(0, Math.floor(tiles))] ?? "col-span-full";
}
