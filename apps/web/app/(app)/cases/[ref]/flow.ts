import { cache } from "react";
import { withCroppedOutFilter } from "@/lib/recordings-load";
import { createClient } from "@/lib/supabase/server";
import { checklistProgress, dueState } from "@/lib/cases";
import { latestApproval } from "@/lib/reports";
import { cardActions, caseMenuItems, headerAction, nextStep, showNextStepCard, type FlowTask } from "@/lib/case-flow";
import type { Enums } from "@/lib/database.types";

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export type CaseFlowData = {
  tasks: (FlowTask & { kind: Enums<"task_kind">; created_at: string; completed_at: string | null })[];
  latestDecision: Enums<"approval_decision"> | null;
  /** The latest approval's comment (the reason when changes were requested). */
  latestComments: string | null;
  outbox: { device_id: string; full_name: string; is_active: boolean; pending_count: number; reported_at: string }[];
  filesOnPhones: number;
  error: boolean;
};

/**
 * What the user does next on the case, and where the header puts it: the stage's button and the ⋮ menu (the Overview's
 * Next step card shows the rest). Same input on every tab.
 */
export function caseGuidance(
  c: { case_ref: string; status: Enums<"case_status">; office_owner_id: string | null; due_at: string | null },
  me: { id: string; role: Enums<"user_role"> },
  flow: CaseFlowData,
  now: Date,
) {
  const step = nextStep({
    caseRef: c.case_ref,
    status: c.status,
    role: me.role,
    hasOwner: Boolean(c.office_owner_id),
    isOwner: c.office_owner_id === me.id,
    latestDecision: flow.latestDecision,
    changesReason: flow.latestComments,
    tasks: flow.tasks,
    filesOnPhones: flow.filesOnPhones,
    due: dueState(c.due_at, c.status, now),
    now,
  });
  const primary = headerAction(step);
  const menu = caseMenuItems(
    { caseRef: c.case_ref, status: c.status, role: me.role, isOwner: c.office_owner_id === me.id, hasTasks: flow.tasks.length > 0 },
    primary,
  );
  const actions = cardActions(step, primary, menu);
  return { step, primary, menu, cardActions: actions, showCard: showNextStepCard(step, actions, primary, c.status) };
}

/**
 * Tasks with checklist progress and file counts, the latest report approval and files waiting on phones: what the
 * stepper and the "Next step" card need. Loaded once per request (layout, overview and thread share it).
 */
export const loadCaseFlow = cache(async (caseId: string): Promise<CaseFlowData> => {
  const supabase = await createClient();
  const [tasks, checklist, files, approvals, outbox] = await Promise.all([
    supabase
      .from("tasks")
      .select("id, title, kind, status, due_at, created_at, completed_at, assignee:profiles!tasks_assignee_id_fkey(full_name)")
      .eq("case_id", caseId)
      .order("created_at", { ascending: false }),
    supabase.from("v_case_checklist").select("task_id, status, is_mandatory, evidence_count").eq("case_id", caseId),
    withCroppedOutFilter((ex) => {
      const q = supabase.from("evidence").select("task_id").eq("case_id", caseId).not("task_id", "is", null).is("withdrawn_at", null).is("deleted_at", null); // D80
      return (ex ? q.is("cropped_out_at", null) : q).limit(5000); // D86: cropped-out recording parts are not in use
    }),
    supabase.from("report_approvals").select("decision, requested_at, comments").eq("case_id", caseId),
    supabase.rpc("case_outbox_status", { p_case_id: caseId }),
  ]);

  const progress = checklistProgress(checklist.data ?? []);
  const fileCounts = new Map<string, number>();
  for (const f of files.data ?? []) if (f.task_id) fileCounts.set(f.task_id, (fileCounts.get(f.task_id) ?? 0) + 1);
  const latest = latestApproval(approvals.data ?? []);
  const waiting = (outbox.data ?? []).filter((o) => o.pending_count > 0);

  return {
    tasks: (tasks.data ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      kind: t.kind,
      status: t.status,
      due_at: t.due_at,
      created_at: t.created_at,
      completed_at: t.completed_at,
      assignee: one(t.assignee)?.full_name ?? null,
      checklist: progress.get(t.id) ?? null,
      files: fileCounts.get(t.id) ?? 0,
    })),
    latestDecision: latest?.decision ?? null,
    latestComments: latest?.comments ?? null,
    outbox: waiting,
    filesOnPhones: waiting.reduce((n, o) => n + o.pending_count, 0),
    error: Boolean(tasks.error),
  };
});
