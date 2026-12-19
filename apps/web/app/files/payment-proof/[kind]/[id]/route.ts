/**
 * GET /files/payment-proof/{fe|receipt}/{id}: the proof of an FE payment or an insurer transfer (D93). Orchestrator /
 * admin only. The row is read with the user's own session (RLS: accounts users), then a 60-second signed URL of the
 * private bucket `payment-proofs` (storage RLS again) is opened in the browser. An invisible row is a plain 404.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ACCOUNTS_ROLES, getCurrentProfile } from "@/lib/auth";
import { PROOF_BUCKET } from "@/lib/accounts/proof";
import { createClient } from "@/lib/supabase/server";

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(status: number, message: string) {
  return new NextResponse(message, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if ((kind !== "fe" && kind !== "receipt") || !UUID.test(id)) return text(404, "This proof is not available.");

  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.redirect(new URL("/login", request.url), { headers: NO_STORE });
  if (!ACCOUNTS_ROLES.includes(profile.role)) return text(403, "Only an orchestrator or an admin can open payment proofs.");

  const supabase = await createClient();
  const row =
    kind === "fe"
      ? await supabase.from("fe_payments").select("proof_path").eq("id", id).maybeSingle()
      : await supabase.from("insurer_receipts").select("proof_path").eq("id", id).maybeSingle();
  if (row.error) return text(502, "The proof could not be looked up. Try again.");
  const path = row.data?.proof_path;
  if (!path) return text(404, "This proof is not available.");

  const signed = await supabase.storage.from(PROOF_BUCKET).createSignedUrl(path, 60);
  if (signed.error || !signed.data) return text(502, "The proof link could not be created. Try again.");
  return NextResponse.redirect(signed.data.signedUrl, { status: 302, headers: NO_STORE });
}
