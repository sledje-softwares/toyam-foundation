"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { EDITOR_ROLES, type MessageResult } from "@/lib/reports";
import { firstIssue, kickMessage, kickReportSend, SendIdInput, SendInput, SETTLE_ROLES, SettleInput } from "@/lib/report-send";
import { mapDbError } from "@/lib/validation/db-errors";

// 8.2 Send to insurer (D50). The database decides every rule again (request_report_send, retry_report_send,
// resolve_report_send: staff who manage the case, latest approved version, formats, no open send); the page only
// hides buttons. The mail itself is sent by the report-send function, started here with the user's session.

// The actions return the outcome instead of redirecting: the workspace refreshes in place (revalidatePath) and the
// browser shows the toast, so the page keeps its scroll position and section.

const fail = (error: string): MessageResult => ({ error, message: null });

function kicked(k: Awaited<ReturnType<typeof kickReportSend>>, okWhen: boolean): MessageResult {
  return { error: null, message: kickMessage(k), tone: okWhen ? "success" : "warning" };
}

function workspacePath(caseRef: string): string {
  return `/reports/${encodeURIComponent(caseRef)}`;
}

function revalidate(caseRef: string) {
  revalidatePath(workspacePath(caseRef));
  revalidatePath("/reports");
  revalidatePath("/submissions");
  revalidatePath(`/cases/${encodeURIComponent(caseRef)}`);
}

/** public.request_report_send(...) then the sender is asked to deliver it at once (the Worker sweep is the fallback). */
export async function requestSend(fd: FormData): Promise<MessageResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = SendInput.safeParse({
    case_id: fd.get("case_id"),
    case_ref: fd.get("case_ref"),
    formats: fd.getAll("formats").map(String),
    to: String(fd.get("to") ?? ""),
    cc: String(fd.get("cc") ?? ""),
    subject: String(fd.get("subject") ?? ""),
    body: String(fd.get("body") ?? ""),
    attachment_name: String(fd.get("attachment_name") ?? ""),
  });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("request_report_send", {
    p_case_id: v.case_id,
    p_formats: v.formats,
    p_to: v.to,
    p_cc: v.cc,
    p_subject: v.subject,
    p_body: v.body,
    p_attachment_name: v.attachment_name,
  });
  if (error || !id) return fail(error ? mapDbError(error).message : "The send could not be queued. Try again.");
  const kick = await kickReportSend(id);
  revalidate(v.case_ref);
  return kicked(kick, kick.ok || kick.code !== "unavailable");
}

/** public.retry_report_send(p_id): failed → queued (same Message-ID), then delivered at once. */
export async function retrySend(fd: FormData): Promise<MessageResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = SendIdInput.safeParse({ send_id: fd.get("send_id"), case_ref: fd.get("case_ref") });
  if (!parsed.success) return fail("Reload the page and try again.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("retry_report_send", { p_id: parsed.data.send_id });
  if (error) return fail(mapDbError(error).message);
  const kick = await kickReportSend(parsed.data.send_id);
  revalidate(parsed.data.case_ref);
  return kicked(kick, kick.ok || kick.code !== "unavailable");
}

/** A queued send the sender did not pick up (e.g. it was unreachable): ask again. */
export async function sendNow(fd: FormData): Promise<MessageResult> {
  await requireRole(EDITOR_ROLES);
  const parsed = SendIdInput.safeParse({ send_id: fd.get("send_id"), case_ref: fd.get("case_ref") });
  if (!parsed.success) return fail("Reload the page and try again.");
  const kick = await kickReportSend(parsed.data.send_id);
  revalidate(parsed.data.case_ref);
  return kicked(kick, kick.ok || kick.code === "not_queued");
}

/**
 * public.resolve_report_send(p_id, p_was_sent): an unknown outcome settled after checking the shared Gmail's Sent
 * folder. Sent → the submission is recorded (a test run stays a test run); not sent → failed, may be retried.
 * Orchestrator / admin in the UI.
 */
export async function settleSend(fd: FormData): Promise<MessageResult> {
  await requireRole(SETTLE_ROLES);
  const parsed = SettleInput.safeParse({ send_id: fd.get("send_id"), case_ref: fd.get("case_ref"), was_sent: fd.get("was_sent") });
  if (!parsed.success) return fail("Say whether the email is in the Sent folder.");
  const supabase = await createClient();
  const wasSent = parsed.data.was_sent === "yes";
  const { error } = await supabase.rpc("resolve_report_send", { p_id: parsed.data.send_id, p_was_sent: wasSent });
  if (error) return fail(mapDbError(error).message);
  revalidate(parsed.data.case_ref);
  return { error: null, message: wasSent ? "Recorded as sent." : "Recorded as not sent. You can retry it now." };
}
