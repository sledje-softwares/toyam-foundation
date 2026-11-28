"use server";

import { getCurrentProfile, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { escapeSearchTerm } from "@/lib/list-params";
import type { CaseHit } from "@/lib/palette";

const INSURED_KEY = "insured_name";
const LIMIT = 8;

/**
 * Palette search. Runs with the caller's own session, so RLS decides what is visible
 * (office staff only see the cases assigned to them, D44). Returns [] on any problem.
 */
export async function searchCases(raw: string): Promise<CaseHit[]> {
  const me = await getCurrentProfile();
  if (!me || !STAFF_ROLES.includes(me.role)) return [];
  const term = escapeSearchTerm(String(raw ?? "").slice(0, 80));
  if (term.length < 2) return [];

  const supabase = await createClient();
  const { data: byInsured } = await supabase
    .from("case_field_values")
    .select("case_id, case_template_fields!inner(key)")
    .eq("case_template_fields.key", INSURED_KEY)
    .ilike("value", `%${term}%`)
    .limit(50);
  const ids = [...new Set((byInsured ?? []).map((r) => r.case_id))];

  const own = `case_ref.ilike.*${term}*,insurer_claim_no.ilike.*${term}*,policy_no.ilike.*${term}*`;
  const { data, error } = await supabase
    .from("cases")
    .select("id, case_ref, insurer_claim_no, policy_no, status")
    .or(ids.length ? `${own},id.in.(${ids.join(",")})` : own)
    .order("received_at", { ascending: false })
    .limit(LIMIT);
  if (error || !data?.length) return [];

  const { data: names } = await supabase
    .from("case_field_values")
    .select("case_id, value, case_template_fields!inner(key)")
    .in(
      "case_id",
      data.map((c) => c.id),
    )
    .eq("case_template_fields.key", INSURED_KEY);
  const insured = new Map<string, string>();
  for (const n of names ?? []) if (n.value) insured.set(n.case_id, n.value);

  return data.map((c) => ({
    case_ref: c.case_ref,
    insurer_claim_no: c.insurer_claim_no,
    policy_no: c.policy_no,
    insured: insured.get(c.id) ?? null,
    status: c.status,
  }));
}
