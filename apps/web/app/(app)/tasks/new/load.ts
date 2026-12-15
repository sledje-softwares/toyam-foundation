import { createClient } from "@/lib/supabase/server";
import type { Enums } from "@/lib/database.types";
import { workloadMaps } from "@/lib/workload";
import { loadUnsignedFeIds } from "@/lib/fe-agreement/load";
import type { CategoryOption, ChecklistItemOption } from "@/lib/task-items";
import { availabilityNote, sortChecklistOptions, type ChecklistOption, type TaskKind, type TaskStatus } from "@/lib/tasks";

/** Shared by the assign page and its server action, so both offer and accept the same choices. */

type Supabase = Awaited<ReturnType<typeof createClient>>;

const CASE_SELECT =
  "id, case_ref, status, claim_type, insurer_id, template_id, insurer_claim_no, due_at, insurers(name, code), owner:profiles!cases_office_owner_id_fkey(full_name)";

export type CaseForTask = {
  id: string;
  case_ref: string;
  status: string;
  claim_type: Enums<"claim_type">;
  insurer_id: string;
  template_id: string | null;
  insurer_claim_no: string;
  due_at: string | null;
  insurer_name: string | null;
  owner_name: string | null;
};

export type Operator = {
  id: string;
  full_name: string;
  region: string | null;
  open_tasks: number;
  availability: string | null;
  /** D85: joining agreement not signed yet (warning badge; never blocks the assignment). */
  agreement_unsigned?: boolean;
};

export type CaseTask = {
  id: string;
  title: string;
  kind: TaskKind;
  status: TaskStatus;
  assignee_id: string | null;
  assignee_name: string | null;
  created_at: string;
  completed_at: string | null;
};

export async function loadCase(supabase: Supabase, by: { ref: string } | { id: string }): Promise<CaseForTask | null | "error"> {
  const q = supabase.from("cases").select(CASE_SELECT);
  const { data, error } = await ("ref" in by ? q.eq("case_ref", by.ref) : q.eq("id", by.id)).maybeSingle();
  if (error) return "error";
  if (!data) return null;
  return {
    id: data.id,
    case_ref: data.case_ref,
    status: data.status,
    claim_type: data.claim_type,
    insurer_id: data.insurer_id,
    template_id: data.template_id,
    insurer_claim_no: data.insurer_claim_no,
    due_at: data.due_at,
    insurer_name: data.insurers?.name ?? null,
    owner_name: data.owner?.full_name ?? null,
  };
}

/** Active field operators with their open-task load and availability (when set). */
export async function loadOperators(supabase: Supabase, now: Date): Promise<Operator[] | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, region, availability, availability_until")
    .eq("role", "field")
    .eq("is_active", true)
    .order("full_name")
    .limit(500);
  if (error) return null;
  const [{ data: open }, unsigned] = data?.length
    ? await Promise.all([supabase.rpc("staff_workload"), loadUnsignedFeIds(supabase)])
    : [{ data: [] }, null];
  const load = workloadMaps(open ?? []).openTasks;
  return (data ?? []).map((p) => ({
    id: p.id,
    full_name: p.full_name,
    region: p.region,
    open_tasks: load.get(p.id) ?? 0,
    availability: availabilityNote(p.availability, p.availability_until, now),
    // A failed read of the status view leaves the badge out (the warning never blocks).
    agreement_unsigned: unsigned ? unsigned.has(p.id) : undefined,
  }));
}

/** Template fields that hold an address or a place (their values say which state the case is in). */
const PLACE_FIELD = /address|location|place|police_station|city|state|pin/;

/**
 * The case's place text: the values of its address / place fields joined, which name the state (or carry the PIN
 * code) an operator should come from. Other values are left out: amounts and claim numbers can look like PIN codes.
 * An unreadable case gives "" (the picker then lists everyone).
 */
export async function loadCasePlace(supabase: Supabase, caseId: string): Promise<string> {
  const { data } = await supabase
    .from("case_field_values")
    .select("value, case_template_fields!inner(key)")
    .eq("case_id", caseId)
    .limit(200);
  return (data ?? [])
    .filter((r) => PLACE_FIELD.test(r.case_template_fields.key))
    .map((r) => r.value ?? "")
    .join(" \n ")
    .slice(0, 20_000);
}

function itemCount(v: { count: number }[] | null | undefined): number {
  return v?.[0]?.count ?? 0;
}

/**
 * Checklists offered for a case: the in-use checklists linked to its case template (D20, D42), default first.
 * When the case has no template or no in-use link: in-use checklists of its claim type for its insurer or all insurers.
 */
export async function loadChecklistOptions(supabase: Supabase, c: CaseForTask): Promise<ChecklistOption[]> {
  if (c.template_id) {
    const { data } = await supabase
      .from("case_template_checklists")
      .select("is_default, checklist_templates!inner(id, name, is_active, default_intention, checklist_template_items(count))")
      .eq("template_id", c.template_id)
      .eq("checklist_templates.is_active", true);
    const linked = (data ?? []).map((l) => ({
      id: l.checklist_templates.id,
      name: l.checklist_templates.name,
      items: itemCount(l.checklist_templates.checklist_template_items),
      is_default: l.is_default,
      intention: l.checklist_templates.default_intention,
    }));
    if (linked.length) return sortChecklistOptions(linked);
  }
  const { data } = await supabase
    .from("checklist_templates")
    .select("id, name, default_intention, checklist_template_items(count)")
    .eq("is_active", true)
    .eq("claim_type", c.claim_type)
    .or(`insurer_id.is.null,insurer_id.eq.${c.insurer_id}`)
    .limit(100);
  return sortChecklistOptions((data ?? []).map((t) => ({ id: t.id, name: t.name, items: itemCount(t.checklist_template_items), is_default: false, intention: t.default_intention })));
}

/** Tasks of the case, newest first (possible parents of a re-investigation). */
export async function loadCaseTasks(supabase: Supabase, caseId: string): Promise<CaseTask[]> {
  const { data } = await supabase
    .from("tasks")
    .select("id, title, kind, status, assignee_id, created_at, completed_at, assignee:profiles!tasks_assignee_id_fkey(full_name)")
    .eq("case_id", caseId)
    .order("created_at", { ascending: false })
    .limit(100);
  return (data ?? []).map((t) => ({
    id: t.id,
    title: t.title,
    kind: t.kind,
    status: t.status,
    assignee_id: t.assignee_id,
    assignee_name: t.assignee?.full_name ?? null,
    created_at: t.created_at,
    completed_at: t.completed_at,
  }));
}

/** Standard and extra items of the offered checklists (D57), in checklist order. */
export async function loadChecklistItems(supabase: Supabase, checklistIds: string[]): Promise<ChecklistItemOption[] | null> {
  if (checklistIds.length === 0) return [];
  const { data, error } = await supabase
    .from("checklist_template_items")
    .select("id, template_id, description, category_id, is_mandatory, is_extra, position")
    .in("template_id", checklistIds)
    .order("position")
    .limit(2000);
  if (error) return null;
  return (data ?? []).map((i) => ({
    id: i.id,
    checklist_id: i.template_id,
    description: i.description,
    category_id: i.category_id,
    is_mandatory: i.is_mandatory,
    is_extra: i.is_extra,
  }));
}

/** Active evidence categories for custom items; the ones the case's template reports on come first (in_template). */
export async function loadCategoryOptions(supabase: Supabase, templateId: string | null): Promise<CategoryOption[] | null> {
  const [cats, used] = await Promise.all([
    supabase.from("evidence_categories").select("id, name").eq("is_active", true).order("name").limit(500),
    templateId
      ? supabase.from("case_template_section_categories").select("category_id, case_template_sections!inner(template_id)").eq("case_template_sections.template_id", templateId).limit(1000)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (cats.error) return null;
  const inTemplate = new Set((used.data ?? []).map((u) => u.category_id));
  return (cats.data ?? []).map((c) => ({ id: c.id, name: c.name, in_template: inTemplate.has(c.id) }));
}
