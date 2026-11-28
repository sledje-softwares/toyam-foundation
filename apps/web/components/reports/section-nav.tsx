"use client";

import { useRef } from "react";
import type { WorkspaceSection } from "@/lib/reports";
import { overallProgress, sectionStatus } from "@/lib/report-workspace";

/** Progress bar with its text (required fields, else all fields). */
export function ProgressBar({ percent, text, compact = false }: { percent: number; text: string; compact?: boolean }) {
  return (
    <div className={compact ? "space-y-1" : "space-y-1.5"}>
      <div className="flex items-baseline justify-between gap-2 text-xs text-text-muted">
        <span className="tabular-nums">{text}</span>
        <span className="tabular-nums font-medium text-text">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Report progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-1.5 overflow-hidden rounded-full bg-slate-200"
      >
        <div className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${percent === 100 ? "bg-success" : "bg-primary"}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function StatusMark({ s }: { s: WorkspaceSection }) {
  const st = sectionStatus(s);
  if (st.state === "complete")
    return (
      <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-success-soft text-xs font-bold text-success">
        ✓
      </span>
    );
  if (st.state === "missing")
    return (
      <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-warning-soft text-xs font-bold text-warning">
        !
      </span>
    );
  return <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-border-input" />;
}

/**
 * The section list (wide screens): one button per section with its progress; ↑ / ↓ / Home / End move focus
 * between them (roving tabindex: one tab stop), Enter / Space opens. TODO(foundation): shared roving-focus hook.
 */
export function SectionNav({
  sections,
  active,
  dirtyKey,
  onSelect,
}: {
  sections: WorkspaceSection[];
  active: string | null;
  /** Section whose form has unsaved changes. */
  dirtyKey: string | null;
  onSelect: (key: string) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const total = overallProgress(sections);

  const onKeyDown = (e: React.KeyboardEvent<HTMLOListElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-section]") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === "ArrowDown") j = Math.min(buttons.length - 1, i + 1);
    else if (e.key === "ArrowUp") j = Math.max(0, i - 1);
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = buttons.length - 1;
    if (j < 0) return;
    e.preventDefault();
    buttons[j].focus();
  };

  return (
    <nav aria-label="Report sections" className="rounded border border-border bg-surface">
      <div className="border-b border-border px-3 py-3">
        <h2 className="mb-2 text-sm font-semibold">Sections</h2>
        <ProgressBar percent={total.percent} text={total.text} />
      </div>
      <ol ref={listRef} onKeyDown={onKeyDown} className="py-1">
        {sections.map((s, i) => {
          const st = sectionStatus(s);
          const current = s.key === active;
          return (
            <li key={s.id}>
              <button
                type="button"
                data-section={s.key}
                tabIndex={current || (!active && i === 0) ? 0 : -1}
                aria-current={current ? "step" : undefined}
                onClick={() => onSelect(s.key)}
                className={`flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-primary-soft focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
                  current ? "bg-primary-soft font-semibold text-primary" : "text-text"
                }`}
              >
                <StatusMark s={s} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{s.title}</span>
                  <span className="block text-xs font-normal text-text-muted tabular-nums">
                    {s.filled}/{s.total} filled
                    {st.missing > 0 && <span className="text-warning"> · {st.missing} required</span>}
                  </span>
                </span>
                {dirtyKey === s.key && (
                  <span title="Unsaved changes" className="size-2 shrink-0 rounded-full bg-warning">
                    <span className="sr-only">Unsaved changes</span>
                  </span>
                )}
                <span className="sr-only">, {st.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="border-t border-border px-3 py-2 text-xs text-text-muted">
        <kbd className="font-sans">Alt</kbd>+<kbd className="font-sans">↑</kbd>/<kbd className="font-sans">↓</kbd> or <kbd className="font-sans">[</kbd> <kbd className="font-sans">]</kbd>: previous / next
        section · <kbd className="font-sans">Alt</kbd>+<kbd className="font-sans">M</kbd>: next missing
      </p>
    </nav>
  );
}
