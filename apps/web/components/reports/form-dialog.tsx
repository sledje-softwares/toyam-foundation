"use client";

import { useState, useTransition } from "react";
import type { MessageResult } from "@/lib/reports";
import { buttonClass, InlineAlert, ModalDialog, type ButtonVariant } from "@/components/ui";
import { notify, type NotifyAction } from "./ux-local";

export type { MessageResult };
export type MessageAction = (fd: FormData) => Promise<MessageResult>;

/**
 * Trigger + ModalDialog with a form (inputs as children; a bottom sheet on phones). Confirm runs `action` (a server
 * action returning MessageResult, so the page refreshes in place without a redirect or a scroll jump). While it runs
 * the buttons are disabled and show `pendingLabel`; an error stays in the dialog; success closes it and shows a toast
 * (with `followUp`, if any). Enter-nav applies; Ctrl/Cmd+Enter confirms from a textarea.
 */
export function FormDialog({
  trigger,
  triggerVariant = "secondary",
  triggerClassName,
  triggerId,
  title,
  children,
  confirmLabel,
  pendingLabel = "Working…",
  tone = "default",
  action,
  followUp,
  onDone,
  disabled = false,
}: {
  trigger: React.ReactNode;
  triggerVariant?: ButtonVariant;
  triggerClassName?: string;
  triggerId?: string;
  title: string;
  children?: React.ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  tone?: "default" | "danger";
  action: MessageAction;
  followUp?: NotifyAction | ((r: MessageResult) => NotifyAction | undefined);
  onDone?: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const danger = tone === "danger";

  return (
    <>
      <button
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        className={buttonClass(triggerVariant, triggerClassName)}
        onClick={() => {
          setError(null);
          setRound((n) => n + 1); // fresh inputs every time
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      <ModalDialog
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        closeOnBackdrop={!pending}
        title={title}
        initialFocus={danger ? "[data-dialog-cancel]" : undefined}
      >
        <form
          key={round}
          data-enter-nav
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            if (!form.reportValidity()) return;
            const fd = new FormData(form);
            start(async () => {
              let r: MessageResult;
              try {
                r = await action(fd);
              } catch {
                r = { error: "That did not work. Check your connection and try again.", message: null };
              }
              if (r.error) {
                setError(r.error);
                return;
              }
              setOpen(false);
              const f = typeof followUp === "function" ? followUp(r) : followUp;
              if (r.message) notify(r.message, r.tone ?? "success", f);
              onDone?.();
            });
          }}
        >
          {children && <div className="-mt-1 text-sm text-text-muted">{children}</div>}
          {error && (
            <div className="mt-4 animate-slide-up">
              <InlineAlert tone="danger">{error}</InlineAlert>
            </div>
          )}
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" data-dialog-cancel onClick={() => setOpen(false)} disabled={pending} className={buttonClass("secondary")}>
              Cancel
            </button>
            <button type="submit" disabled={pending} aria-disabled={pending} className={buttonClass(danger ? "danger" : "primary")}>
              {pending ? pendingLabel : confirmLabel}
            </button>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
