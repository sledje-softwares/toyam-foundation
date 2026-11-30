"use client";

import { markupSegments, placeholderSegments } from "@/lib/report-assist";

/**
 * AI text as the report prints it: line breaks kept, `**bold**` bold when the layout allows markup, and
 * "[to be confirmed: …]" placeholders highlighted (they need the office). Text only; never HTML.
 */
export function RichText({ text, markup, className = "" }: { text: string; markup: boolean; className?: string }) {
  return (
    <span className={`whitespace-pre-wrap break-words ${className}`}>
      {markupSegments(text, markup).map((s, i) => {
        const parts = placeholderSegments(s.text).map((p, j) =>
          p.placeholder ? (
            <mark key={j} className="rounded-sm bg-amber-100 px-0.5 text-warning">
              {p.text}
            </mark>
          ) : (
            <span key={j}>{p.text}</span>
          ),
        );
        return s.bold ? <strong key={i}>{parts}</strong> : <span key={i}>{parts}</span>;
      })}
    </span>
  );
}

/** Small sparkle used for every AI action and mark (one icon for "AI" across the workspace). */
export function AiIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M8 1.75 9.4 6.6 14.25 8 9.4 9.4 8 14.25 6.6 9.4 1.75 8 6.6 6.6z" />
    </svg>
  );
}

/** "AI · not saved" on a field holding accepted / formatted text until the section is saved. */
export function AiUnsavedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning ring-1 ring-amber-200/80 ring-inset">
      <AiIcon className="size-3" />
      AI · not saved
    </span>
  );
}
