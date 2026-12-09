/**
 * D81: reads the case's insurer mail files and a task's shares with the signed-in user's client (RLS: staff in D44
 * scope). Never a service-role key.
 */
import type { createClient } from "@/lib/supabase/server";
import { toCachedFile } from "./file-cache/view-core";
import { isShareableMime, type InsurerFile, type TaskShare } from "./insurer-files";

type Supabase = Awaited<ReturnType<typeof createClient>>;

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

const FILES =
  "id, case_id, evidence_type, mime_type, sha256, size_bytes, storage_path, original_filename, server_received_at, withdrawn_at, evidence_derivatives(width, sha256, size_bytes, pixel_width), labels:evidence_labels!evidence_labels_evidence_id_fkey(is_active, created_at, category:evidence_categories!evidence_labels_category_id_fkey(name)), attachment:email_attachments!evidence_email_attachment_id_fkey(email:emails!email_attachments_email_id_fkey(subject, received_at))";

/** Insurer mail files of the case, oldest mail first; "error" when the read failed. */
export async function loadInsurerFiles(supabase: Supabase, caseId: string): Promise<InsurerFile[] | "error"> {
  const { data, error } = await supabase
    .from("evidence")
    .select(FILES)
    .eq("case_id", caseId)
    .eq("capture_source", "email_attachment")
    .is("withdrawn_at", null)
    .order("server_received_at")
    .limit(200);
  if (error) return "error";
  return (data ?? []).map((r) => {
    const label = (r.labels ?? []).filter((l) => l.is_active).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
    const mail = one(one(r.attachment)?.email);
    return {
      id: r.id,
      name: r.original_filename ?? "File",
      mime: r.mime_type,
      type: r.evidence_type,
      size: r.size_bytes,
      category: one(label?.category)?.name ?? null,
      mailSubject: mail?.subject ?? null,
      mailReceivedAt: mail?.received_at ?? null,
      file: r.storage_path ? toCachedFile(r) : null,
      shareable: isShareableMime(r.mime_type) && Boolean(r.storage_path),
    };
  });
}

/** Every share of the task (active and stopped) with the names of who shared / stopped; "error" when the read failed. */
export async function loadTaskShares(supabase: Supabase, taskId: string): Promise<TaskShare[] | "error"> {
  const { data, error } = await supabase
    .from("task_shared_files")
    .select(
      "id, evidence_id, shared_at, unshared_at, sharer:profiles!task_shared_files_shared_by_fkey(full_name), unsharer:profiles!task_shared_files_unshared_by_fkey(full_name)",
    )
    .eq("task_id", taskId)
    .order("shared_at")
    .limit(500);
  if (error) return "error";
  return (data ?? []).map((r) => ({
    id: r.id,
    evidenceId: r.evidence_id,
    sharedAt: r.shared_at,
    sharedBy: one(r.sharer)?.full_name ?? null,
    unsharedAt: r.unshared_at,
    unsharedBy: one(r.unsharer)?.full_name ?? null,
  }));
}
