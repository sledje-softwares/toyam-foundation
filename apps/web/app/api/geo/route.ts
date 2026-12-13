import { NextResponse } from "next/server";
import { geoPayload, signGeoToken, type CfGeo } from "@/lib/geo-token";

// D88: the field phone fetches a signed "where is this network" token while its camera is open (docs/24-location-checks.md).
// No sign-in (the token only says a request came from this network at this time), no IP in the token, nothing stored.
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };

async function cloudflare(): Promise<{ cf: CfGeo | null; secret: string | null }> {
  let cf: CfGeo | null = null;
  let secret: string | null = null;
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const ctx = getCloudflareContext();
    cf = (ctx.cf as CfGeo | undefined) ?? null;
    const s = (ctx.env as Record<string, unknown>)?.GEO_TOKEN_SECRET;
    if (typeof s === "string" && s) secret = s;
  } catch {
    // not on the Worker (tests, `next dev` without the Cloudflare shim)
  }
  return { cf, secret: secret ?? (process.env.GEO_TOKEN_SECRET || null) };
}

export async function GET(request: Request) {
  const { cf, secret } = await cloudflare();
  if (!secret) return NextResponse.json({ error: "geo_disabled" }, { status: 503, headers: HEADERS });
  const geo = cf ?? ((request as unknown as { cf?: CfGeo }).cf ?? null);
  const token = await signGeoToken(secret, geoPayload(geo));
  return NextResponse.json({ token }, { headers: HEADERS });
}
