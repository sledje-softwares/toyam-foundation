"use client";

import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { revalidateWorkspace } from "@/app/(app)/reports/[caseRef]/actions";
import { useFileCache } from "@/components/file-cache/provider";
import type { Attempt } from "@/lib/report-build/core";
import { buttonState, IDLE, userMessage, type GenerateUi } from "@/lib/report-build/ui";

/**
 * "Generate report" (7.7, D51). The report is built in this browser: the template, values and photo list come from
 * prepare_report_version under the user's own session, photos from the hash-checked file cache, the PDF / Word files
 * from the writers in a Web Worker; they are uploaded and recorded as a new version with the same session. The code
 * for all that loads on the first click only. One run at a time; a transient failure keeps the built files for a
 * retry. When the version is recorded the workspace refreshes in place (versions, approval card) and `onGenerated`
 * runs with the new version number.
 */
export function useGenerate(caseId: string, caseRef: string, onGenerated?: (version: number, warnings: string[]) => void) {
  const files = useFileCache();
  const router = useRouter();
  const [ui, setUi] = useState<GenerateUi>(IDLE);
  const running = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const done = useRef(onGenerated);
  useEffect(() => {
    done.current = onGenerated;
  });

  // Leaving the page mid-run loses the work: ask first.
  const busy = ui.status === "running";
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  // The version was written from the browser, so drop the server's cached render of the workspace, then refresh.
  const refreshWorkspace = useCallback(async () => {
    try {
      await revalidateWorkspace(caseRef);
    } catch {
      // the refresh below still runs
    }
    startTransition(() => router.refresh());
  }, [caseRef, router]);

  const generate = useCallback(async () => {
    if (running.current || !files) return;
    running.current = true;
    setUi({ status: "running", progress: { phase: attempt.current ? "uploading" : "preparing" } });
    try {
      const { browserRunDeps, runGenerate } = await import("@/lib/report-build/browser");
      const r = await runGenerate(browserRunDeps(files, caseId), { caseId, attempt: attempt.current }, (progress) => setUi({ status: "running", progress }));
      if (r.ok) {
        attempt.current = null;
        setUi({ status: "done", version: r.version, warnings: r.warnings });
        await refreshWorkspace();
        done.current?.(r.version, r.warnings);
      } else {
        attempt.current = r.attempt;
        setUi({ status: "error", message: userMessage(r.failure, !!r.attempt), warnings: r.warnings, resumable: !!r.attempt });
        if (r.failure.error.code === "values_changed" || r.failure.error.code === "not_editable") await refreshWorkspace();
      }
    } catch {
      // the code chunk did not load (offline, new deployment): nothing was stored
      attempt.current = null;
      setUi({ status: "error", message: "The report could not be generated. Reload the page and try again.", warnings: [], resumable: false });
    } finally {
      running.current = false;
    }
  }, [files, caseId, refreshWorkspace]);

  const dismiss = useCallback(() => setUi(IDLE), []);
  return { ui, generate, dismiss, button: buttonState(ui, !!files), busy };
}
