// Shrunk copies of every image the app sends (D51). Pure planning; the native pieces (image decoder,
// hashing, sandbox files) are injected through `CopyEngine`, so this runs under vitest.
//
// For each image (D73): a JPEG at 1024 px (reports, the phone's viewer) and one at 512 px (labelling,
// thumbnails) on the long edge of an original of at most 2048 px, quality 0.8, never enlarged (an
// image smaller than the target keeps its own size), upright. The platform's bitmap encoder writes no metadata;
// D79 then writes a small EXIF block into each copy (GPS of the file, its known capture time, Orientation 1 because
// the pixels are already upright) before it is hashed, so the copies keep the location line. Copies are a
// rebuildable cache, not evidence: any failure drops that copy silently and the report uses the
// original. The server never decodes images.
import type { CopyWidth, Gps, OutboxCopy } from '../outbox/types';
import { knownCaptureTime } from '../../../../supabase/functions/_shared/location/line.ts';
import { exifApp1 } from '../../../../supabase/functions/_shared/location/exif-write.ts';
import { MB, normaliseMime } from './limits';

/** Longest edge in pixels, largest first (D73; 1600 / 384 before). */
export const COPY_WIDTHS: readonly CopyWidth[] = [1024, 512];
export const COPY_QUALITY = 0.8;
/** Same cap as the evidence-upload function (MAX_DERIVATIVE_BYTES). */
export const COPY_MAX_BYTES = 3 * MB;
/** Sources that get copies (what the manipulator decodes). PDFs, video and audio get none. */
export const COPY_SOURCE_MIMES: readonly string[] = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'];

export const wantsCopies = (mime: string, evidenceType: string): boolean =>
  evidenceType === 'photo' && COPY_SOURCE_MIMES.includes(normaliseMime(mime));

/** Resize action for a target long edge; null = keep the size (never enlarges). */
export function copyResize(width: number, height: number, edge: number): { width: number } | { height: number } | null {
  if (!(width > 0 && height > 0)) return null; // unknown size: keep it, never guess an enlargement
  if (Math.max(width, height) <= edge) return null;
  return width >= height ? { width: edge } : { height: edge };
}

/** An image already decoded (upright) by the platform; `save` re-encodes it as JPEG without metadata. */
export interface OpenedImage {
  /** Upright pixel size of the source. */
  width: number;
  height: number;
  save(resize: { width: number } | { height: number } | null, quality: number): Promise<{ uri: string; width: number; height: number }>;
}

export interface CopyEngine {
  open(uri: string): Promise<OpenedImage>;
  /** SHA-256 hex of a file on disk. */
  sha256(uri: string): Promise<string>;
  /** Size in bytes of a file on disk. */
  fileSize(uri: string): Promise<number>;
  /** Move a temp file into the outbox sandbox under `name`; returns its sandbox URI. */
  adopt(uri: string, name: string): Promise<string>;
  /** Delete a file (idempotent, never throws for a missing file). */
  remove(uri: string): Promise<void>;
  /** D79: replace the EXIF of a JPEG on disk with this APP1 segment (left out = copies go without EXIF). */
  stampExif?(uri: string, app1: Uint8Array): Promise<void>;
}

/** What a copy's EXIF is made from (an OutboxFile has all of it; older items may lack the D79 fields). */
export interface CopySource {
  local_path: string;
  mime_type: string;
  evidence_type: string;
  capture_source?: string;
  gps?: Gps | null;
  device_captured_at?: string;
  capture_time_source?: string;
}

/** D79: the EXIF block written into both copies: GPS and the capture time when it is known (IST), Orientation 1. */
export function copyExif(source: CopySource): Uint8Array {
  const capturedAt = knownCaptureTime({
    capture_source: source.capture_source ?? null, evidence_type: source.evidence_type,
    capture_time_source: source.capture_time_source ?? null, device_captured_at: source.device_captured_at ?? null,
  });
  return exifApp1({ latitude: source.gps?.latitude ?? null, longitude: source.gps?.longitude ?? null, capturedAt, offsetMin: 330 });
}

const positive = (n: number): boolean => Number.isInteger(n) && n > 0;

/**
 * Make both copies of one image in the sandbox. Never throws: a copy that cannot be made is left out
 * (a failure of `open` leaves both out). `fileId` only names the files.
 */
export async function makeCopies(engine: CopyEngine, source: CopySource, fileId: string): Promise<OutboxCopy[]> {
  if (!wantsCopies(source.mime_type, source.evidence_type)) return [];
  let img: OpenedImage;
  try {
    img = await engine.open(source.local_path);
  } catch {
    return [];
  }
  const out: OutboxCopy[] = [];
  const app1 = copyExif(source);
  for (const edge of COPY_WIDTHS) {
    let tmp: string | null = null;
    try {
      const saved = await img.save(copyResize(img.width, img.height, edge), COPY_QUALITY);
      tmp = saved.uri;
      if (engine.stampExif) await engine.stampExif(saved.uri, app1).catch(() => {}); // unstamped copy still usable
      const size = await engine.fileSize(saved.uri);
      if (!positive(size) || size > COPY_MAX_BYTES || !positive(saved.width) || !positive(saved.height)) continue;
      const sha256 = await engine.sha256(saved.uri); // the bytes that will be uploaded
      const local = await engine.adopt(saved.uri, `copy-${fileId}-w${edge}.jpg`);
      out.push({ width: edge, local_path: local, sha256, size_bytes: size, pixel_width: saved.width, pixel_height: saved.height, storage_path: null, attempts: 0 });
    } catch {
      // dropped silently: the report falls back to the original
    } finally {
      if (tmp) await engine.remove(tmp).catch(() => {});
    }
  }
  return out;
}
