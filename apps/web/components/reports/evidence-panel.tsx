"use client";

import { useMemo } from "react";
import type { ActionResult, PanelFile } from "@/lib/reports";
import { useRovingFocus } from "@/components/ui";
import { EvidenceCard } from "@/components/evidence/evidence-card";
import { EvidenceViewer, useViewerList } from "@/components/evidence/evidence-viewer";
import { LabelEditButton, LabelEditor, RelevanceButton } from "./evidence-actions";
import { PlannedButton, PlannedNote } from "./planned";

type Actions = {
  setRelevance: (fd: FormData) => Promise<ActionResult>;
  correctLabels: (fd: FormData) => Promise<ActionResult>;
};

type Shared = { caseRef: string; editable: boolean; labelOptions: { id: string; name: string }[]; actions: Actions };

function Group({ title, files, onOpen, caseRef, editable, labelOptions, actions }: Shared & { title: string; files: PanelFile[]; onOpen: (list: PanelFile[], id: string) => void }) {
  const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ orientation: "vertical" });
  return (
    <section aria-label={title}>
      <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
        {title}
        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] tabular-nums text-text-muted">{files.length}</span>
      </h3>
      <ul ref={ref} onKeyDown={onKeyDown} className="space-y-2">
        {files.map((f) => (
          <li key={f.id} data-roving-item>
            <EvidenceCard
              item={f}
              layout="list"
              onOpen={() => onOpen(files, f.id)}
              toolbar={
                editable && (
                  <>
                    <RelevanceButton evidenceId={f.id} caseRef={caseRef} notRelevant={f.relevance === "not_relevant"} action={actions.setRelevance} />
                    <LabelEditButton evidenceId={f.id} caseRef={caseRef} current={f.categoryIds} options={labelOptions} action={actions.correctLabels} fileName={f.name} />
                  </>
                )
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 7.2: files whose active label is in the focused section's categories (or match its fields), plus unlabelled. */
export function EvidencePanel({
  sectionTitle,
  categories,
  panel,
  caseRef,
  editable,
  labelOptions,
  actions,
}: {
  sectionTitle: string | null;
  categories: { id: string; name: string }[];
  panel: { matched: PanelFile[]; unlabelled: PanelFile[]; notRelevant: PanelFile[] };
  caseRef: string;
  editable: boolean;
  labelOptions: { id: string; name: string }[];
  actions: Actions;
}) {
  const shared: Shared = { caseRef, editable, labelOptions, actions };
  const all = useMemo(() => [...panel.matched, ...panel.unlabelled, ...panel.notRelevant], [panel]);
  const viewer = useViewerList(all);
  const empty = all.length === 0;
  return (
    <div className="space-y-4 rounded border border-border bg-surface p-4">
      <div>
        <h2 id="files-h" className="text-base font-semibold">
          Files{sectionTitle ? ` for “${sectionTitle}”` : ""}
        </h2>
        {categories.length ? (
          <p className="mt-1.5 flex flex-wrap gap-1" aria-label="Evidence categories of this section">
            {categories.map((c) => (
              <span key={c.id} className="rounded-full border border-border px-2 py-0.5 text-xs text-text-muted">
                {c.name}
              </span>
            ))}
          </p>
        ) : (
          <p className="mt-1 text-xs text-text-muted">This section has no evidence categories; only unlabelled files are shown.</p>
        )}
      </div>
      <PlannedButton piece="7.6">Choose annexures</PlannedButton>
      {empty ? (
        <p className="rounded border border-dashed border-border-input px-3 py-6 text-center text-sm text-text-muted">
          No files for this section yet. Field files and insurer attachments appear here once they are labelled.
        </p>
      ) : (
        <>
          {panel.matched.length > 0 && <Group title="For this section" files={panel.matched} onOpen={viewer.open} {...shared} />}
          {panel.unlabelled.length > 0 && <Group title="Unlabelled" files={panel.unlabelled} onOpen={viewer.open} {...shared} />}
          {panel.notRelevant.length > 0 && (
            <details className="details-animated">
              <summary className="min-h-8 cursor-pointer text-xs font-semibold uppercase tracking-wide text-text-muted">Not relevant ({panel.notRelevant.length})</summary>
              <div className="mt-2">
                <Group title="Marked not relevant" files={panel.notRelevant} onOpen={viewer.open} {...shared} />
              </div>
            </details>
          )}
        </>
      )}
      <EvidenceViewer
        items={viewer.items}
        openId={viewer.openId}
        onOpenIdChange={viewer.setOpenId}
        renderActions={
          editable
            ? (f) => {
                const p = f as PanelFile;
                return (
                  <>
                    <RelevanceButton evidenceId={p.id} caseRef={caseRef} notRelevant={p.relevance === "not_relevant"} action={actions.setRelevance} appearance="button" />
                    <LabelEditor evidenceId={p.id} caseRef={caseRef} current={p.categoryIds} options={labelOptions} action={actions.correctLabels} />
                  </>
                );
              }
            : undefined
        }
        renderExtra={(f) =>
          f.ocr?.text ? (
            <PlannedNote piece="7.3" title="Tap-to-fill">
              Tap a block of this file&apos;s text to copy it into the focused report field.
            </PlannedNote>
          ) : null
        }
      />
    </div>
  );
}
