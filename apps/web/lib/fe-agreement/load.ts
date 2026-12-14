/**
 * D85 reads for /field-agreements (admin + orchestrator), with the reviewer's own session: RLS returns every FE's
 * rows to them and nothing to anyone else. Server code only.
 */
import type { createClient } from "@/lib/supabase/server";
import { isFeStatus, type CardKind, type FeStatus, type ListRow } from "./status";
import { isStoredTemplate, type StoredTemplate } from "./code";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The agreement every FE signs (config/agreements/fe-joining.yaml). */
export const AGREEMENT_TEMPLATE_KEY = "fe-joining";

/** Active field profiles with their status, for the list. */
export async function loadAgreementList(supabase: Supabase): Promise<ListRow[] | "error"> {
  const [status, people] = await Promise.all([
    supabase.from("v_fe_onboarding_status").select("user_id, full_name, status, updated_at").limit(1000),
    supabase.from("profiles").select("id").eq("role", "field").eq("is_active", true).limit(1000),
  ]);
  if (status.error || people.error) return "error";
  const active = new Set((people.data ?? []).map((p) => p.id));
  return (status.data ?? [])
    .filter((r) => r.user_id && active.has(r.user_id) && isFeStatus(r.status))
    .map((r) => ({ user_id: r.user_id!, full_name: r.full_name ?? "Field executive", status: r.status as FeStatus, updated_at: r.updated_at }));
}

/** Count of FEs whose next step is the reviewer's (sidebar badge). One head-count read of the status view. */
export async function countWaitingForReviewer(supabase: Supabase): Promise<number> {
  const { count, error } = await supabase
    .from("v_fe_onboarding_status")
    .select("user_id", { count: "exact", head: true })
    .in("status", ["cards_review", "details_needed", "signed_review"]);
  return error ? 0 : (count ?? 0);
}

export type PhotoRow = {
  id: string;
  kind: CardKind;
  sha256: string;
  mime: "image/jpeg" | "image/png";
  created_at: string;
  consent_at: string | null;
  ocr_text: string | null;
  ocr_blocks: unknown;
  ocr_source_width: number | null;
  decision: "accepted" | "ask_again" | null;
  reason: string | null;
  reviewed_at: string | null;
  reviewer: string | null;
};

export type DetailsRow = {
  id: string;
  full_name: string;
  father_or_spouse_name: string | null;
  address: string;
  dob: string;
  pan_no: string;
  aadhaar_last4: string;
  start_date: string | null;
  created_at: string;
  confirmed_by_name: string | null;
};

export type AgreementRow = {
  id: string;
  version: number;
  template_key: string;
  template_version: number;
  details_id: string;
  page_count: number;
  page_code: string;
  size_bytes: number;
  created_at: string;
  released_at: string | null;
  withdrawn_at: string | null;
  withdraw_reason: string | null;
  generated_by_name: string | null;
};

export type PageRow = { id: string; page_no: number; code_read: string | null; created_at: string };

export type CopyRow = {
  id: string;
  agreement_id: string;
  source: "page_photos" | "scanned_pdf" | "office_upload";
  created_at: string;
  finished_at: string | null;
  r2_key: string | null;
  size_bytes: number | null;
  review_decision: "accepted" | "ask_again" | null;
  reason: string | null;
  reviewed_at: string | null;
  uploaded_by_name: string | null;
  reviewed_by_name: string | null;
  pages: PageRow[];
  job: { status: string; error: string | null } | null;
};

export type AgreementDetail = {
  person: { id: string; full_name: string; phone: string | null; region: string | null; is_active: boolean };
  status: FeStatus;
  photos: PhotoRow[];
  details: DetailsRow | null;
  agreements: AgreementRow[];
  copies: CopyRow[];
  template: { key: string; version: number; stored: StoredTemplate } | null;
};

const nameOf = (v: unknown): string | null => {
  const o = (Array.isArray(v) ? v[0] : v) as { full_name?: string } | null | undefined;
  return o?.full_name ?? null;
};

/** Everything the detail page shows for one FE, or null when the user is not a field profile. */
export async function loadAgreementDetail(supabase: Supabase, userId: string): Promise<AgreementDetail | null | "error"> {
  const [person, status, photos, details, agreements, copies, pages, jobs, template] = await Promise.all([
    supabase.from("profiles").select("id, full_name, phone, region, is_active, role").eq("id", userId).maybeSingle(),
    supabase.from("v_fe_onboarding_status").select("status").eq("user_id", userId).maybeSingle(),
    supabase
      .from("fe_id_photos")
      .select("id, kind, sha256, mime, created_at, consent_at, ocr_text, ocr_blocks, ocr_source_width, decision, reason, reviewed_at, reviewer:profiles!fe_id_photos_reviewed_by_fkey(full_name)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("fe_agreement_details")
      .select("id, full_name, father_or_spouse_name, address, dob, pan_no, aadhaar_last4, start_date, created_at, confirmer:profiles!fe_agreement_details_confirmed_by_fkey(full_name)")
      .eq("user_id", userId)
      .order("seq", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("fe_agreements")
      .select("id, version, template_key, template_version, details_id, page_count, page_code, size_bytes, created_at, released_at, withdrawn_at, withdraw_reason, generator:profiles!fe_agreements_generated_by_fkey(full_name)")
      .eq("user_id", userId)
      .order("version", { ascending: false })
      .limit(100),
    supabase
      .from("fe_signed_copies")
      .select("id, agreement_id, source, created_at, finished_at, r2_key, size_bytes, review_decision, reason, reviewed_at, uploader:profiles!fe_signed_copies_uploaded_by_fkey(full_name), reviewer:profiles!fe_signed_copies_reviewed_by_fkey(full_name)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("fe_signed_pages").select("id, copy_id, page_no, code_read, created_at").eq("user_id", userId).order("page_no").limit(2000),
    supabase.from("fe_signed_copy_jobs").select("copy_id, status, error").eq("user_id", userId).limit(200),
    supabase.from("fe_agreement_templates").select("key, version, layout").eq("key", AGREEMENT_TEMPLATE_KEY).eq("active", true).maybeSingle(),
  ]);
  if (person.error || photos.error || details.error || agreements.error || copies.error || pages.error) return "error";
  if (!person.data || person.data.role !== "field") return null;
  const st = status.data?.status;

  const pagesBy = new Map<string, PageRow[]>();
  for (const p of pages.data ?? []) {
    const list = pagesBy.get(p.copy_id) ?? [];
    list.push({ id: p.id, page_no: p.page_no, code_read: p.code_read, created_at: p.created_at });
    pagesBy.set(p.copy_id, list);
  }
  const jobBy = new Map((jobs.data ?? []).map((j) => [j.copy_id, { status: j.status, error: j.error }]));
  const d = details.data;
  const t = template.data;

  return {
    person: { id: person.data.id, full_name: person.data.full_name, phone: person.data.phone, region: person.data.region, is_active: person.data.is_active },
    status: isFeStatus(st) ? st : "cards_needed",
    photos: (photos.data ?? []).map((p) => ({
      id: p.id,
      kind: p.kind as CardKind,
      sha256: p.sha256,
      mime: p.mime as PhotoRow["mime"],
      created_at: p.created_at,
      consent_at: p.consent_at,
      ocr_text: p.ocr_text,
      ocr_blocks: p.ocr_blocks,
      ocr_source_width: p.ocr_source_width,
      decision: p.decision as PhotoRow["decision"],
      reason: p.reason,
      reviewed_at: p.reviewed_at,
      reviewer: nameOf(p.reviewer),
    })),
    details: d
      ? {
          id: d.id,
          full_name: d.full_name,
          father_or_spouse_name: d.father_or_spouse_name,
          address: d.address,
          dob: d.dob,
          pan_no: d.pan_no,
          aadhaar_last4: d.aadhaar_last4,
          start_date: d.start_date,
          created_at: d.created_at,
          confirmed_by_name: nameOf(d.confirmer),
        }
      : null,
    agreements: (agreements.data ?? []).map((a) => ({
      id: a.id,
      version: a.version,
      template_key: a.template_key,
      template_version: a.template_version,
      details_id: a.details_id,
      page_count: a.page_count,
      page_code: a.page_code,
      size_bytes: a.size_bytes,
      created_at: a.created_at,
      released_at: a.released_at,
      withdrawn_at: a.withdrawn_at,
      withdraw_reason: a.withdraw_reason,
      generated_by_name: nameOf(a.generator),
    })),
    copies: (copies.data ?? []).map((c) => ({
      id: c.id,
      agreement_id: c.agreement_id,
      source: c.source as CopyRow["source"],
      created_at: c.created_at,
      finished_at: c.finished_at,
      r2_key: c.r2_key,
      size_bytes: c.size_bytes,
      review_decision: c.review_decision as CopyRow["review_decision"],
      reason: c.reason,
      reviewed_at: c.reviewed_at,
      uploaded_by_name: nameOf(c.uploader),
      reviewed_by_name: nameOf(c.reviewer),
      pages: pagesBy.get(c.id) ?? [],
      job: jobBy.get(c.id) ?? null,
    })),
    template: t && isStoredTemplate(t.layout) ? { key: t.key, version: t.version, stored: t.layout as unknown as StoredTemplate } : null,
  };
}

/** Field executives whose agreement is not signed (for the warning badge where tasks are assigned). */
export async function loadUnsignedFeIds(supabase: Supabase): Promise<Set<string> | null> {
  const { data, error } = await supabase.from("v_fe_onboarding_status").select("user_id, agreement_signed").limit(2000);
  if (error) return null;
  return new Set((data ?? []).filter((r) => r.user_id && r.agreement_signed !== true).map((r) => r.user_id!));
}
