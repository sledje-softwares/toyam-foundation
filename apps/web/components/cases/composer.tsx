"use client";

import { useId, useRef, useState, useTransition } from "react";
import { Button, toast, useUnsavedChangesGuard } from "@/components/ui";
import type { CaseActionResult, ComposerMode } from "@/lib/cases";

type Action = (fd: FormData) => Promise<CaseActionResult>;

const MODES: { value: ComposerMode; label: string; short: string }[] = [
  { value: "staff", label: "Staff note", short: "Staff note" },
  { value: "field", label: "Message to field", short: "To field" },
];

/**
 * 4.7 thread composer. "Staff note" (default, amber) is staff-only (D32); "Message to field" (blue) is visible to the
 * field operators on the case, with a warning line. Enter adds a new line; Ctrl/Cmd+Enter sends. One
 * client_message_id per draft: a retry after an error cannot store a second copy. Sticky at the bottom on phones.
 */
export function Composer({ caseId, caseRef, action, maxLength }: { caseId: string; caseRef: string; action: Action; maxLength: number }) {
  const [mode, setMode] = useState<ComposerMode>("staff");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const draftId = useRef<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const staff = mode === "staff";
  const empty = body.trim().length === 0;
  // An unsent draft is not lost by a stray click on a tab or link.
  useUnsavedChangesGuard(!empty, { title: "Discard the unsent message?", body: "The message you typed has not been sent." });

  const send = () => {
    if (pending) return;
    if (empty) {
      setError("Write a message first.");
      area.current?.focus();
      return;
    }
    draftId.current ??= crypto.randomUUID();
    const fd = new FormData();
    fd.set("case_id", caseId);
    fd.set("case_ref", caseRef);
    fd.set("mode", mode);
    fd.set("body", body);
    fd.set("client_message_id", draftId.current);
    start(async () => {
      const res = await action(fd);
      if (res.error) {
        setError(res.fieldErrors.body ?? res.error);
        return;
      }
      draftId.current = null;
      setBody("");
      setError(null);
      toast({ kind: "success", message: res.message ?? "Sent." });
      area.current?.focus();
    });
  };

  return (
    <form
      id="composer"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className={`sticky bottom-0 z-10 -mx-4 space-y-2 border-t-2 p-3 shadow-[0_-4px_12px_rgb(15_23_42/0.06)] transition-colors duration-200 sm:mx-0 sm:rounded sm:border-2 sm:p-4 lg:static lg:shadow-none ${
        staff ? "border-amber-400 bg-warning-soft" : "border-primary bg-primary-soft"
      }`}
      style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="radiogroup" aria-label="Send as" className="inline-flex rounded-full border border-border-input bg-surface p-0.5 text-sm">
          {MODES.map((m) => {
            const on = mode === m.value;
            return (
              <label
                key={m.value}
                className={`relative inline-flex min-h-9 cursor-pointer items-center rounded-full px-3 font-medium transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
                  on ? (m.value === "staff" ? "bg-amber-700 text-white" : "bg-primary text-white") : "text-text-muted hover:text-text"
                }`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={m.value}
                  checked={on}
                  onChange={() => {
                    setMode(m.value);
                    // Same text to a different audience is a different message.
                    draftId.current = null;
                  }}
                  className="sr-only"
                />
                <span className="sm:hidden">{m.short}</span>
                <span className="hidden sm:inline">{m.label}</span>
              </label>
            );
          })}
        </div>
        <span className="hidden text-xs text-text-muted sm:inline">Enter for a new line · Ctrl+Enter to send</span>
      </div>

      <p id={`${id}-who`} className={`text-xs ${staff ? "text-warning" : "font-medium text-primary"}`}>
        {staff ? (
          "Office only. Never shown in the field app. The case owner and the orchestrator are notified."
        ) : (
          <>
            <span aria-hidden="true">⚠ </span>The field operator on this case will see this message.
          </>
        )}
      </p>

      <label htmlFor={`${id}-body`} className="sr-only">
        {staff ? "Staff note" : "Message to the field operator"}
      </label>
      <div className="flex items-end gap-2">
        <textarea
          ref={area}
          id={`${id}-body`}
          name="body"
          rows={2}
          maxLength={maxLength}
          value={body}
          placeholder={staff ? "Write a staff note…" : "Write to the field operator…"}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-who${error ? ` ${id}-err` : ""}`}
          onChange={(e) => {
            setBody(e.target.value);
            if (error) {
              setError(null);
              // An edited draft after a failure is a new message.
              draftId.current = null;
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
          className="max-h-60 min-h-11 w-full flex-1 resize-y rounded border border-border-input bg-surface px-3 py-2 text-base text-text placeholder:text-text-muted aria-[invalid=true]:border-danger sm:text-sm"
        />
        <Button
          type="submit"
          variant="primary"
          disabled={pending}
          aria-busy={pending}
          title="Send (Ctrl+Enter)"
          className={`min-h-11 shrink-0 ${staff ? "bg-amber-700 hover:bg-amber-800" : ""}`}
        >
          {pending ? "Sending…" : staff ? "Add note" : "Send"}
        </Button>
      </div>
      {error && (
        <p id={`${id}-err`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
