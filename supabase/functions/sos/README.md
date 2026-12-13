# `sos` — the FE raises an SOS / sends fixes while it is open (D90)

Spec: `docs/26-sos.md` ("Server"). One function for both actions (`raise`, `update`), `verify_jwt = false`.

```
POST /functions/v1/sos
Content-Type: application/json
```

## Two ways to authenticate

| Who | How | Server path |
|---|---|---|
| Native duty service (on duty; notification bar, JS may be dead) | `device_id` + `secret` in the body: the D89 field device credential (same as `location-trail` / `field-drain`) | `location_device_check()` then `raise_sos_for_device` / `add_sos_locations_for_device` (service role) |
| Field app JS while signed in (off duty) | no `device_id` / `secret` in the body; header `Authorization: Bearer <field user's access token>` (not the anon key) | `auth.getUser`, then `raise_sos` / `add_sos_locations` **as that user** |

If the body has `device_id` or `secret`, the device path is used (both must be valid).

## Requests

```jsonc
// raise
{ "action": "raise",
  "device_id": "<uuid>", "secret": "<64 lower-case hex>",          // device path only
  "client_sos_id": "<uuid v4 made on the phone; idempotent>",
  "raised_at": "2026-12-13T10:41:02.120+05:30",                    // optional; ISO 8601 with an offset
  "battery_pct": 64,                                               // optional; 0-100
  "source": "notification" | "app",
  "locations": [ location, … ] }                                   // optional; 0-20

// update (a fix every minute while open; also the status poll with "locations": [])
{ "action": "update",
  "device_id": "<uuid>", "secret": "<64 hex>",                     // device path only
  "sos_id": "<uuid from the raise answer>",
  "locations": [ location, … ] }                                   // 0-20
```

Location:

```json
{ "client_point_id": "uuid v4", "source": "sos_fix", "recorded_at": "2026-12-13T10:41:05+05:30",
  "lat": 18.52043, "lon": 73.85674, "accuracy_m": 12.5, "mocked": false, "battery_pct": 64 }
```

- `source`: `sos_fix` (the fix taken at the SOS), `trail` (a D89 trail fix attached to the raise), `update` (the
  every-minute fix); absent = `update`.
- Required: `client_point_id` (UUID, idempotent per point), `recorded_at` (ISO 8601 with an offset, not more than
  10 minutes in the future, not older than 30 days), `lat` (−90…90), `lon` (−180…180). Optional: `accuracy_m` (≥ 0),
  `mocked` (boolean), `battery_pct` (0–100); out-of-range optional values are stored empty.
- A location that fails validation is **skipped and counted in `rejected`**: a bad point never blocks the SOS.
- An unusable `raised_at` / `battery_pct` never refuses an SOS: the server uses its own time / stores nothing.

Rules (in SQL):

- **Idempotent on `client_sos_id`**: sending the same raise again answers the same SOS (`created: false`).
- **One open SOS per FE**: a raise while the FE's previous SOS is not acknowledged adds its locations to the open one
  and answers it (`joined: true`). After the acknowledgement a new raise creates a new SOS.
- `update` works on the FE's own SOS only (also after the acknowledgement; the answer then says so).

## Answers

| Status | Body | Phone does |
|---|---|---|
| 200 | status object (below) | shows it; keeps `sos_id`; on `acknowledged: true` stops the 1-minute fixes |
| 400 `invalid_body` / `invalid_input` | not JSON; bad `action`, `client_sos_id`, `sos_id`, `source`, `device_id`, `secret`; `locations` not an array or more than 20 | fix the request (bug) |
| 401 `device_unknown` | device path: wrong secret, unknown or finished device | sign in again; meanwhile **Call office** |
| 401 `unauthorized` | JWT path: no device credential and no / an invalid / expired user token | refresh the session and retry |
| 403 `not_allowed` | deactivated user or not a field operator | show **Call office** |
| 404 `sos_unknown` | `update` of an SOS that is not the caller's | raise a new SOS |
| 413 `payload_too_large` | body over 64 KB | send fewer locations |
| 429 `rate_limited` / `device_locked` | more than 30 requests a minute per device (or user) in memory; the DB limit / failed-secret lock of `location_device_check` | wait `Retry-After` seconds |
| 500 `internal` | anything else | retry (every 15 s) |

Errors are `{ "ok": false, "error": { "code", "message" } }`.

Status object (200):

```jsonc
{ "ok": true,
  "sos_id": "<uuid>",
  "raised_at": "…", "received_at": "…",                  // received_at = server clock
  "acknowledged": false,
  "acknowledged_at": null, "acknowledged_by_name": null, "ack_note": null,
  "stored": 2, "rejected": 0,                            // locations of this request
  "created": true, "joined": false }                     // raise only
```

## Server side

RPCs (migration `20261213100000_sos.sql`, pgTAP `70_sos.test.sql`):

- `raise_sos(p_client_sos_id uuid, p_raised_at timestamptz, p_battery integer, p_source text, p_locations jsonb default '[]') → jsonb`
  — active field operator, caller's JWT.
- `add_sos_locations(p_sos_id uuid, p_locations jsonb default '[]') → jsonb` — same caller.
- `raise_sos_for_device(p_profile_id uuid, p_device_id uuid, p_client_sos_id uuid, p_raised_at timestamptz, p_battery integer, p_source text, p_locations jsonb default '[]') → jsonb`
  and `add_sos_locations_for_device(p_profile_id uuid, p_device_id uuid, p_sos_id uuid, p_locations jsonb default '[]') → jsonb`
  — service role only; re-check that the device belongs to the profile, is not finished and the profile is an active
  field operator.
- Errors: `42501` not allowed / another FE's `client_sos_id`; `22023` bad input; `P0002` unknown SOS.

A new SOS wakes `sos-dispatch` (trigger + pg_net). Logs carry ids and error codes only, never the secret or token.
Handler logic: `supabase/functions/_shared/sos/handler.ts`, tests `services/intake/test/sos.test.ts`.

Deploy: `functions deploy sos --no-verify-jwt` (no secrets of its own: the platform's `SUPABASE_URL`,
`SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
