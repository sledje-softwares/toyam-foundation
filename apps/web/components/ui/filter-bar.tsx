"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { buildHref } from "@/lib/list-params";
import { Select, TextInput, type SelectOption } from "./controls";

export type FilterDef = {
  /** URL param name; must be in the page's ListConfig.filters. */
  name: string;
  label: string;
  options: SelectOption[];
  /** Label of the "no filter" option (default "All"). */
  allLabel?: string;
};

/**
 * Search box (debounced 300 ms) + selects that read and write URL params, with "Clear filters" and a result count.
 * Any change resets `page`. `total` comes from the server query.
 */
export function FilterBar({
  filters = [],
  searchLabel,
  total,
  noSearch = false,
}: {
  filters?: FilterDef[];
  searchLabel?: string;
  total?: number;
  noSearch?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const current = Object.fromEntries(params.entries());
  const urlQ = params.get("q") ?? "";
  const [q, setQ] = useState(urlQ);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the box in sync when the URL changes (back button, Clear filters).
  const [seenUrlQ, setSeenUrlQ] = useState(urlQ);
  if (seenUrlQ !== urlQ) {
    setSeenUrlQ(urlQ);
    setQ(urlQ);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const go = (patch: Record<string, string | null>) => startTransition(() => router.push(buildHref(pathname, current, patch)));

  const onSearch = (v: string) => {
    setQ(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => go({ q: v.trim() || null }), 300);
  };

  const activeFilters = filters.filter((f) => params.get(f.name)).length;
  const active = Boolean(urlQ) || activeFilters > 0;
  // Phones: the selects fold away behind a "Filters" button.
  const [showFilters, setShowFilters] = useState(false);
  const clear = () => {
    const patch: Record<string, string | null> = { q: null };
    for (const f of filters) patch[f.name] = null;
    go(patch);
  };

  const count = total !== undefined && (
    <p aria-live="polite" className="text-sm text-text-muted">
      {pending ? "Updating…" : `${total} ${total === 1 ? "result" : "results"}`}
    </p>
  );

  return (
    <div role="search" className="mb-4">
      <div className="flex flex-wrap items-center gap-3">
        {!noSearch && (
          <div className="w-full sm:w-72">
            <label htmlFor="filter-q" className="sr-only">
              {searchLabel ?? "Search"}
            </label>
            <div className="relative">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <TextInput
                id="filter-q"
                type="search"
                data-page-search
                aria-keyshortcuts="/"
                value={q}
                onChange={(e) => onSearch(e.target.value)}
                autoComplete="off"
                placeholder={searchLabel ? `${searchLabel}…` : "Search…"}
                className="rounded-full! pl-9"
              />
            </div>
          </div>
        )}
        {filters.length > 0 && (
          <button
            type="button"
            aria-expanded={showFilters}
            aria-controls="filter-selects"
            onClick={() => setShowFilters((v) => !v)}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-slate-200 bg-surface px-4 text-sm font-medium shadow-[0_1px_2px_rgb(15_23_42/0.05)] sm:hidden"
          >
            Filters
            {activeFilters > 0 && <span className="rounded-full bg-primary px-2 text-xs text-white">{activeFilters}</span>}
            <span aria-hidden="true">{showFilters ? "▴" : "▾"}</span>
          </button>
        )}
        <div id="filter-selects" className={`${showFilters ? "grid" : "hidden"} w-full grid-cols-2 gap-3 sm:contents`}>
          {filters.map((f) => (
            <div key={f.name} className="min-w-0 sm:w-44">
              <label htmlFor={`filter-${f.name}`} className="sr-only">
                {f.label}
              </label>
              <Select
                id={`filter-${f.name}`}
                value={params.get(f.name) ?? ""}
                onChange={(e) => go({ [f.name]: e.target.value || null })}
                options={f.options}
                // The empty option names the filter, so no visible label is needed ("Status: All").
                placeholder={f.allLabel && f.allLabel !== "All" ? f.allLabel : `${f.label}: All`}
                className="rounded-full! pl-4"
              />
            </div>
          ))}
        </div>
        {active && (
          <button
            type="button"
            onClick={clear}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-primary transition-colors hover:bg-primary-soft"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
            Clear filters
          </button>
        )}
        {count && <div className="ml-auto">{count}</div>}
      </div>
    </div>
  );
}
