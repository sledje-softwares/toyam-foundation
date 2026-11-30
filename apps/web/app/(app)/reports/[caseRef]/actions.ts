"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { getFileLinks, linkErrorMessage, linkKey } from "@/lib/evidence-view";
import { createClient } from "@/lib/supabase/server";
import {
  approvalModel,
  APPROVER_ROLES,
  conflictMessage,
  editLock,
  EDITOR_ROLES,
  INITIAL_SECTION_STATE,
  parseSaveResult,
  planSectionSave,
  readSectionForm,
  REQUESTER_ROLES,
  type ActionResult,
  type LinkResult,
  type MessageResult,
  type SectionState,
} from "@/lib/reports";
import { mapDbError } from "@/lib/validation/db-errors";
import {
  assistRefsFor,
  FORMAT_MAX_INPUT,
  isStaleAssistError,
  JUDGEMENT_NOTES_MAX,
  parseDraftReply,
  parseFailure,
  parseFormatReply,
  type DraftStartOutcome,
  type FormatOutcome,
} from "@/lib/report-assist";
import { validateNotes } from "@/lib/report-draft";

const Id = z.guid();
const CaseRef = z.string().regex(/^[A-Za-z0-9_\-/]{3,40}$/);
const RELOAD = "Reload the page and try again.";

function oneOf<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function workspacePath(caseRef: string): string {
  return `/reports/${encodeURIComponent(caseRef)}`;
}

function revalidateReports(caseRef: string) {
  revalidatePath(workspacePath(caseRef));
  revalidatePath("/reports");
}

/**
 * Called by the Generate button after a version is recorded (or a run fails because values changed): the browser
 * wrote through its own session, so the server-rendered workspace must be told to drop its cached render first.
 */
export async function revalidateWorkspace(caseRef: string): Promise<void> {
  await requireRole(STAFF_ROLES);
  const ref = CaseRef.safeParse(caseRef);
  if (!ref.success) return;
  revalidateReports(ref.data);
}

// ---------------------------------------------------------------------
// 7.1 Save a section's values
// ---------------------------------------------------------------------
function submittedValues(fd: FormData): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const { values, present } = readSectionForm(fd.entries());
  for (const k of present) out[k] = values.get(k) ?? [];
  return out;
}

/**
 * Saves the changed fields of one section through public.save_case_field_values(p_case_id, p_values, p_expected):
 * owner / orchestrator / admin only (D44, D45), editable statuses only, atomic compare-and-set per field. Fields
 * changed underneath come back as conflicts (not written); the others are saved.
 */
export async function saveSection(_prev: SectionState, fd: FormData): Promise<SectionState & { notice?: string }> {
  const me = await requireRole(EDITOR_ROLES);
  const caseId = String(fd.get("case_id") ?? "");
  const sectionId = String(fd.get("section_id") ?? "");
  const values = submittedValues(fd);
  const fail = (error: string, extra: Partial<SectionState> = {}): SectionState => ({
    error,
    fieldErrors: {},
    conflicts: {},
    conflictInfo: {},
    values,
    savedAt: null,
    saved: 0,
    ...extra,
  });
  if (!Id.safeParse(caseId).success || !Id.safeParse(sectionId).success) return fail(RELOAD);

  const supabase = await createClient();
  const { data: c, error: caseError } = await supabase
    .from("cases")
    .select("id, case_ref, status, template_id, office_owner_id")
    .eq("id", caseId)
    .maybeSingle();
  if (caseError || !c || !c.template_id) return fail(RELOAD);
  // Same rules as the database; checked here first for a clear message.
  const lock = editLock(me.role, c.status, c.office_owner_id === me.id);
  if (!lock.editable) return fail(lock.reason);

  // The section must belong to the case's template version (the database checks every field again).
  const { data: fields, error: fieldsError } = await supabase
    .from("case_template_fields")
    .select("id, key, field_type, is_required, options")
    .eq("template_id", c.template_id)
    .eq("section_id", sectionId);
  if (fieldsError || !fields?.length) return fail(RELOAD);

  const plan = planSectionSave(fields, readSectionForm(fd.entries()));
  if (Object.keys(plan.errors).length) return fail("Check the highlighted fields.", { fieldErrors: plan.errors });
  if (!plan.writes.length) return { ...INITIAL_SECTION_STATE, savedAt: Date.now() };

  // D62: assist ids (Format / AI draft) of the fields being written; the database decides llm vs office.
  const assist = assistRefsFor(
    plan.writes.map((w) => w.key),
    fd.entries(),
  );
  const write = (withAssist: boolean) =>
    supabase.rpc("save_case_field_values", {
      p_case_id: c.id,
      p_values: Object.fromEntries(plan.writes.map((w) => [w.key, w.value])),
      p_expected: Object.fromEntries(plan.writes.map((w) => [w.key, w.expected])),
      ...(withAssist && Object.keys(assist).length ? { p_assist: assist } : {}),
    });
  let { data, error } = await write(true);
  // A draft made out of date (new judgement) or an expired Format id: the person still chose these words, so
  // they are saved as theirs (no AI provenance), and told.
  let staleAssist: string | null = null;
  if (error && Object.keys(assist).length && isStaleAssistError(error)) {
    staleAssist = /Draft is out of date/.test(error.message ?? "") ? STALE_ASSIST_NOTICE : UNKNOWN_ASSIST_NOTICE;
    ({ data, error } = await write(false));
  }
  if (error) {
    const mapped = mapDbError(error);
    const claim = plan.writes.find((w) => w.key === "insurer_claim_no");
    if (error.code === "23505" && claim) return fail(mapped.message, { fieldErrors: { [claim.key]: mapped.message } });
    return fail(mapped.message);
  }
  const result = parseSaveResult(data);
  if (!result) return fail(RELOAD);
  if (result.saved.length) revalidateReports(c.case_ref);

  const keys = Object.keys(result.conflicts);
  if (keys.length) {
    return fail(conflictMessage(result.saved.length, keys.length), {
      conflicts: Object.fromEntries(keys.map((k) => [k, result.conflicts[k].value])),
      conflictInfo: Object.fromEntries(keys.map((k) => [k, { by: result.conflicts[k].by, at: result.conflicts[k].at }])),
      saved: result.saved.length,
    });
  }
  return { ...INITIAL_SECTION_STATE, savedAt: Date.now(), saved: result.saved.length, ...(staleAssist ? { notice: staleAssist } : {}) };
}

const STALE_ASSIST_NOTICE = "The AI draft was out of date (a new judgement was recorded), so the values are recorded as typed by you.";
/** SEC-P2W-6: an expired Format id (24 h) or an id of another case / field is not called "out of date". */
const UNKNOWN_ASSIST_NOTICE = "The AI text could no longer be linked to its source, so the values are recorded as typed by you.";

// ---------------------------------------------------------------------
// 7.5 Relevance and labels
// ---------------------------------------------------------------------
const RelevanceInput = z.object({
  evidence_id: Id,
  case_ref: CaseRef,
  relevance: z.enum(["unreviewed", "relevant", "not_relevant"]),
});

/** evidence.relevance (p_evidence_staff_u; evidence_guard stamps who and when). */
export async function setRelevance(fd: FormData): Promise<ActionResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = RelevanceInput.safeParse({ evidence_id: fd.get("evidence_id"), case_ref: fd.get("case_ref"), relevance: fd.get("relevance") });
  if (!parsed.success) return { error: RELOAD };
  const supabase = await createClient();
  const { data, error } = await supabase.from("evidence").update({ relevance: parsed.data.relevance }).eq("id", parsed.data.evidence_id).select("id");
  if (error || data?.length !== 1) return { error: error ? mapDbError(error).message : RELOAD };
  revalidateReports(parsed.data.case_ref);
  return { error: null };
}

const LabelsInput = z.object({
  evidence_id: Id,
  case_ref: CaseRef,
  category_ids: z.array(Id).max(5, { message: "Choose at most 5 categories." }),
});

/** public.set_evidence_labels(p_evidence_id uuid, p_category_ids uuid[]): replaces the active labels with human ones. */
export async function correctLabels(fd: FormData): Promise<ActionResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = LabelsInput.safeParse({
    evidence_id: fd.get("evidence_id"),
    case_ref: fd.get("case_ref"),
    category_ids: [...new Set(fd.getAll("category_id").map(String))],
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.path[0] === "category_ids" ? parsed.error.issues[0].message : RELOAD };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_evidence_labels", { p_evidence_id: parsed.data.evidence_id, p_category_ids: parsed.data.category_ids });
  if (error) return { error: mapDbError(error).message };
  revalidateReports(parsed.data.case_ref);
  return { error: null };
}

// ---------------------------------------------------------------------
// 8.1 Approval
// ---------------------------------------------------------------------
const RequestInput = z.object({ case_id: Id, report_id: Id, case_ref: CaseRef });
type RequestData = z.infer<typeof RequestInput>;

/**
 * The approval model for the version the form names, with the same rules the page shows (report_approvals_guard
 * checks owner, status and required fields again, G5). Returns why the request is not allowed, or null.
 */
async function checkRequest(
  supabase: Awaited<ReturnType<typeof createClient>>,
  me: { id: string; role: Parameters<typeof approvalModel>[0]["role"] },
  data: RequestData,
  oneStep: boolean,
): Promise<string | null> {
  const [c, versions, progress] = await Promise.all([
    supabase.from("cases").select("status, office_owner_id, case_templates(requires_approval)").eq("id", data.case_id).maybeSingle(),
    supabase.from("reports").select("id, version, report_approvals(id, decision, requested_by, requested_at)").eq("case_id", data.case_id),
    supabase.from("v_report_progress").select("required_total, required_filled").eq("case_id", data.case_id),
  ]);
  if (!c.data || versions.error || progress.error) return RELOAD;
  const model = approvalModel({
    role: me.role,
    ownsCase: c.data.office_owner_id === me.id,
    requiresApproval: oneOf(c.data.case_templates)?.requires_approval ?? true,
    status: c.data.status,
    versions: (versions.data ?? []).map((v) => ({ id: v.id, version: v.version, approval: oneOf(v.report_approvals) })),
    requiredMissing: (progress.data ?? []).reduce((n, s) => n + Math.max(0, (s.required_total ?? 0) - (s.required_filled ?? 0)), 0),
  });
  if (!model.canRequest || model.oneStep !== oneStep || model.latest?.id !== data.report_id) {
    const fallback = oneStep ? "This version cannot be approved. Reload the page." : "Approval cannot be requested for this version. Reload the page.";
    return model.requestBlocked ?? fallback;
  }
  return null;
}

const fail = (error: string): MessageResult => ({ error, message: null });
const ok = (message: string): MessageResult => ({ error: null, message });

/**
 * insert report_approvals: report_approvals_guard moves the case to orchestrator_review and notifies orchestrators.
 * Returns the outcome (the page refreshes in place through revalidatePath; no redirect).
 */
export async function requestApproval(fd: FormData): Promise<MessageResult> {
  const me = await requireRole(REQUESTER_ROLES);
  const parsed = RequestInput.safeParse({ case_id: fd.get("case_id"), report_id: fd.get("report_id"), case_ref: fd.get("case_ref") });
  if (!parsed.success) return fail(RELOAD);
  const supabase = await createClient();
  const blocked = await checkRequest(supabase, me, parsed.data, false);
  if (blocked) return fail(blocked);

  const { error } = await supabase.from("report_approvals").insert({ case_id: parsed.data.case_id, report_id: parsed.data.report_id });
  if (error) return fail(error.code === "23505" ? "Approval was already requested for this version." : mapDbError(error).message);
  revalidateReports(parsed.data.case_ref);
  return ok("Approval requested. The orchestrators have been notified; the values are locked until they decide.");
}

const ApproveOwnInput = RequestInput.extend({
  comments: z.string().trim().max(2000, { message: "Keep the comment under 2000 characters." }),
});

/**
 * D47: an orchestrator / admin approves the latest version in one step through
 * public.approve_own_report(p_report_id, p_comment): request + approval by the same person in one transaction,
 * under the report_approvals_guard rules; no orchestrator notification; the case owner is told if someone else.
 */
export async function approveOwnReport(fd: FormData): Promise<MessageResult> {
  const me = await requireRole(APPROVER_ROLES);
  const parsed = ApproveOwnInput.safeParse({
    case_id: fd.get("case_id"),
    report_id: fd.get("report_id"),
    case_ref: fd.get("case_ref"),
    comments: String(fd.get("comments") ?? ""),
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.path[0] === "comments" ? parsed.error.issues[0].message : RELOAD);
  const supabase = await createClient();
  const blocked = await checkRequest(supabase, me, parsed.data, true);
  if (blocked) return fail(blocked);

  const { error } = await supabase.rpc("approve_own_report", { p_report_id: parsed.data.report_id, p_comment: parsed.data.comments || undefined });
  if (error) return fail(mapDbError(error).message);
  revalidateReports(parsed.data.case_ref);
  return ok("Report approved. It can now be sent to the insurer.");
}

const DecideInput = z
  .object({
    approval_id: Id,
    case_ref: CaseRef,
    decision: z.enum(["approved", "changes_requested"]),
    comments: z.string().trim().max(2000, { message: "Keep the comment under 2000 characters." }),
  })
  .refine((v) => v.decision !== "changes_requested" || v.comments.length >= 3, {
    message: "Say what needs to change (at least 3 characters).",
    path: ["comments"],
  });

/** update report_approvals.decision (orchestrator / admin; decided once; changes → office_review + requester notified). */
export async function decideApproval(fd: FormData): Promise<MessageResult> {
  await requireRole(APPROVER_ROLES);
  const parsed = DecideInput.safeParse({
    approval_id: fd.get("approval_id"),
    case_ref: fd.get("case_ref"),
    decision: fd.get("decision"),
    comments: String(fd.get("comments") ?? ""),
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.path[0] === "comments" ? parsed.error.issues[0].message : RELOAD);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("report_approvals")
    .update({ decision: parsed.data.decision, comments: parsed.data.comments || null })
    .eq("id", parsed.data.approval_id)
    .eq("decision", "pending")
    .select("id");
  if (error || data?.length !== 1) return fail(error ? mapDbError(error).message : "This approval was already decided. Reload to see the decision.");
  revalidateReports(parsed.data.case_ref);
  return ok(parsed.data.decision === "approved" ? "Report approved. It can now be sent to the insurer." : "Changes requested. The office has been notified and the values are unlocked.");
}

// ---------------------------------------------------------------------
// Short-lived links (files are never public)
// ---------------------------------------------------------------------
/** 5-minute link to any evidence file (R2 or insurer attachment) via the evidence-view function; RLS decides. */
export async function evidenceLink(evidenceId: string): Promise<LinkResult> {
  await requireRole(STAFF_ROLES);
  if (!Id.safeParse(evidenceId).success) return { error: RELOAD, url: null };
  const r = await getFileLinks({ evidenceIds: [evidenceId] });
  if (!r.ok) return { error: r.message, url: null };
  const link = r.links.get(linkKey("evidence", evidenceId));
  return link ? { error: null, url: link.url } : { error: linkErrorMessage(r.errors.get(linkKey("evidence", evidenceId)) ?? "unavailable"), url: null };
}

// ---------------------------------------------------------------------
// Phase 2: Format, judgement, AI draft, photo plan (docs/17 §A-C)
// ---------------------------------------------------------------------
type Invoke = { status: number | null; body: unknown };

/**
 * POST report-assist with the signed-in user's session (supabase-js sends their access token; no service key, no
 * Origin header from the server). Returns the status and the JSON body, also for error statuses.
 */
async function invokeAssist(body: Record<string, unknown>, timeoutMs: number): Promise<Invoke> {
  const supabase = await createClient();
  try {
    const { data, error, response } = await supabase.functions.invoke("report-assist", { body, timeout: timeoutMs });
    if (!error) return { status: response?.status ?? 200, body: data };
    const ctx = (error as { context?: unknown }).context;
    if (ctx && typeof (ctx as Response).json === "function") {
      const res = ctx as Response;
      try {
        return { status: res.status, body: await res.json() };
      } catch {
        return { status: res.status, body: null };
      }
    }
    return { status: null, body: null };
  } catch {
    return { status: null, body: null };
  }
}

const FormatInput = z.object({
  case_id: Id,
  field_key: z.string().regex(/^[a-z][a-z0-9_]{0,80}$/).nullable(),
  text: z.string().min(1).max(FORMAT_MAX_INPUT),
  source: z.enum(["field", "box"]),
});

/** Format (field or box): report-assist `format`; nothing is written, the page shows a preview. */
type FormatRequest = { case_id: string; field_key: string | null; text: string; source: "field" | "box" };

export async function formatText(input: FormatRequest): Promise<FormatOutcome> {
  await requireRole(EDITOR_ROLES);
  const parsed = FormatInput.safeParse(input);
  if (!parsed.success || !parsed.data.text.trim()) {
    return parseFailure(parsed.success ? 400 : parsed.error.issues.some((i) => i.path[0] === "text" && i.code === "too_big") ? 413 : 400, null);
  }
  if (parsed.data.source === "field" && !parsed.data.field_key) return parseFailure(400, null);
  const r = await invokeAssist({ action: "format", ...parsed.data }, 60_000);
  return parseFormatReply(r.status, r.body);
}

// Notes are checked trimmed by validateNotes; the raw text is capped too so padding cannot inflate the RPC (SEC-P2W-5).
const JudgementInput = z.object({
  case_id: Id,
  case_ref: CaseRef,
  outcome_key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  notes: z.string().max(JUDGEMENT_NOTES_MAX * 2),
});

/** record_case_judgement (append-only; the latest counts). The outcome is the person's choice (rule 5). */
type JudgementResult = { error: string | null; fieldErrors: Record<string, string>; id: string | null };

export async function recordJudgement(fd: FormData): Promise<JudgementResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = JudgementInput.safeParse({ case_id: fd.get("case_id"), case_ref: fd.get("case_ref"), outcome_key: fd.get("outcome_key"), notes: String(fd.get("notes") ?? "") });
  if (!parsed.success) {
    const outcome = parsed.error.issues.some((i) => i.path[0] === "outcome_key");
    if (!outcome && parsed.error.issues.some((i) => i.path[0] === "notes" && i.code === "too_big")) {
      const msg = "Keep the notes under 4 000 characters.";
      return { error: msg, fieldErrors: { notes: msg }, id: null };
    }
    return { error: outcome ? "Choose an outcome." : RELOAD, fieldErrors: outcome ? { outcome_key: "Choose an outcome." } : {}, id: null };
  }
  const notesError = validateNotes(parsed.data.notes);
  if (notesError) return { error: notesError, fieldErrors: { notes: notesError }, id: null };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_case_judgement", { p_case_id: parsed.data.case_id, p_outcome_key: parsed.data.outcome_key, p_notes: parsed.data.notes });
  if (error) return { error: mapDbError(error).message, fieldErrors: {}, id: null };
  revalidateReports(parsed.data.case_ref);
  return { error: null, fieldErrors: {}, id: typeof data === "string" ? data : null };
}

const DraftInput = z.object({ case_id: Id, judgement_id: Id, case_ref: CaseRef });

/** Draft report: report-assist `draft` answers 202 {draft_id} at once; the page polls report_drafts (RLS). */
type DraftRequest = { case_id: string; judgement_id: string; case_ref: string };

export async function startDraft(input: DraftRequest): Promise<DraftStartOutcome> {
  await requireRole(EDITOR_ROLES);
  const parsed = DraftInput.safeParse(input);
  if (!parsed.success) return parseFailure(400, null);
  const r = await invokeAssist({ action: "draft", case_id: parsed.data.case_id, judgement_id: parsed.data.judgement_id }, 60_000);
  return parseDraftReply(r.status, r.body);
}

const PhotosInput = z.object({
  case_id: Id,
  case_ref: CaseRef,
  section_key: z.string().regex(/^[a-z][a-z0-9_]{0,60}$/),
  draft_id: Id.nullable(),
  photos: z
    .array(z.object({ evidence_id: Id, position: z.number().int().min(1).max(1000), caption: z.string().max(300).nullable() }))
    .max(60),
});

/** set_report_photo_choices: the section's photos in order ([] = back to placement by category). */
type PhotosRequest = {
  case_id: string;
  case_ref: string;
  section_key: string;
  draft_id: string | null;
  photos: { evidence_id: string; position: number; caption: string | null }[];
};

export async function setPhotoChoices(input: PhotosRequest): Promise<ActionResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = PhotosInput.safeParse(input);
  if (!parsed.success) return { error: RELOAD };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_report_photo_choices", {
    p_case_id: parsed.data.case_id,
    p_section_key: parsed.data.section_key,
    p_photos: parsed.data.photos.map((p) => (p.caption ? p : { evidence_id: p.evidence_id, position: p.position })),
    ...(parsed.data.draft_id ? { p_draft_id: parsed.data.draft_id } : {}),
  });
  if (error) return { error: mapDbError(error).message };
  revalidateReports(parsed.data.case_ref);
  return { error: null };
}

// ---------------------------------------------------------------------
// D71 Reviewed marks on AI pre-filled boxes
// ---------------------------------------------------------------------
const ReviewedInput = z.object({
  case_id: Id,
  case_ref: CaseRef,
  field_keys: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,60}$/))
    .min(1)
    .max(300),
});

/**
 * mark_fields_reviewed: the office has read these AI pre-filled boxes (a review action, not an AI write). Boxes that
 * are no longer unreviewed AI text are left alone by the database; `count` says how many were marked.
 */
export async function markFieldsReviewed(input: { case_id: string; case_ref: string; field_keys: string[] }): Promise<{ error: string | null; count: number }> {
  await requireRole(EDITOR_ROLES);
  const parsed = ReviewedInput.safeParse(input);
  if (!parsed.success) return { error: RELOAD, count: 0 };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mark_fields_reviewed", {
    p_case_id: parsed.data.case_id,
    p_field_keys: [...new Set(parsed.data.field_keys)],
  });
  if (error) return { error: mapDbError(error).message, count: 0 };
  revalidateReports(parsed.data.case_ref);
  return { error: null, count: typeof data === "number" ? data : 0 };
}
