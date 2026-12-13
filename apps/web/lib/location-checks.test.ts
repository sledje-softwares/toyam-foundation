import { describe, expect, it } from "vitest";
import { farText, flagsSummary, hasLocationFlag, loadLocationChecks, toLocationCheck, networkPlace } from "./location-checks";

const row = (o: Record<string, unknown> = {}) => ({
  evidence_id: "e1", location_mocked: false, network_far: false, network_city: null, network_region: null, network_country: null, network_distance_km: null, ...o,
});

describe("flagsSummary", () => {
  it("is null when both counts are 0", () => expect(flagsSummary({ mocked: 0, far: 0 })).toBeNull());
  it("plural and singular", () => {
    expect(flagsSummary({ mocked: 3, far: 1 })).toBe("⚠ 3 files with a fake location · 1 file with its network location far away");
    expect(flagsSummary({ mocked: 1, far: 0 })).toBe("⚠ 1 file with a fake location");
    expect(flagsSummary({ mocked: 0, far: 2 })).toBe("⚠ 2 files with its network location far away");
  });
});

describe("toLocationCheck / farText", () => {
  it("a clean row is no check", () => {
    expect(toLocationCheck(row())).toBeNull();
    expect(hasLocationFlag({ locationCheck: null })).toBe(false);
  });
  it("far text names the place and rounds the distance", () => {
    const c = toLocationCheck(row({ network_far: true, network_city: "Pune", network_region: "Maharashtra", network_distance_km: 640.4 }))!;
    expect(c.distanceKm).toBe(640);
    expect(farText(c)).toBe(
      "At the time of the photo the phone's internet connection was in Pune, Maharashtra, about 640 km from the photo's location. Mobile network locations are often approximate: treat this as a hint.",
    );
    expect(hasLocationFlag({ locationCheck: c })).toBe(true);
  });
  it("falls back to the country, then to an unknown place", () => {
    expect(networkPlace({ city: null, region: null, country: "US" })).toBe("US");
    expect(networkPlace({ city: null, region: null, country: null })).toBe("an unknown place");
  });
});

type Res = { data: unknown; error: { code?: string; message: string } | null };
function client(rows: Res, flags: Res) {
  const q = { select: () => q, eq: () => q, limit: () => Promise.resolve(rows) };
  return { from: () => q, rpc: () => Promise.resolve(flags) } as never;
}

describe("loadLocationChecks", () => {
  it("reads rows and takes the first flags row", async () => {
    const r = await loadLocationChecks(
      client({ data: [row({ location_mocked: true }), row({ evidence_id: "e2" })], error: null }, { data: [{ mocked_count: 1, far_count: 0, mocked_evidence_ids: ["e1"], far_evidence_ids: [] }], error: null }),
      "c1",
    );
    expect([...r.checks.keys()]).toEqual(["e1"]);
    expect(r.flags).toEqual({ mocked: 1, far: 0 });
  });
  it("retries without: a missing table / function gives no checks and zero counts", async () => {
    const missing = { code: "42P01", message: 'relation "evidence_location_checks" does not exist' };
    const r = await loadLocationChecks(client({ data: null, error: missing }, { data: null, error: { code: "PGRST202", message: "Could not find the function" } }), "c1");
    expect(r.checks.size).toBe(0);
    expect(r.flags).toEqual({ mocked: 0, far: 0 });
  });
});
