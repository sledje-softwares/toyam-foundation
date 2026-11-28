"use client";

import { useRef, useState } from "react";
import { Button, buttonClass, type ButtonVariant } from "./button";
import { ModalDialog } from "./dialog";
import { SubmitButton } from "./submit-button";

/**
 * Trigger button + modal (ModalDialog: focus trapped, Esc closes, focus returns to the trigger, bottom sheet on
 * phones). Confirm runs `action` (a server action, via a form) and/or `onConfirm`. For tone="danger" Cancel has
 * focus first. Fields inside `children` are posted with the form. For a confirmation from code use useConfirm().
 */
export function ConfirmDialog({
  trigger,
  triggerVariant = "secondary",
  title,
  children,
  confirmLabel,
  tone = "default",
  action,
  onConfirm,
}: {
  trigger: string;
  triggerVariant?: ButtonVariant;
  title: string;
  children?: React.ReactNode;
  /** A verb, e.g. "Deactivate user". */
  confirmLabel: string;
  tone?: "default" | "warning" | "danger";
  action?: (formData: FormData) => void | Promise<void>;
  onConfirm?: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Remount the form on each open so typed values from a cancelled attempt are gone.
  const [round, setRound] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const danger = tone === "danger";
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={buttonClass(triggerVariant === "danger" ? "danger" : triggerVariant === "primary" ? "primary" : "secondary")}
        onClick={() => {
          setRound((n) => n + 1);
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      <ModalDialog open={open} onClose={() => setOpen(false)} title={title} initialFocus={danger ? "[data-confirm-cancel]" : undefined}>
        <form
          key={round}
          data-enter-nav
          action={async (fd) => {
            onConfirm?.();
            await action?.(fd);
            setOpen(false);
          }}
        >
          {children && <div className="-mt-1 text-sm text-text-muted">{children}</div>}
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" data-confirm-cancel onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <SubmitButton variant={danger ? "danger" : "primary"} pendingLabel="Working…">
              {confirmLabel}
            </SubmitButton>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
