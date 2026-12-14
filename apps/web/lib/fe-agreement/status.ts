/**
 * D85 field executive joining agreement: status of an FE (public.v_fe_onboarding_status) → what the reviewer
 * (admin / orchestrator) sees: the list group and label, and the step of the detail page. Pure, unit-tested.
 * docs/22-fe-agreement.md "States", "Screens → Web".
 */

export const FE_STATUSES = ["cards_needed", "cards_review", "details_needed", "awaiting_signed_copy", "signed_review", "active"] as const;
export type FeStatus = (typeof FE_STATUSES)[number];
export const isFeStatus = (v: unknown): v is FeStatus => typeof v === "string" && (FE_STATUSES as readonly string[]).includes(v);

/** Statuses where the next move is the reviewer's (the sidebar count and the list's first group). */
export const REVIEWER_STATUSES: readonly FeStatus[] = ["cards_review", "details_needed", "signed_review"];

export type ListGroup = "yours" | "fe" | "signed";

export const STATUS_INFO: Record<FeStatus, { label: string; group: ListGroup; tone: "warning" | "neutral" | "success" | "info" }> = {
  cards_review: { label: "Cards to check", group: "yours", tone: "warning" },
  details_needed: { label: "Agreement to make", group: "yours", tone: "warning" },
  signed_review: { label: "Signed copy to check", group: "yours", tone: "warning" },
  cards_needed: { label: "Waiting for ID cards", group: "fe", tone: "neutral" },
  awaiting_signed_copy: { label: "Waiting for the signed copy", group: "fe", tone: "info" },
  active: { label: "Agreement signed", group: "signed", tone: "success" },
};

export const GROUP_TITLES: Record<ListGroup, string> = {
  yours: "Waiting for you",
  fe: "Waiting for the field executive",
  signed: "Signed",
};

export type ListRow = { user_id: string; full_name: string; status: FeStatus; updated_at: string | null };

/**
 * The list in the reviewer's order: their own work first (oldest first: it has waited longest), then what waits
 * for the FE (oldest first), then the signed ones (newest first). Groups without rows are left out.
 */
export function groupRows(rows: ListRow[]): { group: ListGroup; title: string; rows: ListRow[] }[] {
  const t = (r: ListRow) => (r.updated_at ? Date.parse(r.updated_at) : 0);
  const by = (g: ListGroup) => rows.filter((r) => STATUS_INFO[r.status].group === g);
  const out: { group: ListGroup; title: string; rows: ListRow[] }[] = [];
  const order = (a: ListRow, b: ListRow) =>
    REVIEWER_STATUSES.indexOf(a.status) - REVIEWER_STATUSES.indexOf(b.status) || t(a) - t(b) || a.full_name.localeCompare(b.full_name);
  const yours = by("yours").sort(order);
  const fe = by("fe").sort((a, b) => t(a) - t(b) || a.full_name.localeCompare(b.full_name));
  const signed = by("signed").sort((a, b) => t(b) - t(a) || a.full_name.localeCompare(b.full_name));
  if (yours.length) out.push({ group: "yours", title: GROUP_TITLES.yours, rows: yours });
  if (fe.length) out.push({ group: "fe", title: GROUP_TITLES.fe, rows: fe });
  if (signed.length) out.push({ group: "signed", title: GROUP_TITLES.signed, rows: signed });
  return out;
}

/** Steps of the detail page, in order. `done` = the agreement is signed (nothing left to do). */
export const STEPS = ["cards", "details", "agreement", "signed"] as const;
export type Step = (typeof STEPS)[number] | "done";

export const STEP_TITLES: Record<(typeof STEPS)[number], string> = {
  cards: "ID cards",
  details: "Details",
  agreement: "Agreement",
  signed: "Signed copy",
};

/**
 * The step the detail page opens on.
 * - cards_needed / cards_review → cards
 * - details_needed → details while no confirmed details exist (or the reviewer asked to correct them), else
 *   agreement (generate, or release one already made)
 * - awaiting_signed_copy / signed_review → signed (details, when the reviewer corrects them for a new version)
 * - active → done
 */
export function currentStep(input: { status: FeStatus; hasDetails: boolean; editDetails?: boolean }): Step {
  switch (input.status) {
    case "cards_needed":
    case "cards_review":
      return "cards";
    case "details_needed":
      return !input.hasDetails || input.editDetails ? "details" : "agreement";
    case "awaiting_signed_copy":
      return input.editDetails && input.hasDetails ? "details" : "signed";
    case "signed_review":
      return "signed";
    case "active":
      return "done";
  }
}

/** Stepper state of each step for the current one. */
export function stepStates(current: Step): Record<(typeof STEPS)[number], "done" | "current" | "upcoming"> {
  const at = current === "done" ? STEPS.length : STEPS.indexOf(current);
  return Object.fromEntries(STEPS.map((s, i) => [s, i < at ? "done" : i === at ? "current" : "upcoming"])) as Record<
    (typeof STEPS)[number],
    "done" | "current" | "upcoming"
  >;
}

// ---------------------------------------------------------------------------------------------
// Cards

export const CARD_KINDS = ["aadhaar_front", "aadhaar_back", "pan"] as const;
export type CardKind = (typeof CARD_KINDS)[number];
export const CARD_TITLES: Record<CardKind, string> = { aadhaar_front: "Aadhaar front", aadhaar_back: "Aadhaar back", pan: "PAN card" };

export type CardPhoto = {
  id: string;
  kind: CardKind;
  created_at: string;
  decision: "accepted" | "ask_again" | null;
  reason: string | null;
  reviewed_at: string | null;
};

/**
 * Per kind: the current photo (the newest that was not asked again, as the database defines it), the newest
 * asked-again photo when no current one exists (its reason is what the FE was told), and the earlier photos.
 */
export function cardSlots<T extends CardPhoto>(photos: T[]): Record<CardKind, { current: T | null; lastAsked: T | null; earlier: T[] }> {
  const out = {} as Record<CardKind, { current: T | null; lastAsked: T | null; earlier: T[] }>;
  for (const kind of CARD_KINDS) {
    const mine = photos.filter((p) => p.kind === kind).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const current = mine.find((p) => p.decision !== "ask_again") ?? null;
    const lastAsked = current ? null : (mine.find((p) => p.decision === "ask_again") ?? null);
    out[kind] = { current, lastAsked, earlier: mine.filter((p) => p !== current) };
  }
  return out;
}

/** What a card slot says: "To check", "Accepted", "Asked again" (waiting for a new photo) or "Not sent yet". */
export function cardState(slot: { current: CardPhoto | null; lastAsked: CardPhoto | null }): "to_check" | "accepted" | "asked_again" | "missing" {
  if (slot.current) return slot.current.decision === "accepted" ? "accepted" : "to_check";
  return slot.lastAsked ? "asked_again" : "missing";
}

// ---------------------------------------------------------------------------------------------
// Signed copies

export type CopyLike = {
  source: "page_photos" | "scanned_pdf" | "office_upload";
  finished_at: string | null;
  r2_key: string | null;
  review_decision: "accepted" | "ask_again" | null;
};

/** A copy waiting for review, and whether it can be accepted yet (a page-photo copy needs its compiled PDF). */
export function copyReviewState(c: CopyLike, job: { status: string; error: string | null } | null): "accept_ready" | "compiling" | "compile_failed" | "unfinished" | "reviewed" {
  if (c.review_decision) return "reviewed";
  if (!c.finished_at) return "unfinished";
  if (c.r2_key) return "accept_ready";
  if (job && (job.status === "failed" || job.status === "skipped")) return "compile_failed";
  return "compiling";
}

export const SOURCE_LABELS: Record<CopyLike["source"], string> = {
  page_photos: "Page photos from the app",
  scanned_pdf: "Scanned PDF from the app",
  office_upload: "Uploaded at the office",
};
