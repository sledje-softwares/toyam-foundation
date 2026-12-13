# `location-trail` — FE location points while on duty (D89)

The field app's duty service (a foreground service of type `location`) records one point every 10 minutes while
the FE is on duty, plus events (duty start / end / resumed, no fix, location off / on, permission off). Points are
queued on the phone and sent here, oldest first. Spec: `docs/25-fe-location-trail.md`.

```
POST /functions/v1/location-trail                 (verify_jwt = false: no user JWT)
Content-Type: application/json
{ "device_id": "<uuid>",                           the id registered with register_field_device() at sign-in
  "secret":    "<64 lower-case hex>",              the device secret (same credential as field-drain)
  "points":    [ point, … ] }                      0–500 points
```

Point (validated one by one in SQL, `record_location_points`):

```json
{ "client_point_id": "uuid v4", "kind": "fix", "recorded_at": "2026-12-11T10:40:02.123+05:30",
  "lat": 18.52043, "lon": 73.85674, "accuracy_m": 12.5, "mocked": false, "battery_pct": 64 }
```

- `kind` ∈ `duty_start`, `duty_end`, `duty_resumed`, `fix`, `no_fix`, `location_off`, `location_on`, `permission_off`.
- `recorded_at`: ISO 8601 with an offset (`Z` or `+05:30`), the phone's clock.
- `lat` / `lon` (numbers) are required on `fix`; `accuracy_m` (metres ≥ 0) and `mocked` (boolean, from the platform)
  are kept on fixes only. Event points are stored without a location even if one is sent.
- `battery_pct` 0–100, optional on every point; anything else is stored as empty.

## Answers

| Status | Body | Phone does |
|---|---|---|
| 200 | `{ "ok": true, "accepted": ["<client_point_id>", …], "rejected": n }` | removes exactly the `accepted` ids from its queue |
| 400 `invalid_body` / `invalid_input` | not JSON, bad `device_id` / `secret`, `points` not an array or > 500 | keeps the points; fix the request |
| 401 `device_unknown` | wrong secret, unknown device, or a device whose remote sign-out finished | stops the service, drops nothing, shows off duty |
| 403 `not_allowed` | the user is deactivated or is not a field operator | same as 401 |
| 413 `payload_too_large` | body over 256 KB | sends fewer points per request |
| 429 `rate_limited` / `device_locked` | over 30 requests a minute per device (in memory), the DB limit (120 calls a minute, shared with field-drain), or 5 wrong secrets in 15 minutes lock the device for 1 hour | waits `Retry-After` seconds |
| 500 `internal` | anything else | retries at the next tick |

Errors are `{ "ok": false, "error": { "code", "message" } }`.

`accepted` lists every point the phone may drop:

- newly stored points;
- points already stored (same `client_point_id`): sending a batch again is harmless (idempotent);
- points **skipped as invalid**, also counted in `rejected`: a bad point must never block the queue. Skipped: a
  `client_point_id` that is not a UUID, unknown `kind`, `recorded_at` without an offset, more than 10 minutes in the
  future or older than 30 days, a `fix` without `lat` / `lon` or with values out of range (lat −90…90, lon −180…180),
  and a `client_point_id` already stored for another FE. An element that is not an object with a string
  `client_point_id` is counted in `rejected` but cannot be listed.

An empty `points` array is allowed: it checks the credential (200 with `accepted: []`).

## Server side

- `public.location_device_check(device_id, secret)` (service role only): runs `drain_check()` (secret hash, rate
  limit, failed-secret lock; never raises so its counters commit), then requires `field_devices.finished_at is null`
  and an active `field` profile. Answers `ok` + `profile_id`, `device_unknown`, `not_allowed`, `device_locked` or
  `rate_limited`.
- `public.record_location_points(profile_id, device_id, points)` (service role only): re-checks the device / profile
  pair, validates and inserts each point (`on conflict (client_point_id) do nothing`), returns
  `{accepted, rejected, stored}`. `received_at` is the server clock.
- Table `location_points` is insert-only; staff read it under RLS (orchestrator / admin all, office only inside
  `task_holds` windows on their cases); field operators read nothing. Retention: daily purge job
  `location-trail-purge`. Migration `20261211200000_location_trail.sql`, pgTAP `69_location_trail.test.sql`.

Logs carry the device id and error codes only, never the secret. Handler logic:
`supabase/functions/_shared/location-trail/handler.ts`, tests `services/intake/test/location-trail.test.ts`.

Deploy: `functions deploy location-trail --no-verify-jwt` (no secrets of its own: the platform's
`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`).
