"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import type { MessageResult } from "@/lib/reports";
import { buttonClass, FormField, Textarea, useConfirm } from "@/components/ui";
import { FormDialog } from "./form-dialog";
import { notify } from "./ux-local";

type MessageAction = (fd: FormData) => Promise<MessageResult>;

function hidden(fields: Record<string, string>) {
  return Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
}

/** Request approval of the latest version (report_approvals insert), after a confirm that explains the lock. */
export function RequestApprovalButton({
  caseId,
  reportId,
  caseRef,
  version,
  action,
  id,
  aiUnreviewed = 0,
}: {
  caseId: string;
  reportId: string;
  caseRef: string;
  version: number;
  action: MessageAction;
  id?: string;
  /** D71: AI boxes not reviewed yet (a warning in the prompt, never a block). */
  aiUnreviewed?: number;
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = async () => {
    const ok = await confirm({
      title: `Request approval of version ${version}?`,
      body: (
        <>
          <p>The orchestrators are notified and review this version.</p>
          <p className="mt-2 font-medium text-text">While they review it, the report&apos;s values are locked: nobody can edit them.</p>
          <p className="mt-2">They unlock if the orchestrator requests changes. Once approved, the report can be sent to the insurer.</p>
          {aiUnreviewed > 0 && <UnreviewedNote n={aiUnreviewed} />}
        </>
      ),
      confirmLabel: "Request approval",
      cancelLabel: "Not yet",
    });
    if (!ok) return;
    const fd = new FormData();
    fd.set("case_id", caseId);
    fd.set("report_id", reportId);
    fd.set("case_ref", caseRef);
    start(async () => {
      try {
        const r = await action(fd);
        if (r.error) notify(r.error, "error");
        else if (r.message) notify(r.message, r.tone ?? "success");
      } catch {
        notify("Approval could not be requested. Check your connection and try again.", "error");
        router.refresh();
      }
    });
  };
  return (
    <button id={id} type="button" disabled={pending} aria-disabled={pending} onClick={() => void run()} className={buttonClass("primary")}>
      {pending ? "Requesting…" : "Request approval"}
    </button>
  );
}

function UnreviewedNote({ n }: { n: number }) {
  return (
    <p className="mt-2 rounded bg-warning-soft px-2 py-1.5 text-warning">
      {n} AI {n === 1 ? "box is" : "boxes are"} not reviewed yet in this version&apos;s values.
    </p>
  );
}

/** D47: an orchestrator / admin approves the latest version in one step (approve_own_report). */
export function ApproveReportButton({
  caseId,
  reportId,
  caseRef,
  version,
  action,
  id,
  aiUnreviewed = 0,
}: {
  caseId: string;
  reportId: string;
  caseRef: string;
  version: number;
  action: MessageAction;
  id?: string;
  aiUnreviewed?: number;
}) {
  return (
    <FormDialog
      trigger="Approve report"
      triggerVariant="primary"
      triggerId={id}
      title={`Approve version ${version}?`}
      confirmLabel="Approve report"
      pendingLabel="Approving…"
      action={action}
    >
      <p>
        You approve this version yourself; no one else needs to. The approval is final for this version, the values are locked
        and the report can be sent to the insurer.
      </p>
      {aiUnreviewed > 0 && <UnreviewedNote n={aiUnreviewed} />}
      {hidden({ case_id: caseId, report_id: reportId, case_ref: caseRef })}
      <div className="mt-4 text-text">
        <FormField label="Comment (optional)">{(p) => <Textarea {...p} name="comments" maxLength={2000} rows={3} />}</FormField>
      </div>
    </FormDialog>
  );
}

/** Approve, or request changes with a reason (decided once; orchestrator / admin). */
export function DecideApproval({ approvalId, caseRef, version, action, id }: { approvalId: string; caseRef: string; version: number; action: MessageAction; id?: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <FormDialog trigger="Request changes…" title={`Request changes to version ${version}?`} confirmLabel="Request changes" pendingLabel="Sending…" tone="danger" action={action}>
        <p>The case goes back to office review, the values unlock and the requester is notified with your reason.</p>
        {hidden({ approval_id: approvalId, case_ref: caseRef, decision: "changes_requested" })}
        <div className="mt-4 text-text">
          <FormField label="What needs to change" required hint="Shown to the office employee who requested approval. Ctrl+Enter sends.">
            {(p) => <Textarea {...p} name="comments" required minLength={3} maxLength={2000} rows={4} autoFocus />}
          </FormField>
        </div>
      </FormDialog>
      <FormDialog trigger="Approve…" triggerVariant="primary" triggerId={id} title={`Approve version ${version}?`} confirmLabel="Approve" pendingLabel="Approving…" action={action}>
        <p>An approval is final for this version. The report can then be sent to the insurer.</p>
        {hidden({ approval_id: approvalId, case_ref: caseRef, decision: "approved" })}
        <div className="mt-4 text-text">
          <FormField label="Comment (optional)">{(p) => <Textarea {...p} name="comments" maxLength={2000} rows={3} />}</FormField>
        </div>
      </FormDialog>
    </div>
  );
}
