"use client";

import { useEffect, useState } from "react";
import { useFileCache } from "@/components/file-cache/provider";
import { Button, buttonClass, InlineAlert } from "@/components/ui";
import { previewFileName, userMessage, type Progress } from "@/lib/report-build/ui";
import { sectionSearch } from "@/lib/report-workspace";
import { BuildProgressView, BuildWarnings } from "./build-progress";
import { useMediaQuery } from "./ux-local";

type State =
  | { status: "loading"; progress: Progress }
  | { status: "ready"; url: string; size: number; warnings: string[] }
  | { status: "error"; message: string };

type SectionRef = { key: string; title: string; fields: { key: string }[] };

/**
 * The report PDF as Generate would write it now, built in this browser (7.7, D51) from prepare_report_preview (any
 * case status; nothing is stored or recorded), the 384 px / 1600 px photo copies from the file cache and the writers
 * in the worker. Progress shows the real stages (values → images x/y → PDF). Shown from a blob: URL in an iframe
 * without `sandbox` (Chrome refuses its PDF viewer in a sandboxed frame; the PDF is our own output, made from bytes,
 * and pdfmake fetches nothing). Phones get "Download PDF" first (inline PDF viewers are poor there); the frame is
 * offered on request. The URL is revoked on unmount.
 */
export function ReportPreview({ caseId, caseRef, workspaceHref, sections }: { caseId: string; caseRef: string; workspaceHref: string; sections: SectionRef[] }) {
  const files = useFileCache();
  const [run, setRun] = useState(0);
  const [state, setState] = useState<State>({ status: "loading", progress: { phase: "preparing" } });
  const phone = useMediaQuery("(max-width: 767.98px)", false);
  const [inlineOnPhone, setInlineOnPhone] = useState(false);

  useEffect(() => {
    if (!files) return;
    let cancelled = false;
    let url: string | null = null;
    void (async () => {
      try {
        const { browserRunDeps, runPreview } = await import("@/lib/report-build/browser");
        const r = await runPreview(browserRunDeps(files, caseId), caseId, (progress) => {
          if (!cancelled) setState({ status: "loading", progress });
        });
        if (cancelled) return;
        if (!r.ok) {
          setState({ status: "error", message: userMessage(r.failure) });
          return;
        }
        url = URL.createObjectURL(new Blob([r.pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
        setState({ status: "ready", url, size: r.pdf.length, warnings: r.warnings });
      } catch {
        if (!cancelled) setState({ status: "error", message: "The preview could not be made. Reload the page and try again." });
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [files, caseId, run]);

  const again = () => {
    setState({ status: "loading", progress: { phase: "preparing" } });
    setRun((n) => n + 1);
  };

  if (state.status === "loading") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center rounded border border-border bg-surface p-4 sm:p-8">
        <div className="w-full max-w-lg animate-fade-in">
          <BuildProgressView progress={state.progress} mode="preview" note="Built in this browser from the current values; nothing is saved." />
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <InlineAlert tone="warning" title="No preview">
        <p>{state.message}</p>
        <Button variant="secondary" className="mt-2" onClick={again}>
          Try again
        </Button>
      </InlineAlert>
    );
  }
  const mb = (state.size / (1024 * 1024)).toFixed(1);
  const download = (
    <a href={state.url} download={previewFileName(caseRef)} className={buttonClass(phone ? "primary" : "secondary", phone ? "w-full" : "")}>
      Download PDF ({mb} MB)
    </a>
  );
  return (
    <div className="space-y-3 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-text-muted">A draft of the current values. Nothing has been saved; generate the report on its page to make a version.</p>
        <div className={`flex gap-2 ${phone ? "w-full flex-col" : ""}`}>
          {download}
          <Button variant="secondary" onClick={again} className={phone ? "w-full" : ""}>
            Refresh
          </Button>
        </div>
      </div>
      <BuildWarnings warnings={state.warnings} sections={sections} sectionHref={(k) => `${workspaceHref}${sectionSearch("", k)}`} />
      {phone && !inlineOnPhone ? (
        <div className="rounded border border-dashed border-border-input bg-surface px-4 py-6 text-center text-sm text-text-muted">
          <p>PDFs read better in your phone&apos;s PDF viewer: use Download PDF above.</p>
          <button type="button" className="mt-2 min-h-11 text-primary underline hover:no-underline" onClick={() => setInlineOnPhone(true)}>
            Show it here anyway
          </button>
        </div>
      ) : (
        <iframe title={`Preview of the report for ${caseRef}`} src={state.url} className="h-[80vh] w-full rounded border border-border bg-white" />
      )}
    </div>
  );
}
