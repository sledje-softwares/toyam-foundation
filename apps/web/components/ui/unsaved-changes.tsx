"use client";

import { useEffect, useId, useRef } from "react";
import { useRouter } from "next/navigation";
import { useConfirm, type ConfirmFn } from "./confirm";

export type UnsavedGuardOptions = {
  /** Dialog title. Default "Discard unsaved changes?". */
  title?: string;
  body?: string;
  confirmLabel?: string;
};

type Guard = { id: string; opts: UnsavedGuardOptions };

// One set of document listeners for every guard on the page; the newest guard's wording is used.
const guards = new Map<string, Guard>();
let confirmRef: ConfirmFn | null = null;
let pushRef: ((href: string) => void) | null = null;
let bypass = false;
let installed = false;

function activeGuard(): Guard | undefined {
  return [...guards.values()].pop();
}

async function ask(): Promise<boolean> {
  const g = activeGuard();
  if (!g) return true;
  const opts = {
    title: g.opts.title ?? "Discard unsaved changes?",
    body: g.opts.body ?? "You have changes that are not saved. If you leave now they are lost.",
    confirmLabel: g.opts.confirmLabel ?? "Discard changes",
    cancelLabel: "Keep editing",
    tone: "warning" as const,
  };
  return confirmRef ? confirmRef(opts) : window.confirm(opts.title);
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!guards.size || bypass) return;
  e.preventDefault();
  e.returnValue = "";
}

function onClick(e: MouseEvent) {
  if (!guards.size || bypass) return;
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.("a[href]");
  if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  if (a.origin !== window.location.origin) return;
  // Same-page anchors (#id) are fine.
  if (a.pathname === window.location.pathname && a.search === window.location.search && a.hash) return;
  if (a.closest("[data-unsaved-guard-ignore]")) return;
  e.preventDefault();
  e.stopPropagation();
  const href = a.pathname + a.search + a.hash;
  void ask().then((ok) => {
    if (!ok) return;
    bypass = true;
    if (pushRef) pushRef(href);
    else window.location.assign(href);
    // Released after the navigation starts; the guarded form unmounts with the old page.
    setTimeout(() => (bypass = false), 1500);
  });
}

type NavigateEvent = Event & { navigationType: string; cancelable: boolean; destination: { key: string; sameDocument: boolean } };
type NavigationLike = EventTarget & { traverseTo: (key: string) => unknown };

/** Back / forward: the Navigation API (Chromium, Safari 26.2+, Firefox 147+) lets us cancel and ask. */
function onNavigate(ev: Event) {
  const e = ev as NavigateEvent;
  if (!guards.size || bypass || e.navigationType !== "traverse" || !e.cancelable) return;
  e.preventDefault();
  const key = e.destination.key;
  void ask().then((ok) => {
    if (!ok) return;
    bypass = true;
    (window as unknown as { navigation: NavigationLike }).navigation.traverseTo(key);
    setTimeout(() => (bypass = false), 1500);
  });
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("click", onClick, true);
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  nav?.addEventListener("navigate", onNavigate);
}

function uninstall() {
  if (!installed || guards.size) return;
  installed = false;
  window.removeEventListener("beforeunload", onBeforeUnload);
  document.removeEventListener("click", onClick, true);
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  nav?.removeEventListener("navigate", onNavigate);
}

/**
 * While `isDirty` is true: the browser warns on reload / tab close, and in-app link clicks and Back / Forward ask
 * with the in-app confirm dialog ("Discard changes" / "Keep editing"). Several guards on a page share one prompt.
 * Mark a link `data-unsaved-guard-ignore` (or an ancestor) to let it through (e.g. a link that opens a new tab).
 *
 * Also returns `confirmLeave()` for code paths that navigate themselves (router.push after a Cancel button).
 */
export function useUnsavedChangesGuard(isDirty: boolean, opts: UnsavedGuardOptions = {}): { confirmLeave: () => Promise<boolean> } {
  const id = useId();
  const confirm = useConfirm();
  const router = useRouter();
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });

  useEffect(() => {
    confirmRef = confirm;
    pushRef = (href) => router.push(href);
  }, [confirm, router]);

  useEffect(() => {
    if (!isDirty) return;
    guards.set(id, { id, opts: optsRef.current });
    install();
    return () => {
      guards.delete(id);
      uninstall();
    };
  }, [isDirty, id]);

  return {
    confirmLeave: () => (isDirty ? ask() : Promise.resolve(true)),
  };
}
