"use server";

import { revalidatePath } from "next/cache";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { caseHref, isCaseRef } from "@/lib/cases";
import { isGuid } from "@/lib/tasks";
import type { TaskActionResult } from "@/lib/tasks-actions";
import { mapDbError } from "@/lib/validation/db-errors";

const RELOAD = "Reload the page and try again.";
const fail = (error: string): TaskActionResult => ({ error, fieldErrors: {} });

function refresh(caseRef: string, taskId?: string) {
  revalidatePath("/tasks", "layout");
  if (taskId) revalidatePath(`/tasks/${taskId}`);
  if (isCaseRef(caseRef)) revalidatePath(caseHref(caseRef), "layout");
}

function str(fd: FormData, k: string): string {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
}

/**
 * D77: public.add_mail_suggestion_to_task(p_suggestion_id, p_task_id): the suggestion's text becomes a checklist item of
 * an open task of the same case (an extra checklist item when it repeats one); the operator sees the usual thread
 * message. The database checks scope, open task, undecided suggestion and duplicates.
 */
export async function addMailSuggestionAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const suggestionId = str(formData, "suggestion_id");
  const taskId = str(formData, "task_id");
  const caseRef = str(formData, "case_ref");
  if (!isGuid(suggestionId) || !isGuid(taskId)) return fail(RELOAD);
  const supabase = await createClient();
  const { error } = await supabase.rpc("add_mail_suggestion_to_task", { p_suggestion_id: suggestionId, p_task_id: taskId });
  if (error) return fail(mapDbError(error).message);
  const { data: t } = await supabase.from("tasks").select("title").eq("id", taskId).maybeSingle();
  refresh(caseRef, taskId);
  return {
    error: null,
    fieldErrors: {},
    message: `Added to ${t?.title ?? "the task"}. The operator is notified.`,
    action: { label: "View task", href: `/tasks/${taskId}` },
  };
}

/** D77: public.dismiss_mail_suggestion(p_suggestion_id): recorded with who and when; the suggestion is not shown again. */
export async function dismissMailSuggestionAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const suggestionId = str(formData, "suggestion_id");
  const caseRef = str(formData, "case_ref");
  if (!isGuid(suggestionId)) return fail(RELOAD);
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_mail_suggestion", { p_suggestion_id: suggestionId });
  if (error) return fail(mapDbError(error).message);
  refresh(caseRef);
  return { error: null, fieldErrors: {}, message: "Suggestion dismissed." };
}
