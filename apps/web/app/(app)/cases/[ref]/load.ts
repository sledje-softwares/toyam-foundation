import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { intakeFieldRows, isCaseRef, type IntakeFieldRow } from "@/lib/cases";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

const CASE_SELECT =
  "id, case_ref, insurer_claim_no, claim_type, status, received_at, due_at, closed_at, policy_no, claim_amount, incident_date, suspicion_summary, template_id, office_owner_id, office_assigned_at, assignment_method, insurers(name, code, tat_days), case_templates(name, variant, version), owner:profiles!cases_office_owner_id_fkey(id, full_name, is_active), orchestrator:profiles!cases_orchestrator_id_fkey(full_name)";

/** The route param as a case ref (null when it cannot be one). */
export function refParam(raw: string): string | null {
  let ref = raw;
  try {
    ref = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return isCaseRef(ref) ? ref : null;
}

/**
 * The case header, loaded once per request and shared by the case layout and its tabs (RLS: staff read all cases).
 * null = no such case; "error" = the query failed.
 */
export const loadCase = cache(async (ref: string) => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("cases").select(CASE_SELECT).eq("case_ref", ref).maybeSingle();
  if (error) return "error" as const;
  if (!data) return null;
  return {
    ...data,
    insurers: one(data.insurers),
    case_templates: one(data.case_templates),
    owner: one(data.owner),
    orchestrator: one(data.orchestrator),
  };
});

export type LoadedCase = Exclude<Awaited<ReturnType<typeof loadCase>>, "error" | null>;

/**
 * The template's intake fields with the case's values (dates formatted), in template order. Shared by the case header
 * (insured name) and the Overview (referral brief, Details). "error" when either read failed.
 */
export const loadIntake = cache(async (caseId: string, templateId: string | null): Promise<IntakeFieldRow[] | "error"> => {
  if (!templateId) return [];
  const supabase = await createClient();
  const [defs, values] = await Promise.all([
    supabase
      .from("case_template_fields")
      .select("id, key, label, field_type, position, case_template_sections(position, title)")
      .eq("template_id", templateId)
      .eq("source", "intake"),
    supabase.from("case_field_values").select("field_id, value, source").eq("case_id", caseId),
  ]);
  if (defs.error || values.error) return "error";
  return intakeFieldRows(
    (defs.data ?? []).map((f) => {
      const s = one(f.case_template_sections);
      return { id: f.id, key: f.key, label: f.label, field_type: f.field_type, position: f.position, section_position: s?.position ?? 0, section_title: s?.title ?? null };
    }),
    values.data ?? [],
  );
});
