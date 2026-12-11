// D86 recordings: the timeline of a recording and the crop rules (pure, tested in timeline.test.ts).
//
// A recording is its parts laid end to end by part number: part n starts at the sum of the lengths of parts 1..n-1
// (the sub-second gaps between parts are ignored, docs/23 §1). A crop is a range [start_ms, end_ms) on that timeline.
// The rules mirror private.recording_crops_problem (supabase/migrations/20261210110000_recordings.sql) so the phone
// refuses what the server would refuse, before anything is queued:
//   1..20 crops, sorted by start, no overlap (touching is fine), each 1 s .. 10 min, inside the recording,
//   name <= 80 characters after trimming / collapsing spaces (or none), checklist item of the recording's task (or none).

export const CROP_MIN_MS = 1_000;
export const CROP_MAX_MS = 10 * 60_000;
export const CROPS_MAX = 20;
export const CROP_NAME_MAX = 80;

/** One crop as set_recording_crops takes it (and recording_crops.crops stores it). */
export interface Crop {
  start_ms: number;
  end_ms: number;
  name: string | null;
  checklist_item_id: string | null;
}

export interface TimelinePart {
  part: number;
  duration_ms: number;
}

export interface PlacedPart extends TimelinePart {
  start_ms: number;
}

/** Parts in part order with their start on the timeline. Duplicate part numbers keep the first. */
export function placeParts<T extends TimelinePart>(parts: readonly T[]): (T & { start_ms: number })[] {
  const seen = new Set<number>();
  const sorted = [...parts].sort((a, b) => a.part - b.part).filter((p) => !seen.has(p.part) && (seen.add(p.part), true));
  let at = 0;
  return sorted.map((p) => {
    const placed = { ...p, start_ms: at };
    at += Math.max(0, p.duration_ms);
    return placed;
  });
}

export const totalMs = (parts: readonly TimelinePart[]): number => parts.reduce((n, p) => n + Math.max(0, p.duration_ms), 0);

/** True when the parts are exactly 1..n (the server accepts crops only then: recording_incomplete otherwise). */
export function partsComplete(parts: readonly Pick<TimelinePart, 'part'>[]): boolean {
  const nums = [...new Set(parts.map((p) => p.part))].sort((a, b) => a - b);
  return nums.length > 0 && nums.every((n, i) => n === i + 1);
}

/** Which part plays at `ms` and where inside it. Past the end: the last part at its end. */
export function locate<T extends PlacedPart>(placed: readonly T[], ms: number): { index: number; offset_ms: number } | null {
  if (placed.length === 0) return null;
  const t = Math.max(0, ms);
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i]!;
    if (t < p.start_ms + p.duration_ms) return { index: i, offset_ms: Math.max(0, t - p.start_ms) };
  }
  const last = placed[placed.length - 1]!;
  return { index: placed.length - 1, offset_ms: last.duration_ms };
}

/** Parts a range touches (overlapping, not just touching), in order. */
export function partsInRange<T extends PlacedPart>(placed: readonly T[], start: number, end: number): T[] {
  return placed.filter((p) => start < p.start_ms + p.duration_ms && end > p.start_ms);
}

/**
 * The parts the server keeps in use after a save (docs/23 §3): a part inside at least one crop stays (partly cut parts
 * too), a part outside every crop is hidden at once (cropped_out_at). Returns the part numbers outside every crop.
 */
export function partsOutsideCrops(placed: readonly PlacedPart[], crops: readonly Pick<Crop, 'start_ms' | 'end_ms'>[]): number[] {
  return placed.filter((p) => !crops.some((c) => c.start_ms < p.start_ms + p.duration_ms && c.end_ms > p.start_ms)).map((p) => p.part);
}

export const cropLength = (c: Pick<Crop, 'start_ms' | 'end_ms'>): number => Math.max(0, c.end_ms - c.start_ms);
export const keptMs = (crops: readonly Pick<Crop, 'start_ms' | 'end_ms'>[]): number => crops.reduce((n, c) => n + cropLength(c), 0);

/** Name as the server stores it: spaces collapsed and trimmed, empty -> null. */
export function normaliseCropName(name: string | null | undefined): string | null {
  const t = (name ?? '').replace(/\s+/g, ' ').trim();
  return t === '' ? null : t;
}

/** Postgres counts characters as code points. */
const codePoints = (s: string): number => [...s].length;

/** Crops sorted by start (then end): the order the server wants and the list shows. */
export function sortCrops<T extends Pick<Crop, 'start_ms' | 'end_ms'>>(crops: readonly T[]): T[] {
  return [...crops].sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
}

export type CropProblemCode =
  | 'crops_count' | 'crops_invalid' | 'crops_overlap' | 'crop_too_short' | 'crop_too_long' | 'crop_outside_recording'
  | 'crop_name_too_long' | 'crop_item_not_on_task';

export interface CropProblem {
  code: CropProblemCode;
  /** 1-based crop number in time order, null for a list-wide problem. */
  crop: number | null;
  text: string;
}

/**
 * The first problem of a crop list for a recording of `total` ms (null = the server would accept it). The list is
 * checked in time order (as it will be sent: sortCrops). `itemIds` = checklist items of the recording's task; null =
 * not known on the phone (the server checks).
 */
export function cropsProblem(crops: readonly Crop[], total: number, itemIds: ReadonlySet<string> | null = null): CropProblem | null {
  if (crops.length < 1 || crops.length > CROPS_MAX) {
    return { code: 'crops_count', crop: null, text: crops.length < 1 ? 'Mark at least one crop.' : `At most ${CROPS_MAX} crops.` };
  }
  const list = sortCrops(crops);
  let prevEnd = -1;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    const n = i + 1;
    if (!Number.isInteger(c.start_ms) || !Number.isInteger(c.end_ms) || c.start_ms < 0) {
      return { code: 'crops_invalid', crop: n, text: `Crop ${n} has no valid start and end.` };
    }
    const len = c.end_ms - c.start_ms;
    if (len < CROP_MIN_MS) return { code: 'crop_too_short', crop: n, text: `Crop ${n} is shorter than 1 second.` };
    if (len > CROP_MAX_MS) return { code: 'crop_too_long', crop: n, text: `Crop ${n} is longer than 10 minutes. Split it in two.` };
    if (c.end_ms > total) return { code: 'crop_outside_recording', crop: n, text: `Crop ${n} ends after the end of the recording.` };
    if (c.start_ms < prevEnd) return { code: 'crops_overlap', crop: n, text: `Crop ${n} overlaps crop ${n - 1}.` };
    const name = normaliseCropName(c.name);
    if (name !== null && codePoints(name) > CROP_NAME_MAX) {
      return { code: 'crop_name_too_long', crop: n, text: `The name of crop ${n} is longer than ${CROP_NAME_MAX} characters.` };
    }
    if (name !== null && /[\u0000-\u001f\u007f-\u009f]/.test(name)) return { code: 'crops_invalid', crop: n, text: `The name of crop ${n} has characters that cannot be saved.` };
    if (c.checklist_item_id && itemIds && !itemIds.has(c.checklist_item_id)) {
      return { code: 'crop_item_not_on_task', crop: n, text: `The checklist item of crop ${n} is not on this task.` };
    }
    prevEnd = c.end_ms;
  }
  return null;
}

/** The list as it is sent: sorted, whole ms, names normalised, ids lower case, exactly the four keys. */
export function cropsForServer(crops: readonly Crop[]): Crop[] {
  return sortCrops(crops).map((c) => ({
    start_ms: Math.round(c.start_ms),
    end_ms: Math.round(c.end_ms),
    name: normaliseCropName(c.name),
    checklist_item_id: c.checklist_item_id ? c.checklist_item_id.toLowerCase() : null,
  }));
}

/** recording_crops.crops as read from the server (jsonb): the valid entries only. */
export function parseCrops(v: unknown): Crop[] | null {
  if (!Array.isArray(v)) return null;
  const out: Crop[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const s = Number(o.start_ms);
    const e = Number(o.end_ms);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    out.push({
      start_ms: s, end_ms: e,
      name: typeof o.name === 'string' ? normaliseCropName(o.name) : null,
      checklist_item_id: typeof o.checklist_item_id === 'string' ? o.checklist_item_id : null,
    });
  }
  return sortCrops(out);
}

// ------------------------------------------------------------------ editing (crop screen)

/**
 * The crop being marked: "Start here" sets `start_ms`; "End here" closes it into a crop. A crop marked backwards
 * (End before Start) is turned around.
 */
export interface Marking {
  start_ms: number;
}

export type EditResult = { ok: true; crops: Crop[]; index: number } | { ok: false; text: string };

/**
 * Close the crop being marked at `endMs` and add it to the list (sorted). Refused (with the reason) when it would be
 * shorter than 1 s, longer than 10 min, or overlap a crop already in the list; the list is unchanged then.
 */
export function addCrop(crops: readonly Crop[], marking: Marking, endMs: number, total: number, checklistItemId: string | null): EditResult {
  const a = Math.round(Math.max(0, Math.min(total, marking.start_ms)));
  const b = Math.round(Math.max(0, Math.min(total, endMs)));
  const crop: Crop = { start_ms: Math.min(a, b), end_ms: Math.max(a, b), name: null, checklist_item_id: checklistItemId };
  if (crops.length >= CROPS_MAX) return { ok: false, text: `At most ${CROPS_MAX} crops.` };
  if (cropLength(crop) < CROP_MIN_MS) return { ok: false, text: 'A crop must be at least 1 second. Play on a little, then tap End here.' };
  if (cropLength(crop) > CROP_MAX_MS) return { ok: false, text: 'A crop can be at most 10 minutes. End it earlier and start a new one.' };
  const clash = crops.findIndex((c) => crop.start_ms < c.end_ms && crop.end_ms > c.start_ms);
  if (clash >= 0) return { ok: false, text: `This overlaps crop ${sortCrops(crops).indexOf(crops[clash]!) + 1}. Crops cannot overlap.` };
  const next = sortCrops([...crops, crop]);
  return { ok: true, crops: next, index: next.indexOf(crop) };
}

/** Move one edge of crop `index` by `deltaMs` (the ±1 s buttons), kept inside the recording and its neighbours. */
export function nudgeCrop(crops: readonly Crop[], index: number, edge: 'start' | 'end', deltaMs: number, total: number): EditResult {
  const list = sortCrops(crops);
  const c = list[index];
  if (!c) return { ok: false, text: 'That crop is gone.' };
  const prevEnd = index > 0 ? list[index - 1]!.end_ms : 0;
  const nextStart = index < list.length - 1 ? list[index + 1]!.start_ms : total;
  let { start_ms: s, end_ms: e } = c;
  if (edge === 'start') s = Math.max(prevEnd, Math.min(e - CROP_MIN_MS, s + deltaMs));
  else e = Math.min(nextStart, Math.max(s + CROP_MIN_MS, e + deltaMs));
  if (e - s > CROP_MAX_MS) return { ok: false, text: 'A crop can be at most 10 minutes.' };
  if (s < 0 || e > total || e - s < CROP_MIN_MS) return { ok: false, text: 'The crop cannot move further.' };
  const moved = { ...c, start_ms: Math.round(s), end_ms: Math.round(e) };
  const next = list.map((x, i) => (i === index ? moved : x));
  return { ok: true, crops: next, index };
}

export function removeCrop(crops: readonly Crop[], index: number): Crop[] {
  return sortCrops(crops).filter((_, i) => i !== index);
}

export function renameCrop(crops: readonly Crop[], index: number, name: string): Crop[] {
  return sortCrops(crops).map((c, i) => (i === index ? { ...c, name: name.slice(0, CROP_NAME_MAX * 2) } : c));
}

export function setCropItem(crops: readonly Crop[], index: number, itemId: string | null): Crop[] {
  return sortCrops(crops).map((c, i) => (i === index ? { ...c, checklist_item_id: itemId } : c));
}

/** True when two lists are the same crops (what Save would send equals what is saved: nothing to save). */
export function sameCrops(a: readonly Crop[] | null, b: readonly Crop[] | null): boolean {
  if (!a || !b) return a === b;
  const x = cropsForServer(a);
  const y = cropsForServer(b);
  return x.length === y.length && x.every((c, i) => {
    const d = y[i]!;
    return c.start_ms === d.start_ms && c.end_ms === d.end_ms && c.name === d.name && c.checklist_item_id === d.checklist_item_id;
  });
}

// ------------------------------------------------------------------ text

/** "0:07", "1:27", "1:02:03" (timeline positions and lengths; never negative). */
export function clock(ms: number): string {
  const t = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const s = t % 60;
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

/** "Crop 2" or its name. */
export const cropTitle = (c: Pick<Crop, 'name'>, index: number): string => normaliseCropName(c.name) ?? `Crop ${index + 1}`;

/** "2:13 – 3:40 · 1:27" */
export const cropRangeText = (c: Pick<Crop, 'start_ms' | 'end_ms'>): string => `${clock(c.start_ms)} – ${clock(c.end_ms)} · ${clock(cropLength(c))}`;

/** "2 crops · 4:10 kept of 7:45" */
export function keptLine(crops: readonly Pick<Crop, 'start_ms' | 'end_ms'>[], total: number): string {
  const n = crops.length;
  return `${n} ${n === 1 ? 'crop' : 'crops'} · ${clock(keptMs(crops))} kept of ${clock(total)}`;
}
