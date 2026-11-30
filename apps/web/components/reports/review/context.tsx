"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { pendingReview, reviewCountsBySection, type UnreviewedItem } from "@/lib/report-review";
import { toast } from "@/components/ui";

export type MarkReviewedAction = (input: { case_id: string; case_ref: string; field_keys: string[] }) => Promise<{ error: string | null; count: number }>;

type Ctx = {
  /** The office may mark boxes reviewed (editable report, action passed). */
  editable: boolean;
  /** Boxes still "AI draft · not reviewed", in template order (server list minus the ones marked here). */
  items: UnreviewedItem[];
  keys: ReadonlySet<string>;
  bySection: Record<string, number>;
  isUnreviewed: (fieldKey: string) => boolean;
  item: (fieldKey: string) => UnreviewedItem | null;
  /** Optimistic: the boxes drop their marker at once; on failure they come back with an error toast. */
  markReviewed: (fieldKeys: string[]) => Promise<boolean>;
};

const ReviewCtx = createContext<Ctx | null>(null);

/** null outside the provider (no D71 markers then). */
export function useAiReview(): Ctx | null {
  return useContext(ReviewCtx);
}

/**
 * D71 review state of one report page: which boxes hold AI draft text the office has not checked yet. Mounted around
 * the approval card and the workspace, so the gap line, the Generate / approval warnings, the section list and the
 * boxes count the same list. Reviewed marks are optimistic and kept for the page session; the server list (read on
 * every refresh) stays the truth.
 */
export function AiReviewProvider({
  caseId,
  caseRef,
  editable,
  items: serverItems,
  markAction,
  children,
}: {
  caseId: string;
  caseRef: string;
  editable: boolean;
  items: UnreviewedItem[];
  markAction: MarkReviewedAction | null;
  children: React.ReactNode;
}) {
  const [reviewedHere, setReviewedHere] = useState<ReadonlySet<string>>(() => new Set());
  const items = useMemo(() => pendingReview(serverItems, reviewedHere), [serverItems, reviewedHere]);
  const keys = useMemo(() => new Set(items.map((i) => i.fieldKey)), [items]);
  const byKey = useMemo(() => new Map(items.map((i) => [i.fieldKey, i])), [items]);
  const bySection = useMemo(() => reviewCountsBySection(items), [items]);

  const markReviewed = useCallback(
    async (fieldKeys: string[]) => {
      const ks = fieldKeys.filter((k) => keys.has(k));
      if (!markAction || !ks.length) return false;
      setReviewedHere((s) => new Set([...s, ...ks]));
      let r: { error: string | null; count: number };
      try {
        r = await markAction({ case_id: caseId, case_ref: caseRef, field_keys: ks });
      } catch {
        r = { error: "Not marked. Check your connection and try again.", count: 0 };
      }
      if (r.error) {
        setReviewedHere((s) => {
          const n = new Set(s);
          for (const k of ks) n.delete(k);
          return n;
        });
        toast({ kind: "error", message: r.error });
        return false;
      }
      return true;
    },
    [keys, markAction, caseId, caseRef],
  );

  const value = useMemo<Ctx>(
    () => ({
      editable: editable && !!markAction,
      items,
      keys,
      bySection,
      isUnreviewed: (k) => keys.has(k),
      item: (k) => byKey.get(k) ?? null,
      markReviewed,
    }),
    [editable, markAction, items, keys, bySection, byKey, markReviewed],
  );
  return <ReviewCtx.Provider value={value}>{children}</ReviewCtx.Provider>;
}
