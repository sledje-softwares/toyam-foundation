# 24 — Location checks against fake-GPS apps (D88)

User decision 2026-12-11 ("prevent the location services to be fooled by mocking apps"):

- A camera photo whose fix comes from a **mock-location app** is still sent **with** its location, but the file is **marked "Fake location"**.
- The marks are shown to **office staff only** (office, orchestrator, admin). Operators never see them: not in the app, and not readable through the API (RLS).
- The **Evidence** page and the **report workspace** show the **total** number of files with a fake location (and with a far network location) for the case, with a way to see those files.
- **Stale or rough fixes are not used**: a fix older than 2 minutes or less accurate than 100 m does not go on a photo. The photo then shows "No location".
- **Network cross-check**: the location of the phone's internet connection (from its IP address, at the moment of the shot) is compared with the photo's GPS. A large gap is marked "Network location far away".

What this cannot do (say so wherever the marks are explained): a rooted phone with hooking tools can hide the mock flag, and a VPN moves the network location. Mobile-data IP locations in India are coarse (state or telecom circle, sometimes a hub city hundreds of km away), so "Network location far away" is a **hint to look closer, never proof**. Gallery and shared files are not checked (D18): their EXIF GPS can be edited and the phone has no fix for them.

## Who reads it and when

| Reader | Moment | What they decide |
|---|---|---|
| Office employee at a desk, 1440 px, checking the field evidence or filling the report | Opens the Evidence page or the report workspace of a case | Whether the spot photos can be trusted as taken at the spot, or whether to ask for a re-visit (new task) or to call the operator |
| Orchestrator | Same pages, across operators | Whether an operator fakes locations repeatedly (later: per-operator count; not in this piece) |

## Phone (field app)

1. **Mock flag.** expo-location returns `mocked` on every Android location (`Location.isMock()` on Android 12+, `isFromMockProvider()` before). The camera keeps it with the fix: `Gps.mocked?: boolean`. When the fix used for a shot is mocked, the outbox file carries `location_mocked: true` and the post payload sends it. No message is shown to the operator (the decision is to mark, not to stop).
2. **Fresh, precise fixes only.** A fix is used for a shot only when `Date.now() - fix.timestamp ≤ 120 s` and `accuracy ≤ 100 m` (accuracy unknown counts as rough). `getLastKnownPositionAsync` may still prime the watch, but a stale last-known fix is dropped. While there is no usable fix, the camera note says "Waiting for a precise location… Photos taken now go without it." (replaces the current note while waiting). The age and accuracy limits are constants in a pure, tested function.
3. **Network token.** While the camera is open and the phone is online, the app fetches a **signed network token** from `GET {EXPO_PUBLIC_WEB_URL}/api/geo` when the camera opens and every 2 minutes after that. Each shot attaches the newest token if it is ≤ 5 minutes old (`OutboxFile.geo_token`); offline means no token, which means no network check. The token is opaque to the phone.
4. Gallery / shared / scanned / compiled / recorded files: none of the above.

## Network token (web Worker)

`apps/web/app/api/geo/route.ts` runs on the `toyam-web` Cloudflare Worker and reads Cloudflare's request geo (`cf.country`, `cf.region`, `cf.city`, `cf.latitude`, `cf.longitude`, `cf.asOrganization`). It answers `{ token }`, where

```
token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(GEO_TOKEN_SECRET, base64url(JSON payload)))
payload = { "v": 1, "at": "<ISO time, server clock>", "country": "IN", "region": "Maharashtra", "city": "Pune",
            "lat": 18.52, "lon": 73.85, "org": "Reliance Jio" }   // missing values are null
```

No IP address goes into the token, and the route stores nothing. It needs no sign-in (the token only says "a request came from this network at this time"). `Cache-Control: no-store`. When `GEO_TOKEN_SECRET` is not set, it answers 503 and the phone sends no token. Secret: Worker secret `GEO_TOKEN_SECRET`, plus the same value in Supabase Vault as `geo_token_secret`.

## Database

Migration `2026121110xxxx_location_checks.sql`, pgTAP `68_location_checks.test.sql`.

- Table **`evidence_location_checks`** (one row per evidence, insert-only, immutable like evidence): `evidence_id` (pk, fk), `case_id`, `location_mocked boolean not null default false`, `network_at`, `network_country`, `network_region`, `network_city`, `network_lat`, `network_lon`, `network_org`, `network_distance_km numeric`, `network_far boolean not null default false`, `created_at`. RLS: select for staff through `private.can_manage_case(case_id)`; **no policy for field operators**; no insert / update / delete grants to `authenticated` (written only by the security-definer posting function). An immutability trigger, as for evidence.
- **`post_thread_message`** (redefine from its latest definition, keep every existing behaviour) reads two new optional keys per file: `location_mocked` (boolean) and `geo_token` (text). It writes a check row only for camera files (`capture_source` camera) that have GPS, and only when there is something to record (mocked, or a valid token). Token handling, in `private.verify_geo_token(token text) returns jsonb` (security definer, `search_path = ''`, pgcrypto `hmac`, secret from Vault `geo_token_secret`): bad format, bad signature, no secret or `v ≠ 1` → ignored (null, never an error that loses the message). The token counts only when `|payload.at − capture time| ≤ 10 min`. `network_distance_km` = haversine(GPS, token lat/lon) when both are known. `network_far` = country present and ≠ `IN`, or distance > 300 km.
- Staff RPC / view for the counts: **`case_location_flags(p_case_id uuid)`** returning `mocked_count`, `far_count`, and `evidence_ids` of each kind, counting only files **in use** (`withdrawn_at is null and deleted_at is null`). Security invoker, so the table's RLS applies; operators get nothing.
- Regenerate `apps/web/lib/database.types.ts`.

## Office web

- **Evidence viewer** (the shared viewer: evidence board, thread attachments, report panel): under the location line, a warning block when the file has a check row:
  - "**Fake location** · The phone reported that this location came from a fake-GPS (mock location) app."
  - "**Network location far away** · At the time of the photo the phone's internet connection was in Pune, Maharashtra, about 640 km from the photo's location. Mobile network locations are often approximate: treat this as a hint."
- **Evidence page** (`/cases/[ref]/evidence`) and **report workspace** (`/reports/[caseRef]`): one summary line at the top when either count is > 0, e.g. "⚠ 3 files with a fake location · 1 file with its network location far away", with "Show these files" (filters the board / highlights them in the relevant-files panel). Nothing is shown when both are 0.
- Evidence tiles of flagged files get a small warning badge (staff only).
- Loaders retry without the new table/RPC (deploy order free), as for earlier columns.

## Not in this piece

Per-operator counts for the orchestrator; Play Integrity / root detection; blocking the camera; checks on videos and recordings; a report line in the generated PDF.

## Code

- Field: `src/capture/fix.ts` (usable fix), `src/capture/geoToken.ts` (token client), `app/camera.tsx`, `src/capture/prepare.ts`, outbox `toPostMessage`; tests `src/capture/location.test.ts`. The watch now ticks every 5 s (`timeInterval: 5000`) so a still phone keeps a fresh fix.
- Database: `20261211100000_location_checks.sql`; the check is also recorded for late / drain uploads (`private.post_field_files`); pgTAP `68_location_checks.test.sql`, `40_sec_negative_field` (operator reads nothing).
- Web: `app/api/geo/route.ts`, `lib/geo-token.ts` (token pinned against the pgTAP fixture), `lib/location-checks.ts`, `components/evidence/location-check-block.tsx`, tiles / board / report evidence panel. In the report workspace "Show these files" filters the current section's panel.
