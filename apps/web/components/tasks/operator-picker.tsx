"use client";

import { useId, useMemo, useRef, useState } from "react";
import { TextInput } from "@/components/ui";
import { plural } from "@/lib/tasks";
import { searchOperators, type OperatorChoice } from "@/lib/case-flow";

/** Above this many operators the picker shows a search box and scrolls its list. */
export const OPERATOR_SEARCH_FROM = 7;

/**
 * Field operators as radio cards: region, open tasks and availability at a glance. One native radio group, so the
 * arrow keys move the choice and Tab leaves the group. The suggested operator carries a "Suggested" chip and, with
 * no search typed, is listed first.
 *
 * With many operators (~100 expected) a search box filters by name or region: Enter picks the first match,
 * Arrow Down moves into the list, Escape clears the search. A chosen operator hidden by the search stays chosen
 * (sent through a hidden input) and is named under the box.
 */
export function OperatorPicker({
  operators,
  value,
  onChange,
  name = "assignee_id",
  suggested,
  suggestedNote,
  legend = "Field operator",
  required = true,
  error,
}: {
  operators: OperatorChoice[];
  value: string;
  onChange: (id: string) => void;
  name?: string;
  suggested?: string;
  suggestedNote?: string;
  legend?: string;
  required?: boolean;
  error?: string;
}) {
  const errId = `${name}-err`;
  const uid = useId();
  const searchId = `${uid}-search`;
  const countId = `${uid}-count`;
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const searchable = operators.length >= OPERATOR_SEARCH_FROM;

  const shown = useMemo(() => {
    if (searchable && query.trim()) return searchOperators(operators, query);
    const s = suggested ? operators.find((o) => o.id === suggested) : undefined;
    return s ? [s, ...operators.filter((o) => o !== s)] : operators;
  }, [operators, query, searchable, suggested]);
  const selected = value ? operators.find((o) => o.id === value) : undefined;
  const selectedHidden = selected !== undefined && !shown.includes(selected);

  const radios = () => Array.from(listRef.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []);
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      // Never submit the form or jump to the next field from here.
      e.preventDefault();
      const first = shown[0];
      if (!first) return;
      onChange(first.id);
      requestAnimationFrame(() => radios()[0]?.focus());
    } else if (e.key === "ArrowDown") {
      const list = radios();
      const target = list.find((r) => r.checked) ?? list[0];
      if (target) {
        e.preventDefault();
        target.focus();
      }
    } else if (e.key === "Escape" && query) {
      // Clear first; a second Escape reaches the surrounding form (the reassign form closes on it).
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    }
  };

  return (
    <fieldset aria-describedby={error ? errId : undefined}>
      <legend className="text-sm font-medium">
        {legend}
        {required && (
          <>
            <span aria-hidden="true" className="text-danger"> *</span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </legend>
      {searchable ? (
        <div className="mt-2 space-y-1">
          <label htmlFor={searchId} className="sr-only">
            Search field operators by name or region
          </label>
          <div className="relative sm:max-w-sm">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <TextInput
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              autoComplete="off"
              spellCheck={false}
              placeholder="Search by name or region…"
              aria-describedby={countId}
              className="pl-9"
            />
          </div>
          <p id={countId} aria-live="polite" className="text-xs text-text-muted">
            {query.trim()
              ? `${shown.length} of ${plural(operators.length, "operator")} · Enter picks the first`
              : `${plural(operators.length, "operator")} · type a name or region, arrow keys move between operators`}
          </p>
          {selectedHidden && (
            <p className="text-xs">
              Chosen: <span className="font-medium">{selected.full_name}</span>
              <span className="text-text-muted"> (not in these results)</span>
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-text-muted">Arrow keys move between operators.</p>
      )}
      {selectedHidden && <input type="hidden" name={name} value={selected.id} />}
      {shown.length === 0 && (
        <p className="mt-2 rounded-lg border border-dashed border-border p-3 text-sm text-text-muted">
          No operator matches “{query.trim()}”.{" "}
          <button type="button" className="text-primary underline hover:no-underline" onClick={() => setQuery("")}>
            Clear search
          </button>
        </p>
      )}
      <div
        ref={listRef}
        className={`mt-2 grid gap-2 sm:grid-cols-2 ${searchable ? "-mx-1 max-h-[26rem] overflow-y-auto overscroll-contain p-1" : ""}`}
      >
        {shown.map((o) => {
          const checked = value === o.id;
          const away = o.availability !== null;
          return (
            <label
              key={o.id}
              className={`relative flex min-h-14 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${
                checked ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-border bg-surface hover:border-border-input"
              } ${error ? "border-danger" : ""}`}
            >
              <input
                type="radio"
                name={name}
                value={o.id}
                checked={checked}
                onChange={() => onChange(o.id)}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{o.full_name}</span>
                  {suggested === o.id && (
                    <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-white">{suggestedNote ?? "Suggested"}</span>
                  )}
                </span>
                <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-muted">
                  <span>{o.region || "No region"}</span>
                  <span aria-hidden="true">·</span>
                  <span className={o.open_tasks === 0 ? "text-success" : o.open_tasks >= 5 ? "text-warning" : ""}>{plural(o.open_tasks, "open task")}</span>
                </span>
                <span className={`mt-1 inline-flex items-center gap-1 text-xs ${away ? "text-warning" : "text-success"}`}>
                  <span aria-hidden="true" className={`size-2 rounded-full ${away ? "bg-amber-500" : "bg-green-600"}`} />
                  {o.availability ?? "Available"}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {error && (
        <p id={errId} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
