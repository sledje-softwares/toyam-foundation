"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { caseHref, isCaseRef } from "@/lib/cases";
import { MAX_FILES, NOTE_MAX, type FileLink } from "@/lib/office-upload/files";
import { createClient } from "@/lib/supabase/server";
import { mapDbError } from "@/lib/validation/db-errors";

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
const LinksInput = z.object({
  caseId: z.guid(),
  files: z
    .array(
      z.object({
        sha256: Sha,
        mime: z.string().max(100),
        size: z.number().int().positive(),
        copies: z.array(z.object({ width: z.number().int(), sha256: Sha, size: z.number().int().positive() })).max(2),
      }),
    )
    .min(1)
    .max(MAX_FILES),
});
type Reply = { ok?: boolean; files?: FileLink[]; error?: { code?: string; message?: string } };
const UNAVAILABLE = "The upload could not start. Try again in a moment.";

/** D92: signed upload links from the edge function `evidence-upload` (case scope), with the staff member's own session. */
export async function officeUploadLinksAction(input: z.input<typeof LinksInput>): Promise<{ ok: true; files: FileLink[] } | { ok: false; error: string }> {
  await requireRole(STAFF_ROLES);
  const parsed = LinksInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  const supabase = await createClient();
  let reply: Reply | null = null;
  try {
    const { data, error } = await supabase.functions.invoke("evidence-upload", {
      body: { scope: "case", case_id: parsed.data.caseId, files: parsed.data.files },
    });
    const ctx = (error as { context?: unknown } | null)?.context;
    reply = error ? (ctx instanceof Response ? ((await ctx.json()) as Reply) : null) : (data as Reply);
  } catch {
    reply = null;
  }
  if (reply?.ok === true && Array.isArray(reply.files)) return { ok: true, files: reply.files };
  // messages for people come with these codes only
  const say = ["forbidden", "file_too_large", "unsupported_type"].includes(reply?.error?.code ?? "") ? reply?.error?.message : null;
  return { ok: false, error: say ?? UNAVAILABLE };
}

const Num = z.number().nullable();
const RecordInput = z.object({
  caseId: z.guid(),
  caseRef: z.string(),
  clientMessageId: z.guid(),
  visibility: z.enum(["staff", "all"]),
  categoryId: z.guid().nullable(),
  note: z.string().trim().max(NOTE_MAX, { message: `Keep the note under ${NOTE_MAX} characters.` }),
  items: z
    .array(
      z.object({
        sha256: Sha,
        mime_type: z.string().max(100),
        size_bytes: z.number().int().positive(),
        storage_path: z.string().max(300),
        original_filename: z.string().max(1000),
        device_captured_at: z.iso.datetime(),
        capture_time_source: z.enum(["exif", "file"]),
        latitude: Num,
        longitude: Num,
        media: z.object({ duration_ms: z.number().int(), width: z.number().int(), height: z.number().int() }).nullable(),
        copies: z
          .array(
            z.object({
              width: z.number().int(),
              sha256: Sha,
              size_bytes: z.number().int().positive(),
              storage_path: z.string().max(400),
              pixel_width: z.number().int().positive(),
              pixel_height: z.number().int().positive(),
            }),
          )
          .max(2),
      }),
    )
    .min(1)
    .max(MAX_FILES),
});

/** D92: public.post_office_files(): records the uploaded files on the case (one thread message, all or nothing). */
export async function recordOfficeFilesAction(
  input: z.input<typeof RecordInput>,
): Promise<{ ok: true; added: number; alreadyThere: number } | { ok: false; error: string }> {
  await requireRole(STAFF_ROLES);
  const parsed = RecordInput.safeParse(input);
  if (!parsed.success) {
    const note = parsed.error.issues.find((i) => i.path[0] === "note");
    return { ok: false, error: note?.message ?? "Reload the page and try again." };
  }
  const p = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("post_office_files", {
    p_case_id: p.caseId,
    p_client_message_id: p.clientMessageId,
    p_items: p.items,
    p_visibility: p.visibility,
    p_category_id: p.categoryId ?? undefined,
    p_note: p.note || undefined,
  });
  if (error) return { ok: false, error: mapDbError(error).message };
  if (isCaseRef(p.caseRef)) revalidatePath(caseHref(p.caseRef), "layout");
  revalidatePath("/reports", "layout");
  const r = data as { added?: unknown[]; already_there?: unknown[] } | null;
  return { ok: true, added: r?.added?.length ?? 0, alreadyThere: r?.already_there?.length ?? 0 };
}
