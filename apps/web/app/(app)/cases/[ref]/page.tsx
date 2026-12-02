import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime, formatINR, formatRelativeDay } from "@/lib/format";
import { assigneeOptions, isTerminal, newTaskHref, REASON_MAX, TASK_KIND_LABELS } from "@/lib/cases";
import { overviewDetails } from "@/lib/case-page";
import { taskHref } from "@/lib/case-flow";
import { ErrorState, StatusBadge } from "@/components/ui";
import { CaseDetails, type CaseFact } from "@/components/cases/case-details";
import { NextStepCard } from "@/components/cases/next-step-card";
import { ReassignForm, RetryAssignButton } from "@/components/cases/reassign-form";
import { reassignCaseAction, retryAutoAssignAction } from "./actions";
import { caseGuidance, loadCaseFlow } from "./flow";
import { loadCase, loadIntake, refParam } from "./load";
import { workloadMaps } from "@/lib/workload";
import { canRaiseTask, isOpen } from "@/lib/tasks";
import { canManageTask } from "@/lib/tasks-actions";
import { decidedSummary, openRows, taskOptionLabel } from "@/lib/mail-suggestions";
import { loadItemsOnTasks, loadMailSuggestions } from "@/lib/mail-suggestions-load";
import { MailSuggestionsPanel } from "@/components/mail-suggestions/mail-suggestions-panel";

const STAFF = ["admin", "orchestrator", "office"] as const;

/** Small uppercase label above a value (the label tier). */
function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">{children}</p>;
}

/**
 * Case Overview (docs/17 "Case page"), top to bottom: the referral brief (why the insurer referred the case and the
 * points to address), Next step (only when it adds to the header's button: progress, warnings or a button of its
 * own), field tasks, the owner line with Reassign (orchestrator / admin only; the owner is in
 * the header and the History tab keeps the trail), Details.
 */
export default async function CaseOverviewPage({ params }: { params: Promise<{ ref: string }> }) {
  const me = await requireRole(STAFF_ROLES);
  const ref = refParam((await params).ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();
  const canReassign = me.role === "orchestrator" || me.role === "admin";
  const now = new Date();

  const supabase = await createClient();
  // D77: the AI's suggestions from the insurer's mail matter while the case still takes field work.
  const takesFieldWork = canRaiseTask(c.status);
  const [flow, intake, staff, openCases, mail] = await Promise.all([
    loadCaseFlow(c.id),
    loadIntake(c.id, c.template_id),
    canReassign
      ? supabase
          .from("profiles")
          .select("id, full_name, role, availability, availability_until, max_open_cases")
          .eq("is_active", true)
          .in("role", [...STAFF])
          .order("full_name")
      : Promise.resolve({ data: [], error: null }),
    canReassign ? supabase.rpc("staff_workload") : Promise.resolve({ data: [], error: null }),
    takesFieldWork ? loadMailSuggestions(supabase, c.id) : Promise.resolve(null),
  ]);

  const { step, cardActions, showCard } = caseGuidance(c, me, flow, now);
  const details = overviewDetails(intake === "error" ? [] : intake);
  const why = c.suspicion_summary?.trim() || null;

  // D77: open tasks the user may add items to, and items already on live tasks (a suggestion repeating one is covered).
  const openTasks = flow.tasks.filter(
    (t) => isOpen(t.status) && canManageTask({ role: me.role, userId: me.id, caseOwnerId: c.office_owner_id, taskStatus: t.status }),
  );
  const mailData = mail && mail !== "error" && (mail.job !== "none" || mail.suggestions.length > 0) ? mail : null;
  const itemsOnTasks = mailData ? await loadItemsOnTasks(supabase, flow.tasks.filter((t) => t.status !== "cancelled")) : [];

  const counts = workloadMaps(openCases.data ?? []).openCases;
  const options = assigneeOptions(staff.data ?? [], counts, c.office_owner_id, now);
  const showAssignment = canReassign && !isTerminal(c.status);

  // Case facts the header does not carry. Claim no., insured name and due date are in the header; incident date and
  // policy no. come from the template fields below.
  const facts: CaseFact[] = [{ label: "Received", value: formatDateTime(c.received_at) }];
  if (c.claim_amount !== null) facts.push({ label: "Claim amount", value: formatINR(c.claim_amount) });
  if (c.closed_at) facts.push({ label: "Closed", value: formatDateTime(c.closed_at) });

  return (
    <div className="max-w-5xl space-y-4 sm:space-y-5">
      {(why || details.points) && (
        <section aria-labelledby="referral-h" className="dash-card space-y-3 p-4 sm:p-5">
          <h2 id="referral-h" className="sr-only">
            Referral brief
          </h2>
          {why && (
            <div>
              <Label>Why it was referred</Label>
              <p className="mt-1 whitespace-pre-wrap break-words text-[15px]">{why}</p>
            </div>
          )}
          {details.points && (
            <div>
              <Label>{details.points.label}</Label>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{details.points.value}</p>
            </div>
          )}
        </section>
      )}

      {showCard && <NextStepCard step={step} actions={cardActions} />}

      {mail === "error" || itemsOnTasks === null ? (
        <p role="alert" className="dash-card p-4 text-sm text-danger sm:p-5">
          The suggestions from the insurer&apos;s mail could not be loaded. Reload the page to try again.
        </p>
      ) : (
        mailData && (
          <MailSuggestionsPanel
            variant="case"
            caseRef={c.case_ref}
            rows={openRows(mailData.suggestions, itemsOnTasks)}
            suggestions={mailData.suggestions}
            decided={decidedSummary(mailData.suggestions)}
            job={mailData.job}
            tasks={openTasks.map((t) => ({ id: t.id, label: taskOptionLabel(t) }))}
            assignHref={newTaskHref(c.case_ref)}
          />
        )
      )}

      {(flow.error || flow.tasks.length > 0 || flow.outbox.length > 0) && (
        <section aria-labelledby="tasks-h" className="dash-card p-4 sm:p-5">
          <h2 id="tasks-h" className="mb-3 text-base font-semibold">
            Field tasks
          </h2>
          {flow.error ? (
            <ErrorState what="The field tasks" />
          ) : (
            <ul className="space-y-2 text-sm">
              {flow.tasks.map((t) => {
                const p = t.checklist;
                return (
                  <li key={t.id}>
                    <Link
                      href={taskHref(t.id)}
                      className="flex items-start gap-3 rounded-xl border border-slate-200/80 px-3.5 py-2.5 transition-colors hover:border-primary/40 hover:bg-primary-soft/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-primary">{t.title}</span>
                        <span className="mt-0.5 block text-xs text-text-muted">
                          {[TASK_KIND_LABELS[t.kind], t.assignee ?? "Unassigned", `${t.files} ${t.files === 1 ? "file" : "files"}`].join(" · ")}
                          {p && (
                            <span className={p.mandatoryMissing ? "font-medium text-warning" : ""}>
                              {" · "}Checklist {p.done}/{p.total}
                              {p.mandatoryMissing > 0 && ` · ${p.mandatoryMissing} required missing`}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <StatusBadge kind="task_status" value={t.status} />
                        <span className="whitespace-nowrap text-xs text-text-muted">
                          {t.completed_at ? `Done ${formatRelativeDay(t.completed_at, now)}` : t.due_at ? `Due ${formatDate(t.due_at)}` : ""}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {flow.outbox.length > 0 && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-warning-soft p-3 text-sm text-warning">
              <p className="font-medium">Files still on phones</p>
              <ul className="mt-1 space-y-0.5">
                {flow.outbox.map((o) => (
                  <li key={o.device_id}>
                    {o.full_name}
                    {!o.is_active && " (signed out)"}: {o.pending_count} {o.pending_count === 1 ? "file" : "files"} waiting · reported{" "}
                    {formatRelativeDay(o.reported_at, now)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {showAssignment && (
        <section id="assignment" aria-labelledby="assignment-h" className="dash-card scroll-mt-20 p-4 sm:p-5">
          <h2 id="assignment-h" className="sr-only">
            Assignment
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-sm">
              <span className="text-text-muted">Owner </span>
              {c.owner ? <span className="font-medium">{c.owner.full_name}</span> : <span className="font-medium text-warning">Unassigned</span>}
              {c.owner && c.office_assigned_at && (
                <span className="text-text-muted">
                  {" "}
                  · since {formatDate(c.office_assigned_at)}
                  {c.assignment_method && ` (${c.assignment_method === "auto" ? "automatic" : "by hand"})`}
                </span>
              )}
              {c.orchestrator && <span className="text-text-muted"> · orchestrator {c.orchestrator.full_name}</span>}
            </p>
            {!c.office_owner_id && <RetryAssignButton caseId={c.id} caseRef={c.case_ref} action={retryAutoAssignAction} />}
            <ReassignForm caseId={c.id} caseRef={c.case_ref} options={options} action={reassignCaseAction} reasonMax={REASON_MAX} />
          </div>
        </section>
      )}

      {intake === "error" ? (
        <ErrorState what="The intake fields" />
      ) : (
        <CaseDetails facts={facts} sections={details.sections} emptyCount={details.emptyCount} />
      )}
    </div>
  );
}
