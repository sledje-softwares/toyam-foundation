/** Arrow-key movement inside a list (pure; the hook is components/ui/roving.tsx). */

export type RovingOrientation = "vertical" | "horizontal" | "both";

/**
 * Index that `key` moves to from `current` in a list of `count` items, or null when the key is not a movement
 * key for this orientation. `loop` wraps at the ends; Home / End always go to the first / last item.
 */
export function nextRovingIndex(
  current: number,
  count: number,
  key: string,
  orientation: RovingOrientation = "vertical",
  loop = false,
): number | null {
  if (count <= 0) return null;
  const prevKeys = orientation === "vertical" ? ["ArrowUp"] : orientation === "horizontal" ? ["ArrowLeft"] : ["ArrowUp", "ArrowLeft"];
  const nextKeys = orientation === "vertical" ? ["ArrowDown"] : orientation === "horizontal" ? ["ArrowRight"] : ["ArrowDown", "ArrowRight"];
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const from = current < 0 ? -1 : Math.min(current, count - 1);
  if (prevKeys.includes(key)) {
    if (from <= 0) return loop ? count - 1 : 0;
    return from - 1;
  }
  if (nextKeys.includes(key)) {
    if (from >= count - 1) return loop ? 0 : count - 1;
    return from + 1;
  }
  return null;
}
