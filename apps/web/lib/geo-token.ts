/**
 * D88: the signed network token of GET /api/geo. token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret,
 * base64url(JSON payload))), unpadded, as Node's `digest('base64url')` (the database checks the same bytes, see
 * supabase/tests/68_location_checks.test.sql). Web Crypto only, so it runs on the Worker.
 */
export interface GeoPayload {
  v: 1;
  at: string;
  country: string | null;
  region: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  org: string | null;
}

/** Cloudflare's request geo (`request.cf`); coordinates arrive as strings on some runtimes. */
export interface CfGeo {
  country?: unknown;
  region?: unknown;
  city?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  asOrganization?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The payload for a request. No IP address, nothing but the network's place and operator. Key order is fixed. */
export function geoPayload(cf: CfGeo | null | undefined, now: Date = new Date()): GeoPayload {
  return {
    v: 1,
    at: now.toISOString(),
    country: str(cf?.country),
    region: str(cf?.region),
    city: str(cf?.city),
    lat: num(cf?.latitude),
    lon: num(cf?.longitude),
    org: str(cf?.asOrganization),
  };
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function signGeoToken(secret: string, payload: GeoPayload): Promise<string> {
  const enc = new TextEncoder();
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}
