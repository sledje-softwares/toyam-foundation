/**
 * GET /files/people/{id_photo|agreement|signed_copy|signed_page}/{id}[?download=1]: a field executive's joining
 * documents (D85). Asks fe-files for a fresh 5-minute link with the reviewer's own session and redirects to it, so a
 * link on a page never goes stale. Admin and orchestrator only (fe_file_for_view under RLS decides too; office staff
 * get nothing). In `next dev` with FE_FILES_DEV_DIR the bytes come from that local folder instead (lib/fe-agreement/files.ts).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { isUuid } from "@/lib/evidence-view";
import { createClient } from "@/lib/supabase/server";
import { devStoreDir, viewLink } from "@/lib/fe-agreement/files";
import { EXT_MIME, parseFeKey, VIEW_KIND_AREA, VIEW_KINDS, type ViewKind } from "@shared/fe-files/logic.ts";

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

function text(status: number, message: string) {
  return new NextResponse(message, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

const STATUS: Record<string, number> = { not_found: 404, no_file: 404, forbidden: 403, unauthorized: 401, rate_limited: 429, storage_not_configured: 503 };

export async function GET(request: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if (!(VIEW_KINDS as readonly string[]).includes(kind) || !isUuid(id)) return text(404, "This file was not found.");

  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.redirect(new URL("/login", request.url), { headers: NO_STORE });
  if (profile.role !== "admin" && profile.role !== "orchestrator") return text(403, "You cannot open these files.");

  const k = kind as ViewKind;
  const download = request.nextUrl.searchParams.get("download") === "1";
  const dir = devStoreDir();
  if (dir) {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("fe_file_for_view", { p_kind: k, p_id: id.toLowerCase() });
    const row = !error && Array.isArray(data) ? data[0] : null;
    const key = row?.r2_key ? parseFeKey(row.r2_key) : null;
    if (!row?.r2_key || !key || key.area !== VIEW_KIND_AREA[k]) return text(404, "This file was not found.");
    try {
      const bytes = await readFile(join(dir, row.r2_key));
      const name = (row.file_name ?? "file").replace(/[^A-Za-z0-9._-]/g, "_");
      return new NextResponse(new Uint8Array(bytes), {
        headers: {
          ...NO_STORE,
          "Content-Type": EXT_MIME[key.ext],
          "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        },
      });
    } catch {
      return text(404, "This file is not in the local development store.");
    }
  }

  const link = await viewLink(k, id.toLowerCase(), download);
  if (!link.ok) return text(STATUS[link.code] ?? 502, link.message);
  return NextResponse.redirect(link.url, { status: 302, headers: NO_STORE });
}
