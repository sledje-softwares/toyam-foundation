// Supabase Edge Function `location-trail` (D89): the field app's duty service sends the FE's queued location points.
// Contract: ./README.md and docs/25-fe-location-trail.md.
//
//   POST /functions/v1/location-trail   (no user JWT: the device credential; verify_jwt = false)
//   body { device_id, secret, points: [ ≤ 500 ] }   →   200 { ok: true, accepted: [client_point_id…], rejected: n }
//
// The device secret (registered with register_field_device(), hash only) is checked by location_device_check() in
// SQL; points are stored by record_location_points() (service role only). The service-role key is read from the
// platform env and never returned or logged; the device secret is never logged.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { createDeviceLimit, type Gateway, handleLocationTrail, MAX_BODY_BYTES, type Reply } from '../_shared/location-trail/handler.ts';

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const limit = createDeviceLimit();

const gateway: Gateway = {
  async rpc(fn, args) {
    const { data, error } = await service.rpc(fn, args);
    return { data, error };
  },
  logError(msg) {
    console.error(`location-trail: ${msg}`);
  },
};

Deno.serve(async (req) => {
  let reply: Reply;
  try {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (req.method === 'POST' && Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      reply = { status: 413, body: { ok: false, error: { code: 'payload_too_large', message: 'The request is too large. Send fewer points.' } } };
    } else {
      const body = req.method === 'POST' ? await req.text() : '';
      reply = await handleLocationTrail(req.method, body, gateway, limit);
    }
  } catch (e) {
    console.error(`location-trail: unexpected ${(e as Error).name}`);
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
