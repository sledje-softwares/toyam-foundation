"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { chipRefs, markerState, type MarkerState } from "@/lib/report-review";
import { Button } from "@/components/ui";
import { AiIcon } from "../assist/rich-text";
import { useDraft } from "../draft/context";
import { RefChips } from "../draft/field-suggestion";
import { readLiveValue } from "../draft/live";
import { useAiReview } from "./context";

function Check() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.5 6.5 12 13 4.5" />
    </svg>
  );
}

/**
 * Under a box the AI draft pre-filled (D71): **AI draft · not reviewed**, the files the AI cited, and **Reviewed**.
 * Typing in the box turns it into "edited" at once (saved as the office's own text, D62); the marker goes after the
 * save or the Reviewed click. It also tags its field wrapper (`data-ai-review`) so the box's border can show it.
 */
export function AiReviewMarker({ fieldKey, type, saved, label }: { fieldKey: string; type: string; saved: string; label: string }) {
  const review = useAiReview();
  const draft = useDraft();
  const anchor = useRef<HTMLDivElement>(null);
  const unreviewed = !!review?.isUnreviewed(fieldKey);
  const [live, setLive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const form = anchor.current?.closest("form") ?? null;
    if (!form || !unreviewed) return;
    const read = () => setLive(readLiveValue(form, fieldKey, type));
    read();
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    // A Discard remounts the form's controls without an input event.
    form.addEventListener("reset", read);
    return () => {
      form.removeEventListener("input", read);
      form.removeEventListener("change", read);
      form.removeEventListener("reset", read);
    };
  }, [fieldKey, type, unreviewed]);

  const state: MarkerState = markerState(unreviewed, type, saved, live);
  useEffect(() => {
    const wrap = anchor.current?.closest<HTMLElement>("[data-report-field]");
    if (!wrap) return;
    if (state === "none") wrap.removeAttribute("data-ai-review");
    else wrap.setAttribute("data-ai-review", state);
    return () => wrap.removeAttribute("data-ai-review");
  }, [state]);

  const item = review?.item(fieldKey) ?? null;
  const out = draft?.row?.id && item && draft.row.id === item.draftId ? draft.row.output : null;
  const refs = useMemo(
    () => (item && draft ? chipRefs(item.refs, out?.fields.find((f) => f.key === fieldKey)?.refs ?? null, draft.files) : []),
    [item, out, fieldKey, draft],
  );

  if (state === "none" || !review) return <div ref={anchor} hidden />;
  if (state === "edited")
    return (
      <div ref={anchor} className="mt-1.5 flex items-center gap-1.5 text-xs text-text-muted" role="status">
        <AiIcon className="size-3" />
        AI draft · edited — saved as your text when you save
      </div>
    );
  return (
    <div
      ref={anchor}
      role="group"
      aria-label={`${label}: AI draft, not reviewed`}
      className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md bg-warning-soft/70 px-2 py-1.5 ring-1 ring-amber-200/80 ring-inset"
    >
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-warning">
        <AiIcon className="size-3" />
        AI draft · not reviewed
      </span>
      {draft && refs.length > 0 && (
        <div className="min-w-0">
          <RefChips refs={refs} files={draft.files} />
        </div>
      )}
      {review.editable && (
        <Button
          variant="secondary"
          className="ml-auto px-3"
          disabled={busy}
          title="I have checked this text against the files"
          onClick={async () => {
            setBusy(true);
            await review.markReviewed([fieldKey]);
            setBusy(false);
          }}
        >
          <Check />
          Reviewed
        </Button>
      )}
    </div>
  );
}

/** Read view (locked report): the same words, no action. */
export function AiReviewBadge({ fieldKey }: { fieldKey: string }) {
  const review = useAiReview();
  if (!review?.isUnreviewed(fieldKey)) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning">
      <AiIcon className="size-3" />
      AI draft · not reviewed
    </span>
  );
}

/**
 * The open section's review line (D71): how many boxes still hold unreviewed AI text, **Mark all reviewed (n)** and
 * **Clear AI text…** (empties those boxes, so a new Draft can fill them after the judgement changed).
 */
export function SectionReviewLine({
  sectionKey,
  onMarkAll,
  onClear,
  busy,
}: {
  sectionKey: string;
  onMarkAll: () => Promise<void> | void;
  onClear: () => Promise<void> | void;
  busy: boolean;
}) {
  const review = useAiReview();
  const n = review?.bySection[sectionKey] ?? 0;
  if (!review || n === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-amber-200 bg-warning-soft/50 px-3 py-2 text-sm">
      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-warning">
        <AiIcon />
        {n} AI {n === 1 ? "box" : "boxes"} not reviewed
      </span>
      <span className="hidden text-xs text-text-muted 2xl:inline">Read each against the files, then mark it reviewed or edit it.</span>
      {review.editable && (
        <span className="flex w-full items-center justify-between gap-2 sm:ml-auto sm:w-auto sm:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onClear()}
            className="inline-flex min-h-11 items-center px-1 text-xs font-medium whitespace-nowrap text-text-muted hover:text-text hover:underline disabled:opacity-50 sm:min-h-8"
          >
            Clear AI text…
          </button>
          <Button variant="secondary" className="px-4 whitespace-nowrap" disabled={busy} onClick={() => void onMarkAll()}>
            <Check />
            Mark all reviewed ({n})
          </Button>
        </span>
      )}
    </div>
  );
}
