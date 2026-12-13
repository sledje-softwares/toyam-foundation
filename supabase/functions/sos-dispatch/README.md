# `sos-dispatch` — rings the office phones (D90)

Spec: `docs/26-sos.md` ("Server", "Setup"). Woken by the database, not by people:

- trigger `after insert` on `sos_alerts` and `after update of acknowledged_at` (set) → `private.wake_sos_dispatch()`;
- pg_cron job `sos-redispatch` every minute → the same function, which only calls out while an SOS is open or an
  acknowledgement has not been dispatched yet.

`wake_sos_dispatch()` POSTs `{}` with pg_net to the Vault secret `sos_dispatch_url`, header
`x-sos-dispatch-secret: <Vault sos_dispatch_secret>`; when either secret is missing it does nothing; it never fails
the caller's insert / update.

```
POST /functions/v1/sos-dispatch          (verify_jwt = false)
x-sos-dispatch-secret: <SOS_DISPATCH_SECRET>
```

| Status | When |
|---|---|
| 405 | not POST |
| 503 `not_configured` | `SOS_DISPATCH_SECRET` missing or shorter than 32 characters (logged `secret_not_configured`) |
| 401 `unauthorized` | wrong or missing header (compared in constant time) |
| 200 `{ ok: true, status: "fcm_not_configured" }` | no usable `FCM_SERVICE_ACCOUNT_JSON`: logged, nothing loaded or sent (the office web banner still works) |
| 202 `{ ok: true, status: "accepted" }` | the run continues in `EdgeRuntime.waitUntil` (a local serve without it answers 200 with the counts) |

## A run

1. `sos_dispatch_plan()` (service role): `{ alerts: [{ sos_id, kind: "ring" | "stop", fe_name, raised_at,
   acknowledged_at, lat, lon, accuracy_m }], devices: [{ device_id, fcm_token }] }` — open SOS (≤ 20) → `ring`;
   SOS acknowledged in the last 24 h whose `last_dispatch_at` is empty or before `acknowledged_at` (≤ 50) → `stop`;
   active `alert_devices` of active office / orchestrator / admin users (≤ 500).
2. Google OAuth access token from the service account (JWT RS256 signed with WebCrypto from the PKCS8 key, sent only
   to `https://oauth2.googleapis.com/token`, scope `firebase.messaging`), cached in memory until 2 minutes before it
   expires.
3. One FCM HTTP v1 message per SOS and phone (8 in flight):
   `{ message: { token, data: { type: "sos_ring" | "sos_stop", sos_id, fe_name, raised_at, lat, lon, accuracy_m },
   android: { priority: "high", ttl: "60s" | "600s" } } }` — all data values strings (`""` when empty).
4. Outcomes: 2xx sent; **404 or `UNREGISTERED` → that phone is finished** (`finish_reason = 'unregistered'`);
   401 / 403 auth → the cached access token is dropped (next run gets a new one); anything else failed (next run).
5. `sos_dispatch_done(p_ring_ids, p_stop_ids, p_unregistered_device_ids)`: ring ids get `last_dispatch_at` only while
   still open (an acknowledgement during the run keeps its stop pending), stop ids get `last_dispatch_at = now()`
   unless every message of that stop failed; `dispatch_count + 1`.
6. One log line: `{"event":"sos_dispatch","status","ring","stop","devices","sent","failed","unregistered"}`
   (`status`: `sent`, `idle`, `fcm_not_configured`, `plan_failed`, `oauth_failed`, `record_failed`). Never tokens,
   keys or names.

## Secrets (once, see docs/26-sos.md "Setup")

- `SOS_DISPATCH_SECRET` (≥ 32 random characters) on the function **and** the same value in Vault
  `sos_dispatch_secret`; Vault `sos_dispatch_url` = `https://<ref>.supabase.co/functions/v1/sos-dispatch`.
- `FCM_SERVICE_ACCOUNT_JSON`: the whole service-account JSON of the Firebase project (Project settings → Service
  accounts → Generate new private key).

Logic: `supabase/functions/_shared/sos/dispatch.ts` and `fcm.ts`; tests `services/intake/test/sos-dispatch.test.ts`,
`sos-fcm.test.ts`. Deploy: `functions deploy sos-dispatch --no-verify-jwt`.
