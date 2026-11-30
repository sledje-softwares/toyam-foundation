"use client";

import { useMemo, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/reports";
import type { EvidenceItem } from "@/lib/evidence-item";
import { choosablePhotoIds, planMatchesChoices, planPayload, sectionPlan, type Suggestion } from "@/lib/report-draft";
import { Button, toast, useConfirm } from "@/components/ui";
import { EvidenceThumb } from "@/components/evidence/evidence-tile";
import { EvidenceViewer, useViewerList } from "@/components/evidence/evidence-viewer";
import { AiIcon } from "../assist/rich-text";
import { useAssist } from "../assist/context";
import { useDraft } from "./context";
import { pickEmptyInLive, readLiveValueInPage } from "./live";

export type SetPhotosAction = (input: {
  case_id: string;
  case_ref: string;
  section_key: string;
  draft_id: string | null;
  photos: { evidence_id: string; position: number; caption: string | null }[];
}) => Promise<ActionResult>;

/**
 * Top of an open section while an AI draft is under review (docs/17 §C5): how many suggestions wait here, with
 * **Accept all empty** (only `fill` suggestions, into the form, unsaved), and the section's photo plan with
 * **Accept photos** / **Keep current**; a section with chosen photos offers **Reset to automatic**.
 */
export function SectionDraftBar({ sectionKey, setPhotos }: { sectionKey: string; setPhotos: SetPhotosAction | null }) {
  const d = useDraft();
  const bridge = useAssist()?.bridge ?? null;
  const confirm = useConfirm();
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const [pending, start] = useTransition();
  const current = d?.current ?? false;
  const output = d?.row?.output ?? null;
  const photoChoices = d?.photoChoices;
  const files = d?.files;
  // Only photos of this case the page loaded and that can still be chosen (SEC-P2W-2).
  const usable = useMemo(() => choosablePhotoIds(files?.values() ?? []), [files]);
  const plan = useMemo(() => (current ? sectionPlan(output, sectionKey, usable) : []), [current, output, sectionKey, usable]);
  const chosen = useMemo(
    () => (photoChoices ?? []).filter((c) => c.sectionKey === sectionKey).sort((a, b) => a.position - b.position),
    [photoChoices, sectionKey],
  );
  const planItems = useMemo(() => plan.flatMap((p) => (files?.has(p.evidenceId) ? [files.get(p.evidenceId)!] : [])), [plan, files]);
  const editing = !!bridge && bridge.sectionKey === sectionKey;
  const onAcceptMany = (xs: Suggestion[]) => {
    for (const x of xs) bridge?.apply(x.key, x.value, d?.row?.id ?? null);
  };
  const viewer = useViewerList<EvidenceItem>(planItems);
  if (!d) return null;

  const here = d.current ? d.suggestions.filter((s) => s.sectionKey === sectionKey && s.kind !== "same" && !d.decided.has(s.key)) : [];
  const fills = here.filter((s) => s.kind === "fill");
  const showPlan = d.current && !!setPhotos && plan.length > 0 && !planMatchesChoices(plan, chosen) && !kept.has(d.row!.id);
  const canReset = d.editable && !!setPhotos && chosen.length > 0;
  if (!here.length && !showPlan && !canReset) return null;

  const write = (photos: ReturnType<typeof planPayload>, draftId: string | null, done: string) =>
    start(async () => {
      const r = await setPhotos!({
        case_id: d.caseId,
        case_ref: d.caseRef,
        section_key: sectionKey,
        draft_id: draftId,
        photos,
      }).catch(() => ({
        error: "Could not save the photos. Check your connection and try again.",
      }));
      if (r.error) toast({ kind: "error", message: r.error });
      else toast({ kind: "success", message: done });
    });

  return (
    <div className="space-y-3 rounded-md border border-blue-200 bg-primary-soft/40 p-3 text-sm">
      {here.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-blue-900">
            <AiIcon />
            {here.length} AI {here.length === 1 ? "suggestion" : "suggestions"} in this section
          </span>
          {editing && fills.length > 1 && (
            <Button
              variant="secondary"
              className="sm:ml-auto"
              onClick={() => {
                // Only boxes still empty in the live form; anything typed since the draft arrived stays as it is.
                const empty = pickEmptyInLive(fills, (x) => readLiveValueInPage(x.key, x.type));
                if (!empty.length) {
                  toast({ kind: "info", message: "No empty boxes left: nothing was changed." });
                  return;
                }
                onAcceptMany(empty);
                for (const s of empty) d.decide(s.key, "accepted");
                toast({
                  kind: "success",
                  message: `Filled ${empty.length} empty ${empty.length === 1 ? "box" : "boxes"} with the AI text. Check them, then save.`,
                });
              }}
            >
              Accept all empty ({fills.length})
            </Button>
          )}
        </div>
      )}

      {showPlan && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-blue-900">
              <AiIcon />
              Photo plan: {plan.length} {plan.length === 1 ? "photo" : "photos"} for this section
            </span>
            <div className="flex gap-2 sm:ml-auto">
              <Button
                disabled={pending}
                onClick={() => write(planPayload(plan), d.row!.id, `Photos chosen for this section (${plan.length}). Preview shows them.`)}
              >
                {pending ? "Saving…" : "Accept photos"}
              </Button>
              <Button variant="ghost" disabled={pending} onClick={() => setKept((s) => new Set(s).add(d.row!.id))}>
                Keep current
              </Button>
            </div>
          </div>
          <ol className="flex gap-2 overflow-x-auto pb-1" aria-label="Proposed photos in order">
            {plan.map((p) => {
              const f = d.files.get(p.evidenceId);
              return (
                <li key={p.evidenceId} className="w-28 shrink-0">
                  <button type="button" className="block w-full text-left" onClick={() => f && viewer.open(planItems, f.id)} disabled={!f} title={f?.name}>
                    {f ? (
                      <EvidenceThumb file={f} className="aspect-[4/3] w-full rounded-md" />
                    ) : (
                      <span className="block aspect-[4/3] w-full rounded-md bg-slate-100" />
                    )}
                    <span className="mt-1 line-clamp-2 text-xs text-text-muted">
                      <span className="font-semibold text-text tabular-nums">{p.position}.</span> {p.caption || f?.name || p.handle}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <EvidenceViewer items={viewer.items} openId={viewer.openId} onOpenIdChange={viewer.setOpenId} />
        </div>
      )}

      {canReset && !showPlan && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-muted">
          <span>
            {chosen.length} {chosen.length === 1 ? "photo is" : "photos are"} chosen for this section
            {chosen.some((c) => c.draftId) ? " (from the AI plan)" : ""}.
          </span>
          <button
            type="button"
            disabled={pending}
            className="inline-flex min-h-11 items-center font-medium text-primary hover:underline sm:ml-auto sm:min-h-7"
            onClick={async () => {
              const ok = await confirm({
                title: "Reset photos to automatic?",
                body: "The report will place this section's photos by their labels again.",
                confirmLabel: "Reset",
                tone: "warning",
              });
              if (ok) write([], null, "Photos of this section are placed automatically again.");
            }}
          >
            Reset to automatic
          </button>
        </div>
      )}
    </div>
  );
}
