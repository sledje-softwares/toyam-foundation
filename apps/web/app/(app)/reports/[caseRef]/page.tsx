import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime } from "@/lib/format";
import type { SearchParams } from "@/lib/list-params";
import { approvalModel, canManageCase, dueLabel, editLock, REPORT_STAGES, reportStage, workspaceTotals } from "@/lib/reports";
import { isStale, lastChange, lockBanner, primaryAction, readinessChecklist } from "@/lib/report-workspace";
import { Badge, buttonClass, ErrorState, InlineAlert, PageHeader, StatusBadge } from "@/components/ui";
import { ApprovalCard } from "@/components/reports/approval-card";
import { SendCard } from "@/components/reports/send-card";
import { ReportWorkspace } from "@/components/reports/workspace";
import { readReportEmail, REPORT_FORMATS, reportSenderMode, sendDefaults, sendModel } from "@/lib/report-send";
import { approveOwnReport, correctLabels, decideApproval, evidenceLink, requestApproval, saveSection, setRelevance } from "./actions";
import { loadWorkspace } from "./load";
import { requestSend, retrySend, sendNow, settleSend } from "./send-actions";

export const metadata = { title: "Report" };

const CASE_REF = /^[A-Za-z0-9_\-/]{3,40}$/;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export default async function ReportWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ caseRef: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const me = await requireRole(STAFF_ROLES);
  const [{ caseRef: raw }, sp] = await Promise.all([params, searchParams]);
  let caseRef = raw;
  try {
    caseRef = decodeURIComponent(raw);
  } catch {
    notFound();
  }
  if (!CASE_REF.test(caseRef)) notFound();

  const supabase = await createClient();
  const ws = await loadWorkspace(supabase, caseRef, one(sp.section) || null);
  if (ws === "error") return <ErrorState what="This report" />;
  if (!ws) notFound();

  const c = ws.case;
  const href = `/reports/${encodeURIComponent(c.case_ref)}`;
  const ownsCase = c.office_owner_id === me.id;
  const lock = editLock(me.role, c.status, ownsCase);
  // Relevance and labels stay open after approval (they do not change the values); ownership as D44.
  const filesEditable = canManageCase(me.role, c.office_owner_id, me.id);
  const totals = workspaceTotals(ws.sections);
  const stage = reportStage(
    c.status,
    ws.versions.flatMap((v) => (v.approval ? [v.approval] : [])),
  );
  const approval = approvalModel({
    role: me.role,
    ownsCase,
    requiresApproval: ws.template?.requires_approval ?? true,
    status: c.status,
    versions: ws.versions,
    requiredMissing: totals.requiredTotal - totals.requiredFilled,
  });
  const latestRow = ws.versions.find((v) => v.id === approval.latest?.id) ?? null;
  const lastValueChangeAt = lastChange(ws.sections.map((s) => s.lastUpdatedAt));
  const latestLite = latestRow ? { version: latestRow.version, created_at: latestRow.created_at } : null;
  const primary = primaryAction({ editable: lock.editable, approval, stale: isStale(latestLite, lastValueChangeAt) });
  const readiness = readinessChecklist({
    requiredMissing: totals.requiredTotal - totals.requiredFilled,
    firstMissingSection: ws.sections.find((s) => s.requiredFilled < s.requiredTotal)?.key ?? null,
    openTasks: ws.openTasks,
    tasksHref: `/cases/${encodeURIComponent(c.case_ref)}#tasks-h`,
    latest: latestLite,
    lastValueChangeAt,
  });
  const banner = lockBanner({
    role: me.role,
    ownsCase,
    status: c.status,
    approvalState: approval.state,
    latestVersion: latestRow?.version ?? null,
    owner: c.owner,
  });
  const due = dueLabel(c.due_at);
  const sent = c.status === "submitted" || c.status === "closed";

  // 8.2 Send to insurer: the latest version, in the formats the template allows and that were generated.
  const latestVersion = latestRow;
  const generated = latestVersion?.files.map((f) => f.format) ?? [];
  const allowed = ws.template?.output_formats ?? [];
  const usableFormats = REPORT_FORMATS.filter((f) => allowed.includes(f) && generated.includes(f));
  const send = sendModel({
    canManage: filesEditable,
    caseStatus: c.status,
    approvalState: approval.state,
    latestReportId: latestVersion?.id ?? null,
    sends: ws.sends,
    hasTarget: !!ws.sendTarget,
    usableFormats,
  });
  const defaults = send.canSend
    ? sendDefaults({
        target: ws.sendTarget,
        reportEmail: readReportEmail(ws.template?.report_email),
        values: ws.valuesByKey,
        caseRef: c.case_ref,
        allowedFormats: allowed,
        generatedFormats: generated,
        defaultFormat: ws.template?.default_output_format ?? null,
      })
    : null;
  // Test / live notice: asked only when this user could send or settle something here.
  const senderMode = filesEditable && (send.canSend || send.open) ? await reportSenderMode() : null;

  return (
    <>
      <PageHeader
        title={c.case_ref}
        breadcrumbs={[{ label: "Reports", href: "/reports" }, { label: c.case_ref }]}
        badges={
          <>
            {stage && <Badge tone={REPORT_STAGES[stage].tone}>{REPORT_STAGES[stage].label}</Badge>}
            <StatusBadge kind="case_status" value={c.status} />
          </>
        }
        actions={
          ws.template ? (
            // Nothing is stored by a preview, so read-only viewers may open it too.
            <Link href={`${href}/preview`} className={buttonClass("secondary")}>
              Preview PDF
            </Link>
          ) : undefined
        }
      />
      <p className="-mt-4 mb-4 flex flex-wrap gap-x-2 text-sm text-text-muted">
        <span>{c.insurer?.name ?? "Unknown insurer"}</span>
        <span aria-hidden="true">·</span>
        <span>Claim {c.insurer_claim_no}</span>
        {ws.template && (
          <>
            <span aria-hidden="true">·</span>
            <span>
              {ws.template.name} v{ws.template.version}
              {!ws.template.is_active && " (an older version: this case keeps the template it started with)"}
            </span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>Owner {c.owner ?? "unassigned"}</span>
        <span aria-hidden="true">·</span>
        <span className={due?.overdue && !sent ? "font-medium text-danger" : undefined}>
          Due {formatDate(c.due_at)}
          {due && !sent && ` (${due.text})`}
        </span>
        {ws.lastSubmission && (
          <>
            <span aria-hidden="true">·</span>
            <span>Sent {formatDateTime(ws.lastSubmission.submitted_at)}</span>
          </>
        )}
      </p>

      {banner && (
        <div className="mb-4">
          <InlineAlert tone={c.status === "orchestrator_review" ? "info" : "warning"} title={banner.title}>
            <p>{banner.body}</p>
            {banner.unlock && <p className="mt-1 font-medium">{banner.unlock}</p>}
          </InlineAlert>
        </div>
      )}
      {!banner && !lock.editable && (
        <div className="mb-4">
          <InlineAlert title="Read only">{lock.reason}</InlineAlert>
        </div>
      )}
      {lock.editable && me.role !== "office" && !ownsCase && (
        <div className="mb-4">
          <InlineAlert tone="info">
            This case belongs to {c.owner ?? "nobody yet"}. You can edit the report; your changes are recorded under your name.
          </InlineAlert>
        </div>
      )}

      {!ws.template ? (
        <InlineAlert tone="warning" title="No template">
          This case has no template, so it has no report sections. Cases get their template at intake; ask an admin to check the
          insurer&apos;s templates.
        </InlineAlert>
      ) : (
        <>
          <ApprovalCard
            caseId={c.id}
            caseRef={c.case_ref}
            model={approval}
            primary={primary}
            readiness={readiness}
            versions={ws.versions}
            outputFormats={ws.template.output_formats}
            editable={lock.editable}
            sections={ws.sections.map((s) => ({ key: s.key, title: s.title, fields: s.fields.map((f) => ({ key: f.key })) }))}
            actions={{ requestApproval, approveOwnReport, decideApproval }}
          />

          <div id="send" className="scroll-mt-20">
            <SendCard
              caseId={c.id}
              caseRef={c.case_ref}
              role={me.role}
              canManage={filesEditable}
              model={send}
              defaults={defaults}
              usableFormats={usableFormats}
              sends={ws.sends}
              latestReportId={latestVersion?.id ?? null}
              mode={senderMode}
              actions={{ requestSend, retrySend, sendNow, settleSend }}
            />
          </div>

          {ws.sections.length === 0 ? (
            <InlineAlert tone="warning" title="Nothing to fill">
              This template version has no report sections.
            </InlineAlert>
          ) : (
            <ReportWorkspace
              caseId={c.id}
              caseRef={c.case_ref}
              sections={ws.sections}
              initialKey={ws.focused?.key ?? null}
              editable={lock.editable}
              filesEditable={filesEditable}
              files={ws.files}
              sectionPanels={ws.sectionPanels}
              labelOptions={ws.labelOptions}
              actions={{ saveSection, setRelevance, correctLabels, evidenceLink }}
            />
          )}
        </>
      )}
    </>
  );
}
