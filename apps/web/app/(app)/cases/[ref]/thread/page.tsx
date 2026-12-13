import { notFound } from "next/navigation";
import { evidenceLocation, missingCaptureColumns, withoutCaptureColumns } from "@/lib/location";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadLocationChecks } from "@/lib/location-checks";
import { chronological, MESSAGE_MAX, THREAD_LIMIT } from "@/lib/cases";
import { toCachedFile } from "@/lib/file-cache/view-core";
import { collapseRecordings, recordingItemFields } from "@/lib/recordings";
import { loadRecordingMeta, RECORDING_COLS, recordingColsMissing } from "@/lib/recordings-load";
import { ocrDisplay } from "@/lib/ocr-display";
import { toFileComments } from "@/lib/evidence-comments";
import { aiTextFromLabels, compiledPages, isMissingColumn, parseVideoMedia } from "@/lib/evidence-item";
import { EmptyState, ErrorState } from "@/components/ui";
import { Composer } from "@/components/cases/composer";
import { ThreadView, type ThreadFile, type ThreadMessage } from "@/components/cases/thread-view";
import { postCaseMessageAction } from "../actions";
import { loadCase, refParam } from "../load";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

// Each file carries what the evidence viewer shows (labels, AI description, OCR, operator comments) and the hashes the
// browser file cache needs for the 64 px thumbnail; all read under RLS.
const FILE_COLS =
  "id, case_id, sha256, original_filename, evidence_type, mime_type, media_info, size_bytes, storage_path, note_text, capture_source, device_info, server_received_at, device_captured_at, latitude, longitude, capture_place, capture_time_source, is_flagged, flag_reason, relevance, withdrawn_at, deleted_at, captured:profiles!evidence_captured_by_fkey(full_name), labels:evidence_labels!evidence_labels_evidence_id_fkey(id, category_id, is_active, source, confidence, description, needs_detail, model, created_at, transcript, transcript_en, creator:profiles!evidence_labels_created_by_fkey(full_name), category:evidence_categories!evidence_labels_category_id_fkey(name)), evidence_derivatives(width, sha256, size_bytes, pixel_width), ocr:evidence_ocr!evidence_ocr_evidence_id_fkey(engine, text, summary, is_current, created_at, page_no, mean_confidence), comments:evidence_comments(id, body, created_at, author:profiles(full_name))";

export default async function CaseThreadPage({ params }: { params: Promise<{ ref: string }> }) {
  const me = await requireRole(STAFF_ROLES);
  const ref = refParam((await params).ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();

  const supabase = await createClient();
  const queryMessages = (fileCols: typeof FILE_COLS) =>
    supabase
      .from("case_messages")
      .select(
        `id, created_at, kind, body, visibility, withdrawn_at, sender:profiles!case_messages_sender_id_fkey(full_name, role), task:tasks!case_messages_task_id_fkey(title, kind, status), files:evidence!evidence_message_id_fkey(${fileCols})`,
      )
      .eq("case_id", c.id)
      .order("created_at", { ascending: false })
      .limit(THREAD_LIMIT);
  // D79: before 20261208100000 the read repeats without capture_place / capture_time_source
  const loadMessages = async (fileCols: typeof FILE_COLS) => {
    const r = await queryMessages(fileCols);
    return missingCaptureColumns(r.error) ? queryMessages(withoutCaptureColumns(fileCols)) : r;
  };
  // D78: `details` is a runtime-only column (generated types do not know it yet); read again without it when missing.
  // D84 intention columns, D80 evidence.deleted_at (before 20261208200000 nothing is deleted): the read steps down
  // through these lists while PostgREST names one of the newer columns as missing.
  const withDeleted = FILE_COLS;
  const noDeleted = FILE_COLS.replace(" deleted_at,", "") as typeof FILE_COLS;
  const withDetails = (cols: typeof FILE_COLS) => cols.replace(" transcript_en,", " transcript_en, details,") as typeof FILE_COLS;
  const attempts: (typeof FILE_COLS)[] = [
    FILE_COLS.replace(" transcript_en,", " transcript_en, details, intention_answered, intention_note,") as typeof FILE_COLS,
    withDetails(withDeleted),
    withDetails(noDeleted),
    noDeleted,
  ];
  const readChain = async (list: (typeof FILE_COLS)[]) => {
    let r = await loadMessages(list[0]);
    for (const cols of list.slice(1)) {
      if (!["intention_answered", "intention_note", "details", "deleted_at"].some((col) => isMissingColumn(r.error, col))) break;
      r = await loadMessages(cols);
    }
    return r;
  };
  // D86: recording parts carry recording_id / part / length / cropped_out_at (cropped-out parts are read for the timeline
  // only); before 20261210110000 the whole chain repeats without them.
  let read = await readChain(attempts.map((a) => a.replace(" deleted_at,", ` deleted_at,${RECORDING_COLS}`) as typeof FILE_COLS));
  if (recordingColsMissing(read.error)) read = await readChain(attempts);
  const { data, error } = read;

  // Read pointer for ticks / unread counts; failure is not worth an error on screen.
  await supabase.rpc("mark_thread_read", { p_case_id: c.id });

  const hadFiles = new Set((data ?? []).filter((m) => (m.files ?? []).length > 0).map((m) => m.id));
  const recordingMeta = await loadRecordingMeta(supabase, c.id);
  const locChecks = (await loadLocationChecks(supabase, c.id)).checks; // D88 (staff only; empty when not deployed)
  const canRetry = me.role === "orchestrator" || me.role === "admin";
  const messages: ThreadMessage[] = chronological(
    (data ?? []).map((m) => {
      const task = one(m.task);
      // D80: a file its operator deleted leaves the thread (listed under Deleted by operator on the Evidence tab).
      const files: ThreadFile[] = (m.files ?? []).filter((r) => !(r as { deleted_at?: string | null }).deleted_at).map((r) => {
        const active = (r.labels ?? []).filter((l) => l.is_active);
        return {
          id: r.id,
          type: r.evidence_type,
          name: r.original_filename || `${r.evidence_type} file`,
          mime: r.mime_type,
          source: r.capture_source,
          server_received_at: r.server_received_at,
          relevance: r.relevance,
          file: r.storage_path ? toCachedFile(r) : null,
          labels: active.map((l) => ({
            categoryId: l.category_id,
            name: one(l.category)?.name ?? "Category",
            confidence: l.confidence,
            source: l.source,
            model: l.model,
            setBy: one(l.creator)?.full_name ?? null,
            setAt: l.created_at,
          })),
          ...aiTextFromLabels(r.labels),
          comments: toFileComments(r.comments),
          ocr: ocrDisplay(r.ocr),
          processing: null,
          matchScore: null,
          matchFrom: null,
          capturedAt: r.device_captured_at,
      location: evidenceLocation(r), // D79
          locationCheck: locChecks.get(r.id) ?? null, // D88
          uploader: one(r.captured)?.full_name ?? (r.capture_source === "email_attachment" ? "Insurer" : null),
          size: r.size_bytes,
          sha256: r.sha256,
          needsDetail: active.some((l) => l.needs_detail),
          flagged: r.is_flagged,
          flagReason: r.flag_reason,
          withdrawn: Boolean(r.withdrawn_at),
          staffOnly: m.visibility === "staff",
          taskTitle: task?.title ?? null,
          noteText: r.note_text,
          media: r.evidence_type === "video" ? parseVideoMedia(r.media_info) : null,
          compiledPages: compiledPages(r.capture_source, r.device_info),
          ...recordingItemFields(r),
        };
      });
      return { ...m, sender: one(m.sender), task, files, hadFiles: (m.files ?? []).length > 0 };
    }),
  );
  // D86: parts of one recording become one tile (or one per crop), shown in the message of the part it replaces.
  const collapsed = collapseRecordings(
    messages.flatMap((m) => m.files),
    recordingMeta,
    { canRetry },
  );
  const owner = new Map(messages.flatMap((m) => m.files.map((f) => [f.id, m.id] as const)));
  const placed = messages.map((m) => ({ ...m, files: collapsed.filter((f) => owner.get(f.recording?.anchorId ?? f.id) === m.id) }));
  const visibleMessages = placed.filter((m) => !(hadFiles.has(m.id) && m.files.length === 0 && !m.body?.trim()));

  return (
    <div className="max-w-4xl space-y-4">
      {error ? (
        <ErrorState what="The thread" />
      ) : visibleMessages.length === 0 ? (
        <EmptyState title="No messages yet" />
      ) : (
        <>
          {/* The tab shows the count; only say more when the list is cut. Phones get a jump to the composer. */}
          <div className={`flex flex-wrap items-center justify-between gap-2 text-sm text-text-muted ${visibleMessages.length >= THREAD_LIMIT ? "" : "lg:hidden"}`}>
            {visibleMessages.length >= THREAD_LIMIT && <span>Latest {THREAD_LIMIT} messages</span>}
            <a href="#composer" className="ml-auto inline-flex min-h-11 items-center rounded-full px-3 font-medium text-primary hover:bg-primary-soft lg:hidden">
              Latest ↓
            </a>
          </div>
          <ThreadView messages={visibleMessages} caseRef={c.case_ref} />
        </>
      )}
      <Composer caseId={c.id} caseRef={c.case_ref} action={postCaseMessageAction} maxLength={MESSAGE_MAX} />
    </div>
  );
}
