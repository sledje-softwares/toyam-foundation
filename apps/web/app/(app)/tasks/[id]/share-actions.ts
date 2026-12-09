"use server";

import { revalidatePath } from "next/cache";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { isGuid } from "@/lib/tasks";
import type { TaskActionResult } from "@/lib/tasks-actions";
import { mapDbError } from "@/lib/validation/db-errors";
import { loadInsurerFiles } from "@/lib/insurer-files-load";
import { parseShareIds } from "@/lib/insurer-files";

const fail = (error: string): TaskActionResult => ({ error, fieldErrors: {} });

/**
 * D81: share more insurer files with the task's operator (public.share_task_files) or stop sharing one
 * (public.unshare_task_files). The database checks D44 scope, the open task and the file kind.
 */
export async function shareTaskFilesAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const taskId = String(formData.get("task_id") ?? "");
  if (!isGuid(taskId)) return fail("Reload the page and try again.");
  const supabase = await createClient();
  const { data: t } = await supabase.from("tasks").select("id, case_id").eq("id", taskId).maybeSingle();
  if (!t) return fail("This task was not found.");
  const files = await loadInsurerFiles(supabase, t.case_id);
  if (files === "error") return fail("The insurer files could not be loaded. Try again.");
  const ids = parseShareIds(formData.getAll("share_evidence_id"), files);
  if (ids.length === 0) return fail("Tick at least one file.");
  const { data, error } = await supabase.rpc("share_task_files", { p_task_id: taskId, p_evidence_ids: ids });
  if (error) return fail(mapDbError(error).message);
  revalidatePath(`/tasks/${taskId}`);
  const n = Number(data ?? 0);
  return { error: null, fieldErrors: {}, message: n === 1 ? "1 file shared with the operator." : `${n} files shared with the operator.` };
}

export async function unshareTaskFileAction(formData: FormData): Promise<TaskActionResult> {
  await requireRole(STAFF_ROLES);
  const taskId = String(formData.get("task_id") ?? "");
  const evidenceId = String(formData.get("evidence_id") ?? "");
  if (!isGuid(taskId) || !isGuid(evidenceId)) return fail("Reload the page and try again.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("unshare_task_files", { p_task_id: taskId, p_evidence_ids: [evidenceId] });
  if (error) return fail(mapDbError(error).message);
  revalidatePath(`/tasks/${taskId}`);
  return { error: null, fieldErrors: {}, message: "The operator no longer sees this file." };
}
