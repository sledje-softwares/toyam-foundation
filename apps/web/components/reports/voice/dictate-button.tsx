"use client";

import { useCallback, useRef } from "react";
import { useDictation } from "./use-dictation";

const MIC =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-medium sm:min-h-8 sm:text-xs disabled:opacity-50";

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

/**
 * Mic button for one text / long-text box (D72). Place it inside the field's wrapper (`[data-report-field]`);
 * it finds the box there. Drawn only where the browser has speech recognition. Inserts raw text, never formats.
 */
export function DictateButton({ label }: { label: string }) {
  const btn = useRef<HTMLSpanElement>(null);
  const getField = useCallback(() => {
    const root = btn.current?.closest("[data-report-field]");
    return (root?.querySelector("textarea, input:not([type=hidden])") as HTMLInputElement | HTMLTextAreaElement | null) ?? null;
  }, []);
  const d = useDictation(getField);
  if (!d.supported) return null;
  const readOnly = () => !!getField()?.readOnly || !!getField()?.disabled;
  return (
    <span ref={btn} className="inline-flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        aria-pressed={d.listening}
        aria-label={`${d.listening ? "Stop dictating" : "Dictate"} ${label}`}
        title={d.listening ? "Stop (Esc)" : "Dictate"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => !readOnly() && d.toggle()}
        className={`${MIC} ${
          d.listening ? "border-danger bg-danger/10 text-danger" : "border-slate-200 bg-surface text-slate-700 hover:border-slate-300 hover:bg-slate-50"
        }`}
      >
        <MicIcon />
        {d.listening && <span>Listening…</span>}
      </button>
      {d.listening ? (
        <span className="min-w-0 max-w-[16rem] truncate text-xs text-text-muted" aria-live="polite">
          {d.interim}
        </span>
      ) : (
        <button
          type="button"
          onClick={() => d.setLang(d.lang === "en-IN" ? "hi-IN" : "en-IN")}
          className="min-h-11 rounded px-1 text-xs text-text-muted hover:text-slate-700 sm:min-h-8"
          aria-label={`Dictation language ${d.lang === "en-IN" ? "English (India)" : "Hindi"}, switch`}
        >
          {d.lang === "en-IN" ? "EN" : "हि"}
        </button>
      )}
    </span>
  );
}
