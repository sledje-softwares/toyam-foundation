// D79: the location line shown under every file's AI description (office web and field app).
//
//   26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32
//
// Pure, no dependencies: runs in Deno, Node type stripping, the browser and Hermes (no Intl time zones:
// IST is a fixed +05:30, India has no daylight saving). The field app keeps a copy in
// apps/field/src/ui-logic/locationLine.ts; apps/field/src/ui-logic/locationLine.test.ts keeps the two in sync.
//
// Rules (docs/07 D79):
//   - coordinates to 4 decimals; (0, 0) and out-of-range values count as no location (Android redacts
//     a gallery file's GPS to zeros when the app may not read it);
//   - the place is what the phone's geocoder named at capture time (evidence.capture_place), if any;
//   - the time is the capture time in IST, shown only when it is known (camera shutter or the file's own
//     EXIF / video creation time), never a file's modification time or the upload time;
//   - phone files without coordinates say "No location" (+ the time when known);
//   - insurer mail attachments show a line only when their own EXIF had GPS.

export const IST_OFFSET_MIN = 330;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
export const NO_LOCATION = 'No location';
export const SEP = ' · ';
/** Longest place name stored / shown (evidence_capture_place_check). */
export const MAX_PLACE = 160;

/** Where evidence.device_captured_at came from (evidence.capture_time_source, D79). */
export type CaptureTimeSource = 'shutter' | 'exif' | 'file' | 'received';

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** "26.8467, 80.9462", or null for missing, out-of-range or (0, 0) coordinates. */
export function formatCoords(latitude: unknown, longitude: unknown): string | null {
  if (!finite(latitude) || !finite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** "07 Dec 2026, 14:32" in IST, or null for a missing / unreadable time. */
export function formatIstStamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + IST_OFFSET_MIN * 60_000);
  return `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Place as shown: control characters and runs of spaces collapsed, trimmed, at most MAX_PLACE; null when empty. */
export function cleanPlace(place: unknown): string | null {
  if (typeof place !== 'string') return null;
  // deno-lint-ignore no-control-regex
  const s = place.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length <= MAX_PLACE ? s : s.slice(0, MAX_PLACE).trim();
}

/** The evidence columns the line is made from (any of them may be missing on older rows / older APKs). */
export interface LocationRow {
  capture_source?: string | null;
  evidence_type?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  capture_place?: string | null;
  capture_time_source?: string | null;
  device_captured_at?: string | null;
  /** D74: a video's own creation time (evidence.media_info.recorded_at). */
  media_recorded_at?: string | null;
}

/**
 * The capture time to show, or null when it is not known. Camera files carry the shutter time; picked and
 * shared files only an EXIF time (older APKs did not say where the time came from: not shown); a video its
 * own creation time; an insurer attachment the EXIF time the server read with its GPS.
 */
export function knownCaptureTime(r: LocationRow): string | null {
  const src = r.capture_time_source ?? null;
  if (src === 'shutter' || src === 'exif') return r.device_captured_at ?? null;
  if (r.evidence_type === 'video' && r.media_recorded_at) return r.media_recorded_at;
  if (src === null && r.capture_source === 'camera') return r.device_captured_at ?? null;
  return null;
}

export interface LocationParts {
  /** "lat, lon" or null. */
  coords: string | null;
  place: string | null;
  time: string | null;
}

/**
 * The parts of the line, or null when no line is shown (an insurer attachment without GPS; a note; a PDF the server
 * compiled from photos (D83), which has no capture place or time of its own: its pages carry theirs).
 * `coords === null` on a returned value means "No location".
 */
export function locationParts(r: LocationRow): LocationParts | null {
  if (r.evidence_type === 'note' || r.capture_source === 'compiled_pdf') return null;
  const coords = formatCoords(r.latitude, r.longitude);
  const insurer = r.capture_source === 'email_attachment';
  if (insurer && !coords) return null;
  // a place without coordinates is never shown (it would have no source)
  const place = coords ? cleanPlace(r.capture_place) : null;
  return { coords, place, time: formatIstStamp(knownCaptureTime(r)) };
}

/** The whole line ("lat, lon · place · time", "No location · time"), or null when none is shown. */
export function locationLine(r: LocationRow): string | null {
  const p = locationParts(r);
  if (!p) return null;
  return [p.coords ?? NO_LOCATION, p.place, p.time].filter((x): x is string => !!x).join(SEP);
}

/** Google Maps link for the coordinates (opened by staff from the viewer), or null. */
export function mapsUrl(latitude: unknown, longitude: unknown): string | null {
  if (!formatCoords(latitude, longitude)) return null;
  return `https://www.google.com/maps/search/?api=1&query=${(latitude as number).toFixed(6)},${(longitude as number).toFixed(6)}`;
}
