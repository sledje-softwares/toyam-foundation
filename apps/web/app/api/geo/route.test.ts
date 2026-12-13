import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { geoPayload, signGeoToken } from "@/lib/geo-token";
import { GET } from "./route";

const SECRET = "test-geo-secret-68";
// The token pinned in supabase/tests/68_location_checks.test.sql (pg_temp.vec()).
const PGTAP_TOKEN =
  "eyJ2IjoxLCJhdCI6IjIwMjYtMTItMTFUMTA6MDA6MDAuMDAwWiIsImNvdW50cnkiOiJJTiIsInJlZ2lvbiI6Ik1haGFyYXNodHJhIiwiY2l0eSI6IlB1bmUiLCJsYXQiOjE4LjUyLCJsb24iOjczLjg1LCJvcmciOiJSZWxpYW5jZSBKaW8ifQ.Tc8AEnVRvl34khsbehfc49mf2iikh3YEJ4bst1hGdwc";

describe("signGeoToken", () => {
  it("matches the token the database test verifies", async () => {
    const payload = geoPayload(
      { country: "IN", region: "Maharashtra", city: "Pune", latitude: "18.52", longitude: 73.85, asOrganization: "Reliance Jio" },
      new Date("2026-12-11T10:00:00.000Z"),
    );
    expect(await signGeoToken(SECRET, payload)).toBe(PGTAP_TOKEN);
  });
  it("equals Node's base64url HMAC, unpadded", async () => {
    const payload = geoPayload({ city: "Delhi" }, new Date("2026-01-01T00:00:00Z"));
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    expect(await signGeoToken("s3cret", payload)).toBe(`${body}.${createHmac("sha256", "s3cret").update(body).digest("base64url")}`);
  });
  it("missing values are null", () => {
    expect(geoPayload({}, new Date("2026-01-01T00:00:00Z"))).toEqual({ v: 1, at: "2026-01-01T00:00:00.000Z", country: null, region: null, city: null, lat: null, lon: null, org: null });
  });
});

describe("GET /api/geo", () => {
  const prev = process.env.GEO_TOKEN_SECRET;
  afterEach(() => {
    if (prev === undefined) delete process.env.GEO_TOKEN_SECRET;
    else process.env.GEO_TOKEN_SECRET = prev;
  });
  it("503 geo_disabled without the secret", async () => {
    delete process.env.GEO_TOKEN_SECRET;
    const res = await GET(new Request("http://x/api/geo"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "geo_disabled" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("answers a signed token, no store, no IP", async () => {
    process.env.GEO_TOKEN_SECRET = SECRET;
    const req = Object.assign(new Request("http://x/api/geo", { headers: { "x-forwarded-for": "203.0.113.9" } }), { cf: { country: "IN", city: "Pune" } });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { token } = (await res.json()) as { token: string };
    const [body, sig] = token.split(".");
    expect(sig).toBe(createHmac("sha256", SECRET).update(body).digest("base64url"));
    const payload = JSON.parse(Buffer.from(body, "base64url").toString());
    expect(payload).toMatchObject({ v: 1, country: "IN", city: "Pune", region: null });
    expect(JSON.stringify(payload)).not.toContain("203.0.113.9");
  });
});
