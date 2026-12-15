/**
 * D85 masking of the Aadhaar annexure: whether the automatic boxes are enough, and the boxes a reviewer drags on the
 * photo (in its displayed size) turned into the photo's own pixels. Pure, unit-tested.
 */
import type { Box } from "@shared/report/aadhaar.ts";

/**
 * "ok" when the photo can go into the agreement: the reviewer drew a box, or automatic masking found a number and
 * placed at least as many as it could not. "none_found" / "not_placed" stop the build ("Mask the Aadhaar number:
 * automatic masking found no number") and the reviewer draws the box.
 */
export function maskVerdict(o: { found: number; rects: number; mapped: number; unmapped: number; manual: number }): "ok" | "none_found" | "not_placed" {
  if (o.manual > 0) return "ok";
  if (o.found === 0) return "none_found";
  if (o.rects === 0 || o.unmapped > o.mapped) return "not_placed";
  return "ok";
}

/**
 * A rectangle dragged on the shown image (CSS pixels, from corner a to corner b in any direction) → whole pixels of
 * the photo, clipped to it. null when it is too small to cover anything (under 4 px either way on the photo).
 */
export function dragToBox(
  a: { x: number; y: number },
  b: { x: number; y: number },
  shown: { width: number; height: number },
  natural: { width: number; height: number },
): Box | null {
  if (!(shown.width > 0 && shown.height > 0 && natural.width > 0 && natural.height > 0)) return null;
  const sx = natural.width / shown.width;
  const sy = natural.height / shown.height;
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const x0 = Math.floor(clamp(Math.min(a.x, b.x) * sx, natural.width));
  const y0 = Math.floor(clamp(Math.min(a.y, b.y) * sy, natural.height));
  const x1 = Math.ceil(clamp(Math.max(a.x, b.x) * sx, natural.width));
  const y1 = Math.ceil(clamp(Math.max(a.y, b.y) * sy, natural.height));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
