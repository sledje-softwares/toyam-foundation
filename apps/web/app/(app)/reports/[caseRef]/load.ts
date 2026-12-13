import { createClient } from "@/lib/supabase/server";
import { loadLocationChecks, type LocationFlags } from "@/lib/location-checks";
import { evidenceLocation, missingCaptureColumns, withoutCaptureColumns } from "@/lib/location";
import type { Json } from "@/lib/database.types";
import {
  bestMatchOrigins,
  bestMatchScores,
  buildWorkspace,
  focusSection,
  MATCH_MIN_SCORE,
  sectionEvidence,
  type PanelFile,
  type VersionRow,
  type WorkspaceSection,
} from "@/lib/reports";
import type { Enums } from "@/lib/database.types";
import { toCachedFile } from "@/lib/file-cache/view-core";
import { loadRecordingMeta, RECORDING_COLS, recordingColsMissing, withCroppedOutFilter } from "@/lib/recordings-load";
import { collapseRecordings, recordingItemFields } from "@/lib/recordings";
import { ocrDisplay } from "@/lib/ocr-display";
import { toFileComments } from "@/lib/evidence-comments";
import { aiTextFromLabels, compiledPages, intentionFromLabels, isMissingColumn, parseVideoMedia } from "@/lib/evidence-item";
import { intentionGaps, type IntentionGap, type IntentionGapFile } from "@/lib/task-intention";
import type { SendRow, SendTarget } from "@/lib/report-send-core";
import { assistRefIds, type UnreviewedItem } from "@/lib/report-review";
import {
  groupMandatoryPending,
  threadAwaitingReply,
  type GapData,
  type SectionPanel,
  type ThreadMessageLite,
} from "@/lib/report-workspace";

type Supabase = Awaited<ReturnType<typeof createClient>>;

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export type Workspace = {
  case: {
    id: string;
    case_ref: string;
    status: Enums<"case_status">;
    insurer_claim_no: string;
    due_at: string | null;
    office_owner_id: string | null;
    owner: string | null;
    insurer: { name: string; code: string } | null;
  };
  template: {
    id: string;
    name: string;
    variant: string;
    version: number;
    requires_approval: boolean;
    output_formats: string[];
    default_output_format: string;
    report_email: unknown;
    is_active: boolean;
  } | null;
  sections: WorkspaceSection[];
  /** The section opened first (requested, else the first with a required field missing, else the first). */
  focused: WorkspaceSection | null;
  /** Every file of the case once (section-independent; match scores are per section in `sectionPanels`). */
  files: PanelFile[];
  /** Per section id: its categories, the ids of the files beside it, and the field-match scores for them. */
  sectionPanels: Record<string, SectionPanel>;
  labelOptions: { id: string; name: string }[];
  /** Open field tasks (pending / in progress): approval waits for them (report_approvals_guard). */
  openTasks: number;
  versions: VersionRow[];
  lastSubmission: { submitted_at: string; channel: Enums<"submission_channel"> } | null;
  /** 8.2: report emails of the case, newest first. */
  sends: SendRow[];
  /** report_send_target(): the insurer's latest mail to reply to; null when none or not allowed. */
  sendTarget: SendTarget | null;
  /** Field values by key (subject / file name patterns). */
  valuesByKey: Record<string, string>;
  /** Field key -> section key (cross-check badges open the right section). */
  sectionOfField: Record<string, string>;
  /** Field key -> label (cross-check popovers and gap lines name the field). */
  labelOfField: Record<string, string>;
  /** The advisory gap checklist, rules only (docs/17 E); the browser adds the cross-check counts. */
  gaps: GapData;
  /** D71: boxes still holding "AI draft · not reviewed" text, in template order. */
  aiUnreviewed: UnreviewedItem[];
  /** D88: counts of fake-location / network-far files in use (staff only). */
  locationFlags: LocationFlags;
};

/**
 * case_unreviewed_ai_fields rows (template order) with the evidence the AI cited for each box (source_ref of the
 * stored value). Rows of fields the page does not show are dropped.
 */
export function unreviewedItems(
  rows: { field_key: string; section_key: string; draft_id: string }[] | null | undefined,
  sourceRefByKey: Record<string, Json | null | undefined>,
  shownKeys: ReadonlySet<string>,
): UnreviewedItem[] {
  return (rows ?? [])
    .filter((r) => shownKeys.has(r.field_key))
    .map((r) => ({ fieldKey: r.field_key, sectionKey: r.section_key, draftId: r.draft_id, refs: assistRefIds(sourceRefByKey[r.field_key] ?? null) }));
}

const PLACEHOLDER = /\[to be confirmed/i;

/**
 * D84: tasks with an intention and the citable files of the case with their newest AI verdict. The one place that
 * decides which files count for the intention gap (not withdrawn, not marked not relevant, not notes); a database
 * without 20261208600000 gives no lines (both reads fail on the missing column and are ignored).
 */
async function loadIntentionGaps(supabase: Supabase, caseId: string): Promise<IntentionGap[]> {
  const [tasksRes, filesRes] = await Promise.all([
    supabase.from("tasks").select("id, title, status, intention").eq("case_id", caseId).neq("status", "cancelled").not("intention", "is", null).limit(200),
    withCroppedOutFilter((ex) => {
      const q = supabase
        .from("evidence")
        .select("id, task_id, evidence_labels(source, is_active, created_at, intention_answered, intention_note)")
        .eq("case_id", caseId)
        .is("withdrawn_at", null)
        .is("deleted_at", null) // D80: a file its operator deleted answers nothing
        .neq("relevance", "not_relevant")
        .neq("evidence_type", "note")
        .not("task_id", "is", null);
      return (ex ? q.is("cropped_out_at", null) : q).limit(1000); // D86: cropped-out recording parts answer nothing
    }),
  ]);
  if (tasksRes.error || filesRes.error || !tasksRes.data?.length) return [];
  const files: IntentionGapFile[] = (filesRes.data ?? []).map((e) => {
    const rows = e.evidence_labels ?? [];
    const it = intentionFromLabels(rows);
    return { taskId: e.task_id, hasAiLabel: rows.some((r) => r.source === "llm"), answered: it?.answered ?? null, note: it?.note ?? null };
  });
  return intentionGaps(tasksRes.data, files);
}

/** The gap checklist inputs that need their own reads (judgement, draft, mandatory checklist items, thread). */
async function loadGapExtras(supabase: Supabase, caseId: string, templateId: string | null) {
  const [tplRes, judgementRes, unreviewedRes, checklistRes, tasksRes, msgRes] = await Promise.all([
    templateId ? supabase.from("case_templates").select("judgement").eq("id", templateId).maybeSingle() : null,
    supabase.from("case_judgements").select("id").eq("case_id", caseId).order("created_at", { ascending: false }).limit(1),
    // D71: boxes still holding unreviewed AI draft text (RLS: staff in scope; nothing for others).
    supabase.rpc("case_unreviewed_ai_fields", { p_case_id: caseId }),
    supabase.from("v_case_checklist").select("task_id, is_mandatory, status").eq("case_id", caseId).eq("is_mandatory", true).eq("status", "pending").limit(500),
    supabase.from("tasks").select("id, title, status").eq("case_id", caseId).neq("status", "cancelled").limit(200),
    supabase
      .from("case_messages")
      .select("created_at, kind, visibility, withdrawn_at, sender:profiles!case_messages_sender_id_fkey(role)")
      .eq("case_id", caseId)
      .order("created_at", { ascending: false })
      .limit(60),
  ]);
  return {
    hasJudgement: !!tplRes?.data?.judgement,
    judgementId: judgementRes.data?.[0]?.id ?? null,
    unreviewed: unreviewedRes.error ? [] : (unreviewedRes.data ?? []),
    checklist: checklistRes.data ?? [],
    tasks: tasksRes.data ?? [],
    messages: (msgRes.data ?? []).map(
      (m): ThreadMessageLite => ({
        created_at: m.created_at,
        kind: m.kind,
        visibility: m.visibility,
        withdrawn: !!m.withdrawn_at,
        senderRole: one(m.sender)?.role ?? null,
      }),
    ),
  };
}

const PANEL_EVIDENCE =
  "id, case_id, sha256, size_bytes, evidence_type, mime_type, media_info, original_filename, storage_backend, storage_path, capture_source, device_info, server_received_at, device_captured_at, latitude, longitude, capture_place, capture_time_source, relevance, is_flagged, flag_reason, captured:profiles!evidence_captured_by_fkey(full_name), evidence_labels(category_id, confidence, source, is_active, description, needs_detail, model, created_at, transcript, transcript_en, creator:profiles!evidence_labels_created_by_fkey(full_name)), evidence_derivatives(width, sha256, size_bytes, pixel_width), evidence_ocr(engine, text, summary, is_current, created_at, page_no, mean_confidence), comments:evidence_comments(id, body, created_at, author:profiles(full_name))";
const PANEL_EVIDENCE_NO_TRANSLATION = PANEL_EVIDENCE.replace(" transcript_en,", "");
const PANEL_EVIDENCE_NO_TRANSCRIPT = PANEL_EVIDENCE_NO_TRANSLATION.replace(" transcript,", "");

/**
 * The case's files for the panel. `evidence_labels.transcript` (D56) and `transcript_en` (D75) come with migrations:
 * until one exists the read is repeated without it (nothing shown for it) instead of failing the whole workspace. Every label row is read
 * (inactive ones too): the labels shown are the active ones, the AI description / transcript come from the newest LLM row.
 */
async function loadPanelEvidence(supabase: Supabase, caseId: string) {
  // D86: recording parts carry their recording columns (cropped-out parts are read too: they only count for the timeline
  // and collapseRecordings drops them); before the migration the whole read repeats without them.
  const r = await loadPanelEvidenceCols(supabase, caseId, true);
  return recordingColsMissing(r.error) ? loadPanelEvidenceCols(supabase, caseId, false) : r;
}

async function loadPanelEvidenceCols(supabase: Supabase, caseId: string, recording: boolean) {
  const query = (plain: typeof PANEL_EVIDENCE) =>
    supabase
      .from("evidence")
      .select((recording ? plain.replace(" relevance,", ` relevance,${RECORDING_COLS}`) : plain) as typeof PANEL_EVIDENCE)
      .eq("case_id", caseId)
      .is("withdrawn_at", null)
      .is("deleted_at", null) // D80
      .neq("evidence_type", "note")
      .order("server_received_at", { ascending: false })
      .limit(1000);
  // D79: before 20261208100000 the read repeats without capture_place / capture_time_source
  const run = async (cols: typeof PANEL_EVIDENCE) => {
    const r = await query(cols);
    return missingCaptureColumns(r.error) ? query(withoutCaptureColumns(cols)) : r;
  };
  // D78: `details` is a runtime-only column (generated types do not know it yet); dropped again when missing.
  // D84: the answer to the task's intention, dropped first when its columns are missing.
  const withIntention = await run(PANEL_EVIDENCE.replace(" transcript_en,", " transcript_en, details, intention_answered, intention_note,") as typeof PANEL_EVIDENCE);
  const withDetails = isMissingColumn(withIntention.error, "intention_answered")
    ? await run(PANEL_EVIDENCE.replace(" transcript_en,", " transcript_en, details,") as typeof PANEL_EVIDENCE)
    : withIntention;
  const first = isMissingColumn(withDetails.error, "details") ? await run(PANEL_EVIDENCE) : withDetails;
  if (isMissingColumn(first.error, "transcript_en")) return run(PANEL_EVIDENCE_NO_TRANSLATION as typeof PANEL_EVIDENCE);
  if (!isMissingColumn(first.error, "transcript")) return first;
  return run(PANEL_EVIDENCE_NO_TRANSCRIPT as typeof PANEL_EVIDENCE);
}

/** Everything the workspace shows, read with the user's session (RLS applies). null = not found, "error" = load failed. */
export async function loadWorkspace(supabase: Supabase, caseRef: string, requestedSection: string | null): Promise<Workspace | null | "error"> {
  const { data: c, error } = await supabase
    .from("cases")
    .select(
      "id, case_ref, status, insurer_claim_no, due_at, office_owner_id, template_id, insurers(name, code), owner:profiles!cases_office_owner_id_fkey(full_name), case_templates(id, name, variant, version, requires_approval, output_formats, default_output_format, report_email, is_active)",
    )
    .eq("case_ref", caseRef)
    .maybeSingle();
  if (error) return "error";
  if (!c) return null;

  const tpl = one(c.case_templates);
  const base = {
    id: c.id,
    case_ref: c.case_ref,
    status: c.status,
    insurer_claim_no: c.insurer_claim_no,
    due_at: c.due_at,
    office_owner_id: c.office_owner_id,
    owner: one(c.owner)?.full_name ?? null,
    insurer: one(c.insurers),
  };

  const [sectionsRes, fieldsRes, valuesRes, sectionCatsRes, categoriesRes, evidenceRes, processingRes, reportsRes, submissionRes, sendsRes, targetRes, tasksRes] = await Promise.all([
    tpl ? supabase.from("case_template_sections").select("id, key, title, position, guidance").eq("template_id", tpl.id) : null,
    tpl
      ? supabase.from("case_template_fields").select("id, section_id, key, label, field_type, source, is_required, options, help_text, position").eq("template_id", tpl.id)
      : null,
    supabase.from("case_field_values").select("field_id, value, source, updated_at, source_ref").eq("case_id", c.id),
    tpl
      ? supabase
          .from("case_template_section_categories")
          .select("section_id, category_id, position, case_template_sections!inner(template_id)")
          .eq("case_template_sections.template_id", tpl.id)
      : null,
    supabase.from("evidence_categories").select("id, code, name"),
    loadPanelEvidence(supabase, c.id),
    supabase.from("v_evidence_processing").select("evidence_id, state").eq("case_id", c.id).limit(1000),
    supabase
      .from("reports")
      .select(
        "id, version, origin, created_at, notes, creator:profiles!reports_uploaded_by_fkey(full_name), report_files(format, size_bytes), report_approvals(id, decision, requested_by, requested_at, decided_at, comments, requester:profiles!report_approvals_requested_by_fkey(full_name), decider:profiles!report_approvals_decided_by_fkey(full_name))",
      )
      .eq("case_id", c.id)
      .order("version", { ascending: false }),
    supabase.from("submissions").select("submitted_at, channel").eq("case_id", c.id).order("submitted_at", { ascending: false }).limit(1),
    supabase
      .from("report_sends")
      .select(
        "id, report_id, status, formats, to_addresses, cc_addresses, subject, requested_at, sent_at, attempts, error, test_recipient, requester:profiles!report_sends_requested_by_fkey(full_name)",
      )
      .eq("case_id", c.id)
      .order("requested_at", { ascending: false })
      .limit(20),
    // Raises 42501 for staff who do not manage the case: then there is simply no target.
    supabase.rpc("report_send_target", { p_case_id: c.id }),
    supabase.from("tasks").select("id", { count: "exact", head: true }).eq("case_id", c.id).in("status", ["pending", "in_progress"]),
  ]);
  if (sectionsRes?.error || fieldsRes?.error || valuesRes.error || evidenceRes.error || reportsRes.error) return "error";

  const sections = buildWorkspace(sectionsRes?.data ?? [], fieldsRes?.data ?? [], valuesRes.data ?? []);
  const focused = focusSection(sections, requestedSection);
  const catName = new Map((categoriesRes.data ?? []).map((k) => [k.id, k.name]));
  const sectionCats = [...(sectionCatsRes?.data ?? [])].sort((a, b) => a.position - b.position);

  // Field matches and suggestions for every section's fields (sections switch in the browser), this case's files only.
  const allFieldIds = sections.flatMap((s) => s.fields.map((f) => f.id));
  const [matchesRes, suggestionsRes] = allFieldIds.length
    ? await Promise.all([
        withCroppedOutFilter((ex) => {
          const q = supabase
            .from("evidence_field_matches")
            .select("evidence_id, field_id, score, model, evidence!inner(case_id, deleted_at)")
            .eq("evidence.case_id", c.id)
            .is("evidence.deleted_at", null) // D80
            .in("field_id", allFieldIds)
            .gte("score", MATCH_MIN_SCORE);
          return (ex ? q.is("evidence.cropped_out_at", null) : q).limit(5000); // D86
        }),
        withCroppedOutFilter((ex) => {
          const q = supabase
            .from("field_suggestions")
            .select("field_id, evidence!inner(case_id, deleted_at)")
            .eq("evidence.case_id", c.id)
            .is("evidence.deleted_at", null) // D80
            .in("field_id", allFieldIds)
            .eq("status", "pending");
          return (ex ? q.is("evidence.cropped_out_at", null) : q).limit(5000); // D86
        }),
      ])
    : [null, null];
  const processing = new Map((processingRes.data ?? []).map((p) => [p.evidence_id, p.state]));

  // D86: one entry per recording / crop instead of one per part (cropped-out parts drop out here).
  const recordingMeta = await loadRecordingMeta(supabase, c.id);
  const locChecks = await loadLocationChecks(supabase, c.id); // D88: staff only; empty when not deployed
  const mappedFiles: PanelFile[] = (evidenceRes.data ?? []).map((e) => {
    const labels = (e.evidence_labels ?? []).filter((l) => l.is_active);
    return {
      id: e.id,
      server_received_at: e.server_received_at,
      relevance: e.relevance,
      categoryIds: labels.map((l) => l.category_id),
      type: e.evidence_type,
      name: e.original_filename ?? `${e.evidence_type} ${e.id.slice(0, 8)}`,
      mime: e.mime_type,
      source: e.capture_source,
      backend: e.storage_backend,
      labels: labels.map((l) => ({
        categoryId: l.category_id,
        name: catName.get(l.category_id) ?? "Unknown",
        confidence: l.confidence,
        source: l.source,
        model: l.model,
        setBy: one(l.creator)?.full_name ?? null,
        setAt: l.created_at,
      })),
      // Description and transcript: newest LLM answer, also after an office relabel deactivated it.
      ...aiTextFromLabels(e.evidence_labels),
      needsDetail: labels.some((l) => l.needs_detail),
      comments: toFileComments(e.comments),
      ocr: ocrDisplay(e.evidence_ocr),
      processing: processing.get(e.id) ?? null,
      capturedAt: e.device_captured_at,
      location: evidenceLocation(e), // D79
      locationCheck: locChecks.checks.get(e.id) ?? null, // D88
      uploader: one(e.captured)?.full_name ?? (e.capture_source === "email_attachment" ? "Insurer" : null),
      size: e.size_bytes,
      sha256: e.sha256,
      flagged: e.is_flagged,
      flagReason: e.flag_reason,
      // Per section (sectionPanels); filled in by the browser for the section shown.
      matchScore: null,
      matchFrom: null,
      // Thumbnails / previews load in the browser through the hash-checked file cache (no links signed per render).
      file: e.storage_path ? toCachedFile(e) : null,
      // D74: a video's length for its tile (null for other types and older APKs).
      media: e.evidence_type === "video" ? parseVideoMedia(e.media_info) : null,
      compiledPages: compiledPages(e.capture_source, e.device_info),
      ...recordingItemFields(e),
    };
  });
  const files: PanelFile[] = collapseRecordings(mappedFiles, recordingMeta);

  const matches = matchesRes?.data ?? [];
  const suggestions = suggestionsRes?.data ?? [];
  const sectionPanels: Record<string, SectionPanel> = {};
  for (const s of sections) {
    const fieldIds = new Set(s.fields.map((f) => f.id));
    const own = matches.filter((m) => fieldIds.has(m.field_id));
    const scores = bestMatchScores(own);
    const catIds = sectionCats.filter((r) => r.section_id === s.id).map((r) => r.category_id);
    const groups = sectionEvidence(files, catIds, scores);
    const ids = (l: PanelFile[]) => l.map((f) => f.id);
    sectionPanels[s.id] = {
      categories: catIds.map((id) => ({ id, name: catName.get(id) ?? "Unknown" })),
      matched: ids(groups.matched),
      unlabelled: ids(groups.unlabelled),
      notRelevant: ids(groups.notRelevant),
      scores: Object.fromEntries(scores),
      origins: Object.fromEntries(bestMatchOrigins(own)),
      pendingSuggestions: suggestions.filter((x) => fieldIds.has(x.field_id)).length,
    };
  }

  // Label choices: the template's categories first (section order), then whatever is already applied.
  const optionIds = [...new Set([...sectionCats.map((r) => r.category_id), ...files.flatMap((f) => f.categoryIds)])];

  const versions: VersionRow[] = (reportsRes.data ?? []).map((r) => {
    const a = one(r.report_approvals);
    return {
      id: r.id,
      version: r.version,
      origin: r.origin,
      created_at: r.created_at,
      notes: r.notes,
      creator: one(r.creator)?.full_name ?? null,
      files: (r.report_files ?? []).map((f) => ({ format: f.format, size_bytes: f.size_bytes })),
      approval: a ? { id: a.id, decision: a.decision, requested_by: a.requested_by, requested_at: a.requested_at } : null,
      approvalDetail: a
        ? { requested_at: a.requested_at, requester: one(a.requester)?.full_name ?? null, decided_at: a.decided_at, decider: one(a.decider)?.full_name ?? null, comments: a.comments }
        : null,
    };
  });

  const sends: SendRow[] = (sendsRes.data ?? []).map((s) => ({
    id: s.id,
    report_id: s.report_id,
    status: s.status,
    formats: s.formats,
    to_addresses: s.to_addresses,
    cc_addresses: s.cc_addresses,
    subject: s.subject,
    requested_at: s.requested_at,
    sent_at: s.sent_at,
    attempts: s.attempts,
    error: s.error,
    test_recipient: s.test_recipient,
    requester: one(s.requester)?.full_name ?? null,
  }));
  const t = targetRes.error ? null : (targetRes.data?.[0] ?? null);
  const sendTarget: SendTarget | null = t
    ? { to_addresses: t.to_addresses ?? [], cc_addresses: t.cc_addresses ?? [], original_subject: t.original_subject ?? null }
    : null;
  const valuesByKey = Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.key, f.value] as const)));
  const sectionOfField = Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.key, s.key] as const)));
  const labelOfField = Object.fromEntries(sections.flatMap((s) => s.fields.map((f) => [f.key, f.label] as const)));

  const [extras, intention] = await Promise.all([loadGapExtras(supabase, c.id, tpl?.id ?? null), loadIntentionGaps(supabase, c.id)]);
  const keyOfField = new Map(sections.flatMap((s) => s.fields.map((f) => [f.id, f.key] as const)));
  const sourceRefByKey = Object.fromEntries((valuesRes.data ?? []).flatMap((v) => (keyOfField.has(v.field_id) ? [[keyOfField.get(v.field_id)!, v.source_ref] as const] : [])));
  const aiUnreviewed = unreviewedItems(extras.unreviewed, sourceRefByKey, new Set(keyOfField.values()));
  const taskTitles = Object.fromEntries(extras.tasks.map((t) => [t.id, t.title]));
  const liveTaskIds = new Set(extras.tasks.map((t) => t.id));
  const gaps: GapData = {
    evidence: sections
      .filter((s) => (sectionPanels[s.id]?.categories.length ?? 0) > 0 && sectionPanels[s.id].matched.length === 0)
      .map((s) => ({ sectionKey: s.key, title: s.title, categories: sectionPanels[s.id].categories.map((k) => k.name) })),
    checklist: groupMandatoryPending(extras.checklist.filter((r) => liveTaskIds.has(r.task_id)), taskTitles),
    thread: threadAwaitingReply(extras.messages),
    judgementMissing: extras.hasJudgement && !extras.judgementId,
    aiUnreviewed: aiUnreviewed.map((i) => ({ sectionKey: i.sectionKey, fieldKey: i.fieldKey })),
    placeholders: sections.flatMap((s) => s.fields.filter((f) => PLACEHOLDER.test(f.value)).map((f) => ({ sectionKey: s.key, fieldKey: f.key, label: f.label }))),
    intention,
  };

  return {
    case: base,
    template: tpl,
    sections,
    focused,
    files,
    sectionPanels,
    labelOptions: optionIds.map((id) => ({ id, name: catName.get(id) ?? "Unknown" })),
    openTasks: tasksRes.error ? 0 : (tasksRes.count ?? 0),
    versions,
    lastSubmission: submissionRes.data?.[0] ?? null,
    sends,
    sendTarget,
    valuesByKey,
    sectionOfField,
    labelOfField,
    gaps,
    aiUnreviewed,
    locationFlags: locChecks.flags,
  };
}
