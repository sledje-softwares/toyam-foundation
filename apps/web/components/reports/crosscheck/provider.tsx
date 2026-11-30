"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { acknowledgeFinding, runCrosscheck } from "./actions";
import { stateAfter, stateFindings, type CrosscheckState } from "./model";
import { crosscheckCounts, firstFieldOf, type CrosscheckCounts, type CrosscheckFinding, type GapData } from "@/lib/report-workspace";
import { toast } from "@/components/ui";

type Ctx = {
  caseId: string;
  caseRef: string;
  /** The user may edit values (Use this value, acknowledge). */
  editable: boolean;
  state: CrosscheckState;
  findings: CrosscheckFinding[];
  counts: CrosscheckCounts;
  /** First field of the first open mismatch (where the gap line jumps). */
  firstMismatch: { section: string; field: string } | null;
  sectionOfField: Record<string, string>;
  labelOfField: Record<string, string>;
  gaps: GapData;
  tasksHref: string;
  run: () => void;
  acknowledge: (finding: CrosscheckFinding, note: string) => Promise<string | null>;
};

const CheckContext = createContext<Ctx | null>(null);

/** null outside the provider (the slots then render nothing). */
export function useReportChecks(): Ctx | null {
  return useContext(CheckContext);
}

const RERUN_AFTER_SAVE_MS = 2000;

/**
 * Holds the cross-check findings and the gap data of one report page. It runs the check when the page opens, on
 * "Check facts", and 2 s after the saved values changed (`valuesKey` changes when the page refreshes after a save).
 */
export function ReportChecksProvider({
  caseId,
  caseRef,
  editable,
  valuesKey,
  sectionOfField,
  labelOfField,
  gaps,
  tasksHref,
  children,
}: {
  caseId: string;
  caseRef: string;
  editable: boolean;
  /** Changes whenever a saved value changes. */
  valuesKey: string;
  sectionOfField: Record<string, string>;
  labelOfField: Record<string, string>;
  gaps: GapData;
  tasksHref: string;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<CrosscheckState>({ status: "idle" });
  const seq = useRef(0);

  const run = useCallback(() => {
    const mine = ++seq.current;
    setState((s) => ({ status: "loading", findings: stateFindings(s), checkedAt: "checkedAt" in s ? s.checkedAt : null }));
    void runCrosscheck(caseId).then((r) => {
      if (mine !== seq.current) return;
      setState((prev) => stateAfter(prev, r));
    });
  }, [caseId]);

  // Open and re-run after a save. The first render runs at once; a changed key waits so a burst of saves is one call.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      run();
      return;
    }
    const t = setTimeout(run, RERUN_AFTER_SAVE_MS);
    return () => clearTimeout(t);
  }, [valuesKey, run]);
  useEffect(() => () => void (seq.current += 1), []);

  const findings = stateFindings(state);
  const counts = useMemo(() => crosscheckCounts(findings), [findings]);
  const firstMismatch = useMemo(() => {
    const f = findings.find((x) => x.status === "mismatch");
    return f ? firstFieldOf(f, sectionOfField) : null;
  }, [findings, sectionOfField]);

  const acknowledge = useCallback(
    async (finding: CrosscheckFinding, note: string): Promise<string | null> => {
      const r = await acknowledgeFinding(caseId, finding.id, note);
      if (!r.ok) return r.message;
      setState((s) =>
        "findings" in s ? { ...s, findings: s.findings.map((f) => (f.id === finding.id ? { ...f, status: "acknowledged" as const } : f)) } : s,
      );
      toast("Marked as fine.", "success");
      return null;
    },
    [caseId],
  );

  const value = useMemo<Ctx>(
    () => ({ caseId, caseRef, editable, state, findings, counts, firstMismatch, sectionOfField, labelOfField, gaps, tasksHref, run, acknowledge }),
    [caseId, caseRef, editable, state, findings, counts, firstMismatch, sectionOfField, labelOfField, gaps, tasksHref, run, acknowledge],
  );
  return <CheckContext.Provider value={value}>{children}</CheckContext.Provider>;
}
