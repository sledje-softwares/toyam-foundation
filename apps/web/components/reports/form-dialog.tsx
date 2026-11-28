"use client";

import { useId, useRef, useState, useTransition } from "react";
import { buttonClass, InlineAlert, type ButtonVariant } from "@/components/ui";
import { notify, type NotifyAction } from "./ux-local";

import type { MessageResult } from "@/lib/reports";

export type { MessageResult };
export type MessageAction = (fd: FormData) => Promise<MessageResult>;

/**
 * Trigger + modal <dialog> with a form (inputs as children). Confirm runs `action`; while it runs the buttons show
 * the pending label; an error stays in the dialog, success closes it and shows a toast (with `followUp`, if any).
 * Ctrl/Cmd+Enter confirms from a textarea.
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
  followUp?: NotifyAction;
  onDone?: () => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const danger = tone === "danger";

  const open = () => {
    setError(null);
    setRound((n) => n + 1); // fresh inputs every time
    ref.current?.showModal();
  };
  const close = () => {
    if (pending) return;
    ref.current?.close();
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        className={buttonClass(triggerVariant, triggerClassName)}
        onClick={open}
      >
        {trigger}
      </button>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        onCancel={(e) => pending && e.preventDefault()}
        onClose={() => triggerRef.current?.focus()}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-border bg-surface p-0 text-text shadow-xl backdrop:bg-slate-900/50"
      >
        <form
          key={round}
          className="p-5 sm:p-6"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              e.currentTarget.requestSubmit();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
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
              ref.current?.close();
              if (r.message) notify(r.message, "success", followUp);
              onDone?.();
            });
          }}
        >
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          {children && <div className="mt-2 text-sm text-text-muted">{children}</div>}
          {error && (
            <div className="mt-4">
              <InlineAlert tone="danger">{error}</InlineAlert>
            </div>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={close} disabled={pending} autoFocus={danger} className={buttonClass("secondary")}>
              Cancel
            </button>
            <button type="submit" disabled={pending} aria-disabled={pending} className={buttonClass(danger ? "danger" : "primary")}>
              {pending ? pendingLabel : confirmLabel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
