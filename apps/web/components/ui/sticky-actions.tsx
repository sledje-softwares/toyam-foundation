"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Bottom action bar for long forms: visible while the form is on screen but its own submit row (`anchorRef`) is
 * below the viewport. Render it INSIDE the <form> so its submit buttons (SubmitButton included) post that form.
 * Sits above the phone's safe area; the toasts move up while it shows. Hidden from assistive tech while the real
 * row is visible (it is a visual duplicate).
 *
 *   const row = useRef<HTMLDivElement>(null);
 *   <form …>
 *     …fields…
 *     <div ref={row} className="flex justify-end gap-2">…Save…</div>
 *     <StickyActions anchorRef={row} dirty={dirty}><SubmitButton>Save section</SubmitButton></StickyActions>
 *   </form>
 */
export function StickyActions({
  anchorRef,
  dirty,
  dirtyLabel = "Unsaved changes",
  status,
  children,
}: {
  anchorRef: React.RefObject<HTMLElement | null>;
  /** Shows the "Unsaved changes" dot and label. */
  dirty?: boolean;
  dirtyLabel?: string;
  /** Extra text on the left (e.g. "3 of 7 required filled"). */
  status?: React.ReactNode;
  /** Primary action last (right-most). */
  children: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    const form = anchor?.closest("form") ?? anchor?.parentElement;
    if (!anchor || !form || typeof IntersectionObserver === "undefined") return;
    let anchorBelow = false;
    let formVisible = false;
    const update = () => setShow(anchorBelow && formVisible);
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.target === anchor) anchorBelow = !en.isIntersecting && en.boundingClientRect.top > (en.rootBounds?.bottom ?? window.innerHeight);
        else formVisible = en.isIntersecting;
      }
      update();
    });
    io.observe(anchor);
    io.observe(form);
    return () => io.disconnect();
  }, [anchorRef]);

  // Lets the Toaster sit above the bar.
  useEffect(() => {
    if (!show) return;
    const h = bar.current?.offsetHeight ?? 0;
    document.documentElement.style.setProperty("--sticky-actions-height", `${h}px`);
    return () => {
      document.documentElement.style.removeProperty("--sticky-actions-height");
    };
  }, [show]);

  return (
    <div
      ref={bar}
      aria-hidden={!show}
      inert={!show}
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 shadow-[0_-4px_12px_rgb(15_23_42/0.08)] backdrop-blur transition-[translate,opacity] duration-[var(--motion-base)] ease-[var(--ease-out)] lg:left-60 ${
        show ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-full opacity-0"
      }`}
      style={{ paddingBottom: "var(--safe-bottom)" }}
    >
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-2 px-4 py-2 sm:px-6 lg:px-8">
        <div className="mr-auto flex min-w-0 items-center gap-2 text-sm text-text-muted">
          {dirty && (
            <>
              <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
              <span>{dirtyLabel}</span>
            </>
          )}
          {status}
        </div>
        <div className="flex flex-1 justify-end gap-2 sm:flex-none [&>*]:flex-1 sm:[&>*]:flex-none">{children}</div>
      </div>
    </div>
  );
}
