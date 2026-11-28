"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { SendDefaults } from "@/lib/report-send-core";
import type { MessageResult } from "@/lib/reports";
import { Button, Checkbox, FormField, Textarea, TextInput, useConfirm } from "@/components/ui";
import { FormDialog } from "./form-dialog";
import { notify } from "./ux-local";

type MessageAction = (fd: FormData) => Promise<MessageResult>;

/** Runs an action in a transition and toasts the outcome; `pending` for the button. */
function useRun(action: MessageAction) {
  const [pending, start] = useTransition();
  const run = (fd: FormData, onOk?: () => void) =>
    start(async () => {
      try {
        const r = await action(fd);
        if (r.error) notify(r.error, "error");
        else {
          if (r.message) notify(r.message, r.tone ?? "success");
          onOk?.();
        }
      } catch {
        notify("That did not work. Check your connection and try again.", "error");
      }
    });
  return { pending, run };
}

/** The "Send to insurer" form (request_report_send). Prefilled from the reply target and the template's patterns. */
export function SendForm({
  caseId,
  caseRef,
  defaults,
  usableFormats,
  testTo,
  action,
}: {
  caseId: string;
  caseRef: string;
  defaults: SendDefaults;
  usableFormats: string[];
  /** Test mode: the only address the mail goes to (shown on the button's hint). */
  testTo: string | null;
  action: MessageAction;
}) {
  const { pending, run } = useRun(action);
  return (
    <form
      data-enter-nav
      onSubmit={(e) => {
        e.preventDefault();
        if (!e.currentTarget.reportValidity()) return;
        run(new FormData(e.currentTarget));
      }}
      className="mt-3 space-y-3"
    >
      <input type="hidden" name="case_id" value={caseId} />
      <input type="hidden" name="case_ref" value={caseRef} />
      <FormField label="To" required hint="The insurer's sender by default. Separate addresses with commas.">
        {(p) => <TextInput {...p} name="to" required defaultValue={defaults.to} autoComplete="off" />}
      </FormField>
      <FormField label="Cc" hint="The original recipients by default. At most 30 recipients in all.">
        {(p) => <TextInput {...p} name="cc" defaultValue={defaults.cc} autoComplete="off" />}
      </FormField>
      <FormField label="Subject" required hint="Keep the insurer's subject so the reply stays on their thread.">
        {(p) => <TextInput {...p} name="subject" required maxLength={300} defaultValue={defaults.subject} />}
      </FormField>
      <FormField label="Message" required>
        {(p) => <Textarea {...p} name="body" required maxLength={5000} rows={6} defaultValue={defaults.body} />}
      </FormField>
      <div className="grid gap-3 md:grid-cols-2">
        <FormField label="File name" required hint="Without the extension; .pdf / .docx is added.">
          {(p) => <TextInput {...p} name="attachment_name" required maxLength={100} defaultValue={defaults.attachmentName} autoComplete="off" />}
        </FormField>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">
            Formats<span aria-hidden="true" className="text-danger"> *</span>
          </legend>
          <div className="flex gap-4 pt-1">
            {usableFormats.map((f) => (
              <Checkbox key={f} name="formats" value={f} label={f.toUpperCase()} defaultChecked={defaults.formats.includes(f as "pdf" | "docx")} />
            ))}
          </div>
        </fieldset>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Queueing…" : testTo ? "Send test email" : "Send to insurer"}
        </Button>
        <span className="text-xs text-text-muted">
          {testTo
            ? `Test mode: the email goes to ${testTo} only.`
            : "Sent from the shared Gmail as a reply on the insurer's thread. It is never sent twice by itself."}
        </span>
      </div>
    </form>
  );
}

function idForm(sendId: string, caseRef: string): FormData {
  const fd = new FormData();
  fd.set("send_id", sendId);
  fd.set("case_ref", caseRef);
  return fd;
}

export function RetrySendButton({ sendId, caseRef, error, action }: { sendId: string; caseRef: string; error: string | null; action: MessageAction }) {
  const confirm = useConfirm();
  const { pending, run } = useRun(action);
  return (
    <Button
      variant="secondary"
      disabled={pending}
      onClick={async () => {
        const ok = await confirm({
          title: "Send this email again?",
          body: `Nothing was sent last time${error ? `: ${error}` : "."} The same recipients, files and message are used.`,
          confirmLabel: "Retry",
        });
        if (ok) run(idForm(sendId, caseRef));
      }}
    >
      {pending ? "Retrying…" : "Retry…"}
    </Button>
  );
}

export function SendNowButton({ sendId, caseRef, action }: { sendId: string; caseRef: string; action: MessageAction }) {
  const { pending, run } = useRun(action);
  return (
    <Button variant="secondary" disabled={pending} onClick={() => run(idForm(sendId, caseRef))}>
      {pending ? "Starting…" : "Send now"}
    </Button>
  );
}

/** Settle an unknown outcome (resolve_report_send) after looking in the shared mailbox's Sent folder. */
export function SettleSendDialog({ sendId, caseRef, subject, action }: { sendId: string; caseRef: string; subject: string; action: MessageAction }) {
  return (
    <FormDialog trigger="Settle…" title="Is the email in the Sent folder?" confirmLabel="Record" pendingLabel="Recording…" tone="danger" action={action}>
      <p>
        The connection was lost after the email was handed to Gmail, so it may or may not have gone out. Open the shared
        Gmail&apos;s Sent folder and look for &quot;{subject}&quot; before you answer. If it is there, the submission is recorded;
        if not, the send can be retried.
      </p>
      <input type="hidden" name="send_id" value={sendId} />
      <input type="hidden" name="case_ref" value={caseRef} />
      <fieldset className="mt-4 space-y-2 text-text">
        <legend className="text-sm font-medium">What did you find?</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="radio" name="was_sent" value="yes" required /> It is in the Sent folder (record as sent)
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="radio" name="was_sent" value="no" required /> It is not there (record as not sent)
        </label>
      </fieldset>
    </FormDialog>
  );
}

/** Refreshes the page every few seconds while a send is queued or sending (stops after ~3 minutes). */
export function SendAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let n = 0;
    const t = setInterval(() => {
      n += 1;
      if (n > 36) clearInterval(t);
      else router.refresh();
    }, 5000);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}
