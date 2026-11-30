"use server";

import { z } from "zod";
import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { supabaseEnv } from "@/lib/supabase/env";
import { mapDbError } from "@/lib/validation/db-errors";
import type { CrosscheckFinding } from "@/lib/report-workspace";
import { runErrorMessage, type AckResult, type CrosscheckRun } from "./model";

const Id = z.guid();
const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Runs the cross-check on the edge function with the signed-in user's token (RLS and D44 scope apply there). Called
 * from the server so the call carries no Origin header (the function only allows its configured web origins).
 */
export async function runCrosscheck(caseId: string): Promise<CrosscheckRun> {
  await requireRole(STAFF_ROLES);
  if (!Id.safeParse(caseId).success) return { ok: false, code: "bad_request", message: runErrorMessage("bad_request") };
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { ok: false, code: "unauthorized", message: runErrorMessage("unauthorized") };
  const { url, anonKey } = supabaseEnv();
  let res: Response;
  try {
    res = await fetch(`${url}/functions/v1/report-assist`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}`, apikey: anonKey },
      body: JSON.stringify({ action: "crosscheck", case_id: caseId }),
      signal: AbortSignal.timeout(60_000),
      cache: "no-store",
    });
  } catch {
    return { ok: false, code: "network", message: runErrorMessage("network") };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const b = body as { ok?: boolean; findings?: CrosscheckFinding[]; checked_at?: string; names?: { failed?: number }; error?: { code?: string; message?: string; retry_after?: number } } | null;
  if (res.ok && b?.ok && Array.isArray(b.findings)) {
    return { ok: true, findings: b.findings, checkedAt: b.checked_at ?? new Date().toISOString(), namesFailed: b.names?.failed ?? 0 };
  }
  const code = b?.error?.code ?? (res.status === 401 ? "unauthorized" : "internal");
  return { ok: false, code, message: runErrorMessage(code), retryAfter: typeof b?.error?.retry_after === "number" ? b.error.retry_after : undefined };
}

/** "Values are fine": a note is required; a changed value gives a new fingerprint and the finding comes back. */
export async function acknowledgeFinding(caseId: string, fingerprint: string, note: string): Promise<AckResult> {
  await requireRole(STAFF_ROLES);
  const n = note.trim();
  if (!Id.safeParse(caseId).success || !Fingerprint.safeParse(fingerprint).success) return { ok: false, message: "Reload the page and try again." };
  if (n.length < 1 || n.length > 500) return { ok: false, message: "Write a short note (up to 500 characters) on why the values are fine." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("acknowledge_crosscheck", { p_case_id: caseId, p_fingerprint: fingerprint, p_note: n });
  if (error) return { ok: false, message: mapDbError(error).message };
  return { ok: true };
}
