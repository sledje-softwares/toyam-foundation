"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/reports";
import type { EvidenceItem } from "@/lib/evidence-item";
import {
  caseEvidenceGroups,
  filterEvidence,
  FLOW_GRID,
  FROM_LABELS,
  fromOptions,
  missingCategories,
  SHOW_LABELS,
  type CategoryRef,
  type FromFilter,
  type ShowFilter,
  type ViewMode,
} from "@/lib/evidence-groups";
import { LabelEditButton, RelevanceButton } from "@/components/reports/evidence-actions";
import { AddFilesButton, useAddFiles } from "./add-files";
import { EvidenceGroup, MissingSlots } from "./evidence-tile";
import { EvidenceViewer, useViewerList } from "./evidence-viewer";
import { Icon, TILE_BUTTON } from "./icons";
import { LocationFlagsSummary } from "./location-check-block";
import { hasLocationFlag, type LocationFlags } from "@/lib/location-checks";

type FormAction = (fd: FormData) => Promise<ActionResult>;

/** One labelled group of toggle buttons (single choice). */
function Segmented<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: { value: V; label: React.ReactNode; title?: string }[]; onChange: (v: V) => void }) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-2">
      <span aria-hidden="true" className="text-xs text-text-muted">
        {label}
      </span>
      <span className="inline-flex rounded-md border border-slate-200 bg-surface p-0.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`inline-flex min-h-11 items-center gap-1 rounded px-2.5 text-[13px] font-medium transition-colors duration-[var(--motion-fast)] sm:min-h-8 ${
              value === o.value ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            {o.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/**
 * Case Evidence tab: "Do we have the evidence we need, and which file shows what?" The checklist's required categories
 * with no file come first (amber), then one group per category in the template's order (in the grid view small groups
 * sit side by side, each as wide as its tiles), then notes, unlabelled and,
 * folded, not relevant / withdrawn. One filter row (From, Show, grid / list), kept in the URL. Tiles and the viewer
 * carry the relevance / label actions when `canEdit` (the same server actions as the report workspace).
 */
export function EvidenceBoard({
  items,
  order,
  required,
  initial,
  caseId,
  caseRef,
  canEdit,
  canAdd,
  labelOptions,
  actions,
  locationFlags = null,
}: {
  items: EvidenceItem[];
  /** Template order of categories (checklist, then report sections). */
  order: CategoryRef[];
  /** Mandatory checklist categories. */
  required: CategoryRef[];
  initial: { from: FromFilter; show: ShowFilter; view: ViewMode };
  caseId: string;
  caseRef: string;
  canEdit: boolean;
  /** D92: may add files from the computer (editors of a case that is not closed or cancelled). */
  canAdd: boolean;
  labelOptions: CategoryRef[];
  actions: { setRelevance: FormAction; correctLabels: FormAction };
  /** D88: counts of fake-location / network-far files (staff); null = none known. */
  locationFlags?: LocationFlags | null;
}) {
  const router = useRouter();
  const [from, setFrom] = useState(initial.from);
  const [show, setShow] = useState(initial.show);
  const [view, setView] = useState(initial.view);
  const [onlyFlagged, setOnlyFlagged] = useState(false);

  const update = (patch: Partial<{ from: FromFilter; show: ShowFilter; view: ViewMode }>) => {
    const next = { from, show, view, ...patch };
    if (patch.from) setFrom(patch.from);
    if (patch.show) setShow(patch.show);
    if (patch.view) setView(patch.view);
    // Keep the choice in the URL (refresh / back) without a server round trip.
    const url = new URL(window.location.href);
    for (const [k, v, def] of [
      ["from", next.from, "all"],
      ["show", next.show, "all"],
      ["view", next.view, "grid"],
    ] as const) {
      if (v === def) url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    window.history.replaceState(null, "", url);
  };

  const sources = useMemo(() => fromOptions(items), [items]);
  const shown = useMemo(() => {
    const f = filterEvidence(items, from, show);
    return onlyFlagged ? f.filter(hasLocationFlag) : f;
  }, [items, from, show, onlyFlagged]);
  const groups = useMemo(() => caseEvidenceGroups(shown, order, { foldSetAside: show === "all" }), [shown, order, show]);
  // Missing evidence is about the case, not the filter: counted on every file, hidden only in the "Not relevant" view.
  const missing = useMemo(() => (show === "not_relevant" || onlyFlagged ? [] : missingCategories(items, required)), [items, required, show, onlyFlagged]);
  const viewer = useViewerList(items);
  const add = useAddFiles({ caseId, caseRef, categories: labelOptions, enabled: canAdd });

  // The server actions revalidate the report pages; this tab refreshes itself after a change.
  const refreshing = (action: FormAction): FormAction => async (fd) => {
    const r = await action(fd);
    if (!r.error) router.refresh();
    return r;
  };
  const setRelevance = refreshing(actions.setRelevance);
  const correctLabels = refreshing(actions.correctLabels);
  const currentIds = (f: EvidenceItem) => f.labels.map((l) => l.categoryId);

  const tileActions =
    canEdit
      ? (f: EvidenceItem) =>
          f.type === "note" || f.withdrawn || f.recording ? null : (
            <>
              <RelevanceButton evidenceId={f.id} caseRef={caseRef} notRelevant={f.relevance === "not_relevant"} action={setRelevance} iconClassName={TILE_BUTTON} />
              <LabelEditButton evidenceId={f.id} caseRef={caseRef} current={currentIds(f)} options={labelOptions} action={correctLabels} fileName={f.name} iconClassName={TILE_BUTTON} />
            </>
          )
      : undefined;

  return (
    <>
      <LocationFlagsSummary flags={locationFlags} active={onlyFlagged} onToggle={() => setOnlyFlagged((v) => !v)} />
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        {sources.length > 2 && (
          <Segmented<FromFilter> label="From" value={from} options={sources.map((s) => ({ value: s, label: FROM_LABELS[s] }))} onChange={(v) => update({ from: v })} />
        )}
        <Segmented<ShowFilter>
          label="Show"
          value={show}
          options={(["all", "relevant", "not_relevant"] as const).map((s) => ({ value: s, label: SHOW_LABELS[s] }))}
          onChange={(v) => update({ show: v })}
        />
        <span className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2">
          <Segmented<ViewMode>
            label="View"
            value={view}
            options={[
              { value: "grid", label: <Icon name="gallery" />, title: "Grid" },
              { value: "list", label: <Icon name="text" />, title: "List" },
            ]}
            onChange={(v) => update({ view: v })}
          />
          {canAdd && <AddFilesButton onClick={() => add.open()} />}
        </span>
      </div>

      <div className="space-y-6">
        <MissingSlots categories={missing} onAdd={canAdd ? add.open : undefined} />
        {groups.length === 0 ? (
          <p className="rounded-md border border-dashed border-slate-300 px-3 py-8 text-center text-sm text-text-muted">No files match these filters.</p>
        ) : view === "grid" ? (
          // Small groups side by side (FLOW_GRID / flowSpan); the container query follows the board's width.
          <div className="@container">
            <div className={FLOW_GRID}>
              {groups.map((g) => (
                <EvidenceGroup key={g.key} group={g} layout="grid" flow headingLevel="h2" onOpen={viewer.open} renderActions={tileActions} />
              ))}
            </div>
          </div>
        ) : (
          groups.map((g) => <EvidenceGroup key={g.key} group={g} layout={view} headingLevel="h2" onOpen={viewer.open} renderActions={tileActions} />)
        )}
      </div>

      {canAdd && add.element}
      <EvidenceViewer
        items={viewer.items}
        openId={viewer.openId}
        onOpenIdChange={viewer.setOpenId}
        caseRef={caseRef}
        renderActions={
          canEdit
            ? (f) =>
                f.type === "note" || f.withdrawn || f.recording ? null : (
                  <>
                    <RelevanceButton evidenceId={f.id} caseRef={caseRef} notRelevant={f.relevance === "not_relevant"} action={setRelevance} appearance="button" />
                    <LabelEditButton evidenceId={f.id} caseRef={caseRef} current={currentIds(f)} options={labelOptions} action={correctLabels} fileName={f.name} appearance="button" />
                  </>
                )
            : undefined
        }
      />
    </>
  );
}
