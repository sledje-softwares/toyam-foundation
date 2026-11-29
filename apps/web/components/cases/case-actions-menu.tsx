"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { MenuItem } from "@/lib/case-flow";

/**
 * The case header's ⋮ menu (secondary case actions: more field work, re-investigation, reassign). A button with a small
 * list of links: ↑ / ↓ move, Esc or a click outside closes and returns focus to the button.
 */
export function CaseActionsMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    root.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  if (items.length === 0) return null;

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label="More case actions"
        title="More case actions"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex size-11 items-center justify-center rounded-full border border-slate-200 bg-surface text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 sm:size-9"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="currentColor">
          <circle cx="10" cy="4" r="1.6" />
          <circle cx="10" cy="10" r="1.6" />
          <circle cx="10" cy="16" r="1.6" />
        </svg>
      </button>
      {open && (
        <ul
          id={id}
          role="menu"
          aria-label="More case actions"
          className="animate-scale-in absolute right-0 z-30 mt-1.5 min-w-56 overflow-hidden rounded-xl border border-slate-200 bg-surface py-1 text-sm shadow-lg"
          onKeyDown={(e) => {
            const links = [...(root.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
            const i = links.indexOf(document.activeElement as HTMLElement);
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = (i + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length;
              links[next]?.focus();
            } else if (e.key === "Tab") {
              setOpen(false);
            }
          }}
        >
          {items.map((it) => (
            <li key={it.href} role="none">
              <Link
                role="menuitem"
                href={it.href}
                onClick={() => setOpen(false)}
                className="flex min-h-11 items-center px-4 text-text hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none sm:min-h-9"
              >
                {it.label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
