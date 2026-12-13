# 25 — FE location trail while on duty (D89)

User decisions 2026-12-11:

- The field app sends the FE's location **every 10 minutes while the FE is on duty**. The FE starts and ends duty with a switch in the app (**on-duty switch**, not tied to tasks).
- When a location cannot be sent (no internet), it is **stored on the phone with its time** and sent with the next successful send. Nothing is lost while the phone is offline.
- When the location cannot be **recorded** (location turned off, permission removed, no fix), that is recorded too, with its time, so the office sees *why* there is a gap.
- While on duty and location is off: the app sends the FE to the **"Turn on location" system dialog**; a **notification** is shown when location comes back on; an **alert on the screen** whenever GPS is off or no location could be recorded, leading to the location dialog again.
- Office sees the track on a **free map** (OpenStreetMap tiles via Leaflet). **Each dot** (a location received by the server) opens a popup with a **shareable Google Maps link** built from its latitude and longitude.
- **Who sees a track:** orchestrator and admin see every FE. An office employee sees an FE's points only for the times that FE held a task on a case the office employee manages (D44 scope, `task_holds` windows).
- **Retention:** a point is kept until every case it belongs to (a case on which the FE held a task at that moment) is **closed + 30 days**. A point taken while the FE held no task is kept **30 days**.

Background location permission (`ACCESS_BACKGROUND_LOCATION`) **stays blocked**. Tracking runs in a foreground service of type `location`, which Android allows with the ordinary "while using the app" permission as long as the service is started while the app is open (the FE taps Start duty). The ongoing notification is shown the whole time: tracking is never hidden (same rule as recordings, see memory "recording is consented").

## Who reads it and when

| Reader | Moment | Question | Decision |
|---|---|---|---|
| FE (operator), outdoors, one hand, weak signal | Morning: starts work; during the day: glances at the app | "Is my location being shared? Is anything wrong?" | Start / end duty; turn location back on when told |
| Orchestrator at a desk, 1440 px | Checking an FE's day, or a complaint ("the FE never came") | "Where was this FE between 10:00 and 13:00? Did they reach the garage / spot?" | Trust the visit, call the FE, or open a re-visit task |
| Office employee at a desk | Reviewing field work on one of their cases | "Did the FE go where the task said, and when?" | Same, for their own cases only |

## Phone (field app)

### Duty card (case list, top)

One card above the case list, the only duty control:

- Off duty: "**Off duty** · Your location is not shared." Primary button **Start duty**.
- On duty, healthy: "**On duty since 09:12** · Location sent 10:40" (+ " · 3 waiting to send" when the queue is not empty). Secondary button **End duty** (confirm: "End duty? Your location stops being shared.").
- On duty, problem (amber/red, same card): "**Location is off** · The office cannot see your route." / "**Could not get your location** since 10:40" / "**Location permission removed**", with button **Turn on location** (or **Open settings** for the permission case).

### Start duty

1. First time only: a short explanation screen. "While you are on duty, Toyam Field sends your location to the office every 10 minutes, also when the app is closed. A notification shows the whole time. Office staff see your route for the cases you work on; your points are deleted 30 days after those cases are closed. End duty when you stop work." Buttons **Start duty** / **Not now**. Shown again if the text version changes.
2. Location permission (foreground, already used by the camera). Denied → card shows "Location permission needed" + **Open settings**; duty does not start.
3. Notification permission (Android 13+). Denied → duty still starts (the service notification is exempt), but warn: "Turn on notifications to be told when location goes off."
4. Location services off → `Location.enableNetworkProviderAsync()` (Google "Turn on location" dialog). Declined → duty starts anyway and the problem state + alert below apply.
5. Start the native service; it records `duty_start` and takes a fix immediately.

### While on duty (native foreground service)

- **Ongoing notification** (cannot be swiped): "On duty · sharing your location every 10 minutes". Tap opens the app.
- **Tick every 10 minutes**, also with the screen off and in Doze (alarm allowed while idle; drift of a few minutes is acceptable). Each tick records exactly one point:
  - location permission missing → `permission_off`;
  - location services off → `location_off`;
  - otherwise ask the fused provider for a current fix (high accuracy, give up after 60 s) → `fix` (lat, lon, accuracy, `mocked` from the platform, fix time) or `no_fix`.
- **Immediately** on a location on/off change (runtime `PROVIDERS_CHANGED` receiver while the service runs): record `location_off` / `location_on` with the time. On `location_on`, also take a fix at once and post a notification "**Location is on again** · Your route is being shared." (auto-dismiss after a minute; cancels the "off" notification).
- On `location_off` / `permission_off` / two `no_fix` in a row: post a **high-priority notification** (own channel "Location problems"): "**Location is off** · You are on duty. Tap to turn location on." Tap opens the app on the duty alert, which calls the location dialog.
- **Alert on the screen**: whenever the app is in the foreground (opened, or brought back) while on duty and the latest state is `location_off`, `permission_off` or repeated `no_fix`, a modal: "**Location is off** — You are on duty. The office cannot see your route." **Turn on location** (system dialog; for the permission case **Open settings**). It comes back every time the app returns to the foreground while the problem lasts. "Could not get your location" variant: "Go under open sky and keep location on." **Try again** (asks for a fix now) / **Location settings**.
- **Queue and send.** Every point is first written to the service's own SQLite file (survives app kill and reboot), then sent. A send is tried after every new point and when the network comes back (NetworkCallback). Up to 500 points per request, oldest first; on failure the points stay and are retried at the next tick (no data dropped). The server answer lists the accepted `client_point_id`s; only those are removed. The card shows "N waiting to send".
- **Restart.** If Android kills the service and restarts it (sticky), it records `duty_resumed` and continues. If Android refuses to restart a location service from the background (Android 14 rule without background permission), the service cannot run: at the next app open while duty is on, the app restarts it (records `duty_resumed`) and the office map shows the gap as "No updates (phone off or app stopped)". After a reboot the same happens at the next app open. No boot receiver.
- **End duty during a location problem asks why** (user decision 2026-12-13): while the card shows a problem (location off, permission removed, no fix), End duty opens a sheet "Why are you ending duty?" with **Work finished for today** / **No signal here** / **Other reason** (Other needs a note, ≤ 200 characters) and **End duty** / **Stay on duty**. The answer goes on the `duty_end` point (`end_reason`, `end_note`) and the office map lists it ("10:52 Duty ended · No signal here") next to the problem before it. A plain End duty (no problem) keeps the simple confirm. Sign-out records `end_reason` `signed_out`.
- **End duty**: record `duty_end`, send what is queued, stop the service (it stays alive until the queue is sent or 10 minutes pass; anything still queued is sent at the next app open or next duty).
- **Sign-out** ends duty first (same as End duty). Points already recorded are still sent with the device credential.
- **Server says the device / user is no longer allowed** (401 / 403 from the function: deactivated user, remote sign-out finished): stop the service, drop nothing, show the card as off duty.

### Point format (phone → server)

```json
{ "client_point_id": "uuid v4", "kind": "fix", "recorded_at": "2026-12-11T10:40:02.123+05:30",
  "lat": 18.52043, "lon": 73.85674, "accuracy_m": 12.5, "mocked": false, "battery_pct": 64 }
```

`end_reason` ∈ `work_finished`, `no_signal`, `other`, `signed_out` and `end_note` (≤ 200 characters) only on `duty_end` (the server drops them on other kinds and drops an unknown reason). `kind` ∈ `duty_start`, `duty_end`, `duty_resumed`, `fix`, `no_fix`, `location_off`, `location_on`, `permission_off`. `lat` / `lon` / `accuracy_m` / `mocked` only on `fix` (also on `duty_start` / `duty_resumed` / `location_on` when the fix came at once: the service records the fix as a separate `fix` point instead; keep the event points location-free). `recorded_at` is device time with offset; `battery_pct` optional on every point.

## Server

### Edge function `location-trail` (no JWT; device credential, like `field-drain`)

`POST /functions/v1/location-trail`, body `{ "device_id": "<uuid>", "secret": "<device secret>", "points": [ … ≤ 500 ] }`.

- Device check exactly as `field-drain` (hash of `secret` against `field_devices.secret_sha256`, `finished_at is null`); the profile must be an **active field operator**. Unknown / wrong secret → 401; inactive user or wrong role → 403. The secret is never logged.
- Calls the service-role RPC `record_location_points(p_profile_id, p_device_id, p_points jsonb)`; answers `200 { "accepted": ["<client_point_id>", …] }` — accepted includes points that were already stored (idempotent).
- Per-point validation in the RPC: unknown kind, lat/lon out of range, `fix` without lat/lon, `recorded_at` more than 10 minutes in the future or older than 30 days → **skipped and still listed as accepted** (dropping a bad point must not block the queue forever); counted in the response as `"rejected": n`.
- Body cap 256 KB; 30 requests per device per minute (in-memory, as other functions).

### Database (migration `20261211200000_location_trail.sql`, pgTAP `69_location_trail.test.sql`)

- Enum `location_point_kind` (own migration statement before use; same file is fine if it is created before the table).
- Table **`location_points`**: `id bigint identity pk`, `profile_id uuid not null → profiles`, `device_id uuid not null`, `client_point_id uuid not null unique`, `kind location_point_kind not null`, `recorded_at timestamptz not null` (device clock), `received_at timestamptz not null default now()` (trusted, rule 3), `lat double precision`, `lon double precision`, `accuracy_m real`, `mocked boolean`, `battery_pct smallint`, checks (lat −90…90, lon −180…180, fix ⇒ lat/lon not null). Index `(profile_id, recorded_at)`.
- **Insert-only**: no update; delete only by the purge function (trigger refuses any other delete, as evidence does, with a guard that lets the purge through).
- **RLS select** via `private.can_see_location_point(profile_id, recorded_at)` (security definer, `search_path = ''`): orchestrator / admin → true; office → exists a `task_holds` row of that profile whose `[held_from, coalesce(held_until, now())]` covers `recorded_at` and whose task's case passes `private.can_manage_case`. Field operators: **no select** (not even their own points; the phone keeps its own status). No insert / update / delete grants to `authenticated`.
- `record_location_points(...)`: security definer, `GRANT EXECUTE` to `service_role` only.
- Staff RPCs (security invoker so RLS applies):
  - `location_trail(p_profile_id uuid, p_from timestamptz, p_to timestamptz)` → points ordered by `recorded_at` (cap 5 000), plus for each point whether it was received late (`received_at − recorded_at > 15 min`).
  - `location_trail_people()` → FEs whose points the caller may see: `profile_id`, name, state (`profiles.region`, D87), on duty now (last duty event is `duty_start` / `duty_resumed` with no later `duty_end`), last point time and kind.
- **Purge**: `private.purge_location_points()` + `pg_cron` daily job `location-trail-purge` (03:30 IST). Deletes a point when `recorded_at < now() − 30 days` and no `task_holds` window of its profile covers `recorded_at` on a case that is not finished, or that finished less than 30 days ago. "Finished" = case status `closed` or `cancelled`; finish time from `case_status_history`. Batched (e.g. 10 000 rows per run), `where` on every delete (safeupdate).
- Regenerate `apps/web/lib/database.types.ts`.

## Office web

### Page `/tracks` (nav item "FE tracks", for office, orchestrator, admin)

- **Left column (320 px):** FE picker (from `location_trail_people()`; on-duty FEs first, each with state and "On duty · last 10:40" / "Off duty · last seen 11 Dec"), date (default today, dd/mm/yyyy, prev / next day buttons) or a from–to range when opened from a task. Under it the **day summary**: "On duty 09:12 – 18:40 · 48 locations", then a **timeline list** of the problems only: "10:50 – 12:10 Location off", "13:20 – 15:00 No updates (phone off or app stopped)", "Received late: 14 locations (sent when the phone was back online)". Clicking a line pans the map there.
- **Map (rest of the screen, full height):** Leaflet with OpenStreetMap tiles and the required attribution. Fixes as dots joined by a line in time order; first dot marked "Start", last dot "Latest" (bigger). A gap > 25 minutes between fixes is drawn dashed. Dots of `mocked` fixes in a warning colour (staff only, links to D88). Location-off spans as a small marker at the last known fix. Accuracy circle only when a dot is selected. Fit bounds to the day's fixes.
- **Popup on a dot:** time recorded ("10:40:02, Thu 11 Dec"), "Sent 12:05 (phone was offline)" when late, accuracy "± 12 m", battery, "Fake location (mock app)" when `mocked`, then the **Google Maps link** shown as text `https://www.google.com/maps?q=18.52043,73.85674` with **Copy link** and **Open**. Coordinates with 5 decimals.
- Empty states: "No locations for this FE on 11 Dec." / "This FE was not on duty on 11 Dec." Office employees with no visible FE: "You can see an FE's route only while they hold a task on one of your cases."
- **Entry from a task:** `/tasks/[id]` gets "Route during this task" (only when the viewer may see it) → `/tracks?fe=<assignee>&from=<held_from>&to=<held_until or now>`.
- CSP: add `https://tile.openstreetmap.org` to `img-src` (and nothing else); Leaflet from npm, loaded client-side only. Loaders tolerate the missing RPC (deploy order free).

## Not in this piece

Live auto-refresh of the map (reload button only); geofencing / distance to the case address; per-FE distance travelled and allowance reports; iOS; FE seeing their own route on the phone; boot auto-start.

## Needs a real phone

10-minute ticks with the screen off for 2 h (Doze), on a Samsung and a Xiaomi (aggressive battery savers: may need "Unrestricted" battery mode — add a hint on the explanation screen if ticks stop); airplane mode for 1 h then reconnect (all points arrive, in order, marked late); turning location off / on from the quick settings (notification + alert + map labels); kill the app from recents while on duty; reboot while on duty; battery use over a working day.
