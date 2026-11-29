"use client";

import { useState } from "react";
import { sourceMarker, type DetailSection } from "@/lib/case-page";

export type CaseFact = { label: string; value: string };

/**
 * The Overview's Details card: case facts the header does not show (received, closed, claim amount), then the template's
 * intake fields grouped by section. Empty fields stay hidden until "Show empty fields"; a value from AI or a file
 * carries a small marker (values parsed from the email or typed by staff carry none).
 */
export function CaseDetails({ facts, sections, emptyCount }: { facts: CaseFact[]; sections: DetailSection[]; emptyCount: number }) {
  const [showEmpty, setShowEmpty] = useState(false);
  const visible = sections
    .map((s) => ({ ...s, fields: showEmpty ? s.fields : s.fields.filter((f) => f.value !== null) }))
    .filter((s) => s.fields.length > 0);

  return (
    <section aria-labelledby="details-h" className="dash-card p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="details-h" className="text-base font-semibold">
          Details
        </h2>
        {emptyCount > 0 && (
          <button
            type="button"
            aria-pressed={showEmpty}
            onClick={() => setShowEmpty((v) => !v)}
            className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-primary hover:bg-primary-soft sm:min-h-8"
          >
            {showEmpty ? "Hide empty fields" : `Show empty fields (${emptyCount})`}
          </button>
        )}
      </div>

      <div className="gap-8 xl:columns-2">
        {facts.length > 0 && <Group title="Case" rows={facts.map((f) => ({ key: f.label, label: f.label, value: f.value, marker: null }))} />}
        {visible.map((s, i) => (
          <Group
            key={`${s.title ?? ""}-${i}`}
            title={s.title}
            rows={s.fields.map((f) => ({ key: f.key, label: f.label, value: f.value, marker: sourceMarker(f.source) }))}
          />
        ))}
      </div>
    </section>
  );
}

function Group({ title, rows }: { title: string | null; rows: { key: string; label: string; value: string | null; marker: string | null }[] }) {
  return (
    <div className="mb-4 break-inside-avoid last:mb-0">
      {title && <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h3>}
      <dl className="grid grid-cols-1 gap-x-4 text-sm sm:grid-cols-[minmax(8rem,14rem)_1fr] sm:gap-y-1.5">
        {rows.map((r) => (
          <div key={r.key} className="contents">
            <dt className="mt-2 text-xs text-text-muted sm:mt-0 sm:text-sm">{r.label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words">
              {r.value ?? <span className="text-text-muted">—</span>}
              {r.marker && <span className="ml-2 rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-text-muted">{r.marker}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
