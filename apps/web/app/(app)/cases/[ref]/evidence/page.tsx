import { notFound } from "next/navigation";
import { evidenceLocation, missingCaptureColumns, withoutCaptureColumns } from "@/lib/location";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { SearchParams } from "@/lib/list-params";
import { canManageCase } from "@/lib/reports";
import { EmptyState, ErrorState } from "@/components/ui";
import { toCachedFile } from "@/lib/file-cache/view-core";
import { collapseRecordings, recordingItemFields } from "@/lib/recordings";
import { loadRecordingMeta, RECORDING_COLS, recordingColsMissing } from "@/lib/recordings-load";
import { ocrDisplay } from "@/lib/ocr-display";
import { toFileComments } from "@/lib/evidence-comments";
import { aiTextFromLabels, compiledPages, isMissingColumn, parseVideoMedia, type EvidenceItem } from "@/lib/evidence-item";
import { orderedCategories, parseFrom, parseShow, parseView, type CategoryRef } from "@/lib/evidence-groups";
import { AddFirstFiles } from "@/components/evidence/add-files";
import { EvidenceBoard } from "@/components/evidence/evidence-board";
import { correctLabels, setRelevance } from "@/app/(app)/reports/[caseRef]/actions";
import { DeletedByOperator, type DeletedFile } from "@/components/evidence/deleted-by-operator";
import { restoreEvidenceAction } from "../actions";
import { loadLocationChecks } from "@/lib/location-checks";
import { loadCase, refParam } from "../load";

/** Files are grouped in the browser, so the whole case is read at once (as the report workspace does). */
const MAX_FILES = 1000;

const SELECT =
  "id, case_id, sha256, original_filename, evidence_type, mime_type, media_info, size_bytes, storage_path, note_text, capture_source, device_info, server_received_at, device_captured_at, latitude, longitude, capture_place, capture_time_source, is_flagged, flag_reason, relevance, withdrawn_at, deleted_at, deleter:profiles!evidence_deleted_by_fkey(full_name), captured:profiles!evidence_captured_by_fkey(full_name), task:tasks!evidence_task_id_fkey(title), message:case_messages!evidence_message_id_fkey(visibility), labels:evidence_labels!evidence_labels_evidence_id_fkey(id, category_id, is_active, source, confidence, description, needs_detail, model, created_at, transcript, transcript_en, creator:profiles!evidence_labels_created_by_fkey(full_name), category:evidence_categories!evidence_labels_category_id_fkey(name)), evidence_derivatives(width, sha256, size_bytes, pixel_width), ocr:evidence_ocr!evidence_ocr_evidence_id_fkey(engine, text, summary, is_current, created_at, page_no, mean_confidence), comments:evidence_comments(id, body, created_at, author:profiles(full_name))";
// Until a migration adds evidence_labels.transcript_en (D75) / transcript (D56), the read repeats without it.
const SELECT_NO_TRANSLATION = SELECT.replace(" transcript_en,", "");
// D78: evidence_labels.details is read with a runtime-only column (the generated types do not know it yet).
const SELECT_DETAILS_ONLY = SELECT.replace(" transcript_en,", " transcript_en, details,") as typeof SELECT;
// D84: the answer to the task's intention, same runtime-only pattern (dropped first when the column is missing).
const SELECT_DETAILS = SELECT.replace(" transcript_en,", " transcript_en, details, intention_answered, intention_note,") as typeof SELECT;
const SELECT_NO_TRANSCRIPT = SELECT_NO_TRANSLATION.replace(" transcript,", "");
// D80: before 20261208200000 there is no evidence.deleted_at; the read repeats without it (nothing is deleted then).
const DELETED_COLS = " deleted_at, deleter:profiles!evidence_deleted_by_fkey(full_name),";
const noDeleted = <T extends string>(s: T) => s.replace(DELETED_COLS, "") as T;
// the deleter embed fails first (unknown relationship, PGRST200) when the column is missing
const deletedMissing = (e: { code?: string | null; message?: string | null } | null) =>
  isMissingColumn(e, "deleted_at") || isMissingColumn(e, "deleted_by") || e?.code === "PGRST200";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CaseEvidencePage({
  params,
  searchParams,
}: {
  params: Promise<{ ref: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const me = await requireRole(STAFF_ROLES);
  const [p, sp] = await Promise.all([params, searchParams]);
  const ref = refParam(p.ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();

  const supabase = await createClient();
  // D86: recording parts are read with their recording columns (cropped-out parts only count for the timeline); before
  // 20261210110000 the read repeats without them.
  const query = (cols: typeof SELECT, rec: boolean) =>
    supabase
      .from("evidence")
      .select((rec ? cols.replace(" deleted_at,", ` deleted_at,${RECORDING_COLS}`) : cols) as typeof SELECT)
      .eq("case_id", c.id)
      .order("server_received_at", { ascending: false })
      .limit(MAX_FILES);
  // D79: before 20261208100000 the read repeats without capture_place / capture_time_source
  const run = async (cols: typeof SELECT, rec: boolean) => {
    const r = await query(cols, rec);
    return missingCaptureColumns(r.error) ? query(withoutCaptureColumns(cols), rec) : r;
  };
  // D84 intention columns are dropped first, then D80 deleted_at (with its deleter embed), then D78 details.
  const readFiles = async (rec: boolean) => {
    const firstTry = await run(SELECT_DETAILS, rec);
    const noIntention = isMissingColumn(firstTry.error, "intention_answered") ? await run(SELECT_DETAILS_ONLY, rec) : firstTry;
    const deletedTry = deletedMissing(noIntention.error) ? await run(noDeleted(SELECT_DETAILS_ONLY), rec) : noIntention;
    const retried = isMissingColumn(deletedTry.error, "details") ? await run(noDeleted(SELECT), rec) : deletedTry;
    return isMissingColumn(retried.error, "transcript_en")
      ? await run(noDeleted(SELECT_NO_TRANSLATION) as typeof SELECT, rec)
      : isMissingColumn(retried.error, "transcript")
        ? await run(noDeleted(SELECT_NO_TRANSCRIPT) as typeof SELECT, rec)
        : retried;
  };
  const readWithRecording = async () => {
    const r = await readFiles(true);
    return recordingColsMissing(r.error) ? readFiles(false) : r;
  };

  // Template order and the checklist's required categories (staff read templates under RLS): the one extra read
  // pair this tab makes, next to the files.
  const [files, processing, sectionCats, checklists] = await Promise.all([
    readWithRecording(),
    supabase.from("v_evidence_processing").select("evidence_id, state").eq("case_id", c.id).limit(MAX_FILES),
    c.template_id
      ? supabase
          .from("case_template_section_categories")
          .select("category_id, position, section:case_template_sections!inner(template_id, position), category:evidence_categories(name)")
          .eq("case_template_sections.template_id", c.template_id)
      : null,
    c.template_id
      ? supabase
          .from("case_template_checklists")
          .select("is_default, checklist:checklist_templates(checklist_template_items(category_id, is_mandatory, is_extra, position, category:evidence_categories(name)))")
          .eq("template_id", c.template_id)
      : null,
  ]);
  const { data: finalData, error: finalError } = files;
  const recordingMeta = await loadRecordingMeta(supabase, c.id);
  const state = new Map((processing.data ?? []).map((r) => [r.evidence_id, r.state]));

  // Checklist: the default one linked to the template (else the first); extra items are optional by definition.
  const links = checklists?.data ?? [];
  const link = links.find((l) => l.is_default) ?? links[0] ?? null;
  const checklistItems = [...(one(link?.checklist)?.checklist_template_items ?? [])].sort((a, b) => a.position - b.position).filter((i) => i.category_id && !i.is_extra);
  const toRef = (id: string, cat: { name: string } | { name: string }[] | null): CategoryRef => ({ id, name: one(cat)?.name ?? "Category" });
  const checklistCats = checklistItems.map((i) => toRef(i.category_id!, i.category));
  const required = orderedCategories(checklistItems.filter((i) => i.is_mandatory).map((i) => toRef(i.category_id!, i.category)));
  const sectionOrder = [...(sectionCats?.data ?? [])]
    .sort((a, b) => (one(a.section)?.position ?? 0) - (one(b.section)?.position ?? 0) || a.position - b.position)
    .map((r) => toRef(r.category_id, r.category));
  const order = orderedCategories(checklistCats, sectionOrder);

  // Thumbnails (512 px copy, 384 px from older APKs, else an inline-safe original) and the viewer's image (1024 px copy,
  // 1600 px from older APKs) load in the browser
  // through the hash-checked file cache: the hashes of every variant come from this RLS read.
  // D80: files their operator deleted stay out of the board; they are listed below it (Deleted by operator).
  const rows = finalData ?? [];
  const isDeleted = (r: (typeof rows)[number]) => Boolean((r as { deleted_at?: string | null }).deleted_at);
  const deleted: DeletedFile[] = rows.filter(isDeleted).map((r) => ({
    id: r.id,
    type: r.evidence_type,
    name: r.original_filename || `${r.evidence_type} file`,
    mime: r.mime_type,
    file: r.storage_path ? toCachedFile(r) : null,
    media: r.evidence_type === "video" ? parseVideoMedia(r.media_info) : null,
    sentBy: one(r.captured)?.full_name ?? null,
    sentAt: r.server_received_at,
    deletedBy: one((r as { deleter?: { full_name: string } | { full_name: string }[] | null }).deleter)?.full_name ?? null,
    deletedAt: (r as { deleted_at?: string | null }).deleted_at as string,
  }));
  // D88: fake-GPS / network checks (staff only); empty when the table or function is not deployed yet.
  const locChecks = await loadLocationChecks(supabase, c.id);
  const mapped: EvidenceItem[] = rows.filter((r) => !isDeleted(r)).map((r) => {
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
      processing: state.get(r.id) ?? "none",
      matchScore: null,
      matchFrom: null,
      capturedAt: r.device_captured_at,
      location: evidenceLocation(r), // D79
      locationCheck: locChecks.checks.get(r.id) ?? null, // D88
      uploader: one(r.captured)?.full_name ?? (r.capture_source === "email_attachment" ? "Insurer" : null),
      size: r.size_bytes,
      sha256: r.sha256,
      needsDetail: active.some((l) => l.needs_detail),
      flagged: r.is_flagged,
      flagReason: r.flag_reason,
      withdrawn: Boolean(r.withdrawn_at),
      staffOnly: one(r.message)?.visibility === "staff",
      taskTitle: one(r.task)?.title ?? null,
      noteText: r.note_text,
      // D74: duration etc. of a video (null for other types and older APKs).
      media: r.evidence_type === "video" ? parseVideoMedia(r.media_info) : null,
      compiledPages: compiledPages(r.capture_source, r.device_info),
      ...recordingItemFields(r),
    };
  });
  // D86: one tile per recording (or per crop) instead of one per part.
  const items = collapseRecordings(mapped, recordingMeta, { canRetry: me.role === "orchestrator" || me.role === "admin" });

  // Label choices: the template's categories first, then whatever is already applied.
  const labelOptions = orderedCategories(
    order,
    items.flatMap((f) => f.labels.map((l) => ({ id: l.categoryId, name: l.name }))),
  );

  if (finalError) return <ErrorState what="The evidence list" />;
  const canEdit = canManageCase(me.role, c.office_owner_id, me.id);
  const canAdd = canEdit && c.status !== "closed" && c.status !== "cancelled"; // D92, also checked by the database
  const deletedSection = <DeletedByOperator files={deleted} caseRef={c.case_ref} canRestore={canEdit} restore={restoreEvidenceAction} />;
  if (items.length === 0 && required.length === 0)
    return (
      <>
        <EmptyState title="No files yet" />
        {canAdd && <AddFirstFiles caseId={c.id} caseRef={c.case_ref} categories={labelOptions} />}
        {deletedSection}
      </>
    );
  return (
    <>
      <h2 className="sr-only">Files of case {c.case_ref}</h2>
      <EvidenceBoard
        items={items}
        order={order}
        required={required}
        initial={{ from: parseFrom(first(sp.from)), show: parseShow(first(sp.show)), view: parseView(first(sp.view)) }}
        caseId={c.id}
        caseRef={c.case_ref}
        canEdit={canEdit}
        canAdd={canAdd}
        labelOptions={labelOptions}
        actions={{ setRelevance, correctLabels }}
        locationFlags={locChecks.flags}
      />
      {deletedSection}
      {items.length >= MAX_FILES && <p className="mt-4 text-xs text-text-muted">Showing the newest {MAX_FILES} files.</p>}
    </>
  );
}
