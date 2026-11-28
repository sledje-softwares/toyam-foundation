"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toaster";

// TODO(foundation): stand-ins for the shared UX foundation (components/ui, agent A). Replace with the shared
// toast-with-action, useConfirm, keyboard helpers and media query once they are on main.

export type NotifyAction = { label: string; href?: string; onClick?: () => void };

/** Toast with an optional follow-up action. The current toaster has no action slot, so the action is folded in. */
export function notify(message: string, kind: "success" | "error" | "info" = "success", action?: NotifyAction) {
  // TODO(foundation): pass `action` to the shared toast once it supports action links.
  void action;
  toast(message, kind);
}

/** True when keys typed here are text (shortcuts without a modifier must not fire). */
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(t.type);
  return false;
}

/** matchMedia as state; `serverValue` on the server and during hydration. */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

type ConfirmOptions = { title: string; body?: React.ReactNode; confirmLabel: string; cancelLabel?: string; tone?: "default" | "danger" };

/**
 * Promise-based confirm in a native <dialog> (focus trapped, Esc cancels). `confirm(opts)` resolves true / false;
 * render `dialog` once in the component.
 */
export function useConfirmLocal(): { confirm: (o: ConfirmOptions) => Promise<boolean>; dialog: React.ReactNode } {
  const ref = useRef<HTMLDialogElement>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const settle = (v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    ref.current?.close();
  };
  const confirm = useCallback((o: ConfirmOptions) => {
    resolver.current?.(false);
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      requestAnimationFrame(() => ref.current?.showModal());
    });
  }, []);
  const danger = opts?.tone === "danger";
  const dialog = (
    <dialog
      ref={ref}
      aria-labelledby="ws-confirm-title"
      onClose={() => settle(false)}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-border bg-surface p-0 text-text shadow-xl backdrop:bg-slate-900/50"
    >
      {opts && (
        <div className="p-6">
          <h2 id="ws-confirm-title" className="text-lg font-semibold">
            {opts.title}
          </h2>
          {opts.body && <div className="mt-2 text-sm text-text-muted">{opts.body}</div>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" autoFocus={danger} onClick={() => settle(false)} className="inline-flex h-10 items-center rounded border border-border-input bg-surface px-4 text-sm font-medium hover:bg-slate-100">
              {opts.cancelLabel ?? "Cancel"}
            </button>
            <button
              type="button"
              autoFocus={!danger}
              onClick={() => settle(true)}
              className={`inline-flex h-10 items-center rounded px-4 text-sm font-medium text-white ${danger ? "bg-danger hover:bg-danger-hover" : "bg-primary hover:bg-primary-hover"}`}
            >
              {opts.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
  return { confirm, dialog };
}
