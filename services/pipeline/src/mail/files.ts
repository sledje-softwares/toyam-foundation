// Mail analysis (D77): which attachments go to the model, in which call. Pure helpers (no node: or npm imports;
// Node type stripping and the Deno edge runner): file kinds and limits, image header sniffing (type and pixel
// size without decoding), base64, SHA-256 (Web Crypto), and the chunk plan.

/** One attachment of the mail on the case, as email_analysis_context() lists it. */
export interface MailFile {
  evidence_id: string;
  evidence_type: string;
  mime_type: string | null;
  size_bytes: number | null;
  storage_backend: string;
  storage_path: string | null;
  sha256: string;
  withdrawn: boolean;
  labels: string[];                    // active label codes (file-name rule, person, earlier model)
}

export interface MailLimits {
  /** Attachment blocks per model call (API: above 20 images every image must be ≤ 2000-3000 px; no resizer here). */
  maxBlocks: number;
  /** Raw bytes of all files in one call (base64 adds a third; the request limit is 32 MB). */
  chunkBytes: number;
  /** One image, raw bytes (~10 MB as base64). */
  maxImageBytes: number;
  /** Longest image side the API takes. */
  maxImagePx: number;
  /** One PDF, raw bytes. */
  maxPdfBytes: number;
}

export const DEFAULT_LIMITS: MailLimits = {
  maxBlocks: 20,
  chunkBytes: 18_000_000,
  maxImageBytes: 7_500_000,
  maxImagePx: 8000,
  maxPdfBytes: 10_000_000,
};

export type FileKind = 'image' | 'pdf';

/** Image types the Messages API takes. */
export const IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/gif', 'image/webp']);

/** What a file is to the model, or why it is not sent (short code, stored as the skip reason). */
export function fileKind(f: MailFile, limits: MailLimits = DEFAULT_LIMITS): { kind: FileKind } | { skip: string } {
  if (f.withdrawn) return { skip: 'withdrawn' };
  if (!f.storage_path) return { skip: 'no_file' };
  const mime = (f.mime_type ?? '').toLowerCase().split(';')[0].trim();
  const size = f.size_bytes ?? 0;
  if (mime === 'application/pdf') {
    if (size > limits.maxPdfBytes || size > limits.chunkBytes) return { skip: 'pdf_too_large' };
    return { kind: 'pdf' };
  }
  if (IMAGE_MIME.has(mime)) {
    if (size > limits.maxImageBytes || size > limits.chunkBytes) return { skip: 'image_too_large' };
    return { kind: 'image' };
  }
  return { skip: 'unsupported_type' };
}

/** A file numbered for the model (1..n over all attachments of the mail, stable across calls). */
export interface PlannedFile {
  n: number;
  file: MailFile;
  kind: FileKind;
  /** true when the file has no active label: the model is asked to label it. */
  label: boolean;
}

export interface Plan {
  /** Model calls still to make, in order; each at most maxBlocks files and chunkBytes bytes. */
  chunks: PlannedFile[][];
  /** Files that will not be sent (not sent before either), with the reason. */
  skipped: Array<{ evidence_id: string; reason: string }>;
  total: number;
}

/**
 * Plan the remaining calls. `done` = files already sent or skipped by earlier calls of this job. Files keep their
 * arrival order and number; chunks are filled greedily in that order.
 */
export function planFiles(files: MailFile[], done: Set<string>, limits: MailLimits = DEFAULT_LIMITS): Plan {
  const chunks: PlannedFile[][] = [];
  const skipped: Plan['skipped'] = [];
  let cur: PlannedFile[] = [];
  let bytes = 0;
  files.forEach((file, i) => {
    if (done.has(file.evidence_id)) return;
    const k = fileKind(file, limits);
    if ('skip' in k) {
      skipped.push({ evidence_id: file.evidence_id, reason: k.skip });
      return;
    }
    const size = file.size_bytes ?? 0;
    if (cur.length >= limits.maxBlocks || (cur.length > 0 && bytes + size > limits.chunkBytes)) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push({ n: i + 1, file, kind: k.kind, label: file.labels.length === 0 });
    bytes += size;
  });
  if (cur.length) chunks.push(cur);
  return { chunks, skipped, total: files.length };
}

// ---------------------------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------------------------

/** Sniffed image type (from the bytes, not the stored MIME type) and pixel size, or null when not an API image. */
export function sniffImage(b: Uint8Array): { mime: string; width: number; height: number } | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { mime: 'image/png', width: be32(b, 16), height: be32(b, 20) };
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { mime: 'image/gif', width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) };
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8 ') return { mime: 'image/webp', width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    if (kind === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { mime: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { mime: 'image/webp', width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = (b[i + 2] << 8) | b[i + 3];
      // SOF0-15 except DHT (C4), JPG (C8), DAC (CC)
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { mime: 'image/jpeg', height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      if (m === 0xda || len < 2) break;
      i += 2 + len;
    }
    return { mime: 'image/jpeg', width: 0, height: 0 };   // a JPEG whose size header was not found: let the API judge
  }
  return null;
}

export function isPdfBytes(b: Uint8Array): boolean {
  return b.length >= 5 && ascii(b, 0, 5) === '%PDF-';
}

function be32(b: Uint8Array, i: number): number {
  return ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
}

function ascii(b: Uint8Array, at: number, len: number): string {
  let s = '';
  for (let i = at; i < at + len && i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** Base64 without Buffer (Deno and Node). */
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + step) as unknown as number[]);
  }
  return btoa(s);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer));
  let h = '';
  for (const x of d) h += x.toString(16).padStart(2, '0');
  return h;
}
