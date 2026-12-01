// Device OCR of one photo (docs/11 "Device OCR and description"). Pure: the ML Kit call is injected
// (`OcrEngine`; native adapter in ./native.ts), so this runs under vitest.
//
// Reads the original photo in the outbox sandbox (D73; before D73 the 1600 px copy): at most 2048 px
// on the long edge for every photo the app compressed, so the decode stays small, and the best pixels
// the phone has. Never videos / audio / PDFs (a PDF's text layer is read on the server). Best effort:
// any failure returns null and the file is sent as usual.
//
// Orientation: ML Kit's `InputImage.fromFilePath` (vision-common 17.3.0, checked in the bytecode)
// decodes the file and applies its EXIF Orientation (rotations and flips) before reading, and reports
// the width / height of that upright bitmap. So the boxes are in upright pixels even for a small
// picked image kept byte for byte with an EXIF rotation, and `source_width` is that bitmap's long edge
// (the office scales the boxes onto the report copy by its long edge / source_width to mask Aadhaar).
import type { OutboxFile, OutboxOcr } from '../outbox/types';
import { mergeReadings, type NativeOcrResult } from './blocks';
import { describePhoto } from './describe';
import { safeClip } from '../lib/safeText';
import { wantsCopies } from '../capture/copies';

/** Same limits as record_device_ocr (20261119600000, 20261201000000). */
export const OCR_MAX_TEXT = 20_000;
export const OCR_MAX_BLOCKS = 2_000;
export const OCR_MAX_BLOCK_TEXT = 2_000;
/** record_device_ocr accepts a source long edge of 256..8192 px; a smaller image is not worth reading. */
export const OCR_MIN_SOURCE_EDGE = 256;
export const OCR_MAX_SOURCE_EDGE = 8192;

export interface OcrEngine {
  /** e.g. "mlkit-text 16.0.1 + devanagari 16.0.1"; recorded with every result. */
  readonly version: string;
  /** Reads the file at `uri` upright (EXIF orientation applied); width / height of that upright image. */
  recognize(uri: string): Promise<NativeOcrResult>;
}

/** The photos OCR reads: the images that get copies (same decodable types), from their original. */
export const ocrReads = (f: Pick<OutboxFile, 'evidence_type' | 'mime_type'>): boolean =>
  wantsCopies(f.mime_type, f.evidence_type);

/** Long edge of the upright image ML Kit read, or null when it is not a usable source_width. */
export function sourceEdge(r: Pick<NativeOcrResult, 'width' | 'height'>): number | null {
  const w = typeof r.width === 'number' && Number.isFinite(r.width) ? Math.round(r.width) : 0;
  const h = typeof r.height === 'number' && Number.isFinite(r.height) ? Math.round(r.height) : 0;
  const edge = Math.max(w, h);
  return edge >= OCR_MIN_SOURCE_EDGE && edge <= OCR_MAX_SOURCE_EDGE ? edge : null;
}

export async function readPhoto(engine: OcrEngine, f: OutboxFile, categoryName: string | null): Promise<OutboxOcr | null> {
  if (!ocrReads(f)) return null;
  let raw: NativeOcrResult;
  try {
    raw = await engine.recognize(f.local_path);
  } catch {
    return null;
  }
  try {
    const sourceWidth = sourceEdge(raw);
    if (sourceWidth === null) return null; // tiny (or unknown size): nothing worth sending
    const read = mergeReadings(raw);
    const blocks = read.blocks.slice(0, OCR_MAX_BLOCKS).map((b) => ({ ...b, text: safeClip(b.text, OCR_MAX_BLOCK_TEXT) }));
    const description = describePhoto({ categoryName, lines: blocks.map((b) => b.text), coverage: read.coverage });
    return {
      engine_version: engine.version.slice(0, 100),
      lang: read.lang,
      text: safeClip(read.text, OCR_MAX_TEXT),
      blocks,
      mean_confidence: read.mean_confidence,
      description,
      source_width: sourceWidth,
      attempts: 0,
    };
  } catch {
    return null;
  }
}
