"use client";

import Link from "next/link";
import { gapItems, type GapItem } from "@/lib/report-workspace";
import { gotoSection } from "./goto";
import { checkedLabel } from "./crosscheck/model";
import { useReportChecks } from "./crosscheck/provider";
import { useAiReview } from "./review/context";

function useItems(): GapItem[] {
  const c = useReportChecks();
  const review = useAiReview();
  if (!c) return [];
  return gapItems({
    // Boxes marked reviewed on this page drop out at once (optimistic), not only after the next refresh.
    data: review ? { ...c.gaps, aiUnreviewed: review.items.map((i) => ({ sectionKey: i.sectionKey, fieldKey: i.fieldKey })) } : c.gaps,
    crosscheck: c.state.status === "idle" ? null : { counts: c.counts, first: c.firstMismatch },
    casePath: `/cases/${encodeURIComponent(c.caseRef)}`,
    tasksHref: c.tasksHref,
  });
}

function jumpToAnchor(href: string) {
  const el = document.getElementById(href.slice(1));
  if (el) {
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.focus?.({ preventScroll: true });
  }
}

/** The line's link: opens a section or field, scrolls to an anchor, or goes to a page. */
function GapLink({ item }: { item: GapItem }) {
  const cls = "inline-flex min-h-11 items-center text-xs font-medium text-primary hover:underline sm:min-h-8";
  if (item.sectionKey)
    return (
      <button type="button" className={cls} onClick={() => gotoSection(item.sectionKey!, { field: item.fieldKey })}>
        {item.action}
      </button>
    );
  if (item.href?.startsWith("#"))
    return (
      <button type="button" className={cls} onClick={() => jumpToAnchor(item.href!)}>
        {item.action}
      </button>
    );
  if (item.href)
    return (
      <Link href={item.href} className={cls}>
        {item.action}
      </Link>
    );
  return null;
}

function CheckLine() {
  const c = useReportChecks();
  if (!c) return null;
  const s = c.state;
  const busy = s.status === "loading";
  let text: string;
  if (s.status === "disabled") text = "Fact check is switched off.";
  else if (s.status === "limited") text = "Fact check limit reached for now.";
  else if (s.status === "error") text = s.message;
  else if (busy || s.status === "idle") text = "Checking facts…";
  else {
    const at = checkedLabel(s.checkedAt);
    text = `Facts checked${at ? ` at ${at}` : ""}${c.counts.unconfirmed > 0 ? ` · ${c.counts.unconfirmed} not confirmed` : ""}`;
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-text-muted">
      <span role="status">{text}</span>
      {s.status !== "disabled" && (
        <button type="button" disabled={busy} onClick={c.run} className="inline-flex min-h-11 items-center font-medium text-primary hover:underline disabled:opacity-60 sm:min-h-8">
          Check facts
        </button>
      )}
    </div>
  );
}

/**
 * The advisory part of the readiness card (docs/17 E, D64): "Worth a look", never blocking. Nothing renders outside
 * the provider. With no gaps it says so in one quiet line.
 */
export function GapItems() {
  const c = useReportChecks();
  const items = useItems();
  if (!c) return null;
  return (
    <div className="mt-3 border-t border-border pt-3">
      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-text-muted">Worth a look before approval</h4>
      {items.length === 0 ? (
        <p className="text-sm text-text-muted">Nothing else found.</p>
      ) : (
        <ul aria-label="Advisory checks" className="space-y-1">
          {items.map((i, n) => (
            <li key={`${i.id}-${n}`} className="flex flex-wrap items-center gap-x-3 text-sm">
              <span className="flex min-w-0 items-start gap-2">
                <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" />
                <span className="text-text">{i.label}</span>
              </span>
              <GapLink item={i} />
            </li>
          ))}
        </ul>
      )}
      <CheckLine />
    </div>
  );
}

/** WP5 slot `renderPreDraft`: a compact warning above Draft report; nothing when there are no gaps. Never blocks. */
export function PreDraftGaps() {
  const c = useReportChecks();
  const items = useItems().filter((i) => i.id !== "judgement" && i.id !== "draft_review");
  if (!c || items.length === 0) return null;
  return (
    <div className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm" role="note" aria-label="Gaps before drafting">
      <p className="font-medium text-warning">The draft will have gaps</p>
      <ul className="mt-1 space-y-0.5">
        {items.slice(0, 4).map((i, n) => (
          <li key={`${i.id}-${n}`} className="flex flex-wrap items-center gap-x-3">
            <span className="text-text">{i.label}</span>
            <GapLink item={i} />
          </li>
        ))}
      </ul>
      {items.length > 4 && <p className="mt-1 text-xs text-text-muted">and {items.length - 4} more in the readiness card.</p>}
    </div>
  );
}
