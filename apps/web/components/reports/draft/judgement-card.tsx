"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { formatDmyHm } from "@/lib/format";
import { GAP_DRAFT_ANCHOR, GAP_JUDGEMENT_ANCHOR } from "@/lib/report-workspace";
import { failureText } from "@/lib/report-assist";
import {
  draftErrorText,
  draftStep,
  elapsedText,
  outcomeEffects,
  reviewCounts,
  validateNotes,
  type FieldMeta,
} from "@/lib/report-draft";
import { Button, toast, useConfirm, useShortcut } from "@/components/ui";
import { gotoSection } from "../goto";
import { AiIcon } from "../assist/rich-text";
import { useDraft } from "./context";
import { useAiReview } from "../review/context";
import { nextStop, reviewCountsBySection, type ReviewStop } from "@/lib/report-review";

export type RecordJudgementAction = (fd: FormData) => Promise<{
  error: string | null;
  fieldErrors: Record<string, string>;
  id: string | null;
}>;

const STEPS = ["Queued", "Writing", "Checking"] as const;
const anchorId = (a: string) => a.replace(/^#/, "");

function JudgementForm({
  record,
  fieldLabels,
  initialOutcome,
  initialNotes,
  onDone,
  onCancel,
}: {
  record: RecordJudgementAction;
  fieldLabels: Map<string, string>;
  initialOutcome: string | null;
  initialNotes: string;
  onDone: () => void;
  onCancel: (() => void) | null;
}) {
  const d = useDraft()!;
  const [outcome, setOutcome] = useState<string | null>(initialOutcome);
  const [notes, setNotes] = useState(initialNotes);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const notesRef = useRef<HTMLTextAreaElement>(null);

  const submit = () => {
    const errs: Record<string, string> = {};
    if (!outcome) errs.outcome_key = "Choose an outcome.";
    const n = validateNotes(notes);
    if (n) errs.notes = n;
    setErrors(errs);
    if (Object.keys(errs).length) {
      if (errs.notes && !errs.outcome_key) notesRef.current?.focus();
      return;
    }
    const fd = new FormData();
    fd.set("case_id", d.caseId);
    fd.set("case_ref", d.caseRef);
    fd.set("outcome_key", outcome!);
    fd.set("notes", notes);
    start(async () => {
      const r = await record(fd).catch(() => ({
        error: "Could not record the judgement. Check your connection and try again.",
        fieldErrors: {},
        id: null,
      }));
      if (r.error) {
        setErrors(r.fieldErrors);
        toast({ kind: "error", message: r.error });
        return;
      }
      toast({
        kind: "success",
        message: "Judgement recorded. You can draft the report now.",
      });
      onDone();
    });
  };

  return (
    <form
      noValidate
      data-enter-nav
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-3"
    >
      <fieldset aria-describedby={errors.outcome_key ? "outcome-err" : undefined}>
        <legend className="mb-1.5 text-sm font-medium">
          Outcome <span className="sr-only">(required)</span>
        </legend>
        <div className="grid gap-2 md:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
          {d.outcomes!.map((o) => {
            const effects = outcomeEffects(o, fieldLabels);
            const checked = outcome === o.key;
            return (
              <label
                key={o.key}
                className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-md border p-2.5 text-sm ${checked ? "border-blue-400 bg-primary-soft/60 ring-1 ring-blue-300" : "border-border hover:border-slate-300"}`}
              >
                <input
                  type="radio"
                  name="outcome_key"
                  value={o.key}
                  checked={checked}
                  onChange={() => setOutcome(o.key)}
                  className="mt-0.5 size-4 accent-blue-600"
                />
                <span className="min-w-0">
                  <span className="font-medium">{o.label}</span>
                  {effects.length > 0 && (
                    <span className="mt-0.5 block text-xs text-text-muted">
                      {effects.map((e) => (
                        <span key={e} className="block break-words">
                          {e}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
        {errors.outcome_key && (
          <p id="outcome-err" className="mt-1 text-sm text-danger">
            {errors.outcome_key}
          </p>
        )}
      </fieldset>
      <div>
        <label htmlFor="judgement-notes" className="text-sm font-medium">
          Notes <span className="sr-only">(required)</span>
        </label>
        <textarea
          id="judgement-notes"
          ref={notesRef}
          name="notes"
          rows={3}
          value={notes}
          maxLength={4000}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="What did the investigation find, and why this outcome?"
          aria-invalid={errors.notes ? true : undefined}
          aria-describedby={errors.notes ? "notes-err" : undefined}
          className="mt-1 block w-full rounded-md border border-border-input bg-surface px-3 py-2 text-base sm:text-sm"
        />
        <div className="mt-1 flex items-start justify-between gap-3">
          {errors.notes ? (
            <p id="notes-err" className="text-sm text-danger">
              {errors.notes}
            </p>
          ) : (
            <p className="text-xs text-text-muted">Internal: not printed in the report. The draft writes the conclusion from it.</p>
          )}
          <span className="shrink-0 text-xs tabular-nums text-text-muted">{notes.length.toLocaleString("en-IN")} / 4 000</span>
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={pending} data-enter-submit>
          {pending ? "Recording…" : "Record judgement"}
        </Button>
      </div>
    </form>
  );
}

function Progress() {
  const d = useDraft()!;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const started = d.row?.startedAt ? Date.parse(d.row.startedAt) : null;
  const step = draftStep(d.row?.status ?? "queued", started ? now - started : 0);
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span className="flex items-center gap-2 font-medium">
        <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
        Drafting the report… <span className="tabular-nums text-text-muted">{elapsedText(now - (d.since ?? now))}</span>
      </span>
      <ol className="flex items-center gap-1.5 text-xs text-text-muted" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={`flex items-center gap-1.5 ${i === step ? "font-semibold text-text" : ""}`}>
            {i > 0 && <span aria-hidden="true">·</span>}
            {i < step && <span aria-hidden="true">✓</span>}
            {s}
            {i === step && <span className="sr-only"> (now)</span>}
          </li>
        ))}
      </ol>
      <span className="text-xs text-text-muted">Usually under a minute. You can keep working.</span>
    </div>
  );
}

function ReviewSummary({ fieldMeta, sections, again }: { fieldMeta: FieldMeta[]; sections: { key: string; title: string }[]; again: React.ReactNode }) {
  const d = useDraft()!;
  const review = useAiReview();
  const out = d.row?.output;
  const decidedSet = useMemo(() => new Set(d.decided.keys()), [d.decided]);
  const counts = reviewCounts(d.suggestions, decidedSet);
  const order = sections.map((s) => s.key);
  const fieldOrder = useMemo(() => fieldMeta.map((f) => f.key), [fieldMeta]);
  const labels = new Map(fieldMeta.map((f) => [f.key, f.label]));
  const [openExtra, setOpenExtra] = useState(false);
  // D71: what needs the office now = boxes the draft pre-filled and nobody reviewed + suggestions beside their text.
  const boxes = review?.items.length ?? 0;
  const stops: ReviewStop[] = [
    ...(review?.items ?? []).map((i) => ({ sectionKey: i.sectionKey, fieldKey: i.fieldKey })),
    ...(d.current ? d.suggestions.filter((x) => x.kind !== "same" && !decidedSet.has(x.key)).map((x) => ({ sectionKey: x.sectionKey, fieldKey: x.key })) : []),
  ];
  const total = stops.length;
  const bySection = reviewCountsBySection(stops.map((x) => ({ ...x, draftId: "", refs: [] })));
  const next = () => {
    const active = new URLSearchParams(window.location.search).get("section");
    const focused = (document.activeElement as HTMLElement | null)?.closest?.("[data-report-field]")?.getAttribute("data-report-field") ?? null;
    const n = nextStop(stops, order, fieldOrder, { section: active, field: focused });
    if (n) gotoSection(n.sectionKey, { field: n.fieldKey });
  };
  useShortcut("alt+n", next, {
    description: "Next AI box or suggestion to review",
    scope: "Report",
    enabled: total > 0,
  });
  if (!out || !d.row) return null;
  const extra = out.gaps.length + out.dropped.length;

  if (!d.current) {
    return (
      <p className="text-sm text-text-muted">
        {d.editable
          ? "Judgement changed since the last draft — draft again to get suggestions for it."
          : "The report is locked, so the AI draft cannot be applied."}
        {d.editable && boxes > 0 && (
          <>
            {" "}
            <strong className="font-medium text-warning">
              {boxes} AI {boxes === 1 ? "box" : "boxes"} from the earlier draft not reviewed
            </strong>
            : review or edit them, or empty them with “Clear AI text…” in their section so the new draft fills them.
          </>
        )}
      </p>
    );
  }

  return (
    <div id={anchorId(GAP_DRAFT_ANCHOR)} className="scroll-mt-24 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <AiIcon /> AI draft
        </span>
        <span className="text-text-muted tabular-nums">{d.row.finishedAt ? formatDmyHm(d.row.finishedAt) : ""}</span>
        <span className="tabular-nums">
          {total === 0 ? (
            <span className="text-success">All AI text reviewed</span>
          ) : (
            [
              boxes > 0 ? (
                <span key="b">
                  <strong className="font-semibold">{boxes}</strong> AI {boxes === 1 ? "box" : "boxes"} to review
                </span>
              ) : null,
              counts.pending > 0 ? (
                <span key="s" className={boxes > 0 ? "text-text-muted" : undefined}>
                  {boxes > 0 ? " · " : ""}
                  {counts.pending} AI {counts.pending === 1 ? "suggestion" : "suggestions"}
                </span>
              ) : null,
            ]
          )}
        </span>
        <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {again}
          {total > 0 && (
            <Button variant="secondary" onClick={next} title="Alt+N" aria-keyshortcuts="Alt+N">
              Next to review
            </Button>
          )}
        </span>
      </div>
      {total > 0 && (
        <>
          <p className="text-xs text-warning">Check every sentence against the files before you save.</p>
          <ul className="flex flex-wrap gap-1.5 text-xs" aria-label="To review per section">
            {sections
              .filter((s) => (bySection[s.key] ?? 0) > 0)
              .map((s) => (
                <li key={s.key}>
                  <button
                    type="button"
                    onClick={() => {
                      const first = nextStop(
                        stops.filter((x) => x.sectionKey === s.key),
                        order,
                        fieldOrder,
                        { section: s.key, field: null },
                      );
                      gotoSection(s.key, { field: first?.fieldKey ?? null });
                    }}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-slate-200 px-2.5 hover:bg-slate-50 sm:min-h-7"
                  >
                    <span className="max-w-48 truncate">{s.title}</span>
                    <span className="rounded-full bg-warning-soft px-1.5 font-semibold tabular-nums text-warning">{bySection[s.key]}</span>
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
      {extra > 0 && (
        <div className="text-sm">
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline sm:min-h-7"
            aria-expanded={openExtra}
            onClick={() => setOpenExtra((v) => !v)}
          >
            <span aria-hidden="true">{openExtra ? "▾" : "▸"}</span>
            {[
              out.gaps.length ? `${out.gaps.length} ${out.gaps.length === 1 ? "gap" : "gaps"} the AI noticed` : null,
              out.dropped.length ? `${out.dropped.length} not drafted` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </button>
          {openExtra && (
            <div className="animate-fade-in mt-1 space-y-2 pl-4">
              {out.gaps.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4">
                  {out.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              )}
              {out.dropped.length > 0 && (
                <ul className="space-y-0.5 text-text-muted">
                  {out.dropped.map((x) => (
                    <li key={x.key}>
                      {labels.get(x.key) ?? x.key}: {x.reason || "not usable"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Judgement and AI draft (docs/17 Web UI 4–6, brief docs/19): one card above the sections. The outcome is the
 * person's (rule 5; never pre-selected from AI). Draft report is the strong element once a judgement exists.
 * `renderPreDraft` (WP6 gap items) sits above the Draft button.
 */
export function JudgementCard({
  record,
  fieldMeta,
  sections,
  prominent,
  renderPreDraft,
}: {
  record: RecordJudgementAction | null;
  fieldMeta: FieldMeta[];
  sections: { key: string; title: string }[];
  /** Field work is done (office review): the form opens by itself when no judgement exists. */
  prominent: boolean;
  renderPreDraft?: () => React.ReactNode;
}) {
  const d = useDraft();
  const review = useAiReview();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const labels = useMemo(() => new Map(fieldMeta.map((f) => [f.key, f.label])), [fieldMeta]);
  if (!d?.outcomes) return null;
  const latest = d.latest;
  if (!d.editable && !latest) return null;
  const label = (k: string) => d.outcomes!.find((o) => o.key === k)?.label ?? k;
  const formOpen = !!record && d.editable && (editing || (!latest && prominent));

  const draft = async () => {
    const pending = d.phase === "done" && d.current ? d.suggestions.filter((s) => s.kind !== "same" && !d.decided.has(s.key)).length : 0;
    const boxes = review?.items.length ?? 0;
    if (pending > 0 || boxes > 0) {
      const ok = await confirm({
        title: "Draft again?",
        body: (
          <>
            <p>The new draft fills only the boxes that are empty; boxes with text keep it and get the new AI text beside them.</p>
            {boxes > 0 && (
              <p className="mt-2">
                {boxes} {boxes === 1 ? "box still holds" : "boxes still hold"} unreviewed AI text from the earlier draft. To have them rewritten, empty them
                first with “Clear AI text…” in their section.
              </p>
            )}
            {pending > 0 && <p className="mt-2">The current suggestions ({pending}) are replaced.</p>}
          </>
        ),
        confirmLabel: "Draft again",
        tone: "warning",
      });
      if (!ok) return;
    }
    await d.start();
  };

  const busy = d.phase === "running" || d.starting;
  const draftDisabledReason = !latest ? "Record your judgement first — the draft states your outcome." : null;
  const failure = d.phase === "failed" || d.phase === "slow";

  return (
    <section aria-labelledby="judgement-h" id={anchorId(GAP_JUDGEMENT_ANCHOR)} className="dash-card mb-4 scroll-mt-20 space-y-3 p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="judgement-h" className="text-base font-semibold">
          Judgement
        </h2>
        {latest && !formOpen && (
          <>
            <span className="font-medium text-text">{label(latest.outcomeKey)}</span>
            <span className="text-xs text-text-muted tabular-nums">
              {latest.by ?? "Someone"}, {formatDmyHm(latest.at)}
            </span>
            {d.editable && record && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline sm:min-h-7"
                onClick={() => setEditing(true)}
              >
                Change
              </button>
            )}
            {d.judgements.length > 1 && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline sm:min-h-7"
                aria-expanded={showHistory}
                onClick={() => setShowHistory((v) => !v)}
              >
                History ({d.judgements.length})
              </button>
            )}
          </>
        )}
        {!latest && !formOpen && d.editable && record && (
          <>
            <span className="text-sm text-text-muted">Record it when the field work is done; the AI draft states it.</span>
            <Button variant="secondary" className="sm:ml-auto" onClick={() => setEditing(true)}>
              Record judgement
            </Button>
          </>
        )}
      </div>

      {formOpen && record && (
        <>
          {!latest && (
            <p className="text-sm text-text-muted">
              What is the outcome of the investigation? The AI draft writes the conclusion from it; it never chooses it.
            </p>
          )}
          <JudgementForm
            key={latest?.id ?? "new"}
            record={record}
            fieldLabels={labels}
            initialOutcome={editing ? (latest?.outcomeKey ?? null) : null}
            initialNotes={editing ? (latest?.notes ?? "") : ""}
            onDone={() => setEditing(false)}
            onCancel={editing ? () => setEditing(false) : null}
          />
        </>
      )}

      {latest && !formOpen && <p className="line-clamp-2 text-sm whitespace-pre-line text-text-muted">“{latest.notes}”</p>}

      {showHistory && !formOpen && (
        <ol className="animate-fade-in space-y-2 border-l-2 border-border pl-3 text-sm">
          {d.judgements.slice(1).map((j) => (
            <li key={j.id}>
              <span className="font-medium">{label(j.outcomeKey)}</span>{" "}
              <span className="text-xs text-text-muted tabular-nums">
                {j.by ?? "Someone"}, {formatDmyHm(j.at)}
              </span>
              <p className="line-clamp-3 whitespace-pre-line text-text-muted">{j.notes}</p>
            </li>
          ))}
        </ol>
      )}

      {d.editable && !formOpen && (
        <div className="space-y-3 border-t border-border pt-3">
          {renderPreDraft?.()}
          {busy && d.phase === "running" ? (
            <Progress />
          ) : d.phase === "done" && d.current ? null : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {failure && (
                <p role="alert" className="min-w-0 flex-1 text-sm text-danger">
                  {d.phase === "slow"
                    ? draftErrorText("slow")
                    : d.errorCode === "rate_limited"
                      ? failureText({
                          ok: false,
                          code: "rate_limited",
                          message: draftErrorText("rate_limited"),
                          retryAfter: null,
                          resetAt: null,
                          draftId: null,
                        })
                      : draftErrorText(d.errorCode)}
                </p>
              )}
              {!failure && draftDisabledReason && (
                <p id="draft-why" className="min-w-0 flex-1 text-sm text-text-muted">
                  {draftDisabledReason}
                </p>
              )}
              {!failure && !draftDisabledReason && d.phase !== "done" && (
                <p className="min-w-0 flex-1 text-sm text-text-muted">
                  The AI fills the empty boxes from the files and your judgement; you then review each one.
                </p>
              )}
              {d.phase === "done" && <div className="min-w-0 flex-1" />}
              <Button
                variant={d.phase === "done" && d.current ? "ghost" : "primary"}
                className="sm:ml-auto"
                disabled={!!draftDisabledReason || busy}
                aria-describedby={draftDisabledReason ? "draft-why" : undefined}
                onClick={() => void draft()}
              >
                <AiIcon />
                {d.starting ? "Starting…" : failure ? "Try again" : d.phase === "done" ? "Draft again" : "Draft report"}
              </Button>
            </div>
          )}
          {d.phase === "done" && (
            <ReviewSummary
              fieldMeta={fieldMeta}
              sections={sections}
              again={
                <Button variant="ghost" disabled={busy} onClick={() => void draft()}>
                  <AiIcon />
                  {d.starting ? "Starting…" : "Draft again"}
                </Button>
              }
            />
          )}
        </div>
      )}
    </section>
  );
}
