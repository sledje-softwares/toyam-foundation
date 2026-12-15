/**
 * Server-side wrapper for the `fe-files` edge function (contract: supabase/functions/fe-files/README.md), called with
 * the signed-in reviewer's own session (their JWT): the database decides with fe_upload_allowed / fe_file_for_view.
 * Links live 5 minutes (views) / 10 minutes (uploads): ask again per request, never cache them. Server code only.
 *
 * Development only: with `FE_FILES_DEV_DIR` set under `next dev`, files are kept in that local folder instead of R2
 * (the local Supabase stack has no R2), so the whole flow can be clicked through locally. The access checks are the
 * same database functions with the user's JWT. Never active in a production build (NODE_ENV is "production").
 */
import { createClient } from "@/lib/supabase/server";
import type { ViewKind } from "@shared/fe-files/logic.ts";
import { feFilesMessage } from "./errors";

export type UploadLink = { ok: true; url: string; headers: Record<string, string> } | { ok: false; code: string; message: string };
export type ViewLink = { ok: true; url: string } | { ok: false; code: string; message: string };

/** True when the Supabase URL points at the local stack (loopback only). */
export function isLocalSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
  } catch {
    return false;
  }
}

/**
 * The local development store folder, or null. All three must hold: a development build (`next dev`; a production
 * build inlines NODE_ENV = "production"), the Supabase URL is the local stack on this machine, and FE_FILES_DEV_DIR is
 * an absolute path. Anything else → null, and the dev-upload route answers 404.
 */
export function devStoreDirFrom(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV !== "development") return null;
  if (!isLocalSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL)) return null;
  const dir = env.FE_FILES_DEV_DIR;
  return dir && dir.startsWith("/") && !dir.split("/").includes("..") ? dir : null;
}

export function devStoreDir(): string | null {
  // The literal `process.env.NODE_ENV` is replaced at build time: in a production bundle this line is `return null`.
  if (process.env.NODE_ENV !== "development") return null;
  return devStoreDirFrom(process.env);
}

type Reply = { ok?: boolean; url?: unknown; headers?: unknown; error?: { code?: unknown; message?: unknown } };

async function invoke(body: Record<string, unknown>): Promise<Reply | null> {
  const supabase = await createClient();
  try {
    const { data, error } = await supabase.functions.invoke("fe-files", { body });
    if (!error) return (data ?? null) as Reply | null;
    const ctx = (error as { context?: unknown }).context;
    if (ctx && typeof (ctx as Response).json === "function") {
      try {
        return (await (ctx as Response).json()) as Reply;
      } catch {
        return null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function failure(r: Reply | null): { ok: false; code: string; message: string } {
  const code = typeof r?.error?.code === "string" ? r.error.code : "upstream_error";
  const raw = typeof r?.error?.message === "string" ? r.error.message : null;
  return { ok: false, code, message: feFilesMessage(code, raw) };
}

/** A presigned PUT for `key` bound to its size, SHA-256 and type (the browser sends exactly `headers`). */
export async function uploadLink(key: string, mime: string, sizeBytes: number, sha256: string): Promise<UploadLink> {
  if (devStoreDir()) {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("fe_upload_allowed", { p_r2_key: key, p_mime: mime, p_size_bytes: sizeBytes });
    if (error || data !== true) return { ok: false, code: "forbidden", message: feFilesMessage("forbidden") };
    return {
      ok: true,
      url: `/files/people/dev-upload?key=${encodeURIComponent(key)}`,
      headers: { "content-type": mime, "x-amz-content-sha256": sha256 },
    };
  }
  const r = await invoke({ action: "upload", r2_key: key, mime, size_bytes: sizeBytes, sha256 });
  if (r?.ok === true && typeof r.url === "string" && r.headers && typeof r.headers === "object") {
    return { ok: true, url: r.url, headers: r.headers as Record<string, string> };
  }
  return failure(r);
}

/** A short-lived link to one file (`download` → attachment). */
export async function viewLink(kind: ViewKind, id: string, download = false): Promise<ViewLink> {
  if (devStoreDir()) return { ok: true, url: `/files/people/${kind}/${id}${download ? "?download=1" : ""}` };
  const r = await invoke({ action: "view", kind, id, download });
  if (r?.ok === true && typeof r.url === "string") return { ok: true, url: r.url };
  return failure(r);
}
