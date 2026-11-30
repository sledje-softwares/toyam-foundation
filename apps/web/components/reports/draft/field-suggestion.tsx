"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PanelFile } from "@/lib/reports";
import type { EvidenceItem } from "@/lib/evidence-item";
import { wordDiff, type DraftRef, type Suggestion } from "@/lib/report-draft";
import { isoLocalToDmyHm, isoToDmy } from "@/lib/date-input";
import { parseMulti } from "@/lib/reports";
import { Button, useConfirm } from "@/components/ui";
import { EvidenceThumb } from "@/components/evidence/evidence-tile";
import { Icon } from "@/components/evidence/icons";
import { EvidenceViewer, useViewerList } from "@/components/evidence/evidence-viewer";
import { AiIcon, RichText } from "../assist/rich-text";
import { useDraft } from "./context";
import { liveView, readLiveValue } from "./live";

/** Evidence the AI cited, as small image chips ("E3 · RC photo"); a click opens the file in the viewer. */
export function RefChips({ refs, files }: { refs: DraftRef[]; files: ReadonlyMap<string, PanelFile> }) {
  const list = useMemo(() => refs.flatMap((r) => (files.has(r.evidenceId) ? [files.get(r.evidenceId)!] : [])), [refs, files]);
  const viewer = useViewerList<EvidenceItem>(list);
  if (!refs.length) return null;
  return (
    <>
      <ul className="flex flex-wrap gap-1.5" aria-label="Sources">
        {refs.map((r) => {
          const f = files.get(r.evidenceId);
          const text = [r.handle, r.label].filter(Boolean).join(" · ") || f?.name || "File";
          return (
            <li key={r.evidenceId}>
              {f ? (
                <button
                  type="button"
                  onClick={() => viewer.open(list, f.id)}
                  title={`Open ${f.name}`}
                  className="inline-flex min-h-11 max-w-56 items-center gap-1.5 rounded-full border border-slate-200 bg-surface py-0.5 pr-2.5 pl-0.5 text-xs text-slate-700 hover:border-slate-300 hover:bg-slate-50 sm:min-h-7"
                >
                  {f.type === "photo" ? (
                    <EvidenceThumb file={f} className="size-6 shrink-0 rounded-full" />
                  ) : (
                    <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-text-muted">
                      <Icon name="file" className="size-3.5" />
                    </span>
                  )}
                  <span className="truncate">{text}</span>
                </button>
              ) : (
                <span className="inline-flex min-h-7 items-center rounded-full border border-dashed border-slate-300 px-2.5 text-xs text-text-muted">
                  {text}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <EvidenceViewer items={viewer.items} openId={viewer.openId} onOpenIdChange={viewer.setOpenId} />
    </>
  );
}

/** A value as the person reads it (dates dd/mm/yyyy, lists joined). */
export function displayValue(type: string, v: string): string {
  if (!v.trim()) return "";
  if (type === "date") return isoToDmy(v, true);
  if (type === "datetime") return isoLocalToDmyHm(v, true);
  if (type === "multi_choice") return parseMulti(v).join(", ");
  return v;
}

function Diff({ before, after }: { before: string; after: string }) {
  const parts = wordDiff(before, after);
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((p, i) =>
        p.op === "same" ? (
          <span key={i}>{p.text}</span>
        ) : p.op === "add" ? (
          <ins key={i} className="rounded-sm bg-green-100 text-green-900 no-underline">
            {p.text}
          </ins>
        ) : (
          <del key={i} className="rounded-sm bg-red-50 text-red-800 decoration-red-400">
            {p.text}
          </del>
        ),
      )}
    </span>
  );
}

/**
 * The AI's value for one field, under the field (docs/17 §C5): empty field → "AI filled" with the text; a value
 * there → "AI suggests" with a word diff against it. Accept puts it into the form (unsaved); Reject hides it for
 * this visit. Shown only for the latest judgement's draft while the report is editable.
 */
export function FieldSuggestion({ fieldKey, onAccept, markup = false }: { fieldKey: string; onAccept: (s: Suggestion) => void; markup?: boolean }) {
  const d = useDraft();
  const confirm = useConfirm();
  const anchor = useRef<HTMLDivElement>(null);
  const saved = d?.current ? d.suggestions.find((x) => x.key === fieldKey) : undefined;
  // What the form holds now: typing is not saved yet, so the saved value alone would go stale.
  const [live, setLive] = useState<string | null>(null);
  const type = saved?.type ?? "";
  useEffect(() => {
    const form = anchor.current?.closest("form") ?? null;
    if (!form || !type) return;
    const read = () => setLive(readLiveValue(form, fieldKey, type));
    read();
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    return () => {
      form.removeEventListener("input", read);
      form.removeEventListener("change", read);
    };
  }, [fieldKey, type]);
  const view = saved ? liveView(saved, live) : null;
  const s: Suggestion | undefined = saved && view ? { ...saved, kind: view.kind, current: view.current } : undefined;
  if (!d || !s || !view) return <div ref={anchor} hidden />;
  // The box already holds the AI text as saved (pre-filled, D71, or accepted earlier): editing it is the office's
  // own change, not a reason to offer the AI text back.
  if (saved?.kind === "same") return <div ref={anchor} hidden />;
  if (s.kind === "same" || d.decided.has(fieldKey)) return <div ref={anchor} hidden />;
  const fill = s.kind === "fill";
  const shown = displayValue(s.type, s.value);
  const long = s.type === "long_text" || s.type === "text";
  return (
    <div
      ref={anchor}
      role="group"
      aria-label={`AI ${fill ? "value" : "suggestion"} for ${s.label}`}
      data-ai-suggestion={fieldKey}
      className={`mt-2 rounded-md border p-2.5 text-sm ${fill ? "border-blue-200 bg-primary-soft/50" : "border-amber-200 bg-warning-soft/60"}`}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`inline-flex items-center gap-1 text-xs font-semibold ${fill ? "text-blue-900" : "text-warning"}`}>
          <AiIcon className="size-3" />
          {fill ? "AI filled" : "AI suggests a change"}
        </span>
        {!s.supported && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-warning" title="The AI cited no file for this text">
            No source — check
          </span>
        )}
      </div>
      <p className="rounded bg-surface/80 p-2">
        {fill || !long ? (
          long ? (
            <RichText text={shown} markup={markup} />
          ) : (
            <span className="break-words">
              {!fill && (
                <>
                  <del className="text-red-800 decoration-red-400">{displayValue(s.type, s.current)}</del>
                  <span aria-hidden="true"> → </span>
                </>
              )}
              <strong className="font-medium">{shown}</strong>
            </span>
          )
        ) : (
          <Diff before={s.current} after={s.value} />
        )}
      </p>
      {s.note && <p className="mt-1.5 text-xs text-text-muted">Note: {s.note}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant={fill ? "primary" : "secondary"}
          onClick={async () => {
            if (view.needsConfirm) {
              const ok = await confirm({
                title: "Replace the text in this box?",
                body: "The box already has text. Accepting puts the AI's text in its place; Keep mine leaves it as it is.",
                confirmLabel: "Replace with AI text",
                cancelLabel: "Keep mine",
              });
              if (!ok) return;
            }
            onAccept(s);
            d.decide(fieldKey, "accepted");
          }}
        >
          {view.needsConfirm ? "Replace…" : "Accept"}
        </Button>
        <Button variant="ghost" onClick={() => d.decide(fieldKey, "rejected")}>
          Reject
        </Button>
        <div className="ml-auto min-w-0">
          <RefChips refs={s.refs} files={d.files} />
        </div>
      </div>
    </div>
  );
}
