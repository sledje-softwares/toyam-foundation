"use server";

import { revalidatePath } from "next/cache";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { caseHref, isGuid } from "@/lib/tasks";
import { parseCancelForm, parseCompleteForm, parseReassignForm, readEditForm, validateEditForm, type TaskActionResult } from "@/lib/tasks-actions";
import { parseAddForm, parseUpdateForm } from "@/lib/task-checklist";
import { mapDbError } from "@/lib/validation/db-errors";
import { loadOperators } from "../new/load";

const RELOAD = "Reload the page and try again.";
const fail = (error: string, fieldErrors: Record<string, string> = {}): TaskActionResult => ({ error, fieldErrors });

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function loadTask(supabase: Supabase, id: string) {
  const { data } = await supabase
    .from("tasks")
    .select("id, title, kind, assignee_id, due_at, cases!inner(case_ref)")
    .eq("id", id)
    .maybeSingle();
  return data;
}

/**
 * Success: the task and case pages are revalidated in place (no navigation, so the page keeps its scroll position)
 * and the caller shows `message` as a toast with the follow-up link in `action`.
 */
function done(taskId: string, caseRef: string, message: string, action?: TaskActionResult["action"]): TaskActionResult {
  revalidatePath("/tasks", "layout");
  revalidatePath(`/tasks/${taskId}`);
  revalidatePath(caseHref(caseRef), "layout");
  return { error: null, fieldErrors: {}, message, ...(action && { action }) };
}

function fieldFail(errors: Record<string, string>): TaskActionResult {
  return errors.task_id ? fail(RELOAD) : fail("Check the highlighted fields.", errors);
}

/**
 * public.complete_field_task(p_task_id, p_note). The database posts the event, notifies the operator, ends the hold
 * (late uploads stay open, D43) and moves the case to office review when no field work is left.
 */
export async function completeTaskAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const { errors, input } = parseCompleteForm(formData);
  if (!input) return fieldFail(errors);
  const supabase = await createClient();
  const t = await loadTask(supabase, input.p_task_id);
  if (!t) return fail("This task was not found.");
  const { error } = await supabase.rpc("complete_field_task", input);
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, `Field work marked complete: ${t.title}.`, {
    label: "Open the report",
    href: `/reports/${encodeURIComponent(t.cases.case_ref)}`,
  });
}

/** public.cancel_field_task(p_task_id, p_reason). The database posts the event, notifies the operator and ends the hold. */
export async function cancelTaskAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const { errors, input } = parseCancelForm(formData);
  if (!input) return fieldFail(errors);
  const supabase = await createClient();
  const t = await loadTask(supabase, input.p_task_id);
  if (!t) return fail("This task was not found.");
  const { error } = await supabase.rpc("cancel_field_task", input);
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, `Field work cancelled: ${t.title}.`, { label: "Open case", href: caseHref(t.cases.case_ref) });
}

/**
 * public.reassign_field_task(p_task_id, p_assignee_id, p_reason). The old operator keeps the late-upload window for
 * files captured while holding the task (D43, task_holds).
 */
export async function reassignTaskAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const id = formData.get("task_id");
  if (typeof id !== "string" || !isGuid(id)) return fail(RELOAD);
  const supabase = await createClient();
  const [t, operators] = await Promise.all([loadTask(supabase, id), loadOperators(supabase, new Date())]);
  if (!t) return fail("This task was not found.");
  if (!operators) return fail("The operators could not be loaded. Try again.");
  const { errors, input } = parseReassignForm(formData, {
    operatorIds: new Set(operators.map((o) => o.id)),
    currentAssigneeId: t.assignee_id,
  });
  if (!input) return fieldFail(errors);
  const { error } = await supabase.rpc("reassign_field_task", input);
  if (error) return fail(mapDbError(error).message);
  const name = operators.find((o) => o.id === input.p_assignee_id)?.full_name ?? "the new operator";
  return done(t.id, t.cases.case_ref, `Field work reassigned to ${name}.`, { label: "View task", href: `/tasks/${t.id}` });
}

/** public.update_field_task(p_task_id, p_title, p_instructions, p_due_at, p_location_text): replaces all four values. */
export async function updateTaskAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const id = formData.get("task_id");
  if (typeof id !== "string" || !isGuid(id)) return fail(RELOAD);
  const supabase = await createClient();
  const t = await loadTask(supabase, id);
  if (!t) return fail("This task was not found.");
  const { errors, input } = validateEditForm(id, readEditForm(formData), {
    now: new Date(),
    isRequest: t.kind === "re_investigation",
    currentDueAt: t.due_at,
  });
  if (!input) return fieldFail(errors);
  const { data: changed, error } = await supabase.rpc("update_field_task", input);
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, changed ? "Task updated. The operator is notified." : "Nothing changed.");
}

/** public.add_task_checklist_item: a checklist item (p_source_item_id) or a custom one. The operator sees a thread message. */
export async function addTaskItemAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const { errors, input } = parseAddForm(formData);
  if (!input) return fieldFail(errors);
  const supabase = await createClient();
  const t = await loadTask(supabase, input.p_task_id);
  if (!t) return fail("This task was not found.");
  const { error } = await supabase.rpc("add_task_checklist_item", input);
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, "Checklist item added. The operator is notified.");
}

/** public.update_task_checklist_item(p_item_id, p_description, p_category_id, p_is_mandatory). */
export async function updateTaskItemAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const taskId = formData.get("task_id");
  if (typeof taskId !== "string" || !isGuid(taskId)) return fail(RELOAD);
  const { errors, input } = parseUpdateForm(formData);
  if (!input) return fieldFail(errors);
  const supabase = await createClient();
  const t = await loadTask(supabase, taskId);
  if (!t) return fail("This task was not found.");
  const { error } = await supabase.rpc("update_task_checklist_item", input);
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, "Checklist item updated.");
}

/** public.remove_task_checklist_item(p_item_id): refused by the database when the item has files or is ticked. */
export async function removeTaskItemAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const taskId = formData.get("task_id");
  const itemId = formData.get("item_id");
  if (typeof taskId !== "string" || !isGuid(taskId) || typeof itemId !== "string" || !isGuid(itemId)) return fail(RELOAD);
  const supabase = await createClient();
  const t = await loadTask(supabase, taskId);
  if (!t) return fail("This task was not found.");
  const { error } = await supabase.rpc("remove_task_checklist_item", { p_item_id: itemId });
  if (error) return fail(mapDbError(error).message);
  return done(t.id, t.cases.case_ref, "Checklist item removed.");
}
