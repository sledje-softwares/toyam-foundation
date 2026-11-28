"use client";

import { groupByPrimaryLabel, type EvidenceItem } from "@/lib/evidence-item";
import { useRovingFocus } from "@/components/ui";
import { EvidenceCard } from "./evidence-card";
import { EvidenceViewer, useViewerList } from "./evidence-viewer";

function Grid({ items, onOpen }: { items: EvidenceItem[]; onOpen: (id: string) => void }) {
  const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ orientation: "both" });
  return (
    <ul ref={ref} onKeyDown={onKeyDown} className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
      {items.map((f) => (
        <li key={f.id} data-roving-item className="flex">
          <div className="flex w-full flex-col [&>article]:flex-1">
            <EvidenceCard item={f} layout="grid" onOpen={() => onOpen(f.id)} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Case evidence tab: image-first cards in a responsive grid, optionally grouped by primary label; every card opens the
 * same viewer, which walks through the files in the order shown (across groups).
 */
export function EvidenceGallery({ items, grouped }: { items: EvidenceItem[]; grouped: boolean }) {
  const groups = grouped ? groupByPrimaryLabel(items) : [{ key: "all", title: "", items }];
  const ordered = groups.flatMap((g) => g.items);
  const viewer = useViewerList(items);
  const open = (id: string) => viewer.open(ordered, id);
  return (
    <>
      {grouped ? (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.key} aria-label={`${g.title} (${g.items.length})`}>
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                {g.title}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs tabular-nums text-text-muted">{g.items.length}</span>
              </h2>
              <Grid items={g.items} onOpen={open} />
            </section>
          ))}
        </div>
      ) : (
        <Grid items={items} onOpen={open} />
      )}
      <EvidenceViewer items={viewer.items} openId={viewer.openId} onOpenIdChange={viewer.setOpenId} />
    </>
  );
}
