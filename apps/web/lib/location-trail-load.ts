/** D89: reads for /tracks with the signed-in staff user's client (RLS decides which points come back). */
import type { createClient } from "@/lib/supabase/server";
import { missingRpc, type TrailPerson, type TrailPoint, type TrailRange } from "@/lib/location-trail";

type Client = Awaited<ReturnType<typeof createClient>>;

/** "missing": the D89 migration is not on this database yet (deploy order is free); "error": the read failed. */
export type Loaded<T> = T | "missing" | "error";

/** FEs whose points the signed-in staff user may see (RLS decides), on-duty first. */
export async function loadTrailPeople(supabase: Client): Promise<Loaded<TrailPerson[]>> {
  const { data, error } = await supabase.rpc("location_trail_people");
  if (error) return missingRpc(error) ? "missing" : "error";
  return (data ?? []).map((r) => ({
    profile_id: r.profile_id,
    full_name: r.full_name,
    region: r.region ?? null,
    on_duty: Boolean(r.on_duty),
    last_point_at: r.last_point_at ?? null,
    last_kind: r.last_kind ?? null,
  }));
}

/** The FE's points in the window (at most 5 000, in time order). */
export async function loadTrail(supabase: Client, profileId: string, range: TrailRange): Promise<Loaded<TrailPoint[]>> {
  const { data, error } = await supabase.rpc("location_trail", { p_profile_id: profileId, p_from: range.from, p_to: range.to });
  if (error) return missingRpc(error) ? "missing" : "error";
  return (data ?? []).map((r) => ({
    id: r.id,
    kind: r.kind,
    recorded_at: r.recorded_at,
    received_at: r.received_at,
    // the generated types say number; event points carry null
    lat: (r.lat as number | null) ?? null,
    lon: (r.lon as number | null) ?? null,
    accuracy_m: (r.accuracy_m as number | null) ?? null,
    mocked: (r.mocked as boolean | null) ?? null,
    battery_pct: (r.battery_pct as number | null) ?? null,
    received_late: Boolean(r.received_late),
  }));
}
