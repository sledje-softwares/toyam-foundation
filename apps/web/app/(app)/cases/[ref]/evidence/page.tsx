import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { applyListParams, buildHref, parseListParams, type ListConfig, type SearchParams } from "@/lib/list-params";
import { caseHref, parseEvidenceSource } from "@/lib/cases";
import { EmptyState, ErrorState, FilterBar, Pagination } from "@/components/ui";
import { toCachedFile } from "@/lib/file-cache/view-core";
import { ocrDisplay } from "@/lib/ocr-display";
import { toFileComments } from "@/lib/evidence-comments";
import { aiTextFromLabels, isMissingColumn, type EvidenceItem } from "@/lib/evidence-item";
import { EvidenceGallery } from "@/components/evidence/evidence-gallery";
import { loadCase, refParam } from "../load";

const LIST: ListConfig = {
  pageSize: 100,
  sortable: ["server_received_at"],
  defaultSort: { key: "server_received_at", dir: "desc" },
};

const SELECT =
  "id, case_id, sha256, original_filename, evidence_type, mime_type, size_bytes, storage_path, note_text, capture_source, server_received_at, device_captured_at, is_flagged, flag_reason, relevance, withdrawn_at, captured:profiles!evidence_captured_by_fkey(full_name), task:tasks!evidence_task_id_fkey(title), message:case_messages!evidence_message_id_fkey(visibility), labels:evidence_labels!evidence_labels_evidence_id_fkey(id, category_id, is_active, source, confidence, description, needs_detail, model, created_at, transcript, creator:profiles!evidence_labels_created_by_fkey(full_name), category:evidence_categories!evidence_labels_category_id_fkey(name)), evidence_derivatives(width, sha256, size_bytes, pixel_width), ocr:evidence_ocr!evidence_ocr_evidence_id_fkey(engine, text, summary, is_current, created_at, page_no, mean_confidence), comments:evidence_comments(id, body, created_at, author:profiles(full_name))";
// Until the parallel migration adds evidence_labels.transcript, the read repeats without it.
const SELECT_NO_TRANSCRIPT = SELECT.replace(" transcript,", "");

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export default async function CaseEvidencePage({
  params,
  searchParams,
}: {
  params: Promise<{ ref: string }>;
  searchParams: Promise<SearchParams>;
}) {
  await requireRole(STAFF_ROLES);
  const [p, sp] = await Promise.all([params, searchParams]);
  const ref = refParam(p.ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();
  const base = caseHref(c.case_ref, "evidence");

  const list = parseListParams(sp, LIST);
  const source = parseEvidenceSource(sp.source);
  const flagged = sp.flagged === "1";
  const grouped = sp.group === "label";

  const supabase = await createClient();
  const run = (cols: typeof SELECT) => {
    let query = supabase.from("evidence").select(cols, { count: "exact" }).eq("case_id", c.id);
    if (source === "email") query = query.eq("capture_source", "email_attachment");
    if (source === "field") query = query.neq("capture_source", "email_attachment");
    if (flagged) query = query.eq("is_flagged", true);
    return applyListParams(query, list, LIST);
  };

  const [firstTry, processing] = await Promise.all([run(SELECT), supabase.from("v_evidence_processing").select("evidence_id, state").eq("case_id", c.id)]);
  const { data, count, error } = isMissingColumn(firstTry.error, "transcript") ? await run(SELECT_NO_TRANSCRIPT as typeof SELECT) : firstTry;
  const state = new Map((processing.data ?? []).map((r) => [r.evidence_id, r.state]));

  // Thumbnails (384 px copy, else an inline-safe original) and the viewer's image (1600 px copy) load in the browser
  // through the hash-checked file cache: the hashes of every variant come from this RLS read.
  const items: EvidenceItem[] = (data ?? []).map((r) => {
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
    };
  });

  const newestFirst = list.sort === "server_received_at" && list.dir === "desc";
  const sortHref = buildHref(base, sp, { sort: "server_received_at", dir: newestFirst ? "asc" : "desc" });

  return (
    <>
      <Suspense>
        <FilterBar
          noSearch
          total={count ?? 0}
          filters={[
            {
              name: "source",
              label: "From",
              options: [
                { value: "field", label: "Field and office uploads" },
                { value: "email", label: "Insurer email" },
              ],
            },
            { name: "flagged", label: "Flagged", allLabel: "Flagged: any", options: [{ value: "1", label: "Flagged only" }] },
            { name: "group", label: "Group", allLabel: "No grouping", options: [{ value: "label", label: "By label" }] },
          ]}
        />
      </Suspense>
      {items.length > 0 && (
        <p className="-mt-1 mb-3">
          <Link
            href={sortHref}
            aria-label={`Sorted ${newestFirst ? "newest" : "oldest"} first. Show ${newestFirst ? "oldest" : "newest"} first`}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-surface px-3 text-[13px] font-medium text-slate-700 hover:border-slate-300"
          >
            {newestFirst ? "Newest first" : "Oldest first"}
            <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M5 3v10M2.5 10.5L5 13l2.5-2.5M11 13V3M8.5 5.5L11 3l2.5 2.5" />
            </svg>
          </Link>
        </p>
      )}
      {error ? (
        <ErrorState what="The evidence list" />
      ) : items.length === 0 ? (
        <EmptyState filtered={Boolean(source || flagged)} title="No files yet" />
      ) : (
        <>
          <h2 className="sr-only">Files of case {c.case_ref}</h2>
          <EvidenceGallery items={items} grouped={grouped} />
          <div className="mt-4">
            <Pagination page={list.page} pageSize={list.pageSize} total={count ?? 0} basePath={base} searchParams={sp} />
          </div>
        </>
      )}
    </>
  );
}
