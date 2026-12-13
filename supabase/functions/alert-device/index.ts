// Supabase Edge Function `alert-device` (D90): the Toyam Alert app (office phones) asks for the SOS state (polled
// every 20 s by the native AlarmService while ringing) or sends a new FCM token. Contract: ./README.md and
// docs/26-sos.md.
//
//   POST /functions/v1/alert-device   (verify_jwt = false: the alert device credential, no user JWT)
//   body { action: 'state', device_id, secret }             -> 200 { ok: true, sos: [ … ] }
//   body { action: 'token', device_id, secret, fcm_token }  -> 200 { ok: true }
//
// The credential ({device_id, secret} from register_alert_device(), hash only in the database) is checked in SQL by
// alert_device_state() / alert_device_token() (service role only). The secret and the token are never logged.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { ALERT_MAX_BODY_BYTES, type AlertDeviceGateway, createAlertDeviceLimit, handleAlertDevice, type Reply } from '../_shared/sos/alert-device.ts';

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const limit = createAlertDeviceLimit();

const gateway: AlertDeviceGateway = {
  async rpc(fn, args) {
    const { data, error } = await service.rpc(fn, args);
    return { data, error };
  },
  logError(msg) {
    console.error(`alert-device: ${msg}`);
  },
};

Deno.serve(async (req) => {
  let reply: Reply;
  try {
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (req.method === 'POST' && Number.isFinite(declared) && declared > ALERT_MAX_BODY_BYTES) {
      reply = { status: 413, body: { ok: false, error: { code: 'payload_too_large', message: 'The request is too large.' } } };
    } else {
      const body = req.method === 'POST' ? await req.text() : '';
      reply = await handleAlertDevice(req.method, body, gateway, limit);
    }
  } catch (e) {
    console.error(`alert-device: unexpected ${(e as Error).name}`);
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
