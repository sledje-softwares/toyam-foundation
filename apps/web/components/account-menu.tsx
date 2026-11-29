"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { SignOutForm } from "@/components/file-cache/sign-out-form";

const ITEM =
  "flex min-h-11 w-full items-center rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary lg:min-h-9";

/**
 * Account row: avatar, name, role (muted) and one menu button (My account, Sign out).
 * The menu stays mounted while closed so the sign-out form keeps its behaviour (wipes the file cache, then signs out).
 * `preview` shows an inert Sign out (design previews have no session).
 */
export function AccountMenu({ name, role, initials, preview = false }: { name: string; role: string; initials: string; preview?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={root} className="relative border-t border-border pt-3">
      <div className="flex items-center gap-2.5 px-1">
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700"
        >
          {initials}
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-medium text-text">{name}</p>
          <p className="truncate text-xs text-text-muted">{role}</p>
        </div>
        <button
          ref={button}
          type="button"
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-lg:size-11"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor">
            <circle cx="10" cy="4.5" r="1.4" />
            <circle cx="10" cy="10" r="1.4" />
            <circle cx="10" cy="15.5" r="1.4" />
          </svg>
        </button>
      </div>
      <div
        role="menu"
        aria-label="Account"
        hidden={!open}
        className="absolute bottom-full right-0 z-10 mb-2 w-48 rounded-xl border border-border bg-surface p-1 shadow-lg"
      >
        <Link href="/account" role="menuitem" className={ITEM} onClick={() => setOpen(false)}>
          My account
        </Link>
        {preview ? (
          <button type="button" role="menuitem" className={ITEM} title="Sign out (preview only)">
            Sign out
          </button>
        ) : (
          <SignOutForm buttonClassName={ITEM}>Sign out</SignOutForm>
        )}
      </div>
    </div>
  );
}
