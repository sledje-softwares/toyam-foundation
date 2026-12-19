import { notFound } from "next/navigation";
import { isAccountsRole, requireRole, STAFF_ROLES } from "@/lib/auth";
import { withCroppedOutFilter } from "@/lib/recordings-load";
import { createClient } from "@/lib/supabase/server";
import { caseHref, dueState } from "@/lib/cases";
import { dueFact, INSURED_KEY } from "@/lib/case-page";
import { CLAIM_TYPE_LABELS } from "@/lib/checklists";
import { Badge, ButtonLink, ErrorState, PageHeader } from "@/components/ui";
import { CaseActionsMenu } from "@/components/cases/case-actions-menu";
import { CaseTabs } from "@/components/cases/case-tabs";
import { StatusStepper } from "@/components/cases/status-stepper";
import { caseGuidance, loadCaseFlow } from "./flow";
import { loadCase, loadIntake, refParam } from "./load";

export async function generateMetadata({ params }: { params: Promise<{ ref: string }> }) {
  return { title: refParam((await params).ref) ?? "Case" };
}

/**
 * Case header (docs/17 "Case page"): ref + insured name, one muted line of facts, the stage's button and a ⋮ menu, the
 * stepper (the only place the stage is named) and the tabs. The status badge, template and received date are gone
 * (Received is in Details); the due badge appears only when the case is due soon or overdue.
 */
export default async function CaseLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ref: string }> }) {
  const me = await requireRole(STAFF_ROLES);
  const ref = refParam((await params).ref);
  if (!ref) notFound();
  const c = await loadCase(ref);
  if (c === "error") {
    return (
      <>
        <PageHeader title={ref} breadcrumbs={[{ label: "Cases", href: "/cases" }, { label: ref }]} />
        <ErrorState what="This case" />
      </>
    );
  }
  if (!c) notFound();

  const supabase = await createClient();
  const [messages, files, flow, intake] = await Promise.all([
    supabase.from("case_messages").select("id", { count: "exact", head: true }).eq("case_id", c.id),
    withCroppedOutFilter((ex) => {
      const q = supabase.from("evidence").select("id", { count: "exact", head: true }).eq("case_id", c.id).is("deleted_at", null);
      return ex ? q.is("cropped_out_at", null) : q;
    }),
    loadCaseFlow(c.id),
    loadIntake(c.id, c.template_id),
  ]);

  const now = new Date();
  const insured = intake === "error" ? null : (intake.find((f) => f.key === INSURED_KEY)?.value ?? null);
  const due = dueFact(c.due_at, dueState(c.due_at, c.status, now));
  const { primary, menu } = caseGuidance(c, me, flow, now);

  const facts: React.ReactNode[] = [
    `Claim ${c.insurer_claim_no}`,
    c.insurers?.name ?? null,
    CLAIM_TYPE_LABELS[c.claim_type],
    due?.text ?? null,
    c.owner ? (
      <>
        Owner {c.owner.full_name}
        {!c.owner.is_active && " (inactive)"}
      </>
    ) : (
      <span className="font-medium text-warning">Unassigned</span>
    ),
  ].filter((f) => f !== null);

  const base = caseHref(c.case_ref);
  return (
    <>
      <PageHeader
        title={c.case_ref}
        breadcrumbs={[{ label: "Cases", href: "/cases" }, { label: c.case_ref }]}
        badges={
          <>
            {insured && <span className="min-w-0 break-words text-lg text-slate-600 sm:text-xl">{insured}</span>}
            {due?.badge && <Badge tone={due.badge.tone}>{due.badge.label}</Badge>}
          </>
        }
        description={
          <span className="flex flex-wrap gap-x-2 gap-y-0.5">
            {facts.map((f, i) => (
              <span key={i} className="flex min-w-0 max-w-full">
                <span className="min-w-0 truncate">{f}</span>
                {i < facts.length - 1 && <span aria-hidden="true" className="ml-2 shrink-0 text-slate-300">·</span>}
              </span>
            ))}
          </span>
        }
        actions={
          primary || menu.length > 0 ? (
            <>
              {primary && (
                <ButtonLink href={primary.href} variant={primary.variant}>
                  {primary.label}
                </ButtonLink>
              )}
              <CaseActionsMenu items={menu} />
            </>
          ) : null
        }
      />
      <div className="-mt-1 mb-4">
        <StatusStepper status={c.status} latestDecision={flow.latestDecision} />
      </div>
      <CaseTabs
        tabs={[
          { href: base, label: "Overview" },
          { href: caseHref(c.case_ref, "thread"), label: "Thread", count: messages.count ?? undefined },
          { href: caseHref(c.case_ref, "evidence"), label: "Evidence", count: files.count ?? undefined },
          { href: caseHref(c.case_ref, "history"), label: "History" },
          // D93: money is for orchestrators and admins only; office users never get the tab in their markup.
          ...(isAccountsRole(me.role) ? [{ href: caseHref(c.case_ref, "money"), label: "Money" }] : []),
        ]}
      />
      {children}
    </>
  );
}
