"use client";

import { createContext, useCallback, useContext, useId, useRef, useState } from "react";
import { Button } from "./button";
import { ModalDialog } from "./dialog";

export type ConfirmTone = "default" | "warning" | "danger";

export type ConfirmReason = {
  label: string;
  hint?: string;
  /** Default true. */
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  defaultValue?: string;
};

export type ConfirmOptions = {
  title: string;
  body?: React.ReactNode;
  /** A verb phrase: "Discard changes", "Cancel task". Default "Confirm". */
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
};

/**
 * `await confirm({ title })` -> true / false.
 * `await confirm({ title, reason: { label } })` -> the typed reason, or null when cancelled.
 */
export type ConfirmFn = {
  (o: ConfirmOptions & { reason: ConfirmReason }): Promise<string | null>;
  (o: ConfirmOptions): Promise<boolean>;
};

type Pending = { opts: ConfirmOptions & { reason?: ConfirmReason }; resolve: (v: boolean | string | null) => void };

const ids = new WeakMap<Pending, number>();
let nextId = 0;
const seq = (p: Pending) => {
  if (!ids.has(p)) ids.set(p, ++nextId);
  return ids.get(p)!;
};

const Ctx = createContext<ConfirmFn | null>(null);

function fallbackConfirm(o: ConfirmOptions & { reason?: ConfirmReason }): Promise<boolean | string | null> {
  if (typeof window === "undefined") return Promise.resolve(o.reason ? null : false);
  if (o.reason) {
    const v = window.prompt(`${o.title}\n${o.reason.label}`, o.reason.defaultValue ?? "");
    return Promise.resolve(v === null ? null : v.trim());
  }
  return Promise.resolve(window.confirm(o.title));
}

/** Promise-based confirmation. Needs <ConfirmProvider> (mounted by <UxProvider>); falls back to window.confirm. */
export function useConfirm(): ConfirmFn {
  const fn = useContext(Ctx);
  return (fn ?? (fallbackConfirm as ConfirmFn)) as ConfirmFn;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  // Several callers may ask at once (e.g. a guard and a button): they queue.
  const queue = useRef<Pending[]>([]);
  const current = useRef<Pending | null>(null);

  const ask = useCallback(
    (opts: Pending["opts"]) =>
      new Promise<boolean | string | null>((resolve) => {
      const p = { opts, resolve };
      if (current.current) queue.current.push(p);
      else {
        current.current = p;
        setPending(p);
      }
      }),
    [],
  );
  const confirm = ask as ConfirmFn;

  const finish = (v: boolean | string | null) => {
    current.current?.resolve(v);
    const next = queue.current.shift() ?? null;
    current.current = next;
    setPending(next);
  };

  return (
    <Ctx.Provider value={confirm}>
      {children}
      {pending && <ConfirmView key={seq(pending)} p={pending} onDone={finish} />}
    </Ctx.Provider>
  );
}

function ConfirmView({ p, onDone }: { p: Pending; onDone: (v: boolean | string | null) => void }) {
  const { opts } = p;
  const r = opts.reason;
  const [reason, setReason] = useState(r?.defaultValue ?? "");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const result = useRef<boolean | string | null>(r ? null : false);
  const reasonId = useId();
  const tone = opts.tone ?? "default";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (r) {
      const v = reason.trim();
      const min = r.minLength ?? (r.required === false ? 0 : 1);
      if (v.length < min) {
        setError(min > 1 ? `Enter at least ${min} characters.` : "Enter a reason.");
        document.getElementById(reasonId)?.focus();
        return;
      }
      result.current = v;
    } else result.current = true;
    setOpen(false);
  };

  return (
    <ModalDialog
      open={open}
      onClose={() => onDone(result.current)}
      title={opts.title}
      description={opts.body}
      initialFocus={r ? "textarea" : tone === "danger" ? "[data-confirm-cancel]" : "[data-confirm-ok]"}
    >
      <form onSubmit={submit} noValidate>
        {r && (
          <div className="space-y-1">
            <label htmlFor={reasonId} className="block text-sm font-medium">
              {r.label}
              {r.required !== false && (
                <>
                  <span aria-hidden="true" className="text-danger"> *</span>
                  <span className="sr-only"> (required)</span>
                </>
              )}
            </label>
            {r.hint && <p className="text-xs text-text-muted">{r.hint}</p>}
            <textarea
              id={reasonId}
              rows={3}
              value={reason}
              maxLength={r.maxLength}
              placeholder={r.placeholder}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${reasonId}-err` : undefined}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="w-full rounded border border-border-input bg-surface px-3 py-2 text-sm aria-[invalid=true]:border-danger"
            />
            {error && (
              <p id={`${reasonId}-err`} className="text-sm text-danger">
                {error}
              </p>
            )}
          </div>
        )}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" data-confirm-cancel onClick={() => setOpen(false)}>
            {opts.cancelLabel ?? "Cancel"}
          </Button>
          <Button type="submit" variant={tone === "danger" ? "danger" : "primary"} data-confirm-ok>
            {opts.confirmLabel ?? "Confirm"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
