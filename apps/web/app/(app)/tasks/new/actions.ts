"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { setFlash } from "@/lib/flash-server";
import { createClient } from "@/lib/supabase/server";
import { canRaiseTask, caseHref, isGuid, noFieldWorkReason } from "@/lib/tasks";
import { readTaskForm, validateTaskForm, type TaskFieldErrors, type TaskFormValues } from "@/lib/tasks-form";
import { mapDbError } from "@/lib/validation/db-errors";
import { isItemDbError, parseItemsField, validateItems, type ItemErrors } from "@/lib/task-items";
import { parseLinkRefs, resolveLinks, type LinkRef } from "@/lib/mail-suggestions";
import { loadInsurerFiles } from "@/lib/insurer-files-load";
import { parseShareIds } from "@/lib/insurer-files";
import { loadCase, loadCaseTasks, loadCategoryOptions, loadChecklistItems, loadChecklistOptions, loadOperators } from "./load";

export type TaskFormState = {
  error: string | null;
  fieldErrors: TaskFieldErrors;
  /** What was submitted, so the form keeps it after a failed attempt. */
  values: TaskFormValues | null;
  /** Problems with the checklist items (rows by their order in the submitted list). */
  itemErrors?: ItemErrors;
};

const RELOAD = "Reload the page and try again.";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * D77: after create_field_task(p_items), public.link_mail_suggestions(p_task_id, p_links) marks the ticked suggestions
 * as added to the new task's items (read back by position). False when the links could not be recorded.
 */
async function linkSuggestions(supabase: Supabase, taskId: string, refs: LinkRef[]): Promise<boolean> {
  if (refs.length === 0) return true;
  const { data, error } = await supabase.from("task_checklist_items").select("id, position, origin").eq("task_id", taskId).limit(200);
  if (error) return false;
  const links = resolveLinks(refs, data ?? []);
  if (links.length === 0) return true;
  const { error: linkError } = await supabase.rpc("link_mail_suggestions", { p_task_id: taskId, p_links: links });
  return !linkError;
}

/**
 * D81: shares the ticked insurer files with the new task's operator (public.share_task_files). The task stands when
 * this fails; the toast then says so. True when nothing was ticked or the share went through.
 */
async function shareTicked(supabase: Supabase, caseId: string, taskId: string, formData: FormData): Promise<boolean> {
  const ticked = formData.getAll("share_evidence_id");
  if (ticked.length === 0) return true;
  const files = await loadInsurerFiles(supabase, caseId);
  if (files === "error") return false;
  const ids = parseShareIds(ticked, files);
  if (ids.length === 0) return true;
  const { error } = await supabase.rpc("share_task_files", { p_task_id: taskId, p_evidence_ids: ids });
  return !error;
}

/**
 * Assigns field work or sends a re-investigation request:
 * public.create_field_task(p_case_id, p_assignee_id, p_title, p_instructions, p_checklist_template_id, p_kind, p_due_at,
 * p_location_text, p_parent_task_id). The database posts the thread message (a `request` for a re-investigation),
 * notifies the operator and moves the case to field work.
 */
export async function createFieldTaskAction(_prev: TaskFormState, formData: FormData): Promise<TaskFormState> {
  await requireRole(STAFF_ROLES);
  const values = readTaskForm(formData);
  if (!isGuid(values.case_id)) return { error: RELOAD, fieldErrors: {}, values };

  const supabase = await createClient();
  const now = new Date();
  const c = await loadCase(supabase, { id: values.case_id });
  if (c === "error") return { error: "The case could not be loaded. Try again.", fieldErrors: {}, values };
  if (!c) return { error: "This case was not found. It may have been removed.", fieldErrors: {}, values };
  if (!canRaiseTask(c.status)) {
    const why = c.status === "submitted" ? noFieldWorkReason(c.status) : "This case is closed or cancelled, so it takes no new field work.";
    return { error: why, fieldErrors: {}, values };
  }

  const [operators, checklists, tasks, categories] = await Promise.all([
    loadOperators(supabase, now),
    loadChecklistOptions(supabase, c),
    loadCaseTasks(supabase, c.id),
    loadCategoryOptions(supabase, c.template_id),
  ]);
  if (!categories) return { error: "The evidence categories could not be loaded. Try again.", fieldErrors: {}, values };
  if (!operators) return { error: "The operators could not be loaded. Try again.", fieldErrors: {}, values };

  const { errors, input } = validateTaskForm(values, {
    now,
    operatorIds: new Set(operators.map((o) => o.id)),
    checklistIds: new Set(checklists.map((o) => o.id)),
    parentIds: new Set(tasks.map((t) => t.id)),
  });
  // Items: only the ones of the chosen checklist count. Without the editor field the database copies the standard items.
  const chosen = values.checklist_id && checklists.some((o) => o.id === values.checklist_id) ? values.checklist_id : "";
  const sourceItems = chosen ? await loadChecklistItems(supabase, [chosen]) : [];
  if (!sourceItems) return { error: "The checklist items could not be loaded. Try again.", fieldErrors: {}, values };
  const itemsRaw = formData.get("items_json");
  const { items, errors: itemErrors } = validateItems(parseItemsField(typeof itemsRaw === "string" ? itemsRaw : null), {
    checklistId: chosen,
    sourceIds: new Set(sourceItems.map((i) => i.id)),
    categoryIds: new Set(categories.map((k) => k.id)),
  });
  const itemsBad = itemErrors.list !== undefined;
  if (!input || itemsBad) {
    return { error: "Check the highlighted fields.", fieldErrors: errors, values, ...(itemsBad && { itemErrors }) };
  }

  const { data: taskId, error } = await supabase.rpc("create_field_task", { ...input, ...(items && { p_items: items }) });
  if (error) {
    const message = mapDbError(error).message;
    return isItemDbError(message)
      ? { error: null, fieldErrors: {}, values, itemErrors: { rows: {}, list: message } }
      : { error: message, fieldErrors: {}, values };
  }

  const name = operators.find((o) => o.id === input.p_assignee_id)?.full_name ?? "the operator";
  const sent = input.p_kind === "re_investigation" ? `Re-investigation sent to ${name}.` : `Task assigned to ${name}.`;
  // D77: record which items came from the AI's suggestions (the task stands even when this fails).
  const linked = taskId && items ? await linkSuggestions(supabase, taskId, parseLinkRefs(formData.get("mail_links_json"), items.length)) : true;
  const shared = taskId ? await shareTicked(supabase, c.id, taskId, formData) : true;
  // Back to the case (its Next step card now shows the task's progress), with a link to the new task.
  const warnings = [
    linked ? null : "The suggestions you ticked are on the task, but could not be marked as added.",
    shared ? null : "The insurer files could not be shared: share them on the task page.",
  ].filter(Boolean);
  await setFlash(
    warnings.length ? `${sent} ${warnings.join(" ")}` : sent,
    warnings.length ? "warning" : "success",
    taskId ? { action: { label: "View task", href: `/tasks/${taskId}` } } : {},
  );
  revalidatePath("/tasks", "layout");
  revalidatePath(caseHref(c.case_ref), "layout");
  redirect(caseHref(c.case_ref));
}
