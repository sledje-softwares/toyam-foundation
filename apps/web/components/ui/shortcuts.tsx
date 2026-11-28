"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createSequenceMatcher, eventStep, hasModifier, parseShortcut, shortcutLabel } from "@/lib/shortcuts";
import { ModalDialog } from "./dialog";

export type ShortcutOptions = {
  /** Shown in the "?" overlay. Shortcuts without one still work but are not listed. */
  description?: string;
  /** Overlay group, e.g. "Go to", "This page", "Report". Default "This page". */
  scope?: string;
  /** Default true. */
  enabled?: boolean;
  /**
   * Fire while focus is in an input / textarea / select / contenteditable. Default: true when the shortcut uses
   * Ctrl/Cmd or Alt (e.g. "mod+k", "mod+s"), false otherwise ("g d", "/", "?").
   */
  inInputs?: boolean;
  /** Call preventDefault on the matched key (default true). */
  preventDefault?: boolean;
};

export type RegisteredShortcut = {
  id: string;
  keys: string;
  steps: string[];
  description?: string;
  scope: string;
  inInputs: boolean;
  preventDefault: boolean;
  handler: (e: KeyboardEvent) => void;
};

// ---- registry (module level: one per tab) ----
let registry: RegisteredShortcut[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => registry;
const EMPTY: RegisteredShortcut[] = [];

function register(s: RegisteredShortcut) {
  registry = [...registry.filter((r) => r.id !== s.id), s];
  emit();
}
function unregister(id: string) {
  registry = registry.filter((r) => r.id !== id);
  emit();
}

/** Every registered shortcut (re-renders on change). For overlays and the command palette. */
export function useRegisteredShortcuts(): RegisteredShortcut[] {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(t.type);
  return false;
}

const matcher = createSequenceMatcher<RegisteredShortcut>();
let listening = false;

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  const step = eventStep(e);
  if (!step) return;
  const typing = isTypingTarget(e.target);
  // Inside an open modal only that modal's own shortcuts would make sense: keep global ones out.
  const inModal = e.target instanceof Element && e.target.closest("dialog[open]");
  const usable = registry.filter((r) => (!typing || r.inInputs) && (!inModal || r.inInputs));
  const r = matcher.feed(step, Date.now(), usable);
  if (r.kind === "match") {
    if (r.item.preventDefault) e.preventDefault();
    r.item.handler(e);
  } else if (r.kind === "partial" && !typing) {
    // "g" waiting for its second key: do not let it type anywhere.
    e.preventDefault();
  }
}

function ensureListener() {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("keydown", onKeyDown);
}

/**
 * Registers a keyboard shortcut while the component is mounted.
 *   useShortcut("g c", () => router.push("/cases"), { description: "Go to cases", scope: "Go to" });
 *   useShortcut("mod+s", () => formRef.current?.requestSubmit(), { description: "Save section" });
 * Later registrations win over earlier ones with the same keys (a page overrides the shell).
 */
export function useShortcut(keys: string, handler: (e: KeyboardEvent) => void, opts: ShortcutOptions = {}) {
  const id = useId();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const { description, scope = "This page", enabled = true, inInputs, preventDefault = true } = opts;
  useEffect(() => {
    if (!enabled) return;
    ensureListener();
    const steps = parseShortcut(keys);
    register({
      id,
      keys,
      steps,
      description,
      scope,
      inInputs: inInputs ?? hasModifier(steps),
      preventDefault,
      handler: (e) => handlerRef.current(e),
    });
    return () => unregister(id);
  }, [id, keys, description, scope, enabled, inInputs, preventDefault]);
}

/** <Kbd>Ctrl+K</Kbd>, or <ShortcutKeys keys="g d" />. */
export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex min-w-6 items-center justify-center rounded border border-border-input bg-slate-50 px-1.5 py-0.5 font-sans text-xs font-medium text-text shadow-[inset_0_-1px_0_rgb(148_163_184)]">
      {children}
    </kbd>
  );
}

export function ShortcutKeys({ keys }: { keys: string }) {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    // After hydration only, so the server and first client render agree.
    const t = setTimeout(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), 0);
    return () => clearTimeout(t);
  }, []);
  const parts = shortcutLabel(keys, mac);
  return (
    <span className="inline-flex items-center gap-1" aria-label={parts.join(" then ")}>
      {parts.map((p, i) => (
        <span key={i} className="inline-flex items-center gap-1" aria-hidden="true">
          {i > 0 && <span className="text-xs text-text-muted">then</span>}
          <Kbd>{p}</Kbd>
        </span>
      ))}
    </span>
  );
}

/** Static entries for keys handled outside the registry (forms, tables, date fields). */
const BUILT_IN: { scope: string; keys: string; description: string }[] = [
  { scope: "Forms", keys: "enter", description: "Next field (on the last field: save)" },
  { scope: "Forms", keys: "mod+enter", description: "Save / submit from anywhere in the form" },
  { scope: "Forms", keys: "arrowup", description: "Date field: next day / month / year under the cursor (↓ previous)" },
  { scope: "Forms", keys: "alt+arrowdown", description: "Date field: open the calendar" },
  { scope: "Lists", keys: "arrowdown", description: "Next row (↑ previous, Home / End first / last)" },
  { scope: "Lists", keys: "enter", description: "Open the focused row" },
];

/** The "?" overlay. Mounted by <UxProvider>; also opens from the `app:shortcuts` window event. */
export function ShortcutOverlay() {
  const [open, setOpen] = useState(false);
  const all = useRegisteredShortcuts();
  useShortcut("?", () => setOpen((v) => !v), { description: "Show keyboard shortcuts", scope: "Help" });
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("app:shortcuts", onOpen);
    return () => window.removeEventListener("app:shortcuts", onOpen);
  }, []);
  const groups = new Map<string, { keys: string; description: string }[]>();
  for (const s of all) {
    if (!s.description) continue;
    const list = groups.get(s.scope) ?? [];
    if (!list.some((x) => x.keys === s.keys)) list.push({ keys: s.keys, description: s.description });
    groups.set(s.scope, list);
  }
  for (const b of BUILT_IN) groups.set(b.scope, [...(groups.get(b.scope) ?? []), b]);
  return (
    <ModalDialog open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" size="lg">
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {[...groups.entries()].map(([scope, list]) => (
          <section key={scope}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">{scope}</h3>
            <dl className="space-y-2 text-sm">
              {list.map((s) => (
                <div key={s.keys + s.description} className="flex items-center justify-between gap-3">
                  <dt>{s.description}</dt>
                  <dd className="shrink-0">
                    <ShortcutKeys keys={s.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="mt-5 text-xs text-text-muted">
        Shortcuts without Ctrl are ignored while you type in a field. Press <Kbd>Esc</Kbd> to close.
      </p>
    </ModalDialog>
  );
}
