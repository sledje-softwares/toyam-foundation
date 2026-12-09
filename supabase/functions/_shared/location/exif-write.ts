// D79: write a small EXIF block (GPS + capture time + Orientation 1) into a JPEG the field app made (the 512 / 1024 px
// copies). No dependencies (a hand-written TIFF writer instead of an npm package): runs in Hermes, Node and Deno.
//
// Copies are already upright pixels (the platform decoder applied the source's orientation), so Orientation is
// written as 1: a viewer must not rotate them again. Any EXIF APP1 already in the JPEG is replaced; other segments
// (JFIF APP0, quantisation tables, image data) are kept byte for byte.

export interface ExifStamp {
  /** Signed decimal degrees; both or neither. */
  latitude?: number | null;
  longitude?: number | null;
  /** Capture instant (ISO); written as local time of `offsetMin` with OffsetTimeOriginal. */
  capturedAt?: string | null;
  /** Minutes east of UTC for DateTimeOriginal (330 = IST). */
  offsetMin?: number;
}

const enc = (s: string): number[] => [...s].map((c) => c.charCodeAt(0) & 0x7f);
const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** "YYYY:MM:DD HH:MM:SS" and "+05:30" for an instant in a zone, or null. */
export function exifLocalTime(iso: string | null | undefined, offsetMin: number): { dateTime: string; offset: string } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + offsetMin * 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const a = Math.abs(offsetMin);
  return {
    dateTime: `${d.getUTCFullYear()}:${pad(d.getUTCMonth() + 1)}:${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    offset: `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`,
  };
}

interface Tag {
  tag: number;
  type: number; // 1 BYTE, 2 ASCII, 3 SHORT, 4 LONG, 5 RATIONAL
  count: number;
  /** Value bytes (little-endian), or a pointer filled in later. */
  bytes: number[];
}

const u16 = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff];
const u32 = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const asciiTag = (tag: number, s: string): Tag => {
  const b = [...enc(s), 0];
  return { tag, type: 2, count: b.length, bytes: b };
};

/** Degrees → three rationals (deg/1, min/1, sec·1000/1000). */
function dms(value: number): number[] {
  const a = Math.abs(value);
  const deg = Math.floor(a);
  const minF = (a - deg) * 60;
  const min = Math.floor(minF);
  const sec = Math.round((minF - min) * 60 * 1000);
  return [...u32(deg), ...u32(1), ...u32(min), ...u32(1), ...u32(sec), ...u32(1000)];
}

/** One IFD at `start` (offset from the TIFF header): entries, next-IFD 0, then the values that do not fit inline. */
function ifdBytes(tags: Tag[], start: number): number[] {
  const sorted = [...tags].sort((a, b) => a.tag - b.tag);
  const head: number[] = [...u16(sorted.length)];
  const data: number[] = [];
  const dataStart = start + 2 + sorted.length * 12 + 4;
  for (const t of sorted) {
    head.push(...u16(t.tag), ...u16(t.type), ...u32(t.count));
    if (t.bytes.length <= 4) {
      head.push(...t.bytes, ...new Array(4 - t.bytes.length).fill(0));
    } else {
      head.push(...u32(dataStart + data.length));
      data.push(...t.bytes);
      if (data.length % 2) data.push(0); // word alignment
    }
  }
  head.push(...u32(0));
  return [...head, ...data];
}

const ifdSize = (tags: Tag[]): number => ifdBytes(tags, 0).length;

const validCoords = (lat: unknown, lon: unknown): lat is number =>
  typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)
  && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

/** The APP1 segment (marker, length, "Exif\0\0", little-endian TIFF) for a stamp. */
export function exifApp1(stamp: ExifStamp): Uint8Array {
  const time = exifLocalTime(stamp.capturedAt ?? null, stamp.offsetMin ?? 330);
  const exifTags: Tag[] = time ? [asciiTag(0x9003, time.dateTime), asciiTag(0x9011, time.offset)] : [];
  const gpsTags: Tag[] = [];
  if (validCoords(stamp.latitude, stamp.longitude)) {
    const lat = stamp.latitude as number;
    const lon = stamp.longitude as number;
    gpsTags.push(
      { tag: 0x0000, type: 1, count: 4, bytes: [2, 3, 0, 0] },
      asciiTag(0x0001, lat < 0 ? 'S' : 'N'),
      { tag: 0x0002, type: 5, count: 3, bytes: dms(lat) },
      asciiTag(0x0003, lon < 0 ? 'W' : 'E'),
      { tag: 0x0004, type: 5, count: 3, bytes: dms(lon) },
    );
  }
  const ifd0: Tag[] = [{ tag: 0x0112, type: 3, count: 1, bytes: u16(1) }]; // Orientation: upright pixels
  if (exifTags.length) ifd0.push({ tag: 0x8769, type: 4, count: 1, bytes: u32(0) });
  if (gpsTags.length) ifd0.push({ tag: 0x8825, type: 4, count: 1, bytes: u32(0) });
  // layout: header (8) | IFD0 | Exif IFD | GPS IFD
  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0);
  const gpsAt = exifAt + (exifTags.length ? ifdSize(exifTags) : 0);
  for (const t of ifd0) {
    if (t.tag === 0x8769) t.bytes = u32(exifAt);
    if (t.tag === 0x8825) t.bytes = u32(gpsAt);
  }
  const tiff = [
    0x49, 0x49, 0x2a, 0x00, ...u32(ifd0At),
    ...ifdBytes(ifd0, ifd0At),
    ...(exifTags.length ? ifdBytes(exifTags, exifAt) : []),
    ...(gpsTags.length ? ifdBytes(gpsTags, gpsAt) : []),
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, (len >>> 8) & 0xff, len & 0xff, ...body]);
}

/**
 * The JPEG with `app1` as its only EXIF segment: after SOI and a JFIF APP0 when there is one; any existing
 * EXIF APP1 is dropped. Returns null for something that is not a JPEG (the caller keeps the copy as it is).
 */
export function withExif(jpeg: Uint8Array, app1: Uint8Array): Uint8Array | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  const kept: Uint8Array[] = [];
  let p = 2;
  let insertAt = 0; // index in `kept` after which APP1 goes
  for (;;) {
    if (p + 4 > jpeg.length || jpeg[p] !== 0xff) return null;
    const marker = jpeg[p + 1]!;
    if (marker === 0xda) break; // start of scan: the rest is copied as is
    const len = (jpeg[p + 2]! << 8) | jpeg[p + 3]!;
    if (len < 2 || p + 2 + len > jpeg.length) return null;
    const seg = jpeg.subarray(p, p + 2 + len);
    const isExif = marker === 0xe1 && len >= 8 && seg[4] === 0x45 && seg[5] === 0x78 && seg[6] === 0x69 && seg[7] === 0x66;
    if (!isExif) {
      kept.push(seg);
      if (marker === 0xe0 && kept.length === 1) insertAt = 1;
    }
    p += 2 + len;
  }
  const parts = [jpeg.subarray(0, 2), ...kept.slice(0, insertAt), app1, ...kept.slice(insertAt), jpeg.subarray(p)];
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}
