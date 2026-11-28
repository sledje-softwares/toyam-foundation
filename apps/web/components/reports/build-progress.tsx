"use client";

import Link from "next/link";
import { buildStages, warningSection, type BuildProgress } from "@/lib/report-workspace";
import { InlineAlert } from "@/components/ui";
import { splitWarnings } from "@/lib/report-build/ui";

/** Stage list + progress bar while a report is built in the browser (preview or generate). */
export function BuildProgressView({ progress, mode, note }: { progress: BuildProgress | "done"; mode: "preview" | "generate"; note?: string }) {
  const { stages, percent } = buildStages(progress, mode);
  const active = stages.find((s) => s.state === "active");
  return (
    <div role="status" aria-live="polite" className="w-full space-y-2">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-text">
          {active ? `${active.label}${active.detail ? ` ${active.detail}` : ""}…` : "Done"}
        </span>
        <span className="tabular-nums text-text-muted">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={mode === "preview" ? "Preview progress" : "Generating the report"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-slate-200"
      >
        <div className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none" style={{ width: `${percent}%` }} />
      </div>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {stages.map((s) => (
          <li key={s.key} className={`flex items-center gap-1 ${s.state === "pending" ? "text-text-muted" : s.state === "active" ? "font-medium text-primary" : "text-success"}`}>
            <span aria-hidden="true">{s.state === "done" ? "✓" : s.state === "active" ? "●" : "○"}</span>
            {s.label}
            {s.detail && <span className="tabular-nums">{s.detail}</span>}
            <span className="sr-only">{s.state === "done" ? " (done)" : s.state === "active" ? " (in progress)" : " (waiting)"}</span>
          </li>
        ))}
      </ol>
      {note && <p className="text-xs text-text-muted">{note}</p>}
    </div>
  );
}

type SectionRef = { key: string; title: string; fields: { key: string }[] };

/**
 * Writer / photo / Aadhaar-masking warnings as alerts; each links to the section that fixes it when the text names one.
 * `sectionHref(key)` builds the link (a full URL from the preview page, `?section=` on the workspace).
 */
export function BuildWarnings({
  warnings,
  sections,
  sectionHref,
  onSection,
}: {
  warnings: string[];
  sections: SectionRef[];
  sectionHref?: (key: string) => string;
  onSection?: (key: string) => void;
}) {
  const { masking, other } = splitWarnings(warnings);
  if (!masking.length && !other.length) return null;
  const title = (key: string) => sections.find((s) => s.key === key)?.title ?? key;
  const item = (w: string, i: number, full: string) => {
    const key = warningSection(full, sections);
    return (
      <li key={i}>
        {w}
        {key && (
          <>
            {" "}
            {onSection ? (
              <button type="button" onClick={() => onSection(key)} className="whitespace-nowrap font-medium underline hover:no-underline">
                Open “{title(key)}” →
              </button>
            ) : sectionHref ? (
              <Link href={sectionHref(key)} className="whitespace-nowrap font-medium underline hover:no-underline">
                Open “{title(key)}” →
              </Link>
            ) : null}
          </>
        )}
      </li>
    );
  };
  return (
    <div className="space-y-2">
      {masking.length > 0 && (
        <InlineAlert tone="warning" title={`Aadhaar numbers that were not masked (${masking.length})`}>
          <ul className="list-disc space-y-1 pl-5">{masking.map((w, i) => item(w, i, w))}</ul>
        </InlineAlert>
      )}
      {other.length > 0 && (
        <InlineAlert tone="warning" title={`Check before sending (${other.length})`}>
          <ul className="list-disc space-y-1 pl-5">{other.map((w, i) => item(w, i, w))}</ul>
        </InlineAlert>
      )}
    </div>
  );
}
