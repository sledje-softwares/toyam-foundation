"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Enums } from "@/lib/database.types";
import {
  caseItems,
  caseRefFromPath,
  highlightParts,
  navItems,
  parseRecents,
  pushRecent,
  rankItems,
  scoreItem,
  type PaletteItem,
} from "@/lib/palette";
import { searchCases } from "./actions";

export const OPEN_PALETTE_EVENT = "toyam:open-palette";
const RECENTS_KEY = "toyam.palette.recents.v1";
const DEBOUNCE_MS = 200;

function readRecents(): PaletteItem[] {
  try {
    return parseRecents(localStorage.getItem(RECENTS_KEY));
  } catch {
    return [];
  }
}
function writeRecents(list: PaletteItem[]) {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: recents just do not persist */
  }
}

/** Search button: opens the palette. Safe to render anywhere inside the app layout. */
export function CommandTrigger({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
      aria-label="Search and commands"
      aria-keyshortcuts="Control+K Meta+K"
      className={`inline-flex items-center gap-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
        compact
          ? "h-12 w-12 justify-center rounded-full border border-primary bg-primary text-white shadow-lg hover:bg-primary-hover"
          : "h-9 w-full rounded border border-border-input bg-surface px-3 text-text-muted hover:border-primary hover:text-text"
      } ${className}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      {!compact && (
        <>
          <span className="flex-1 text-left">Search…</span>
          <kbd className="hidden rounded border border-border bg-bg px-1.5 text-xs sm:inline">Ctrl K</kbd>
        </>
      )}
    </button>
  );
}

function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

// TODO(foundation): replace this local key handling with useShortcut() from the shortcut registry.
function useGlobalOpen(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open();
        return;
      }
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        // A page with its own search keeps "/" for it.
        const pageSearch = document.querySelector<HTMLInputElement>('input[type="search"], [data-page-search]');
        e.preventDefault();
        if (pageSearch) pageSearch.focus();
        else open();
      }
    };
    const onEvent = () => open();
    document.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_PALETTE_EVENT, onEvent);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_PALETTE_EVENT, onEvent);
    };
  }, [open]);
}

export function CommandPalette({ role }: { role: Enums<"user_role"> }) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false); // drives the enter/exit transition
  const [query, setQuery] = useState("");
  const [cases, setCases] = useState<PaletteItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const [recents, setRecents] = useState<PaletteItem[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const reqId = useRef(0);
  const listId = useId();

  const openPalette = useCallback(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRecents(readRecents());
    setQuery("");
    setCases([]);
    setActive(0);
    setFailed(false);
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setShown(false);
    setTimeout(() => {
      setOpen(false);
      returnFocus.current?.focus?.();
    }, 150);
  }, []);
  useGlobalOpen(openPalette);

  // Enter transition + scroll lock while open.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => setShown(true));
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    input.current?.focus();
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = overflow;
    };
  }, [open]);

  // Debounced server search; stale answers are dropped.
  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    const id = ++reqId.current;
    if (term.length < 2) {
      setCases([]);
      setSearching(false);
      setFailed(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const hits = await searchCases(term);
        if (reqId.current !== id) return;
        setCases(caseItems(hits));
        setFailed(false);
      } catch {
        if (reqId.current !== id) return;
        setCases([]);
        setFailed(true);
      } finally {
        if (reqId.current === id) setSearching(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query, open]);

  const caseRef = caseRefFromPath(pathname);
  const commands = useMemo(() => navItems(role, caseRef), [role, caseRef]);

  const results = useMemo<PaletteItem[]>(() => {
    const q = query.trim();
    if (!q) {
      const seen = new Set(recents.map((r) => r.href));
      return [...recents, ...commands.filter((c) => !seen.has(c.href) || c.group === "Actions")];
    }
    const cmds = rankItems(q, commands);
    const top = cmds[0] ? scoreItem(q, cmds[0]) : 0;
    return top >= 75 ? [...cmds, ...cases] : [...cases, ...cmds];
  }, [query, commands, cases, recents]);

  const activeIndex = Math.min(active, Math.max(results.length - 1, 0));
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, results]);

  const choose = (item: PaletteItem) => {
    if (item.group === "Cases" || item.group === "Recent") writeRecents(pushRecent(recents, item));
    else if (item.id.startsWith("nav:")) writeRecents(pushRecent(recents, item));
    close();
    router.push(item.href);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(results.length ? (activeIndex + 1) % results.length : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(results.length ? (activeIndex - 1 + results.length) % results.length : 0);
    } else if (e.key === "Home" && e.ctrlKey) {
      setActive(0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = results[activeIndex];
      if (item) choose(item);
    } else if (e.key === "Tab") {
      e.preventDefault(); // focus stays in the dialog
    }
  };

  if (!open) return null;

  // Group headings: shown when the group changes between consecutive rows.
  let prevGroup = "";
  const q = query.trim();
  const noResults = q.length >= 2 && !searching && results.length === 0;

  return (
    <div className="fixed inset-0 z-[70]" onKeyDown={onKeyDown}>
      <div
        aria-hidden="true"
        onClick={close}
        className={`absolute inset-0 bg-slate-900/50 transition-opacity duration-150 motion-reduce:transition-none ${shown ? "opacity-100" : "opacity-0"}`}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        className={`absolute inset-x-0 bottom-0 top-0 flex flex-col bg-surface shadow-xl transition-all duration-150 motion-reduce:transition-none sm:inset-x-auto sm:left-1/2 sm:top-[12vh] sm:bottom-auto sm:max-h-[70vh] sm:w-full sm:max-w-xl sm:-translate-x-1/2 sm:rounded-lg ${
          shown ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"
        }`}
      >
        <div className="flex items-center gap-2 border-b border-border px-3">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-text-muted" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[activeIndex] ? `${listId}-${activeIndex}` : undefined}
            aria-autocomplete="list"
            aria-label="Search cases, pages and actions"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Case ref, claim no., policy no., insured, or a page…"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="go"
            className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-text-muted"
          />
          {searching && <span className="text-xs text-text-muted" role="status">Searching…</span>}
          <button
            type="button"
            onClick={close}
            aria-label="Close search"
            className="rounded px-2 py-1 text-sm text-text-muted hover:bg-slate-100 sm:hidden"
          >
            Close
          </button>
          <kbd className="hidden rounded border border-border bg-bg px-1.5 text-xs text-text-muted sm:inline">Esc</kbd>
        </div>

        <ul ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {results.map((item, i) => {
            const heading = item.group !== prevGroup ? item.group : null;
            prevGroup = item.group;
            const isActive = i === activeIndex;
            return (
              <li key={`${item.id}-${i}`} role="presentation">
                {heading && (
                  <p className="px-2 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-text-muted" aria-hidden="true">
                    {heading}
                  </p>
                )}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={isActive}
                  data-index={i}
                  onMouseMove={() => i !== activeIndex && setActive(i)}
                  onClick={() => choose(item)}
                  className={`flex min-h-11 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm ${
                    isActive ? "bg-primary-soft text-primary" : ""
                  }`}
                >
                  <span className="font-medium">
                    {highlightParts(item.label, q).map((p, k) =>
                      p.match ? (
                        <mark key={k} className="rounded-sm bg-amber-200 text-text">
                          {p.text}
                        </mark>
                      ) : (
                        <span key={k}>{p.text}</span>
                      ),
                    )}
                  </span>
                  {item.hint && (
                    <span className="min-w-0 flex-1 truncate text-text-muted">
                      {highlightParts(item.hint, q).map((p, k) =>
                        p.match ? (
                          <mark key={k} className="rounded-sm bg-amber-200 text-text">
                            {p.text}
                          </mark>
                        ) : (
                          <span key={k}>{p.text}</span>
                        ),
                      )}
                    </span>
                  )}
                  {isActive && <span className="ml-auto hidden text-xs text-text-muted sm:inline">Enter</span>}
                </div>
              </li>
            );
          })}
          {noResults && (
            <li role="presentation" className="px-3 py-8 text-center text-sm text-text-muted">
              {failed ? "Search could not be completed. Try again." : `Nothing found for “${q}”.`}
              <br />
              <span className="text-xs">You only see cases assigned to you unless you are an orchestrator or admin.</span>
            </li>
          )}
          {q.length === 1 && (
            <li role="presentation" className="px-3 py-2 text-xs text-text-muted">
              Type at least 2 characters to search cases.
            </li>
          )}
        </ul>

        <div className="hidden items-center gap-3 border-t border-border px-3 py-2 text-xs text-text-muted sm:flex">
          <span>
            <kbd className="rounded border border-border bg-bg px-1">↑</kbd> <kbd className="rounded border border-border bg-bg px-1">↓</kbd> move
          </span>
          <span>
            <kbd className="rounded border border-border bg-bg px-1">Enter</kbd> open
          </span>
          <span>
            <kbd className="rounded border border-border bg-bg px-1">Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
