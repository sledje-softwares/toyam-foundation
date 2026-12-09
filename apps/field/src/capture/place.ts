// D79: place names and EXIF locations for the location line (pure; the native pieces are injected).
import { cleanPlace } from '../../../../supabase/functions/_shared/location/line.ts';
import { dmsToDegrees, type ExifLocation } from '../../../../supabase/functions/_shared/location/exif.ts';
import type { Gps } from '../outbox/types';

/** The fields of expo-location's LocationGeocodedAddress the name is made from. */
export interface GeocodedAddress {
  name?: string | null;
  district?: string | null;
  subregion?: string | null;
  city?: string | null;
  region?: string | null;
}

/**
 * "Hazratganj, Lucknow": the locality (district) and the city; the sub-region (district of the state) when there
 * is no city, the state when there is nothing else. Names repeated by the geocoder are dropped. Null when empty.
 */
export function placeFromAddress(a: GeocodedAddress | null | undefined): string | null {
  if (!a) return null;
  const parts: string[] = [];
  const add = (v: string | null | undefined) => {
    const s = cleanPlace(v);
    if (s && !parts.some((p) => p.toLowerCase() === s.toLowerCase())) parts.push(s);
  };
  add(a.district);
  add(a.city ?? a.subregion);
  if (parts.length === 0) add(a.region);
  return parts.length ? cleanPlace(parts.slice(0, 2).join(', ')) : null;
}

/**
 * A place lookup with a per-location cache (~110 m: 3 decimals) and a time limit; never throws. geocode is
 * expo-location's reverseGeocodeAsync (Android Geocoder; needs the network).
 */
export function makePlaceLookup(
  geocode: (c: { latitude: number; longitude: number }) => Promise<GeocodedAddress[]>,
  timeoutMs: number,
): (latitude: number, longitude: number) => Promise<string | null> {
  const cache = new Map<string, string>();
  return async (latitude, longitude) => {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const key = latitude.toFixed(3) + ',' + longitude.toFixed(3);
    const hit = cache.get(key);
    if (hit) return hit;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        geocode({ latitude, longitude }),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
      ]);
      const place = res && res.length > 0 ? placeFromAddress(res[0]) : null;
      if (place) cache.set(key, place);
      return place;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const [a, b] = v.trim().split('/');
  const n = Number(a);
  const d = b === undefined ? 1 : Number(b);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return null;
  return n / d;
};

/** One coordinate from a picker EXIF value: a decimal number, "26.84", "26/1,50/1,4812/100" or [26, 50, 48.12]. */
const coord = (v: unknown, ref: unknown, max: number): number | null => {
  const r = typeof ref === 'string' ? ref : null;
  const n = num(v);
  if (n !== null) {
    if (Math.abs(n) > max) return null;
    return r ? dmsToDegrees([Math.abs(n)], r, max) : n;
  }
  const parts = Array.isArray(v) ? v.map(num) : typeof v === 'string' ? v.split(',').map(num) : [];
  if (parts.length === 0 || parts.some((x) => x === null)) return null;
  return dmsToDegrees(parts as number[], r, max);
};

/** GPS from an image picker EXIF object (expo-image-picker exif), or null (missing, unreadable, 0,0). */
export function gpsFromExifTags(exif: Record<string, unknown> | null | undefined): Gps | null {
  if (!exif) return null;
  const lat = coord(exif.GPSLatitude, exif.GPSLatitudeRef, 90);
  const lon = coord(exif.GPSLongitude, exif.GPSLongitudeRef, 180);
  if (lat === null || lon === null || (lat === 0 && lon === 0)) return null;
  return { latitude: lat, longitude: lon, accuracy_m: null };
}

/**
 * The picker's EXIF topped up from the file's own bytes (the share sheet and the document picker give none):
 * a date read from the file fills DateTimeOriginal / OffsetTimeOriginal when the picker had no date. Also the GPS:
 * the picker's, else the file's.
 */
export function mergeFileExif(
  picker: Record<string, unknown> | null | undefined,
  file: ExifLocation | null,
): { exif: Record<string, unknown> | null; gps: Gps | null } {
  const base: Record<string, unknown> = { ...(picker ?? {}) };
  const hasDate = ['DateTimeOriginal', 'DateTimeDigitized', 'DateTime'].some((k) => typeof base[k] === 'string' && (base[k] as string).trim());
  if (!hasDate && file?.dateTime) {
    base.DateTimeOriginal = file.dateTime;
    if (file.offset) base.OffsetTimeOriginal = file.offset;
  }
  let gps = gpsFromExifTags(picker);
  if (!gps && file && file.latitude !== null && file.longitude !== null) {
    gps = { latitude: file.latitude, longitude: file.longitude, accuracy_m: null };
  }
  return { exif: Object.keys(base).length ? base : null, gps };
}
