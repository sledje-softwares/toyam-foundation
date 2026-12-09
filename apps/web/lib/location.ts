/**
 * D79: the location line of a file ("26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32") from its evidence
 * columns. The rules live in the shared module (the field app uses the same one); this only adapts the row.
 */
import { isMissingColumn } from "./evidence-item";
import { locationLine, mapsUrl } from "@shared/location/line.ts";

export interface EvidenceLocation {
  /** The line as shown; "No location · …" for phone files without coordinates. */
  text: string;
  /** Google Maps search for the coordinates (opened only on a click), null without coordinates. */
  mapsHref: string | null;
}

export interface LocationColumns {
  capture_source?: string | null;
  evidence_type?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  capture_place?: string | null;
  capture_time_source?: string | null;
  device_captured_at?: string | null;
  media_info?: unknown;
}

export function evidenceLocation(r: LocationColumns): EvidenceLocation | null {
  const media = r.media_info && typeof r.media_info === "object" && !Array.isArray(r.media_info) ? (r.media_info as Record<string, unknown>) : null;
  const text = locationLine({
    capture_source: r.capture_source ?? null,
    evidence_type: r.evidence_type ?? null,
    latitude: r.latitude ?? null,
    longitude: r.longitude ?? null,
    capture_place: r.capture_place ?? null,
    capture_time_source: r.capture_time_source ?? null,
    device_captured_at: r.device_captured_at ?? null,
    media_recorded_at: typeof media?.recorded_at === "string" ? media.recorded_at : null,
  });
  return text ? { text, mapsHref: mapsUrl(r.latitude, r.longitude) } : null;
}

/**
 * D79: `capture_place` / `capture_time_source` arrive with 20261208100000. Loaders that select them retry once without
 * them when PostgREST names one as missing (a web deployed before the migration), so pages never fail on deploy order.
 */
const CAPTURE_COLUMNS = " capture_place, capture_time_source,";
export function missingCaptureColumns(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return isMissingColumn(error, "capture_place") || isMissingColumn(error, "capture_time_source");
}
export function withoutCaptureColumns<T extends string>(cols: T): T {
  return cols.replace(CAPTURE_COLUMNS, "") as T;
}
