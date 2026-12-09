"use server";

import { revalidatePath } from "next/cache";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { caseHref, isGuid } from "@/lib/tasks";
import type { TaskActionResult } from "@/lib/tasks-actions";
import { intentionError, normaliseIntention } from "@/lib/task-intention";
import { mapDbError } from "@/lib/validation/db-errors";

/**
 * D84: public.set_task_intention(p_task_id, p_intention). The database checks the caller (staff, D44 scope, open task,
 * case still taking field work), posts the thread line the operator sees, notifies him and writes the audit row.
 */
export async function setTaskIntentionAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const taskId = String(formData.get("task_id") ?? "");
  const raw = formData.get("intention");
  const text = normaliseIntention(typeof raw === "string" ? raw : "");
  if (!isGuid(taskId)) return { error: "Reload the page and try again.", fieldErrors: {} };
  const problem = intentionError(text);
  if (problem) return { error: "Check the highlighted field.", fieldErrors: { intention: problem } };

  const supabase = await createClient();
  const { data: t } = await supabase.from("tasks").select("id, cases!inner(case_ref)").eq("id", taskId).maybeSingle();
  if (!t) return { error: "This task was not found.", fieldErrors: {} };
  const { data: changed, error } = await supabase.rpc("set_task_intention", { p_task_id: taskId, p_intention: text });
  if (error) return { error: mapDbError(error).message, fieldErrors: {} };

  revalidatePath(`/tasks/${taskId}`);
  revalidatePath(caseHref(t.cases.case_ref), "layout");
  return {
    error: null,
    fieldErrors: {},
    message: !changed ? "Nothing changed." : text ? "What to look for updated. The operator is notified." : "What to look for removed. The operator is notified.",
  };
}
