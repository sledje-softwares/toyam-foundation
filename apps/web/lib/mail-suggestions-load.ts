/**
 * D77: reads the AI's field-work suggestions from the insurer's mail and the state of its mail jobs, with the signed-in
 * user's client (RLS: staff in D44 scope; field users read nothing). Never a service-role key.
 */
import type { createClient } from "@/lib/supabase/server";
import { mailJobState, type MailDecision, type MailJobState, type MailSuggestion } from "./mail-suggestions";

type Supabase = Awaited<ReturnType<typeof createClient>>;

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export type MailSuggestionsData = { suggestions: MailSuggestion[]; job: MailJobState } | "error";

const SELECT =
  "id, action, reason, category_id, duplicate_of_item_id, decision, task_id, email_id, created_at, position, evidence_categories(name), checklist_template_items(id, description, is_extra, template_id), emails(subject, received_at), tasks(title)";

export async function loadMailSuggestions(supabase: Supabase, caseId: string): Promise<MailSuggestionsData> {
  const [rows, jobs] = await Promise.all([
    supabase.from("mail_field_suggestions").select(SELECT).eq("case_id", caseId).order("created_at").order("position").limit(200),
    supabase.from("email_analysis_jobs").select("status").eq("case_id", caseId).limit(100),
  ]);
  if (rows.error || jobs.error) return "error";
  return {
    job: mailJobState(jobs.data ?? []),
    suggestions: (rows.data ?? []).map((r) => {
      const dup = one(r.checklist_template_items);
      const mail = one(r.emails);
      return {
        id: r.id,
        action: r.action,
        reason: r.reason,
        category_id: r.category_id,
        category_name: one(r.evidence_categories)?.name ?? null,
        duplicate_of: dup ? { id: dup.id, description: dup.description, is_extra: dup.is_extra, checklist_id: dup.template_id } : null,
        decision: r.decision === "added" || r.decision === "dismissed" ? (r.decision as MailDecision) : null,
        task_id: r.task_id,
        task_title: one(r.tasks)?.title ?? null,
        email_id: r.email_id,
        email_subject: mail?.subject ?? null,
        email_received_at: mail?.received_at ?? null,
      };
    }),
  };
}

/**
 * Checklist items on the given tasks with the template item each was copied from: a suggestion that repeats one of
 * them is already covered. null when the read failed.
 */
export async function loadItemsOnTasks(
  supabase: Supabase,
  tasks: readonly { id: string; title: string }[],
): Promise<{ task_id: string; task_title: string; source_template_item_id: string | null; description: string }[] | null> {
  if (tasks.length === 0) return [];
  const title = new Map(tasks.map((t) => [t.id, t.title]));
  const { data, error } = await supabase
    .from("task_checklist_items")
    .select("task_id, source_template_item_id, description")
    .in("task_id", tasks.map((t) => t.id))
    .not("source_template_item_id", "is", null)
    .limit(2000);
  if (error) return null;
  return (data ?? []).map((i) => ({ ...i, task_title: title.get(i.task_id) ?? "" }));
}
