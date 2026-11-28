"use client";

import { useTransition } from "react";
import { CHANNELS, FORMATS, MANUAL_CHANNELS } from "@/lib/submissions";
import type { MessageResult } from "@/lib/reports";
import { buttonClass, Checkbox, DateTimeField, FormField, Select, Textarea, TextInput, useConfirm } from "@/components/ui";
import { FormDialog } from "@/components/reports/form-dialog";
import { notify } from "@/components/reports/ux-local";

type MessageAction = (fd: FormData) => Promise<MessageResult>;

const reportHref = (caseRef: string) => `/reports/${encodeURIComponent(caseRef)}`;

/** Record the insurer's acknowledgement (record_submission_ack; once). */
export function AckDialog({ submissionId, caseRef, action }: { submissionId: string; caseRef: string; action: MessageAction }) {
  return (
    <FormDialog trigger="Record ack…" title={`Record the acknowledgement for ${caseRef}?`} confirmLabel="Record acknowledgement" pendingLabel="Recording…" action={action}>
      <p>Recorded once. Use the time the insurer acknowledged the report (mail, portal status or call).</p>
      <input type="hidden" name="submission_id" value={submissionId} />
      <div className="mt-4 space-y-3 text-text">
        <FormField label="Acknowledged at" hint="dd/mm/yyyy hh:mm, India time. Leave empty for now.">
          {(p) => <DateTimeField {...p} name="ack_at" />}
        </FormField>
        <FormField label="Insurer reference" hint="Optional, if the insurer gave one.">
          {(p) => <TextInput {...p} name="insurer_reference" maxLength={200} autoComplete="off" />}
        </FormField>
        <FormField label="Note">{(p) => <Textarea {...p} name="note" maxLength={1000} rows={2} />}</FormField>
      </div>
    </FormDialog>
  );
}

/** Runs an action from a confirm (with its reason) and toasts the outcome. */
function useReasonAction(action: MessageAction) {
  const [pending, start] = useTransition();
  const run = (fields: Record<string, string>, followUp?: { label: string; href: string }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    start(async () => {
      try {
        const r = await action(fd);
        if (r.error) notify(r.error, "error");
        else if (r.message) notify(r.message, r.tone ?? "success", followUp);
      } catch {
        notify("That did not work. Check your connection and try again.", "error");
      }
    });
  };
  return { pending, run };
}

/** Reopen a submitted case when the insurer asks (reopen_case; D46: the only way to new field work on it). */
export function ReopenDialog({ caseId, caseRef, action }: { caseId: string; caseRef: string; action: MessageAction }) {
  const confirm = useConfirm();
  const { pending, run } = useReasonAction(action);
  return (
    <button
      type="button"
      disabled={pending}
      className={buttonClass("secondary")}
      onClick={async () => {
        const reason = await confirm({
          title: `Reopen ${caseRef}?`,
          body: (
            <>
              Reopen a sent case only when the insurer asks. It goes back to office review: field work can be assigned again, and the
              report can be edited and needs a new version and approval before it is sent. The owner is notified and the insurer&apos;s
              request is kept in the case history.
            </>
          ),
          confirmLabel: "Reopen case",
          tone: "danger",
          reason: { label: "Insurer's request (what they asked for)", hint: "E.g. a second garage visit or the RC copy. 3 to 500 characters.", minLength: 3, maxLength: 500 },
        });
        if (reason === null) return;
        run({ case_id: caseId, reason }, { label: "Open the report", href: reportHref(caseRef) });
      }}
    >
      {pending ? "Reopening…" : "Reopen…"}
    </button>
  );
}

/**
 * Close a submitted case (close_case). With the insurer's acknowledgement the note is optional; an orchestrator / admin
 * closing without one must say why.
 */
export function CloseDialog({ caseId, caseRef, withoutAck, action }: { caseId: string; caseRef: string; withoutAck: boolean; action: MessageAction }) {
  const confirm = useConfirm();
  const { pending, run } = useReasonAction(action);
  return (
    <button
      type="button"
      disabled={pending}
      className={buttonClass("secondary")}
      onClick={async () => {
        const note = await confirm({
          title: `Close ${caseRef}?`,
          body: withoutAck ? (
            <>
              The insurer&apos;s acknowledgement is not recorded. Close only when you are sure the insurer has the report (for example, a
              portal that never confirms). A closed case is final: it cannot be reopened.
            </>
          ) : (
            <>The insurer has acknowledged the report. Closing ends the case; a closed case cannot be reopened.</>
          ),
          confirmLabel: "Close case",
          tone: "danger",
          reason: withoutAck
            ? { label: "Why close without the acknowledgement", hint: "3 to 500 characters. Kept in the case history.", minLength: 3, maxLength: 500 }
            : { label: "Note", hint: "Optional. Kept in the case history.", required: false, maxLength: 500 },
        });
        if (note === null) return;
        run({ case_id: caseId, without_ack: withoutAck ? "1" : "0", note });
      }}
    >
      {pending ? "Closing…" : withoutAck ? "Close without ack…" : "Close case…"}
    </button>
  );
}

/** Record a report delivered on the insurer's portal or another way (record_manual_submission; latest version). */
export function ManualSubmissionDialog({ action }: { action: MessageAction }) {
  return (
    <FormDialog
      trigger="Record portal / other submission…"
      title="Record a submission"
      confirmLabel="Record submission"
      pendingLabel="Recording…"
      action={action}
    >
      <p>
        For reports uploaded to an insurer&apos;s portal or delivered another way. The latest report version of the case is
        recorded; it must be approved where the template requires it. Emails are recorded by the sender.
      </p>
      <div className="mt-4 space-y-3 text-text">
        <FormField label="Case reference" required>
          {(p) => <TextInput {...p} name="case_ref" required placeholder="INV-2026-000123" autoComplete="off" autoCapitalize="characters" />}
        </FormField>
        <FormField label="Channel" required>
          {(p) => <Select {...p} name="channel" required defaultValue="portal" options={MANUAL_CHANNELS.map((c) => ({ value: c, label: CHANNELS[c] }))} />}
        </FormField>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">
            Formats delivered<span aria-hidden="true" className="text-danger"> *</span>
          </legend>
          <div className="flex gap-4">
            {FORMATS.map((f) => (
              <Checkbox key={f} name="formats" value={f} label={f.toUpperCase()} defaultChecked={f === "pdf"} />
            ))}
          </div>
        </fieldset>
        <FormField label="Sent at" hint="dd/mm/yyyy hh:mm, India time. Leave empty for now.">
          {(p) => <DateTimeField {...p} name="submitted_at" />}
        </FormField>
        <FormField label="Portal reference" hint="Required for portal uploads.">
          {(p) => <TextInput {...p} name="insurer_reference" maxLength={200} autoComplete="off" />}
        </FormField>
        <FormField label="Note" hint="Required for other channels: say how it was delivered.">
          {(p) => <Textarea {...p} name="note" maxLength={1000} rows={2} />}
        </FormField>
      </div>
    </FormDialog>
  );
}
