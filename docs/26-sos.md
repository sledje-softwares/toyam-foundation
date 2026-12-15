# 26 — Emergency SOS from the field (D90)

User request 2026-12-13: "a two click emergency SOS in our notification bar that urgently sends notification to all
office staff; not a single message tone but a continuous ring on the app until it is acknowledged; the ring is made
through a minimal app built for office staff, admins and orchestrators; on screen also pass on the last locations;
keep ringing until acknowledged by the orchestrator."

Builds on D89 (FE location trail, `docs/25-fe-location-trail.md`): the "On duty" ongoing notification of the trail
service is the notification-bar entry point, the trail's device credential sends the SOS, and the trail's queued fixes
are the "last locations".

## Decisions (user words first, defaults marked *default*)

1. **Two clicks from the notification bar.** Click 1: **SOS** action on the ongoing "On duty" notification. The
   notification turns into "**Send SOS to the office?**" with **Send SOS** and **Cancel** actions (and goes back by
   itself after 10 s). Click 2: **Send SOS**. No app opens, works on the lock screen, handled entirely in Kotlin
   (the JS side may be dead).
2. *default* **Off duty** there is no ongoing notification, so the field app also has an **SOS** button in the case-list
   header (click 1) → full-screen confirm "Send SOS to the office?" with a big **Send SOS** (click 2). Same server path.
   (Q37: should an "SOS" notification also show while off duty?)
3. **Who is alerted:** every active office, orchestrator and admin user, on every phone where they signed in to the
   office alert app (**Toyam Alert**, `apps/alert`), and on every open page of the office web (banner + sound).
4. **Continuous ring** on Toyam Alert: alarm sound in a loop on the **alarm** audio stream (rings in silent / vibrate
   mode; alarm volume raised to max while ringing and put back after), vibration pattern in a loop, full-screen alert
   over the lock screen. Nobody can silence it on their own phone except by acknowledging (only roles below).
5. **Acknowledged by the orchestrator** stops the ring everywhere. *default* **Admin may acknowledge too** (Q38). Office
   users see "Ringing until an orchestrator acknowledges" and cannot stop it. The acknowledgement takes an optional note
   ("Calling him now"). Acknowledgement is final and recorded (who, when, note); the alert stays in the history.
6. **Last locations on screen:** the alert screen (app and web) lists, newest first: the fix taken at the SOS (if any),
   then the FE's latest trail fixes (up to 5, last 2 h), each with time, "± accuracy", "Fake location" when mocked,
   and **Open in Maps** (`https://www.google.com/maps?q=<lat>,<lon>`). While the SOS is not acknowledged the FE's
   phone keeps sending a fix **every minute**; new fixes appear on the alert screens within seconds.
7. *default* **Visibility:** an SOS and its locations are visible to **all** staff (office, orchestrator, admin) —
   wider than the D89 trail rule on purpose (user: "all office staff … on screen pass on the last locations"). The FE
   who raised it sees its status on the phone ("Office alerted · waiting for an orchestrator" / "Acknowledged by
   Rahul, 10:42 · Calling him now"). Other FEs never see it.
8. *default* **No cancel by the FE.** A mistaken SOS is closed by the orchestrator's acknowledgement (note "false
   alarm"). An FE can send another SOS only after the previous one is acknowledged (a second press while one is open
   adds a fresh fix to the open one instead).
9. **SMS when the internet path fails** (user 2026-12-13: "leave the call; let the FE send an SMS to our server
   that triggers a ring to all our orchestrators and agents on the app"). The phone sends the SOS over the internet
   first; if the server has not confirmed it within **20 s**, or there is no network at all, the phone sends an
   **SMS automatically** (no extra tap; `SEND_SMS` permission granted at duty setup) to the firm's SOS number
   (`EXPO_PUBLIC_SOS_SMS_NUMBER`, set at APK build). An SMS provider receives it and calls our edge function
   `sos-sms`, which raises the SOS exactly like the internet path, so every Toyam Alert phone rings. Internet
   retries continue in parallel; when they get through, the server joins them to the same open SOS (one open SOS per
   FE). No phone calls are placed (user: "leave the call").
10. **Push:** Firebase Cloud Messaging (FCM HTTP v1, high-priority **data** messages) — the only way to wake a killed
    Android app. The firm (or developer) creates a free Firebase project once; see "Setup". Without it the office web
    banner still works and the dispatcher records `fcm_not_configured`.

11. **SMS to two numbers that ring through Toyam Alert** (user 2026-12-14: "let the message be sent to two numbers
    that triggers an event through that app"). The SOS SMS goes to **up to two numbers** set by an admin (web
    `/sos` → "SOS SMS numbers"; each a phone number + label). Typically two orchestrator phones running **Toyam Alert**,
    which reads incoming SMS (`RECEIVE_SMS`) and **rings at once, without internet on either side**, showing the FE
    (matched against a cached list of FE phone numbers) and the location in the SMS. When that phone is online it
    forwards the SMS to the server (`alert-device` action `sms`), which raises the SOS exactly like the provider path
    (same sender check, same joining), so every other Toyam Alert phone and the web ring too. A provider's inbound
    number (decision 9) can still be one of the two numbers; it is no longer required.
    - The FE phone keeps the two numbers from the server (`sos_sms_numbers()`, refreshed at every app start and duty
      start, cached on the phone); `EXPO_PUBLIC_SOS_SMS_NUMBER` stays as a build-time fallback when nothing is cached.
      Each SOS sends one SMS to each number (≤ 3 rounds as before).
    - Toyam Alert keeps the FE list (`sos_sms_senders()`: active FE name + phone, refreshed when online). An SMS
      starting `TOYAM SOS` from a number not in the list still rings (marked "Unknown sender · check before acting"):
      better a false alarm than a missed one on an offline phone; the server still refuses it (no ring elsewhere).
    - Stopping a ring that started from an SMS: the server acknowledgement stops it once the phone is online (matched by
      the short id). While the phone is **offline**, an orchestrator / admin on that phone can press **Acknowledge**:
      the ring stops on that phone and the acknowledgement is queued and sent when online. Office users cannot stop it.

### Contracts for decision 11 (two SMS numbers)

- Migration `20261214100000_sos_sms_numbers.sql`, pgTAP `71_sos_sms_numbers.test.sql`.
- Table `sos_sms_numbers`: `slot smallint pk check (slot in (1,2))`, `e164 text not null check (e164 ~ '^\+[1-9][0-9]{7,14}$')`,
  `label text check (char_length(label) <= 60)`, `updated_by → profiles`, `updated_at`. Numbers are entered by an admin
  on hosted, **never in git / seed** (personal data).
- `sos_sms_numbers()` → `table(slot, e164, label)`: callable by active field operators and staff.
- `set_sos_sms_numbers(p_numbers jsonb)` → `[{slot, e164, label}]` (0–2 items, replaces all; numbers normalised with
  the same rule as the SMS sender matching: 10-digit Indian → +91…): **admin only**, audited `SOS_SMS_NUMBERS_SET`.
- `sos_sms_senders()` → `table(profile_id, fe_name, e164)`: active field operators with a usable phone; staff only
  (Toyam Alert caches it to name the sender of an SMS while offline).
- `alert_device_state` entries gain `sms_short_id` (text or null) and `client_short_id` (first 8 hex of
  `client_sos_id`), so a phone ringing for an SMS short id can match the server SOS.
- `alert-device` action **`sms`** (device credential): `{action:'sms', device_id, secret, from, body, received_at}` →
  `raise_sos_by_sms` with provider `alert_app` and `provider_message_id = 'app:' || sha256(normalised from | body |
  received_at truncated to the minute)` (two receiving phones forwarding the same SMS dedupe to one row). Answer
  `{ok:true, outcome, duplicate, sos_id, acknowledged}` (same outcomes as `sos-sms`). Same rate limits as `state`.
- Toyam Alert local ring id for an SMS: `sms:<short id>`; replaced by the server `sos_id` once the forward answer or a
  state poll links them (by `sms_short_id` or `client_short_id`).
- Offline acknowledgement (orchestrator / admin only, on the phone that rings from an SMS): stops that phone's ring,
  queued in the app; when online the app forwards the SMS first (to get the `sos_id`), then calls
  `acknowledge_sos(sos_id, note)`.

## FE phone (field app)

### Notification bar (on duty, Kotlin, `toyam-trail`)

- The ongoing "On duty" notification gains an action **SOS** (red, first action). Tap → `TrailService` re-posts the
  same notification id as "**Send SOS to the office?** · Tap Send SOS. The office phones will ring." with actions
  **Send SOS** / **Cancel**; after 10 s without a tap it returns to the normal text. Actions are `PendingIntent`s to
  the service (`ACTION_SOS_ARM`, `ACTION_SOS_SEND`, `ACTION_SOS_CANCEL`), `FLAG_IMMUTABLE`, so they work on the lock
  screen (Android may ask to unlock for actions; that is acceptable).
- **Send SOS** → `SosSender` (new, in the same module):
  1. writes the SOS to the module's SQLite (`sos_outbox`: `client_sos_id` uuid v4, `raised_at` with offset, battery,
     state `queued`) — never lost;
  2. attaches the latest trail fixes from `TrailStore` (≤ 5, ≤ 2 h old, newest first, already sent or not);
  3. sends at once (`POST sos-raise`), then asks for a current fix (high accuracy, give up after 20 s) and sends it as
     an update (`POST sos-update`);
  4. switches the duty tick to **every 1 minute** while the SOS is open (each tick also posted to `sos-update`), back
     to 10 minutes when a response says `acknowledged`;
  5. notification while open: "**SOS sent · office phones are ringing** · Waiting for an orchestrator" (high priority,
     own channel "SOS"), then "**SOS acknowledged by Rahul** · Calling him now" (stays until tapped / next duty).
     Not confirmed after 20 s / no network: SMS sent automatically, notification "**SOS sent by SMS** · Trying the
     internet too"; SMS failed too (no signal): "**SOS not sent yet · no signal** · Trying again" (SMS retried every
     60 s, at most 3 SMS per SOS).
- Retries every 15 s and on the network callback until the server accepts; the queued SOS survives app kill / reboot
  (sent at next app open).

### In-app (any time signed in)

- Case-list header: a red outlined **SOS** button (44 px, thumb zone, top right next to ⋮). Tap → screen `app/sos.tsx`:
  red, one question "**Send SOS to the office?**", one sentence "All office phones will ring until an orchestrator
  answers. Your location is shared.", big **Send SOS** (bottom, thumb), quiet **Cancel**.
- On duty: the screen calls the native `sendSos()` (same path as the notification). Off duty: JS sends with the
  signed-in session (`raise_sos` RPC via `sos-raise` with JWT), takes a fix with expo-location (20 s), sends it, and
  sends a fix every minute **while the app is open** (no background service off duty).
- After sending, the same screen shows the status (sent / sent by SMS / not sent yet / acknowledged by … + note) and
  the time; it is reachable from a red banner on the case list while an SOS is open.

## Office phone: Toyam Alert (`apps/alert`, Android only)

A separate small Expo app (same Expo SDK and pinned versions as `apps/field`, own package `in.toyam.alert`, own
signing key) whose only job is to ring. Users: office, orchestrator, admin (field users are refused at sign-in).

### Screens (person: office staff / orchestrator; phone in pocket or on the desk, maybe at night)

1. **Sign in** — email + password (hosted staff accounts). After sign-in: notification permission (13+), full-screen
   intent permission (14+, settings link if denied), battery "Unrestricted" hint (Samsung / Xiaomi), then register.
2. **Home** — one question "Will this phone ring?": a status card "**Alerts are on** · This phone rings for SOS
   from field staff" (or what is missing, each with its fix button: notifications off / full-screen off / not
   registered / no internet), **Test ring** (rings 5 s locally), then **Recent SOS** (last 20: FE, time, state).
   Sign out in ⋮ (unregisters the device).
3. **Alert** (full-screen over the lock screen while ringing, also opened from Recent) — question "Who needs help,
   where, and has anyone answered?":
   - red header "**SOS · Feroz Khan**", "Raised 10:41 · 3 min ago", **Call Feroz** (tel: from `profiles.phone`; hidden
     if none);
   - **Locations** list (decision 6), newest first, each row: time, "± 12 m", "Fake location" chip when mocked,
     battery, **Open in Maps**. The first row is bigger ("Latest").
   - bottom: orchestrator / admin: note box + big **Acknowledge** (stops every phone). Office: "Ringing until an
     orchestrator acknowledges." (no button). After acknowledgement: green "Acknowledged by Rahul at 10:45 · Calling
     him now", the ring stops, the screen stays until closed.
   - Several open SOS at once: a list at the top, ring until all are acknowledged.

### Native (Kotlin module `apps/alert/modules/toyam-alarm`)

- `AlarmMessagingService` (extends `FirebaseMessagingService`; no expo-notifications in this app so there is exactly
  one FCM service): on data `type=sos_ring` → start `AlarmService` (foreground service type `mediaPlayback`, allowed
  from a high-priority FCM message) unless the SOS id is already ringing or known acknowledged; on `type=sos_stop` →
  stop that id. `onNewToken` → stored and re-registered at next app open (and via `alert-device` with the device
  credential at once).
- `AlarmService`: `MediaPlayer` looping the bundled alarm sound (`res/raw/sos_alarm.ogg`, generated, not copyrighted)
  with `AudioAttributes.USAGE_ALARM`; saves and raises `STREAM_ALARM` volume, restores on stop; `Vibrator` waveform
  repeat; ongoing notification on channel "SOS alarms" (importance high, `CATEGORY_ALARM`, full-screen intent to the
  app's activity with `toyamalert://sos/<id>`); partial wake lock while ringing. **Polls** `alert-device` `state`
  every 20 s while ringing (device credential, works without JS) and stops ids that are acknowledged, so a missed
  `sos_stop` never leaves a phone ringing. Max ring 30 min per SOS on one phone without a server answer (then keeps the
  notification, stops the sound; the server re-sends every minute anyway).
- Activity flags while an alarm rings: `setShowWhenLocked(true)`, `setTurnScreenOn(true)`.
- **Acknowledge within reach every time** (user 2026-12-16): locked → the SOS screen; unlocked in another app → the
  pop-up notification with an **Acknowledge** action (orchestrator / admin; opens the app, which acknowledges and shows
  the result); each new SOS pops up again while another rings; opening the app while it rings shows the alert.
- The FCM payload carries enough to show the notification without network: `sos_id`, FE name, raised_at, latest
  lat/lon/accuracy (≤ 4 KB).

## Server

### Database (migration `20261213100000_sos.sql`, pgTAP `70_sos.test.sql`)

- `sos_alerts`: `id uuid pk`, `client_sos_id uuid unique not null`, `profile_id → profiles` (the FE), `device_id uuid`
  (field device, null when raised with a JWT off duty), `raised_at timestamptz` (device), `received_at timestamptz
  default now()` (trusted), `battery_pct smallint`, `source text check in ('notification','app','sms')`, `sms_short_id text` (8 hex, when raised by SMS),
  `acknowledged_at`, `acknowledged_by → profiles`, `ack_note text (≤ 500)`, `last_dispatch_at`, `dispatch_count int`.
  Acknowledgement columns set once (trigger); rows never deleted. Partial unique index: one open SOS per FE
  (`acknowledged_at is null`).
- `sos_locations`: `id bigint identity`, `sos_id → sos_alerts`, `client_point_id uuid unique` (idempotent), `source
  text check in ('sos_fix','trail','update')`, `recorded_at`, `received_at default now()`, `lat`, `lon`,
  `accuracy_m`, `mocked`, `battery_pct`; insert-only.
- `alert_devices`: `id uuid pk`, `profile_id → profiles` (staff), `fcm_token text`, `secret_sha256 text`,
  `app_version`, `registered_at`, `last_seen_at`, `finished_at` (sign-out / deactivated). One active row per FCM token.
- RLS: staff (office, orchestrator, admin) `select` all `sos_alerts` / `sos_locations` (decision 7) — **not** through
  `can_manage_case`. A field user selects only their own `sos_alerts` (and their locations). `alert_devices`: owner
  reads own rows; no direct writes for `authenticated`.
- RPCs:
  - `raise_sos(p_client_sos_id, p_raised_at, p_battery, p_source, p_locations jsonb)` — field operator (JWT) **or**
    service role with `p_profile_id` / `p_device_id` (edge function after the device-credential check). Idempotent on
    `client_sos_id`; if the FE already has an open SOS, adds the locations to it and returns it. Returns
    `{ sos_id, acknowledged_at, acknowledged_by_name, ack_note }`.
  - `add_sos_locations(p_sos_id, p_locations)` — same callers; FE must own the SOS; idempotent per point; returns the
    same status object (so the phone learns about the acknowledgement from every update).
  - `acknowledge_sos(p_sos_id, p_note)` — orchestrator / admin only (role list in one place, Q38); sets the columns
    once; returns the row.
  - `register_alert_device(p_fcm_token, p_app_version)` — staff only; returns `{ device_id, secret }` (secret shown
    once; hash stored); finishes older rows with the same token. `unregister_alert_device(p_device_id)`.
  - `alert_device_state(p_device_id, p_secret)` — service role (from the edge function): open SOS ids + their
    acknowledgement + latest location, and updates `last_seen_at`.
  - `active_sos()` — staff: open SOS + latest 6 locations each, FE name + phone.
- Dispatch: `after insert` on `sos_alerts` and `after update of acknowledged_at` → `private.wake_sos_dispatch()`
  (pg_net, Vault `sos_dispatch_url` / `sos_dispatch_secret`, same pattern as `private.wake_pipeline()`, never fails
  the caller). `pg_cron` job `sos-redispatch` every minute: calls it while any SOS is open (re-sends `sos_ring`; phones
  ignore an id that is already ringing).
- Realtime: `sos_alerts` and `sos_locations` in the `supabase_realtime` publication (web banner, app foreground).

### Edge functions

- `sos-raise` / `sos-update` — one function `sos` with `action` (`raise` | `update`), `--no-verify-jwt`. Auth either
  the field device credential (`device_id` + `secret`, exactly as `location-trail`: active field operator, device not
  finished) **or** a field user's JWT (off-duty in-app path). Body ≤ 64 KB, ≤ 20 locations, 30 requests / device /
  minute. Calls the RPCs; answers the status object.
- `sos-dispatch` — `--no-verify-jwt`, secret header from Vault. Loads open SOS (and those acknowledged since the last
  dispatch), active `alert_devices` of active staff, and sends FCM v1 data messages (`priority: high`, `ttl: 60s` for
  ring, `600s` for stop): `type`, `sos_id`, `fe_name`, `raised_at`, `lat`, `lon`, `accuracy_m`. Google OAuth token
  from the service-account JSON (secret `FCM_SERVICE_ACCOUNT_JSON`, JWT signed with WebCrypto RS256, token cached in
  memory); a token answered `UNREGISTERED` finishes that device. Logs `event: sos_dispatch` with counts, never tokens.
  Without the secret: logs `fcm_not_configured`, 200.
- `alert-device` — `--no-verify-jwt`; actions `state` (device credential → `alert_device_state`) and `token`
  (device credential + new FCM token, from `onNewToken`).

- `sos-sms` — inbound SMS webhook, `--no-verify-jwt`, URL secret (`/sos-sms?key=<SOS_SMS_WEBHOOK_KEY>`, constant-time
  compare) plus the provider's own signature when it has one. Provider-neutral: a small adapter per provider maps the
  request to `{ from, text, received_at, provider_message_id }` (adapter `generic` = JSON or form fields `from`,
  `text`; the real provider is Q39). Normalises `from` to E.164 (+91…), finds the **active field operator whose
  `profiles.phone` matches** (no match / several matches → logged `sos_sms_unknown_sender`, 200, nothing raised —
  never ring on an unknown number), parses the body and calls the service-role raise RPC with `source = 'sms'`.
  Idempotent on `provider_message_id` and on the SOS short id per FE. Rate limit 10 SMS per sender per 10 min.
- **SMS body** (≤ 160 GSM-7 characters, readable by a person too):
  `TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z` = short id (first 8 hex of `client_sos_id`), latest fix
  lat,lon (5 decimals; `nofix` when none), accuracy m, battery %, fix time UTC `HHMM` + `Z`. Parser tolerant of extra
  spaces / lower case; anything after `TOYAM SOS` that does not parse still raises an SOS without a location.
- An SMS can be sent from a spoofed number in theory; the worst case is a false alarm that an orchestrator
  acknowledges. No device secret travels by SMS.

Shared code in `supabase/functions/_shared/sos/` (pure handlers + FCM message builder + Google JWT signer), Node tests
in `services/intake/test/sos*.test.ts` (Deno + Node type stripping rules from CLAUDE.md).

## Office web

- `components/sos/sos-banner.tsx` in the `(app)` layout for staff: subscribes to `sos_alerts` / `sos_locations`
  (realtime) and loads `active_sos()` on mount. While any SOS is open: a red bar fixed at the top of every page
  "**SOS · Feroz Khan · 10:41** — Latest location 10:46 · ± 12 m · Open in Maps", **View** (opens a dialog with the
  same content as the app's Alert screen) and, for orchestrator / admin, **Acknowledge** (note + confirm). A looping
  alarm (Web Audio oscillator, no file) plays while open; browsers block sound until the user has clicked the page once,
  so the bar shows "Click to enable sound" until then. Stops when acknowledged.
- `/sos` history page (nav item "SOS", staff): all alerts, newest first, with acknowledgement and locations.

## Setup (once, by the firm or developer — not automatable here)

1. Create a Firebase project (free), add an Android app with package `in.toyam.alert`, download
   `google-services.json` to `apps/alert/google-services.json` (gitignored).
2. Firebase console → Project settings → Service accounts → Generate new private key → Supabase secret
   `FCM_SERVICE_ACCOUNT_JSON` (whole JSON).
3. Vault: `sos_dispatch_url` (= functions URL + `/sos-dispatch`), `sos_dispatch_secret` (random) and the same value
   as function secret `SOS_DISPATCH_SECRET`.
4. SMS: an inbound SMS number from a provider (Q39) with its webhook set to `…/functions/v1/sos-sms?key=…`; secret
   `SOS_SMS_WEBHOOK_KEY`; every FE's mobile number in `profiles.phone` (admin Users page). Field APK:
   `EXPO_PUBLIC_SOS_SMS_NUMBER` = that number.
5. Build the Toyam Alert APK (own keystore) and install it on every office, orchestrator and admin phone; sign in; Test
   ring.

## Not in this piece

iOS; phone calls of any kind (user: "leave the call"); escalation to phone calls (e.g. Exotel) if nobody acknowledges in N minutes (Q40); FE cancel;
live map (the locations are a list with Maps links; the D89 `/tracks` map shows the full day).

## Needs a real phone

SOS by SMS with mobile data off (and with data on but the server blocked, to check the 20 s switch); notification actions on the lock screen (Samsung, Xiaomi; Android 13 and 14+); SOS with no internet then reconnect;
1-minute ticks during an open SOS with the screen off; Toyam Alert killed from recents and the phone locked + silent
mode → rings at alarm volume, full screen over the lock screen; Doze for 1 h then SOS (high-priority FCM wakes it);
acknowledgement on one phone stops all others within a minute even with the stop push blocked (poll); two SOS at once;
Android 14 full-screen intent permission for a sideloaded APK.

## Open questions

- **Q37** Show an "SOS" notification also while off duty (needs a sticky notification all day; Android 14+ lets users
  swipe it away)? Default: no, in-app SOS button off duty.
- **Q38** May an admin acknowledge, or only orchestrators? Default: both.
- **Q39** *Answered 2026-12-13 (user): an inbound number from an SMS provider* (not an office phone). Still open: which
  provider (candidates with an inbound 10-digit number + webhook: Exotel, SMSGatewayHub, SpringEdge, SMSINDIAHUB);
  the server is provider-neutral (`generic` adapter), the chosen provider's adapter is added once its webhook format
  is known.
- **Q40** Escalation when nobody acknowledges within N minutes (automatic voice call through a provider, or ring the
  FE's emergency contact)? Default: none; phones keep ringing.
