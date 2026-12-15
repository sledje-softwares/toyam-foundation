"use client";

import { useMemo, useState } from "react";
import type { ActionResult, PanelFile } from "@/lib/reports";
import type { EvidenceItem } from "@/lib/evidence-item";
import { panelEvidenceGroups } from "@/lib/evidence-groups";
import { AddFilesButton, useAddFiles } from "@/components/evidence/add-files";
import { EvidenceGroup, MissingSlots } from "@/components/evidence/evidence-tile";
import { EvidenceViewer, useViewerList } from "@/components/evidence/evidence-viewer";
import { TILE_BUTTON } from "@/components/evidence/icons";
import { LocationFlagsSummary } from "@/components/evidence/location-check-block";
import { hasLocationFlag, type LocationFlags } from "@/lib/location-checks";
import { LabelEditButton, RelevanceButton } from "./evidence-actions";

type Actions = {
  setRelevance: (fd: FormData) => Promise<ActionResult>;
  correctLabels: (fd: FormData) => Promise<ActionResult>;
};

/**
 * 7.2 "Files for this section": the same tiles as the case Evidence tab, three per row, grouped by the section's
 * evidence categories (section order), then unlabelled files, then the section's categories with no file as quiet
 * "none yet" slots, then folded: "Other matches" (files placed by a field match only; the group says they are weaker,
 * so no match % per tile) and "Not relevant". A match % shows only when low, and only inside the section's own
 * categories.
 */
export function EvidencePanel({
  sectionTitle,
  categories,
  panel,
  caseId,
  caseRef,
  editable,
  canAdd,
  labelOptions,
  actions,
  locationFlags = null,
}: {
  sectionTitle: string | null;
  categories: { id: string; name: string }[];
  panel: { matched: PanelFile[]; unlabelled: PanelFile[]; notRelevant: PanelFile[] };
  caseId: string;
  caseRef: string;
  editable: boolean;
  /** D92: may add files from the computer (editors of a case that is not closed or cancelled). */
  canAdd: boolean;
  labelOptions: { id: string; name: string }[];
  actions: Actions;
  /** D88: fake-location / network-far counts of the whole case (staff only). */
  locationFlags?: LocationFlags | null;
}) {
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const shownPanel = useMemo(
    () =>
      onlyFlagged
        ? { matched: panel.matched.filter(hasLocationFlag), unlabelled: panel.unlabelled.filter(hasLocationFlag), notRelevant: panel.notRelevant.filter(hasLocationFlag) }
        : panel,
    [panel, onlyFlagged],
  );
  const all = useMemo(() => [...shownPanel.matched, ...shownPanel.unlabelled, ...shownPanel.notRelevant], [shownPanel]);
  const { groups, empty } = useMemo(() => panelEvidenceGroups(shownPanel, onlyFlagged ? [] : categories), [shownPanel, categories, onlyFlagged]);
  const viewer = useViewerList<EvidenceItem>(all);
  // D92: files from the computer; the section's own categories lead the list.
  const addCategories = useMemo(() => [...categories, ...labelOptions.filter((o) => !categories.some((c) => c.id === o.id))], [categories, labelOptions]);
  const add = useAddFiles({ caseId, caseRef, categories: addCategories, enabled: canAdd });
  const count = shownPanel.matched.length + shownPanel.unlabelled.length;
  const asPanel = (f: EvidenceItem) => f as PanelFile;

  const tileActions = editable
    ? (f: EvidenceItem) =>
        f.recording ? null : (
        <>
          <RelevanceButton evidenceId={f.id} caseRef={caseRef} notRelevant={f.relevance === "not_relevant"} action={actions.setRelevance} iconClassName={TILE_BUTTON} />
          <LabelEditButton
            evidenceId={f.id}
            caseRef={caseRef}
            current={asPanel(f).categoryIds}
            options={labelOptions}
            action={actions.correctLabels}
            fileName={f.name}
            iconClassName={TILE_BUTTON}
          />
        </>
      )
    : undefined;

  return (
    <div className="dash-card space-y-4 p-3">
      <div className="flex items-center justify-between gap-2 pl-1">
        <h2 id="files-h" className="flex min-w-0 items-baseline gap-1.5 text-sm font-semibold">
          <span className="min-w-0 truncate" title={sectionTitle ?? undefined}>
            {sectionTitle ?? "Files"}
          </span>
          <span className="shrink-0 font-normal tabular-nums text-text-muted">
            <span aria-hidden="true">· </span>
            {count}
            <span className="sr-only"> {count === 1 ? "file" : "files"}</span>
          </span>
        </h2>
        {canAdd && <AddFilesButton variant="ghost" className="shrink-0 px-3" onClick={() => add.open()} />}
      </div>
      {canAdd && add.element}
      <LocationFlagsSummary flags={locationFlags} active={onlyFlagged} onToggle={() => setOnlyFlagged((v) => !v)} />
      {groups.length === 0 && empty.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 px-3 py-6 text-center text-sm text-text-muted">
          {onlyFlagged ? "None of the flagged files are in this section" : "No files yet"}
        </p>
      ) : (
        <>
          {groups
            .filter((g) => !g.folded)
            .map((g) => (
              <EvidenceGroup key={g.key} group={g} size="sm" onOpen={viewer.open} renderActions={tileActions} />
            ))}
          <MissingSlots categories={empty} tone="quiet" size="sm" onAdd={canAdd ? add.open : undefined} />
          {groups
            .filter((g) => g.folded)
            .map((g) => (
              <EvidenceGroup key={g.key} group={g} size="sm" onOpen={viewer.open} renderActions={tileActions} />
            ))}
        </>
      )}
      <EvidenceViewer
        items={viewer.items}
        openId={viewer.openId}
        onOpenIdChange={viewer.setOpenId}
        caseRef={caseRef}
        renderActions={
          editable
            ? (f) =>
                f.recording ? null : (
                <>
                  <RelevanceButton evidenceId={f.id} caseRef={caseRef} notRelevant={f.relevance === "not_relevant"} action={actions.setRelevance} appearance="button" />
                  <LabelEditButton evidenceId={f.id} caseRef={caseRef} current={asPanel(f).categoryIds} options={labelOptions} action={actions.correctLabels} fileName={f.name} appearance="button" />
                </>
              )
            : undefined
        }
      />
    </div>
  );
}
