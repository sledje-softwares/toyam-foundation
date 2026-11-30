"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { PanelFile } from "@/lib/reports";
import type { DraftStartOutcome } from "@/lib/report-assist";
import {
  DRAFT_COLUMNS,
  draftIsCurrent,
  nextPollDelay,
  pollElapsed,
  reviewSuggestions,
  showFailureOnLoad,
  toDraftRow,
  type DraftRow,
  type FieldMeta,
  type Judgement,
  type Outcome,
  type PhotoChoice,
  type Suggestion,
} from "@/lib/report-draft";
import { createClient } from "@/lib/supabase/browser";
import { toast } from "@/components/ui";

export type StartDraftAction = (input: { case_id: string; judgement_id: string; case_ref: string }) => Promise<DraftStartOutcome>;

/** What the card shows about the latest draft. */
export type DraftPhase = "none" | "running" | "done" | "failed" | "slow";

type Ctx = {
  caseId: string;
  caseRef: string;
  editable: boolean;
  outcomes: Outcome[] | null;
  judgements: Judgement[];
  latest: Judgement | null;
  row: DraftRow | null;
  phase: DraftPhase;
  /** Error code of a failed start or run, else null. */
  errorCode: string | null;
  /** Poll start (for the elapsed time). */
  since: number | null;
  /** The draft is for the latest judgement and the report is editable: suggestions may be accepted. */
  current: boolean;
  suggestions: Suggestion[];
  /** key → accepted (into the form) / rejected, in this page session. */
  decided: ReadonlyMap<string, "accepted" | "rejected">;
  decide: (key: string, d: "accepted" | "rejected") => void;
  undecide: (keys: string[]) => void;
  start: () => Promise<void>;
  starting: boolean;
  photoChoices: PhotoChoice[];
  files: ReadonlyMap<string, PanelFile>;
};

const DraftCtx = createContext<Ctx | null>(null);

export function useDraft(): Ctx | null {
  return useContext(DraftCtx);
}

/**
 * The judgement and the latest AI draft of the case (docs/17 §C4–C5). Polls the draft row with the browser client
 * (RLS: staff in scope) every 2 s, every 5 s after 30 s, and gives up after 7 min ("taking longer than expected").
 * Leaving and coming back resumes polling a queued / running draft. Review decisions live in memory only.
 */
export function DraftProvider({
  caseId,
  caseRef,
  editable,
  outcomes,
  judgements,
  initialDraft,
  photoChoices,
  fields,
  values,
  files,
  startAction,
  onDone,
  children,
}: {
  caseId: string;
  caseRef: string;
  editable: boolean;
  outcomes: Outcome[] | null;
  judgements: Judgement[];
  initialDraft: DraftRow | null;
  photoChoices: PhotoChoice[];
  fields: FieldMeta[];
  /** Saved values by field key (suggestions are compared with them). */
  values: Record<string, string>;
  files: PanelFile[];
  startAction: StartDraftAction | null;
  /**
   * The polled draft finished (D71: the server has pre-filled the empty boxes). The workspace reloads the values and
   * says what happened; without it a plain "Draft ready" toast is shown.
   */
  onDone?: (row: DraftRow) => void;
  children: React.ReactNode;
}) {
  const [row, setRow] = useState<DraftRow | null>(initialDraft);
  const [errorCode, setErrorCode] = useState<string | null>(() => (showFailureOnLoad(initialDraft) ? initialDraft!.errorCode : null));
  const [slow, setSlow] = useState(false);
  const [since, setSince] = useState<number | null>(() =>
    initialDraft && (initialDraft.status === "queued" || initialDraft.status === "running") ? Date.parse(initialDraft.createdAt) : null,
  );
  const [starting, setStarting] = useState(false);
  const [decided, setDecided] = useState<Map<string, "accepted" | "rejected">>(() => new Map());
  const [shownFailure, setShownFailure] = useState(() => showFailureOnLoad(initialDraft));

  // A newer draft from the server (another tab, a refresh) replaces the local one.
  const [seen, setSeen] = useState(initialDraft?.id ?? null);
  if ((initialDraft?.id ?? null) !== seen) {
    setSeen(initialDraft?.id ?? null);
    if (initialDraft && (!row || initialDraft.createdAt >= row.createdAt)) {
      setRow(initialDraft);
      if (initialDraft.status === "queued" || initialDraft.status === "running") setSince(Date.parse(initialDraft.createdAt));
    }
  }

  const latest = judgements[0] ?? null;
  const running = !!row && (row.status === "queued" || row.status === "running");

  const doneCb = useRef(onDone);
  useEffect(() => {
    doneCb.current = onDone;
  });

  // Polling.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowId = row?.id ?? null;
  useEffect(() => {
    if (!running || !rowId || since === null || slow) return;
    let stop = false;
    // Budget counted from this tab too (a browser clock behind the server must not stretch it) and backed off on
    // failed reads (SEC-P2W-3).
    const localStart = Date.now();
    let errors = 0;
    const tick = async () => {
      const delay = nextPollDelay(pollElapsed(Date.now(), localStart, since), errors);
      if (delay === null) {
        setSlow(true);
        return;
      }
      timer.current = setTimeout(async () => {
        if (stop) return;
        let data: Parameters<typeof toDraftRow>[0] | null = null;
        try {
          const res = await createClient().from("report_drafts").select(DRAFT_COLUMNS).eq("id", rowId).maybeSingle();
          data = res.data;
          // No row (not visible any more) counts as a failed read too.
          errors = res.error || !res.data ? errors + 1 : 0;
        } catch {
          errors += 1;
        }
        if (stop) return;
        if (data) {
          const next = toDraftRow(data);
          setRow(next);
          if (next.status === "done") {
            if (doneCb.current) doneCb.current(next);
            else toast({ kind: "success", message: "Draft ready." });
            return;
          }
          if (next.status === "failed") {
            setErrorCode(next.errorCode);
            setShownFailure(true);
            return;
          }
        }
        void tick();
      }, delay);
    };
    void tick();
    return () => {
      stop = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [running, rowId, since, slow]);

  const start = useCallback(async () => {
    if (!latest || !startAction || starting) return;
    setStarting(true);
    setErrorCode(null);
    setSlow(false);
    let r: DraftStartOutcome;
    try {
      r = await startAction({
        case_id: caseId,
        judgement_id: latest.id,
        case_ref: caseRef,
      });
    } catch {
      r = {
        ok: false,
        code: "unavailable",
        message: "",
        retryAfter: null,
        resetAt: null,
        draftId: null,
      };
    }
    setStarting(false);
    const draftId = r.ok ? r.draftId : r.code === "draft_running" ? r.draftId : null;
    if (!draftId) {
      if (!r.ok) {
        setErrorCode(r.code);
        setShownFailure(true);
      }
      return;
    }
    const now = new Date().toISOString();
    setRow({
      id: draftId,
      status: "queued",
      judgementId: latest.id,
      errorCode: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      output: null,
    });
    setSince(Date.now());
    setDecided(new Map());
    setShownFailure(false);
  }, [latest, startAction, starting, caseId, caseRef]);

  const current = editable && draftIsCurrent(row, latest?.id ?? null) && row?.status === "done";
  const suggestions = useMemo(() => (row?.status === "done" && row.output ? reviewSuggestions(row.output, fields, values) : []), [row, fields, values]);

  const phase: DraftPhase = slow && running ? "slow" : running ? "running" : errorCode && shownFailure ? "failed" : row?.status === "done" ? "done" : "none";

  const decide = useCallback((key: string, d: "accepted" | "rejected") => setDecided((m) => new Map(m).set(key, d)), []);
  const undecide = useCallback(
    (keys: string[]) =>
      setDecided((m) => {
        const n = new Map(m);
        for (const k of keys) if (n.get(k) === "accepted") n.delete(k);
        return n;
      }),
    [],
  );
  const fileMap = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);

  const value = useMemo<Ctx>(
    () => ({
      caseId,
      caseRef,
      editable,
      outcomes,
      judgements,
      latest,
      row,
      phase,
      errorCode,
      since,
      current,
      suggestions,
      decided,
      decide,
      undecide,
      start,
      starting,
      photoChoices,
      files: fileMap,
    }),
    [
      caseId,
      caseRef,
      editable,
      outcomes,
      judgements,
      latest,
      row,
      phase,
      errorCode,
      since,
      current,
      suggestions,
      decided,
      decide,
      undecide,
      start,
      starting,
      photoChoices,
      fileMap,
    ],
  );
  return <DraftCtx.Provider value={value}>{children}</DraftCtx.Provider>;
}
