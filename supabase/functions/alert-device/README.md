# `alert-device` — Toyam Alert phones: SOS state and FCM token (D90)

Spec: `docs/26-sos.md`. Called by the office alert app (`apps/alert`), also by its native `AlarmService` /
`AlarmMessagingService` with JS dead. `verify_jwt = false`: the credential is the alert device's own.

## Getting the credential (signed in, JWT, PostgREST RPC — not this function)

```
rpc register_alert_device(p_fcm_token text, p_app_version text default null) → { "device_id": "<uuid>", "secret": "<64 hex>" }
```

- Staff only (office, orchestrator, admin; others `42501`). `p_fcm_token` 16–4096 characters, no spaces (`22023`);
  `p_app_version` ≤ 64 characters.
- The **secret is answered once**; only its SHA-256 is stored. Keep it in the phone's keystore with `device_id`.
- Other active rows with the same token are finished (`replaced`); at most 10 active phones per user (the oldest
  beyond 10 is finished, `limit`).
- Sign-out: `rpc unregister_alert_device(p_device_id uuid) → boolean` (owner only; `false` when unknown, someone
  else's or already finished).

## This function

```
POST /functions/v1/alert-device
{ "action": "state", "device_id": "<uuid>", "secret": "<64 hex>" }
{ "action": "token", "device_id": "<uuid>", "secret": "<64 hex>", "fcm_token": "<new token>" }
```

| Status | Body |
|---|---|
| 200 `state` | `{ "ok": true, "sos": [ sos, … ] }` |
| 200 `token` | `{ "ok": true }` |
| 400 `invalid_body` / `invalid_input` | not JSON; bad `action`, `device_id`, `secret`, `fcm_token` |
| 401 `device_unknown` | unknown device, wrong secret, or a finished device (signed out / replaced / unregistered at FCM): register again |
| 403 `not_allowed` | the owner was deactivated or is no longer staff |
| 413 `payload_too_large` | body over 16 KB |
| 429 `rate_limited` / `device_locked` | over 30 requests a minute per device (memory) or the DB limit (120 a minute); 5 wrong secrets in 15 minutes lock the device for 1 hour. `Retry-After` header |
| 500 `internal` | anything else |

`sos` lists **every open SOS** and every SOS **acknowledged in the last 24 hours**, newest first (≤ 50):

```jsonc
{ "sos_id": "<uuid>", "fe_name": "Feroz Khan", "fe_phone": "9198…" | null,
  "raised_at": "…", "received_at": "…",
  "acknowledged": false, "acknowledged_at": null, "acknowledged_by_name": null, "ack_note": null,
  "latest": { "lat": 18.52, "lon": 73.85, "accuracy_m": 12.5, "mocked": false, "recorded_at": "…", "source": "update" } | null }
```

**Rule for the phone:** ring only ids listed with `acknowledged: false`; stop every ringing id that is not listed
that way (acknowledged, or older than 24 h). `state` also records `last_seen_at`.

## Push messages (from `sos-dispatch`, FCM HTTP v1 data messages, `android.priority: high`)

All values are strings:

| key | value |
|---|---|
| `type` | `sos_ring` (ttl 60 s; re-sent every minute while open) or `sos_stop` (ttl 600 s, once after the acknowledgement) |
| `sos_id` | uuid |
| `fe_name` | FE's name (≤ 100 characters) |
| `raised_at` | ISO time from the phone (may be the server time if the phone clock was unusable) |
| `lat`, `lon`, `accuracy_m` | latest location of the SOS; `""` when none yet |

## Server side

`public.alert_device_state(p_device_id uuid, p_secret text) → jsonb` and
`public.alert_device_token(p_device_id uuid, p_secret text, p_fcm_token text) → jsonb` (service role only). Both run
`private.alert_device_check()` first (same counters, failed-secret lock and limits as `drain_check()`, D43), never
raise on a bad secret (so the counters commit) and answer `{ "result": "ok", … }` or
`{ "result": "device_unknown" | "not_allowed" | "device_locked" | "rate_limited", "retry_after_seconds": n }`.
A bad token raises `22023` before the check. Migration `20261213100000_sos.sql`, pgTAP `70_sos.test.sql`.

Handler: `supabase/functions/_shared/sos/alert-device.ts`, tests `services/intake/test/sos-alert-device.test.ts`.

Deploy: `functions deploy alert-device --no-verify-jwt` (no secrets of its own).
