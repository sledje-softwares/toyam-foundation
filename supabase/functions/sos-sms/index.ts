// Supabase Edge Function `sos-sms` (D90 decision 9): inbound SMS webhook. The SMS provider (Q39) forwards the SOS
// SMS the field app sends when the internet path fails; this raises the SOS like the internet path, so every
// Toyam Alert phone rings. Contract: ./README.md and docs/26-sos.md.
//
//   POST /functions/v1/sos-sms?key=<SOS_SMS_WEBHOOK_KEY>     (verify_jwt = false)
//   -> 401 wrong / missing key; 503 not configured; 200 { ok: true, outcome, duplicate, sos_id, acknowledged } after
//      a valid key (also for messages it cannot use); 500 only when the database fails (the provider may retry).
//
// Secrets: SOS_SMS_WEBHOOK_KEY (≥ 24 random characters), SOS_SMS_PROVIDER (adapter name, default generic).
// Service-role key from the platform env. Logs mask the sender (last 4 digits) and never carry the key.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { getSmsAdapter } from '../_shared/sos/sms-adapters.ts';
import { handleSosSms, SMS_MAX_BODY_BYTES, type SosSmsGateway, type SosSmsReply } from '../_shared/sos/sms-handler.ts';

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const env = { key: Deno.env.get('SOS_SMS_WEBHOOK_KEY') ?? undefined, adapter: getSmsAdapter(Deno.env.get('SOS_SMS_PROVIDER')) };

const gateway: SosSmsGateway = {
  async rpc(fn, args) {
    const { data, error } = await service.rpc(fn, args);
    return { data, error };
  },
  log(entry) {
    console.log(JSON.stringify(entry));
  },
};

Deno.serve(async (req) => {
  let reply: SosSmsReply;
  try {
    const declared = Number(req.headers.get('content-length') ?? '0');
    // an oversized body is not read (the handler answers it after the key check)
    const declaredTooLarge = Number.isFinite(declared) && declared > SMS_MAX_BODY_BYTES;
    const body = req.method === 'POST' && !declaredTooLarge ? await req.text() : '';
    reply = await handleSosSms(
      { method: req.method, url: req.url, contentType: req.headers.get('content-type') ?? '', bodyText: body, declaredTooLarge },
      env,
      gateway,
    );
  } catch (e) {
    console.error(`sos-sms: unexpected ${(e as Error).name}`);
    reply = { status: 500, body: { ok: false, error: { code: 'internal', message: 'Try again later.' } } };
  }
  return new Response(JSON.stringify(reply.body), {
    status: reply.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
});
