// Supabase Edge Function `fe-files` (D85, docs/22-fe-agreement.md): presigned R2 PUTs and 300 s GETs for a field
// operator's joining documents under `people/{user_id}/…` (card photos, generated agreement, signed copies and their
// page photos). Contract: ./README.md.
//
//   POST /functions/v1/fe-files   Authorization: Bearer <signed-in user's access token>   (verify_jwt = true)
//   body { action: 'upload', r2_key, mime, size_bytes, sha256 }  |  { action: 'view', kind, id, download? }
//
// Every access decision runs with the caller's own JWT (fe_upload_allowed; fe_file_for_view is security invoker, so
// RLS decides); no service-role key is used. The R2 secrets sign URLs only and are never returned or logged.
// Secrets: R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY (upload), R2_READ_ACCESS_KEY_ID /
// R2_READ_SECRET_ACCESS_KEY (view; falls back to the write pair when unset, as evidence-view).
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { createFeFilesRateLimit, type Gateway, handleFeFiles, type Reply } from '../_shared/fe-files/handler.ts';
import { userBearer } from '../_shared/evidence-upload/logic.ts';
import { readViewR2Config } from '../_shared/evidence-view/logic.ts';
import { readR2Config } from '../_shared/r2/presign.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const r2 = { write: readR2Config((k) => Deno.env.get(k)), read: readViewR2Config((k) => Deno.env.get(k)) };
const limit = createFeFilesRateLimit();
const noSession = { persistSession: false, autoRefreshToken: false };

function gateway(authHeader: string): Gateway {
  const token = authHeader.replace(/^Bearer\s+/i, '');
  const caller = createClient(SUPABASE_URL, ANON_KEY, { auth: noSession, global: { headers: { Authorization: authHeader } } });
  return {
    async verifyCaller() {
      const { data, error } = await caller.auth.getUser(token);
      return error || !data.user ? null : data.user.id;
    },
    async rpc(fn, args) {
      const { data, error } = await caller.rpc(fn, args);
      return { data, error };
    },
    logError(msg) {
      console.error(`fe-files: ${msg}`);
    },
  };
}

Deno.serve(async (req) => {
  const auth = req.headers.get('Authorization') ?? '';
  // SEC-EF-4: the public anon / publishable key (which the gateway's verify_jwt accepts) is not a user.
  const hasAuth = userBearer(auth, [ANON_KEY, Deno.env.get('SUPABASE_PUBLISHABLE_KEY')]) !== null;
  let reply: Reply;
  try {
    const body = req.method === 'POST' ? await req.text() : '';
    reply = await handleFeFiles(req.method, hasAuth, body, gateway(auth), r2, limit);
  } catch (e) {
    console.error(`fe-files: unexpected ${(e as Error).name}`);
    reply = { status: 500, body: { ok: false, error: { code: 'internal', message: 'Something went wrong. Try again later.' } } };
  }
  return new Response(JSON.stringify(reply.body), {
    status: reply.status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(reply.retryAfter ? { 'Retry-After': String(reply.retryAfter) } : {}),
    },
  });
});
