// D79: read the GPS position and the capture time from a JPEG's own EXIF (no dependencies; Deno, Node, Hermes).
//
// Used by the intake function for insurer mail attachments and by the field app for gallery / shared files whose
// picker gave no EXIF. Reads only the first APP1 "Exif" segment: IFD0 → GPS IFD (tags 1–4) and Exif IFD
// (DateTimeOriginal, OffsetTimeOriginal, DateTimeDigitized), IFD0 DateTime as the last resort. Never throws:
// anything malformed gives null fields.

export interface ExifLocation {
  /** Signed decimal degrees, null when the file has no usable GPS (missing, out of range or 0, 0). */
  latitude: number | null;
  longitude: number | null;
  /** "YYYY:MM:DD HH:MM:SS" as written (no zone), DateTimeOriginal → DateTimeDigitized → DateTime. */
  dateTime: string | null;
  /** "+05:30" style, when the file says (OffsetTimeOriginal / OffsetTime). */
  offset: string | null;
}

const EMPTY: ExifLocation = { latitude: null, longitude: null, dateTime: null, offset: null };

/** How many bytes of a file to read for its EXIF (APP1 is at most 64 KB and comes first). */
export const EXIF_HEAD_BYTES = 128 * 1024;

class View {
  b: Uint8Array;
  le: boolean;
  base: number;
  constructor(b: Uint8Array, base: number, le: boolean) {
    this.b = b;
    this.base = base;
    this.le = le;
  }
  ok(off: number, n: number): boolean {
    return off >= 0 && this.base + off + n <= this.b.length;
  }
  u16(off: number): number {
    const p = this.base + off;
    return this.le ? this.b[p]! | (this.b[p + 1]! << 8) : (this.b[p]! << 8) | this.b[p + 1]!;
  }
  u32(off: number): number {
    const p = this.base + off;
    return this.le
      ? (this.b[p]! | (this.b[p + 1]! << 8) | (this.b[p + 2]! << 16)) + this.b[p + 3]! * 0x1000000
      : this.b[p]! * 0x1000000 + ((this.b[p + 1]! << 16) | (this.b[p + 2]! << 8) | this.b[p + 3]!);
  }
}

interface Entry {
  type: number;
  count: number;
  /** Offset (from the TIFF header) of the value bytes. */
  at: number;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function readIfd(v: View, off: number): Map<number, Entry> {
  const out = new Map<number, Entry>();
  if (!v.ok(off, 2)) return out;
  const n = v.u16(off);
  if (n > 500) return out;
  for (let i = 0; i < n; i++) {
    const e = off + 2 + i * 12;
    if (!v.ok(e, 12)) break;
    const tag = v.u16(e);
    const type = v.u16(e + 2);
    const count = v.u32(e + 4);
    const size = (TYPE_SIZE[type] ?? 0) * count;
    if (size === 0 || count > 65535) continue;
    const at = size <= 4 ? e + 8 : v.u32(e + 8);
    if (!v.ok(at, size)) continue;
    out.set(tag, { type, count, at });
  }
  return out;
}

function ascii(v: View, e: Entry | undefined): string | null {
  if (!e || e.type !== 2) return null;
  let s = '';
  for (let i = 0; i < e.count; i++) {
    const c = v.b[v.base + e.at + i]!;
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  s = s.trim();
  return s ? s : null;
}

function rationals(v: View, e: Entry | undefined): number[] | null {
  if (!e || (e.type !== 5 && e.type !== 10) || e.count < 1) return null;
  const out: number[] = [];
  for (let i = 0; i < Math.min(e.count, 3); i++) {
    let num = v.u32(e.at + i * 8);
    let den = v.u32(e.at + i * 8 + 4);
    if (e.type === 10) {
      num = num | 0;
      den = den | 0;
    }
    if (den === 0) return null;
    out.push(num / den);
  }
  return out;
}

function pointer(v: View, e: Entry | undefined): number | null {
  if (!e || (e.type !== 4 && e.type !== 3) || e.count !== 1) return null;
  return e.type === 4 ? v.u32(e.at) : v.u16(e.at);
}

/** Degrees / minutes / seconds and an N/S/E/W reference → signed decimal degrees (null when unusable). */
export function dmsToDegrees(dms: readonly number[] | null, ref: string | null, max: number): number | null {
  if (!dms || dms.length === 0 || dms.some((x) => !Number.isFinite(x) || x < 0)) return null;
  const deg = dms[0]! + (dms[1] ?? 0) / 60 + (dms[2] ?? 0) / 3600;
  if (deg > max) return null;
  const r = (ref ?? '').trim().toUpperCase();
  return r === 'S' || r === 'W' ? -deg : deg;
}

const EXIF_TIME = /^\d{4}:\d{2}:\d{2}[ T]\d{2}:\d{2}:\d{2}/;
const OFFSET = /^[+-]\d{2}:?\d{2}$/;

/** Start of the TIFF header inside a JPEG's EXIF APP1 segment, or -1. */
export function findExifTiff(jpeg: Uint8Array): number {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return -1;
  let p = 2;
  while (p + 4 <= jpeg.length) {
    if (jpeg[p] !== 0xff) return -1;
    const marker = jpeg[p + 1]!;
    if (marker === 0xff) { p++; continue; }
    if (marker === 0xda || marker === 0xd9) return -1; // image data: no EXIF before it
    const len = (jpeg[p + 2]! << 8) | jpeg[p + 3]!;
    if (len < 2) return -1;
    if (marker === 0xe1 && len >= 14 && p + 10 <= jpeg.length
        && jpeg[p + 4] === 0x45 && jpeg[p + 5] === 0x78 && jpeg[p + 6] === 0x69 && jpeg[p + 7] === 0x66
        && jpeg[p + 8] === 0 && jpeg[p + 9] === 0) {
      return p + 10;
    }
    p += 2 + len;
  }
  return -1;
}

/** GPS and capture time from a JPEG (the whole file or its first EXIF_HEAD_BYTES). */
export function readJpegExifLocation(jpeg: Uint8Array): ExifLocation {
  try {
    const tiff = findExifTiff(jpeg);
    if (tiff < 0 || tiff + 8 > jpeg.length) return EMPTY;
    const order = String.fromCharCode(jpeg[tiff]!, jpeg[tiff + 1]!);
    if (order !== 'II' && order !== 'MM') return EMPTY;
    const v = new View(jpeg, tiff, order === 'II');
    if (v.u16(2) !== 42) return EMPTY;
    const ifd0 = readIfd(v, v.u32(4));
    let latitude: number | null = null;
    let longitude: number | null = null;
    const gpsAt = pointer(v, ifd0.get(0x8825));
    if (gpsAt !== null) {
      const gps = readIfd(v, gpsAt);
      latitude = dmsToDegrees(rationals(v, gps.get(2)), ascii(v, gps.get(1)), 90);
      longitude = dmsToDegrees(rationals(v, gps.get(4)), ascii(v, gps.get(3)), 180);
      if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) {
        latitude = null;
        longitude = null;
      }
    }
    let dateTime: string | null = null;
    let offset: string | null = null;
    const exifAt = pointer(v, ifd0.get(0x8769));
    if (exifAt !== null) {
      const ex = readIfd(v, exifAt);
      const original = ascii(v, ex.get(0x9003));
      const digitized = ascii(v, ex.get(0x9004));
      if (original && EXIF_TIME.test(original)) {
        dateTime = original;
        offset = ascii(v, ex.get(0x9011));
      } else if (digitized && EXIF_TIME.test(digitized)) {
        dateTime = digitized;
        offset = ascii(v, ex.get(0x9012));
      }
      offset ??= ascii(v, ex.get(0x9010));
    }
    if (!dateTime) {
      const dt = ascii(v, ifd0.get(0x0132));
      if (dt && EXIF_TIME.test(dt)) dateTime = dt;
    }
    if (offset && !OFFSET.test(offset)) offset = null;
    return { latitude, longitude, dateTime, offset };
  } catch {
    return EMPTY;
  }
}

/**
 * An EXIF "YYYY:MM:DD HH:MM:SS" stamp as an ISO instant. EXIF has no zone: `offset` when the file gives one,
 * else `defaultOffsetMin` (IST, +330, for insurer files; the phone's own zone in the field app). Null when
 * unreadable or implausible (before 2000 or more than a day after `nowMs`).
 */
export function exifTimeToIso(value: string | null, offset: string | null, defaultOffsetMin: number, nowMs: number): string | null {
  const m = value?.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const om = offset?.match(/^([+-])(\d{2}):?(\d{2})$/);
  const off = om ? (om[1] === '-' ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3])) : defaultOffsetMin;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s) - off * 60_000;
  if (!(ms > Date.UTC(2000, 0, 1)) || ms > nowMs + 86_400_000) return null;
  return new Date(ms).toISOString();
}

/** What record_attachment_location() takes for one insurer attachment. */
export interface AttachmentLocation {
  sha256: string;
  latitude: number;
  longitude: number;
  /** ISO, or null when the EXIF had no usable date. */
  takenAt: string | null;
}

const JPEG_MIME = /^image\/(jpe?g|pjpeg)$/i;

/**
 * D79: the EXIF location of an insurer attachment (JPEG only; insurer times without a zone are read as IST), or
 * null when the file has no GPS. A position without a time is still returned.
 */
export function attachmentLocation(sha256: string, mime: string | null | undefined, bytes: Uint8Array, nowMs: number): AttachmentLocation | null {
  if (!JPEG_MIME.test(mime ?? '') || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  const r = readJpegExifLocation(bytes.subarray(0, EXIF_HEAD_BYTES));
  if (r.latitude === null || r.longitude === null) return null;
  return { sha256, latitude: r.latitude, longitude: r.longitude, takenAt: exifTimeToIso(r.dateTime, r.offset, 330, nowMs) };
}
