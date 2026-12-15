"use server";

/**
 * D85 reviewer actions (admin + orchestrator). Every write goes through the agreement functions with the reviewer's own
 * session; the database checks the role again (not_reviewer) and every state rule. Files go straight from the browser
 * to R2 with a presigned PUT from fe-files (bound to size, SHA-256 and type); these actions only hand out the link and
 * record the result.
 */
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/evidence-view";
import { feErrorMessage } from "@/lib/fe-agreement/errors";
import { uploadLink, viewLink } from "@/lib/fe-agreement/files";
import { detailsPayload, validateDetails, type Details, DETAIL_KEYS } from "@/lib/fe-agreement/prefill";
import { agreementKey, signedPdfKey } from "@shared/fe-files/logic.ts";

const REVIEWERS = ["admin", "orchestrator"] as const;
const MAX_PDF = 25 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; fieldErrors?: Partial<Record<string, string>> };

const fail = (error: string, fieldErrors?: Partial<Record<string, string>>): { ok: false; error: string; fieldErrors?: Partial<Record<string, string>> } => ({
  ok: false,
  error,
  fieldErrors,
});
const RELOAD = "Reload the page and try again.";
const pagePath = (userId: string) => `/field-agreements/${userId}`;

function refresh(userId: string) {
  revalidatePath(pagePath(userId));
  revalidatePath("/field-agreements");
}

function reasonOk(decision: string, reason: string): string | null {
  if (decision !== "accepted" && decision !== "ask_again") return "Choose Accept or Ask again.";
  if (decision === "ask_again" && (reason.trim().length < 3 || reason.trim().length > 300)) return "Give a reason of 3 to 300 characters.";
  return null;
}

/** Accept a card photo, or ask the FE to send it again (reason required; the FE is notified). */
export async function reviewCardAction(input: { userId: string; photoId: string; decision: string; reason?: string }): Promise<ActionResult> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.photoId)) return fail(RELOAD);
  const bad = reasonOk(input.decision, input.reason ?? "");
  if (bad) return fail(bad);
  const supabase = await createClient();
  const { error } = await supabase.rpc("review_fe_id_photo", {
    p_photo_id: input.photoId,
    p_decision: input.decision,
    p_reason: input.decision === "ask_again" ? (input.reason ?? "").trim() : (null as unknown as string),
  });
  if (error) return fail(feErrorMessage(error));
  refresh(input.userId);
  return { ok: true };
}

/** Confirms the details (a new append-only row). Refuses a full Aadhaar number in any field before the database does. */
export async function confirmDetailsAction(input: { userId: string; values: Details }): Promise<ActionResult<{ detailsId: string }>> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !input.values) return fail(RELOAD);
  const values = Object.fromEntries(DETAIL_KEYS.map((k) => [k, String(input.values[k] ?? "")])) as Details;
  const errors = validateDetails(values);
  if (Object.keys(errors).length) return fail("Check the highlighted details.", errors);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("confirm_fe_details", { p_user_id: input.userId, p_details: detailsPayload(values) });
  if (error || typeof data !== "string") return fail(error ? feErrorMessage(error) : RELOAD);
  refresh(input.userId);
  return { ok: true, detailsId: data };
}

/** Short links to the current card photos, so the browser can mask the Aadhaar and build the annexure. */
export async function cardLinksAction(input: { userId: string; photoIds: string[] }): Promise<ActionResult<{ links: Record<string, string> }>> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !Array.isArray(input.photoIds) || input.photoIds.length > 3 || !input.photoIds.every(isUuid)) return fail(RELOAD);
  const links: Record<string, string> = {};
  for (const id of input.photoIds) {
    const l = await viewLink("id_photo", id.toLowerCase());
    if (!l.ok) return fail(l.message);
    links[id] = l.url;
  }
  return { ok: true, links };
}

/** A presigned PUT for the agreement PDF built in the browser. */
export async function agreementUploadAction(input: { userId: string; sha256: string; size: number }): Promise<ActionResult<{ url: string; headers: Record<string, string> }>> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !HEX64.test(input.sha256) || !(input.size > 0 && input.size <= MAX_PDF)) return fail(RELOAD);
  const l = await uploadLink(agreementKey(input.userId.toLowerCase(), input.sha256), "application/pdf", input.size, input.sha256);
  return l.ok ? { ok: true, url: l.url, headers: l.headers } : fail(l.message);
}

export type CreateReleaseInput = {
  userId: string;
  detailsId: string;
  templateKey: string;
  templateVersion: number;
  pageCount: number;
  pageCode: string;
  sha256: string;
  size: number;
  expectedVersion: number;
};

/**
 * Records the uploaded agreement (create_fe_agreement: replaces an earlier unsigned one) and releases it to the FE.
 * The page code printed in the PDF carries the version the browser expected; when someone else made a version at the
 * same moment the numbers differ, so the new row is withdrawn again and the reviewer generates once more.
 */
export async function createAndReleaseAction(input: CreateReleaseInput): Promise<ActionResult<{ agreementId: string; released: boolean }>> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.detailsId) || !HEX64.test(input.sha256) || !(input.size > 0 && input.size <= MAX_PDF)) return fail(RELOAD);
  if (!Number.isInteger(input.pageCount) || !Number.isInteger(input.expectedVersion) || !input.pageCode.includes(`-v${input.expectedVersion}-`)) return fail(RELOAD);
  const userId = input.userId.toLowerCase();
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("create_fe_agreement", {
    p_user_id: userId,
    p_details_id: input.detailsId,
    p_template_key: input.templateKey,
    p_template_version: input.templateVersion,
    p_page_count: input.pageCount,
    p_page_code: input.pageCode,
    p_r2_key: agreementKey(userId, input.sha256),
    p_sha256: input.sha256,
    p_size_bytes: input.size,
  });
  if (error || typeof id !== "string") return fail(error ? feErrorMessage(error) : RELOAD);
  refresh(userId);
  const { data: row } = await supabase.from("fe_agreements").select("version").eq("id", id).maybeSingle();
  if (row && row.version !== input.expectedVersion) {
    await supabase.rpc("withdraw_fe_agreement", { p_agreement_id: id, p_reason: "Page code made for another version; generated again" });
    return fail("Someone else made an agreement for this field executive at the same moment. Generate it again.");
  }
  const rel = await supabase.rpc("release_fe_agreement", { p_agreement_id: id });
  if (rel.error) return { ok: true, agreementId: id, released: false };
  return { ok: true, agreementId: id, released: true };
}

/** Releases an agreement that was made but not sent (e.g. the earlier release failed). */
export async function releaseAction(input: { userId: string; agreementId: string }): Promise<ActionResult> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.agreementId)) return fail(RELOAD);
  const supabase = await createClient();
  const { error } = await supabase.rpc("release_fe_agreement", { p_agreement_id: input.agreementId });
  if (error) return fail(feErrorMessage(error));
  refresh(input.userId);
  return { ok: true };
}

/** A presigned PUT for a signed copy handed in at the office; the copy id is the browser's own uuid (part of the key). */
export async function signedUploadAction(input: { userId: string; copyId: string; sha256: string; size: number }): Promise<ActionResult<{ url: string; headers: Record<string, string> }>> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.copyId) || !HEX64.test(input.sha256) || !(input.size > 0 && input.size <= MAX_PDF)) return fail(RELOAD);
  const l = await uploadLink(signedPdfKey(input.userId.toLowerCase(), input.copyId.toLowerCase(), input.sha256), "application/pdf", input.size, input.sha256);
  return l.ok ? { ok: true, url: l.url, headers: l.headers } : fail(l.message);
}

/** Records the uploaded office copy (record_office_signed_copy with the same uuid); it then waits for review. */
export async function recordOfficeCopyAction(input: { userId: string; agreementId: string; copyId: string; sha256: string; size: number }): Promise<ActionResult> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.agreementId) || !isUuid(input.copyId) || !HEX64.test(input.sha256)) return fail(RELOAD);
  const userId = input.userId.toLowerCase();
  const copyId = input.copyId.toLowerCase();
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_office_signed_copy", {
    p_agreement_id: input.agreementId,
    p_r2_key: signedPdfKey(userId, copyId, input.sha256),
    p_sha256: input.sha256,
    p_size_bytes: input.size,
    p_client_copy_id: copyId,
  });
  if (error) return fail(feErrorMessage(error));
  refresh(userId);
  return { ok: true };
}

/** Accept the signed copy (the FE becomes "Agreement signed"), or ask for it again with a reason. */
export async function reviewCopyAction(input: { userId: string; copyId: string; decision: string; reason?: string }): Promise<ActionResult> {
  await requireRole([...REVIEWERS]);
  if (!isUuid(input.userId) || !isUuid(input.copyId)) return fail(RELOAD);
  const bad = reasonOk(input.decision, input.reason ?? "");
  if (bad) return fail(bad);
  const supabase = await createClient();
  const { error } = await supabase.rpc("review_fe_signed_copy", {
    p_copy_id: input.copyId,
    p_decision: input.decision,
    p_reason: input.decision === "ask_again" ? (input.reason ?? "").trim() : (null as unknown as string),
  });
  if (error) return fail(feErrorMessage(error));
  refresh(input.userId);
  return { ok: true };
}
