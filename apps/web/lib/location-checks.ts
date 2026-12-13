/**
 * D88: fake-GPS / network checks of camera files (table evidence_location_checks, RPC case_location_flags), staff only.
 * Loaders read them separately and treat a missing table / function as "no checks" (deploy order is free).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

export interface LocationCheck {
  mocked: boolean;
  networkFar: boolean;
  city: string | null;
  region: string | null;
  country: string | null;
  distanceKm: number | null;
}

export interface LocationFlags {
  mocked: number;
  far: number;
}

type CheckRow = Database["public"]["Tables"]["evidence_location_checks"]["Row"];

export function toLocationCheck(r: Pick<CheckRow, "location_mocked" | "network_far" | "network_city" | "network_region" | "network_country" | "network_distance_km">): LocationCheck | null {
  if (!r.location_mocked && !r.network_far) return null; // a row with nothing to warn about shows nothing
  const km = r.network_distance_km;
  return {
    mocked: r.location_mocked,
    networkFar: r.network_far,
    city: r.network_city,
    region: r.network_region,
    country: r.network_country,
    distanceKm: km === null || km === undefined || !Number.isFinite(Number(km)) ? null : Math.round(Number(km)),
  };
}

export const hasLocationFlag = (f: { locationCheck?: LocationCheck | null }) => Boolean(f.locationCheck && (f.locationCheck.mocked || f.locationCheck.networkFar));

/** "Pune, Maharashtra" (or the country when there is no city), "an unknown place" when nothing is known. */
export function networkPlace(c: Pick<LocationCheck, "city" | "region" | "country">): string {
  const parts = [c.city, c.region].filter((p): p is string => Boolean(p));
  if (parts.length) return parts.join(", ");
  return c.country ?? "an unknown place";
}

export const MOCKED_TITLE = "Fake location";
export const MOCKED_TEXT = "The phone reported that this location came from a fake-GPS (mock location) app.";
export const FAR_TITLE = "Network location far away";

export function farText(c: LocationCheck): string {
  const away = c.distanceKm !== null ? `, about ${c.distanceKm.toLocaleString("en-IN")} km from the photo's location` : ", far from the photo's location";
  return `At the time of the photo the phone's internet connection was in ${networkPlace(c)}${away}. Mobile network locations are often approximate: treat this as a hint.`;
}

/** "⚠ 3 files with a fake location · 1 file with its network location far away"; null when both are 0. */
export function flagsSummary(f: LocationFlags): string | null {
  const parts: string[] = [];
  if (f.mocked > 0) parts.push(`${f.mocked} ${f.mocked === 1 ? "file" : "files"} with a fake location`);
  if (f.far > 0) parts.push(`${f.far} ${f.far === 1 ? "file" : "files"} with its network location far away`);
  return parts.length ? `⚠ ${parts.join(" · ")}` : null;
}

/**
 * The case's check rows (by evidence id) and the flag counts. Both reads fail soft: a missing table / function (web
 * deployed before the migration) or any error gives no checks. Files not in use are left to the RPC's own counting.
 */
export async function loadLocationChecks(
  supabase: SupabaseClient<Database>,
  caseId: string,
): Promise<{ checks: Map<string, LocationCheck>; flags: LocationFlags }> {
  const checks = new Map<string, LocationCheck>();
  const [rows, flags] = await Promise.all([
    supabase
      .from("evidence_location_checks")
      .select("evidence_id, location_mocked, network_far, network_city, network_region, network_country, network_distance_km")
      .eq("case_id", caseId)
      .limit(5000),
    supabase.rpc("case_location_flags", { p_case_id: caseId }),
  ]);
  if (!rows.error) {
    for (const r of rows.data ?? []) {
      const c = toLocationCheck(r);
      if (c) checks.set(r.evidence_id, c);
    }
  }
  const row = !flags.error && Array.isArray(flags.data) ? flags.data[0] : null;
  return { checks, flags: { mocked: row?.mocked_count ?? 0, far: row?.far_count ?? 0 } };
}
