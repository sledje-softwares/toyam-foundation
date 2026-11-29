/**
 * Case page (header, Overview, Thread; docs/17-web-design-review.md "Case page"): pure helpers that decide what is
 * shown once and where. No React, no Next, no Supabase, so they are unit-tested.
 */
import type { Tone } from "@/components/ui/badge";
import type { DueState, IntakeFieldRow } from "./cases";
import { formatDate } from "./format";

/** Template keys the case header already shows (claim no., insured name) or the referral brief carries. */
export const INSURED_KEY = "insured_name";
export const CLAIM_KEY = "insurer_claim_no";
export const POINTS_KEY = "investigation_points";
const SHOWN_ELSEWHERE = new Set([INSURED_KEY, CLAIM_KEY, POINTS_KEY]);

// ---------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------
/**
 * The due date on the header's facts line. On track: "Due 5 Dec 2026 (in 5 d)", no badge. Soon / overdue: the date
 * on the line and an amber / red badge with the countdown next to the title. Finished cases have no due date to watch.
 */
export function dueFact(dueAt: string | null | undefined, due: DueState): { text: string; badge: { tone: Tone; label: string } | null } | null {
  if (due.kind === "done" || due.kind === "none" || !dueAt) return null;
  const date = `Due ${formatDate(dueAt)}`;
  if (due.kind === "on_track") return { text: `${date} (${due.label.replace(/^Due /, "")})`, badge: null };
  return { text: date, badge: { tone: due.tone, label: due.label } };
}

// ---------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------
export type DetailField = { key: string; label: string; value: string | null; source: string | null };
export type DetailSection = { title: string | null; fields: DetailField[] };

export type OverviewDetails = {
  /** "Red flags / points to address" (template label) when the intake filled it. */
  points: { label: string; value: string } | null;
  /** Intake fields in template order, grouped by section, without what the header / referral brief show. */
  sections: DetailSection[];
  /** Fields with no value (hidden behind "Show empty fields"). */
  emptyCount: number;
};

/** Splits the template's intake fields into the referral brief's points and the deduplicated Details sections. */
export function overviewDetails(rows: readonly IntakeFieldRow[]): OverviewDetails {
  const pointsRow = rows.find((r) => r.key === POINTS_KEY);
  const sections: DetailSection[] = [];
  let emptyCount = 0;
  for (const r of rows) {
    if (SHOWN_ELSEWHERE.has(r.key)) continue;
    const last = sections[sections.length - 1];
    const field = { key: r.key, label: r.label, value: r.value, source: r.source };
    if (last && last.title === r.section) last.fields.push(field);
    else sections.push({ title: r.section, fields: [field] });
    if (r.value === null) emptyCount += 1;
  }
  return {
    points: pointsRow?.value ? { label: pointsRow.label, value: pointsRow.value } : null,
    sections,
    emptyCount,
  };
}

/**
 * Where a value came from, shown only when it matters (principle 5): values typed by staff or parsed from the
 * insurer's email are the normal case and carry no marker.
 */
export function sourceMarker(source: string | null): string | null {
  if (source === "llm") return "AI";
  if (source === "suggestion") return "From a file";
  return null;
}

// ---------------------------------------------------------------------
// Thread
// ---------------------------------------------------------------------
type ThreadRow = { id: string; kind: string; task: { title: string } | null };

/**
 * Messages that show their task name: the first of each run of messages on the same task (system lines do not break a
 * run, they name the task themselves). Requests always show their task.
 */
export function taskChipIds(messages: readonly ThreadRow[]): Set<string> {
  const ids = new Set<string>();
  let current: string | null = null;
  for (const m of messages) {
    if (m.kind === "system") continue;
    const title = m.task?.title ?? null;
    if (m.kind === "request") {
      if (title) ids.add(m.id);
      current = title;
      continue;
    }
    if (title && title !== current) ids.add(m.id);
    current = title;
  }
  return ids;
}
