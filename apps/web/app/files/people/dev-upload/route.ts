/**
 * PUT /files/people/dev-upload?key=people/…: DEVELOPMENT ONLY stand-in for the presigned R2 PUT (lib/fe-agreement/files.ts),
 * so the agreement flow can be clicked through on the local stack. 404 unless `next dev` runs with FE_FILES_DEV_DIR.
 * Same checks as R2 + fe-files: reviewer session, fe_upload_allowed with the user's JWT, exact key layout, the type,
 * size and SHA-256 the key and headers name. Writes the file under the folder; nothing is recorded.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { devStoreDir } from "@/lib/fe-agreement/files";
import { EXT_MIME, parseFeKey } from "@shared/fe-files/logic.ts";

const plain = (status: number, message: string) => new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function PUT(request: NextRequest) {
  // Inlined at build time: a production bundle always answers 404 here. devStoreDir() also needs the local stack URL.
  if (process.env.NODE_ENV !== "development") return plain(404, "Not found");
  const dir = devStoreDir();
  if (!dir) return plain(404, "Not found");
  const profile = await getCurrentProfile();
  if (!profile || (profile.role !== "admin" && profile.role !== "orchestrator")) return plain(403, "Forbidden");
  const raw = request.nextUrl.searchParams.get("key") ?? "";
  const key = parseFeKey(raw);
  const mime = request.headers.get("content-type") ?? "";
  if (!key || EXT_MIME[key.ext] !== mime) return plain(400, "Bad key or type");
  const bytes = new Uint8Array(await request.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== key.sha256 || request.headers.get("x-amz-content-sha256") !== sha) return plain(400, "Hash mismatch");
  const supabase = await createClient();
  const { data } = await supabase.rpc("fe_upload_allowed", { p_r2_key: raw, p_mime: mime, p_size_bytes: bytes.length });
  if (data !== true) return plain(403, "Forbidden");
  const path = join(dir, raw);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return new NextResponse(null, { status: 200 });
}
