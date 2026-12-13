// Supabase Edge Function `sos-dispatch` (D90): sends the SOS pushes to the office phones (Toyam Alert). The database
// wakes it (private.wake_sos_dispatch(): after a new SOS, after an acknowledgement, and every minute by the pg_cron
// job `sos-redispatch` while work is pending; pg_net POST with the shared secret). Contract: ./README.md.
//
//   POST /functions/v1/sos-dispatch   x-sos-dispatch-secret: <SOS_DISPATCH_SECRET>   (verify_jwt = false)
//   -> 401 wrong / missing secret; 503 SOS_DISPATCH_SECRET not set (or shorter than 32 characters);
//      200 { ok: true, status: 'fcm_not_configured' } without FCM_SERVICE_ACCOUNT_JSON (logged, nothing loaded);
//      202 { ok: true, status: 'accepted' } otherwise: the run continues in EdgeRuntime.waitUntil
//      (200 with the run's counts where waitUntil does not exist, e.g. a local serve).
//
// Secrets: SOS_DISPATCH_SECRET (same value as the Vault secret sos_dispatch_secret), FCM_SERVICE_ACCOUNT_JSON (the
// whole Firebase service-account JSON). Service-role key from the platform env, server-side only. Logs one line per
// run: {"event":"sos_dispatch", status, ring, stop, devices, sent, failed, unregistered} — never tokens or keys.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { authorizeDispatch, DISPATCH_SECRET_HEADER, type DispatchDeps, runDispatch } from '../_shared/sos/dispatch.ts';
import { type AccessTokenSource, createAccessTokenSource, type FetchLike, parseServiceAccount } from '../_shared/sos/fcm.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const SECRET = Deno.env.get('SOS_DISPATCH_SECRET') ?? undefined;
const account = parseServiceAccount(Deno.env.get('FCM_SERVICE_ACCOUNT_JSON'));
const fetchFn: FetchLike = (url, init) => fetch(url, init);
// one token cache per isolate (the access token lives about an hour)
const tokens: AccessTokenSource | null = account ? createAccessTokenSource(account, fetchFn) : null;

const deps: DispatchDeps = {
  async rpc(fn, args) {
    const { data, error } = await service.rpc(fn, args);
    return { data, error };
  },
  fetch: fetchFn,
  account,
  tokens,
  log(entry) {
    console.log(JSON.stringify(entry));
  },
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  try {
    const auth = await authorizeDispatch(req.method, req.headers.get(DISPATCH_SECRET_HEADER), SECRET);
    if (!auth.ok) {
      if (auth.status === 503) console.log(JSON.stringify({ event: 'sos_dispatch', status: 'secret_not_configured' }));
      return json(auth.status, auth.body);
    }
    if (!account) {
      deps.log({ event: 'sos_dispatch', status: 'fcm_not_configured' });
      return json(200, { ok: true, status: 'fcm_not_configured' });
    }
    const run = runDispatch(deps).catch((e) => {
      console.error(`sos-dispatch: unexpected ${(e as Error).name}`);
    });
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime) {
      EdgeRuntime.waitUntil(run);
      return json(202, { ok: true, status: 'accepted' });
    }
    const summary = await run;
    return json(200, { ok: true, ...(summary ?? {}) });
  } catch (e) {
    console.error(`sos-dispatch: unexpected ${(e as Error).name}`);
    return json(500, { ok: false, error: { code: 'internal', message: 'Something went wrong.' } });
  }
});
