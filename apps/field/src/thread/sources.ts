// Where a thread image is shown from (pure). Order: the on-phone file cache (keyed by the file's SHA-256,
// filled from the phone's own copies and from downloads), then the phone's local copies while the message is
// being sent, then a download through `evidence-view` (caller's JWT; RLS decides, rule 4).
// Thumbnails never load a full-size file from the server; the viewer prefers the 1024 px copy (D73).
//
// Copy widths (D73): photos sent since D73 have 512 px (thumbnails) and 1024 px (viewer) copies; photos
// sent by older app versions have 384 px and 1600 px ones. The app always asks for `w512` / `w1024`;
// evidence-view serves the stand-in when the asked copy is not stored (w512 → w384 → original,
// w1024 → w1600 → original) and says what it served.
//
// Cache keys name the slot that was asked for, not what was served: `<sha256>-w512` is "the thumbnail
// of this file" and `<sha256>-w1024` "its viewer image", whatever the server answered (the bytes are
// checked against the SHA-256 it reports for them). For an older photo that is its 384 / 1600 px copy,
// for a photo without copies its (small) original. That is intended and harmless: copies are set once,
// so the stand-in is exactly what the server would serve again for that photo. Files cached before D73
// keep their names (`-w384`, `-w1600`) and are read as the same slots after the new names, so pictures
// already seen still show offline and are not downloaded again; they are never written any more.
import type { ThreadFile } from './model';

/** What the app asks evidence-view for. */
export type Variant = 'w512' | 'w1024' | 'original';
/** Cache names written before D73 (read only). */
export type LegacyVariant = 'w384' | 'w1600';
export type CacheVariant = Variant | LegacyVariant;
export type Use = 'thumb' | 'full';

export type Source =
  | { type: 'cache'; key: string }
  | { type: 'local'; uri: string }
  | { type: 'remote'; evidenceId: string; variant: Variant; key: string };

/** Largest original the grid downloads when the server has no thumbnail copy (e.g. a small office photo). */
export const THUMB_ORIGINAL_MAX_BYTES = 1_500_000;
/** Largest original the viewer downloads when there is no viewer copy. */
export const FULL_ORIGINAL_MAX_BYTES = 15_000_000;

/** Copy widths that serve each slot: the D73 width first, then the one older app versions made. */
export const THUMB_WIDTHS: readonly number[] = [512, 384];
export const FULL_WIDTHS: readonly number[] = [1024, 1600];

/** Cache file name: `<sha256>-<variant>` (+ ".img"). The variant is the slot that was asked for. */
export function cacheKey(id: string, variant: CacheVariant): string {
  return `${id}-${variant}`;
}

/** The cache slot a copy made on the phone fills (512 → w512, 1024 → w1024; older widths keep their names). */
export function copyVariant(width: number): CacheVariant | null {
  switch (width) {
    case 512: return 'w512';
    case 1024: return 'w1024';
    case 384: return 'w384';
    case 1600: return 'w1600';
    default: return null;
  }
}

const SAFE = /^[0-9a-zA-Z-]+$/;
/** Cache file for a key; null for anything that is not a plain key (never a path from the server). */
export function cacheFileName(key: string): string | null {
  return SAFE.test(key) ? `${key}.img` : null;
}

/** Ordered candidates for one image. The UI takes the first that exists / loads. */
export function sourcePlan(f: Pick<ThreadFile, 'sha256' | 'evidenceId' | 'local' | 'copies' | 'sizeBytes' | 'key'> & { kind?: ThreadFile['kind'] }, use: Use): Source[] {
  const id = f.sha256 ?? f.evidenceId ?? f.key;
  if (f.kind === 'video') return videoFramePlan(f, id);
  const hasThumb = f.copies.some((w) => THUMB_WIDTHS.includes(w));
  const hasFull = f.copies.some((w) => FULL_WIDTHS.includes(w));
  const thumbRemote: Source | null = f.evidenceId
    ? { type: 'remote', evidenceId: f.evidenceId, variant: 'w512', key: cacheKey(id, 'w512') }
    : null;
  const out: Source[] = [];
  if (use === 'thumb') {
    out.push({ type: 'cache', key: cacheKey(id, 'w512') }, { type: 'cache', key: cacheKey(id, 'w384') });
    if (f.local?.w512) out.push({ type: 'local', uri: f.local.w512 });
    if (f.local?.original) out.push({ type: 'local', uri: f.local.original });
    if (f.local?.w1024) out.push({ type: 'local', uri: f.local.w1024 });
    // the server answers w512 with the 384 px copy of an older photo, or with the original when it has no
    // copy: asked for only when that original is small enough for a tile
    if (thumbRemote && (hasThumb || (f.sizeBytes ?? Infinity) <= THUMB_ORIGINAL_MAX_BYTES)) out.push(thumbRemote);
    return out;
  }
  out.push({ type: 'cache', key: cacheKey(id, 'w1024') }, { type: 'cache', key: cacheKey(id, 'w1600') });
  if (f.local?.w1024) out.push({ type: 'local', uri: f.local.w1024 });
  if (f.local?.original) out.push({ type: 'local', uri: f.local.original });
  if (f.evidenceId) {
    // w1024 is answered with the 1600 px copy of an older photo
    if (hasFull) out.push({ type: 'remote', evidenceId: f.evidenceId, variant: 'w1024', key: cacheKey(id, 'w1024') });
    else if ((f.sizeBytes ?? Infinity) <= FULL_ORIGINAL_MAX_BYTES) {
      out.push({ type: 'remote', evidenceId: f.evidenceId, variant: 'original', key: cacheKey(id, 'original') });
    }
  }
  // the thumbnail is better than nothing (offline, or a big original)
  out.push({ type: 'cache', key: cacheKey(id, 'w512') }, { type: 'cache', key: cacheKey(id, 'w384') });
  if (f.local?.w512) out.push({ type: 'local', uri: f.local.w512 });
  if (thumbRemote && hasThumb) out.push(thumbRemote);
  return out;
}

/**
 * D74: a video's tile shows its poster frame only: the cache slot of a 512 px copy, the frame still on the phone, or
 * the server's 512 px copy. Never the video file itself (not an image) and never the server's original fallback.
 */
function videoFramePlan(f: Pick<ThreadFile, 'evidenceId' | 'local' | 'copies'>, id: string): Source[] {
  const out: Source[] = [{ type: 'cache', key: cacheKey(id, 'w512') }];
  if (f.local?.w512) out.push({ type: 'local', uri: f.local.w512 });
  if (f.evidenceId && f.copies.includes(512)) out.push({ type: 'remote', evidenceId: f.evidenceId, variant: 'w512', key: cacheKey(id, 'w512') });
  return out;
}

/** What to show now (`show`: a cached or local file) or the download to start (`fetch`); `from` = the plan entry. */
export type Choice =
  | { show: { type: 'cache'; key: string } | { type: 'local'; uri: string }; fetch: null; from: Source }
  | { show: null; fetch: Extract<Source, { type: 'remote' }>; from: Source };

/**
 * First candidate to try: a cached file, a local file (the image's onError moves on if it is gone), a remote
 * entry whose file is already cached, or a download when online. null = nothing to show (placeholder tile).
 */
export function firstAvailable(plan: readonly Source[], has: (key: string) => boolean, online: boolean): Choice | null {
  for (const s of plan) {
    if (s.type === 'cache' && has(s.key)) return { show: s, fetch: null, from: s };
    if (s.type === 'local') return { show: s, fetch: null, from: s };
    if (s.type === 'remote' && has(s.key)) return { show: { type: 'cache', key: s.key }, fetch: null, from: s };
    if (s.type === 'remote' && online) return { show: null, fetch: s, from: s };
  }
  return null;
}

/** The plan without the entries that failed (a local file that is gone, a download that failed, a bad file). */
export function withoutFailed(plan: readonly Source[], failed: readonly Source[]): Source[] {
  return plan.filter((s) => !failed.some((f) => sameSource(f, s)));
}

export function sameSource(a: Source, b: Source): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'local' && b.type === 'local') return a.uri === b.uri;
  if (a.type === 'cache' && b.type === 'cache') return a.key === b.key;
  if (a.type === 'remote' && b.type === 'remote') return a.evidenceId === b.evidenceId && a.variant === b.variant;
  return false;
}

// ------------------------------------------------------------------ cache size

export interface CacheEntry { name: string; size: number; mtime: number }

/** The cache keeps at most `capBytes`; the oldest files go first. Returns the names to delete. */
export function prunePlan(entries: readonly CacheEntry[], capBytes: number): string[] {
  let total = entries.reduce((n, e) => n + e.size, 0);
  if (total <= capBytes) return [];
  const out: string[] = [];
  for (const e of [...entries].sort((a, b) => a.mtime - b.mtime)) {
    if (total <= capBytes) break;
    out.push(e.name);
    total -= e.size;
  }
  return out;
}

/** evidence-view takes at most 50 ids per call. */
export function batches<T>(ids: readonly T[], size = 50): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
