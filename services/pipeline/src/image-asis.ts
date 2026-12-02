// Sending an original image as is (D76, edge function path, no resizer): read its pixel size from the header and
// drop the metadata blocks that can carry personal data (EXIF with GPS, XMP, IPTC, comments, PNG text chunks)
// without decoding the pixels. Pure byte work, no imports: runs in Node and Deno.
//
// The EXIF orientation goes with the EXIF block, so a sideways original may reach the model sideways (labels are
// still fine; the field app's own copies are upright and are always preferred). Unknown or malformed structure ->
// null, and the caller skips the file rather than send metadata it could not remove.

/** Image types a provider takes as is (Anthropic: jpeg, png, gif, webp). */
export const AS_IS_MIME = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

/** Anthropic refuses images above 8000 px on either side. */
export const MAX_AS_IS_PX = 8000;

/** Default cap for an original sent as is: 7.5 MB raw is ~10 MB base64, the API's per-image limit. */
export const DEFAULT_AS_IS_MAX_BYTES = 7.5 * 1024 * 1024;

export interface Dimensions { width: number; height: number }

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u24le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + ((b[o + 3] << 24) >>> 0);
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(b: Uint8Array): boolean {
  return b.length >= 33 && PNG_SIG.every((v, i) => b[i] === v);
}
function isJpeg(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8;
}
function isGif(b: Uint8Array): boolean {
  return b.length >= 10 && ascii(b, 0, 4) === 'GIF8';
}
function isWebp(b: Uint8Array): boolean {
  return b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP';
}

/** JPEG markers without a length field. */
function standalone(m: number): boolean {
  return m === 0x01 || (m >= 0xd0 && m <= 0xd9);
}
/** Start-of-frame markers (C4 DHT, C8 JPG, CC DAC are not frames). */
function isSof(m: number): boolean {
  return m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
}

/** Width and height from the file header, or null when the type is unknown or the header is malformed. */
export function imageDimensions(b: Uint8Array): Dimensions | null {
  if (isPng(b)) return ascii(b, 12, 4) === 'IHDR' ? { width: u32be(b, 16), height: u32be(b, 20) } : null;
  if (isGif(b)) return { width: u16le(b, 6), height: u16le(b, 8) };
  if (isWebp(b)) {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    if (kind === 'VP8L') {
      const b1 = b[22], b2 = b[23], b3 = b[24];
      return { width: 1 + (((b1 & 0x3f) << 8) | b[21]), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (kind === 'VP8X') return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
    return null;
  }
  if (isJpeg(b)) {
    let o = 2;
    while (o + 4 <= b.length) {
      if (b[o] !== 0xff) return null;
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }                     // fill byte
      if (standalone(m)) { o += 2; continue; }
      if (m === 0xda) return null;                            // start of scan before any frame header
      const len = u16be(b, o + 2);
      if (len < 2 || o + 2 + len > b.length) return null;
      if (isSof(m)) return len >= 7 ? { height: u16be(b, o + 5), width: u16be(b, o + 7) } : null;
      o += 2 + len;
    }
    return null;
  }
  return null;
}

// JPEG segments dropped: APP1 (EXIF incl. GPS, XMP), APP13 (IPTC / Photoshop), COM (comments). Kept: APP0 (JFIF),
// APP2 (ICC colour profile), APP14 (Adobe colour transform) and everything the decoder needs.
const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]);
// PNG chunks dropped: EXIF, text (may hold a location, author, comments), time.
const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);
// WebP chunks dropped (the VP8X flags are cleared to match).
const WEBP_DROP = new Set(['EXIF', 'XMP ']);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let o = 2;
  while (o + 2 <= b.length) {
    if (b[o] !== 0xff) return null;
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (standalone(m)) {
      parts.push(b.subarray(o, o + 2));
      o += 2;
      if (m === 0xd9) return concat(parts);
      continue;
    }
    if (o + 4 > b.length) return null;
    const len = u16be(b, o + 2);
    if (len < 2 || o + 2 + len > b.length) return null;
    if (m === 0xda) {                                         // start of scan: the rest is image data
      parts.push(b.subarray(o));
      return concat(parts);
    }
    if (!JPEG_DROP.has(m)) parts.push(b.subarray(o, o + 2 + len));
    o += 2 + len;
  }
  return null;
}

function stripPng(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let o = 8;
  while (o + 12 <= b.length) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, 4);
    const end = o + 12 + len;
    if (end > b.length) break;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(o, end));
    o = end;
    if (type === 'IEND') break;
  }
  return concat(parts);
}

function stripWebp(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let o = 12;
  let vp8x: Uint8Array | null = null;
  while (o + 8 <= b.length) {
    const type = ascii(b, o, 4);
    const len = u32le(b, o + 4);
    const end = o + 8 + len + (len & 1);
    if (o + 8 + len > b.length) return null;
    if (!WEBP_DROP.has(type)) {
      const chunk = b.slice(o, Math.min(end, b.length));
      if (type === 'VP8X') vp8x = chunk;
      parts.push(chunk);
    }
    o = end;
  }
  if (vp8x) vp8x[8] &= ~(0x08 | 0x04);                     // EXIF and XMP flags off
  const body = concat(parts);
  const head = new Uint8Array(12);
  head.set(b.subarray(0, 12));
  const size = body.byteLength + 4;
  head[4] = size & 0xff; head[5] = (size >> 8) & 0xff; head[6] = (size >> 16) & 0xff; head[7] = (size >>> 24) & 0xff;
  return concat([head, body]);
}

/** The image without its metadata blocks (GIF has none worth removing). Null when the structure is not understood. */
export function stripImageMetadata(b: Uint8Array): Uint8Array | null {
  if (isJpeg(b)) return stripJpeg(b);
  if (isPng(b)) return stripPng(b);
  if (isWebp(b)) return stripWebp(b);
  if (isGif(b)) return b;
  return null;
}

/** MIME type from the magic bytes (the recorded mime_type is the uploader's word). */
export function sniffImageMime(b: Uint8Array): string | null {
  if (isJpeg(b)) return 'image/jpeg';
  if (isPng(b)) return 'image/png';
  if (isGif(b)) return 'image/gif';
  if (isWebp(b)) return 'image/webp';
  return null;
}
