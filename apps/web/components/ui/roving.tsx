"use client";

import { useCallback, useEffect, useRef } from "react";
import { nextRovingIndex, type RovingOrientation } from "@/lib/roving";

export type RovingOptions = {
  /** Items inside the container. Default "[data-roving-item]". */
  itemSelector?: string;
  /** Element inside an item that takes focus (e.g. its link). Default: the item itself, or its [data-roving-target]. */
  targetSelector?: string;
  orientation?: RovingOrientation;
  loop?: boolean;
  /** Single tab stop: only the active item is tabbable (default true). */
  singleTabStop?: boolean;
  /** Enter / Space on an item (default: click its target, which follows a link or presses a button). */
  onActivate?: (item: HTMLElement, index: number) => void;
};

/**
 * Arrow-key focus movement within a list (rows, radio-card lists, section lists). Returns a ref for the container
 * and an onKeyDown to spread on it. ↑/↓ (or ←/→), Home, End; Enter activates.
 *
 *   const { ref, onKeyDown } = useRovingFocus<HTMLUListElement>({ targetSelector: "a" });
 *   <ul ref={ref} onKeyDown={onKeyDown}>{items.map((i) => <li data-roving-item key={i.id}><a href=…>…</a></li>)}</ul>
 */
export function useRovingFocus<T extends HTMLElement = HTMLElement>(opts: RovingOptions = {}) {
  const ref = useRef<T>(null);
  const { itemSelector = "[data-roving-item]", targetSelector, orientation = "vertical", loop = false, singleTabStop = true, onActivate } = opts;

  const targets = useCallback((): HTMLElement[] => {
    const root = ref.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLElement>(itemSelector))
      .filter((it) => it.getClientRects().length > 0)
      .map((it) => (targetSelector ? it.querySelector<HTMLElement>(targetSelector) : it.querySelector<HTMLElement>("[data-roving-target]")) ?? it);
  }, [itemSelector, targetSelector]);

  const setActive = useCallback(
    (list: HTMLElement[], index: number) => {
      if (!singleTabStop) return;
      list.forEach((t, i) => {
        t.tabIndex = i === index ? 0 : -1;
      });
    },
    [singleTabStop],
  );

  // After mount (and when the list changes): one tab stop, on the first item.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const apply = () => {
      const list = targets();
      const current = list.findIndex((t) => t.tabIndex === 0 && t === document.activeElement);
      setActive(list, current >= 0 ? current : 0);
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [targets, setActive]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const list = targets();
      const active = document.activeElement as HTMLElement | null;
      const index = list.findIndex((t) => t === active || t.contains(active));
      if (index < 0) return;
      if ((e.key === "Enter" || e.key === " ") && list[index] === active) {
        if (onActivate) {
          e.preventDefault();
          onActivate(list[index], index);
        }
        return; // links / buttons activate natively
      }
      const next = nextRovingIndex(index, list.length, e.key, orientation, loop);
      if (next === null || next === index) {
        if (next === index) e.preventDefault();
        return;
      }
      e.preventDefault();
      setActive(list, next);
      list[next].focus();
      list[next].scrollIntoView({ block: "nearest" });
    },
    [targets, orientation, loop, onActivate, setActive],
  );

  return { ref, onKeyDown };
}

/**
 * Wraps server-rendered rows (DataTable uses it): items are `[data-roving-item]`, the focused element is each item's
 * `[data-roving-target]` (the row's primary link). ↑/↓/Home/End move, Enter opens the link.
 */
export function RovingRows({ children, className, label }: { children: React.ReactNode; className?: string; label?: string }) {
  const { ref, onKeyDown } = useRovingFocus<HTMLDivElement>();
  return (
    <div ref={ref} onKeyDown={onKeyDown} className={className} aria-label={label} role={label ? "group" : undefined}>
      {children}
    </div>
  );
}
