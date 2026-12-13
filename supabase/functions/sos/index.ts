// Supabase Edge Function `sos` (D90): the FE's phone raises an SOS or adds locations to it. Contract: ./README.md and
// docs/26-sos.md ("Server").
//
//   POST /functions/v1/sos   (verify_jwt = false)
//   body { action: 'raise' | 'update', device_id?, secret?, ... }        device credential (duty service, D89)
//   or   Authorization: Bearer <field user's access token> + body without device_id / secret   (off-duty, in the app)
//   -> 200 { ok: true, sos_id, raised_at, received_at, acknowledged, acknowledged_at, acknowledged_by_name, ack_note,
//            stored, rejected, created?, joined? }
//
// Device path: location_device_check() + raise_sos_for_device / add_sos_locations_for_device with the service-role
// key from the platform env. JWT path: auth.getUser, then raise_sos / add_sos_locations with the caller's JWT.
// The device secret and the user's token are never logged or returned.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { userBearer } from '../_shared/evidence-upload/logic.ts';
import { createSosLimit, handleSos, MAX_BODY_BYTES, type Reply, type SosGateway } from '../_shared/sos/handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const noSession = { persistSession: false, autoRefreshToken: false };
const service = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: noSession });
const limit = createSosLimit();

const gateway: SosGateway = {
  async rpc(fn, args) {
    const { data, error } = await service.rpc(fn, args);
    return { data, error };
  },
  async userId(jwt) {
    const { data, error } = await service.auth.getUser(jwt);
    return error || !data.user ? null : data.user.id;
  },
  async rpcAsUser(jwt, fn, args) {
    const caller = createClient(SUPABASE_URL, ANON_KEY, { auth: noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data, error } = await caller.rpc(fn, args);
    return { data, error };
  },
  logError(msg) {
    console.error(`sos: ${msg}`);
  },
};

Deno.serve(async (req) => {
  let reply: Reply;
  try {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (req.method === 'POST' && Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      reply = { status: 413, body: { ok: false, error: { code: 'payload_too_large', message: 'The request is too large. Send fewer locations.' } } };
    } else {
      // SEC-EF-4: the public anon / publishable key is not a user
      const bearer = userBearer(req.headers.get('Authorization'), [ANON_KEY, Deno.env.get('SUPABASE_PUBLISHABLE_KEY')]);
      const body = req.method === 'POST' ? await req.text() : '';
      reply = await handleSos(req.method, body, bearer, gateway, limit);
    }
  } catch (e) {
    console.error(`sos: unexpected ${(e as Error).name}`);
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
