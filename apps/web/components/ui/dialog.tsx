"use client";

import { useEffect, useId, useRef } from "react";

/**
 * Controlled modal on the native <dialog> (focus trapped by the browser, Esc closes, backdrop and open/close
 * animated by globals.css; a bottom sheet below sm). `onClose` fires for Esc, a backdrop click and close().
 * Focus returns to the element that had it when the dialog opened.
 *
 *   <ModalDialog open={open} onClose={() => setOpen(false)} title="Reassign case">…</ModalDialog>
 */
export function ModalDialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  closeOnBackdrop = true,
  initialFocus,
  center = false,
  bare = false,
  onKeyDown,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Buttons row, right-aligned (stacked full width on phones). */
  footer?: React.ReactNode;
  /** xl: wide viewer-sized box (evidence viewer). */
  size?: "sm" | "md" | "lg" | "xl";
  /**
   * The children draw the whole box (own header, no padding); the title stays as the dialog's accessible name in a
   * visually hidden heading. description / footer are ignored.
   */
  bare?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLDialogElement>;
  /** Extra classes on the <dialog> (e.g. a height for a bare layout). */
  className?: string;
  closeOnBackdrop?: boolean;
  /** CSS selector inside the dialog to focus on open (default: the browser's choice / autoFocus). */
  initialFocus?: string;
  /** Keep a centred box on phones instead of the bottom sheet. */
  center?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      returnTo.current = document.activeElement as HTMLElement | null;
      d.showModal();
      if (initialFocus) d.querySelector<HTMLElement>(initialFocus)?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open, initialFocus]);

  const width = size === "sm" ? "sm:max-w-sm" : size === "lg" ? "sm:max-w-2xl" : size === "xl" ? "sm:max-w-6xl" : "sm:max-w-md";
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description && !bare ? descId : undefined}
      data-dialog={center ? "center" : undefined}
      onKeyDown={onKeyDown}
      onClose={(e) => {
        // React passes the close of a dialog opened inside this one up to here: that one closed, not this.
        if (e.target !== e.currentTarget) return;
        onClose();
        const el = returnTo.current;
        if (el && document.contains(el)) el.focus();
      }}
      onClick={(e) => {
        // A click on the ::backdrop targets the dialog itself.
        if (closeOnBackdrop && e.target === e.currentTarget) e.currentTarget.close();
      }}
      className={`m-auto w-full max-w-[calc(100%-2rem)] rounded-lg border border-border bg-surface p-0 text-text shadow-xl ${width} ${className}`.trim()}
    >
      {bare ? (
        <>
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
          {children}
        </>
      ) : (
        <div className="p-5 sm:p-6">
          <h2 id={titleId} className="text-lg font-semibold sm:text-xl">
            {title}
          </h2>
          {description && (
            <div id={descId} className="mt-2 text-sm text-text-muted">
              {description}
            </div>
          )}
          {children && <div className="mt-3">{children}</div>}
          {footer && <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
