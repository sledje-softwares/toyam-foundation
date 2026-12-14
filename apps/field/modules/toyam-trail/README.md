# toyam-trail (local Expo module, Android)

D89 FE location trail while on duty (spec: `docs/25-fe-location-trail.md`). Autolinked from `apps/field/modules` like
`toyam-recorder`. The manifest entries (FOREGROUND_SERVICE, FOREGROUND_SERVICE_LOCATION, POST_NOTIFICATIONS, WAKE_LOCK,
ACCESS_NETWORK_STATE, the `<service>` of type `location`, the alarm `<receiver>`) come from the config plugin
`plugins/with-trail.js`, so they survive `expo prebuild`. `ACCESS_BACKGROUND_LOCATION` stays in app.json's
`blockedPermissions`: a location foreground service started while the app is visible needs only the while-in-use
permission. No SCHEDULE_EXACT_ALARM, no boot receiver.

app.json's `expo-location` plugin keeps `isAndroidForegroundServiceEnabled: false`: that flag only adds expo-location's
own foreground service (used by `Location.startLocationUpdatesAsync`), which we do not use; our `TrailService` declares
its own type and permission. Turning it on would add an unused service and permission.

**Tracking is never hidden:** the ongoing "On duty" notification shows the whole duty (same rule as recordings).

## What runs where

| Part | Where |
|---|---|
| Card text, alert texts, when the alert shows / returns, restart and flush at app open | `src/trail/status.ts` (pure, tested) |
| Start duty order (permission → notifications → location dialog → start) | `src/trail/startFlow.ts` (pure, tested) |
| Point format, server-answer rules (mirror of the edge function contract) | `src/trail/point.ts` (pure, tested) |
| JS adapter (null without the module: no duty card) | `src/trail/native.ts` |
| React wiring, alert sheet, foreground handling | `src/ui/DutyProvider.tsx` (mounted in `app/_layout.tsx`) |
| Duty card on the case list | `src/ui/DutyCard.tsx` |
| First-time explanation | `app/duty-start.tsx` |
| Deep link from the "Location is off" notification | `app/duty-alert.tsx` (`Linking.createURL('duty-alert')`, given to the service) |
| Sign-out / remote sign-out end duty first | `src/ui/OutboxProvider.tsx` (`endDutyForSignOut`) |
| Foreground service, tick, fixes, on/off receiver, notifications | `TrailService.kt`, `TrailAlarmReceiver.kt`, `TrailNotifications.kt` |
| Queue (SQLite `toyam_trail.db`) + prefs + Keystore-encrypted device secret | `TrailStore.kt` |
| Sending to `location-trail` | `TrailSender.kt` |
| Points (`recorded_at` with offset, battery, mocked) | `TrailPoints.kt` |

## API (`ToyamTrail`)

| Call | Does |
|---|---|
| `startDuty({ url, anonKey, deviceId, secret, alertUrl?, resumed? })` → status | Stores config + credential, starts `TrailService` in the foreground. `resumed: true` = app-open restart (records `duty_resumed`). Rejects `ERR_PERMISSION` without the location permission. |
| `endDuty(reason, note)` → null | Records `duty_end` (with `end_reason` / `end_note` when given: asked when duty is ended during a location problem; `signed_out` on sign-out), stops the tick, sends the queue, stops the service (≤ 10 min). Works without a running service. |
| `getStatus()` → status | `{ onDuty, running, since, lastKind, lastPointAt, lastFixAt, lastSentAt, queued, locationEnabled, permission, noFixStreak, stoppedReason }` (times epoch ms; permission and location read live). |
| `requestFixNow()` → `{ kind }` | `fix` / `no_fix` / `location_off` / `permission_off` / `off_duty`. Does not move the 10-minute schedule. |
| `flush()` → status | Sends the queue now (app open with points left and no service). |

Event `onStatus(status)` on every change.

## Service behaviour (short)

- **Tick:** `AlarmManager.setAndAllowWhileIdle(ELAPSED_REALTIME_WAKEUP, +10 min)` → `TrailAlarmReceiver` → the running
  service (why this alarm and not a handler / WorkManager / exact alarm: comment at the top of `TrailService.kt`). Each
  tick records exactly one point: `permission_off`, `location_off`, or a fused current fix (high accuracy, 60 s) → `fix`
  / `no_fix`. A partial wake lock (≤ 90 s) covers the fix and the send.
- **On / off:** runtime `PROVIDERS_CHANGED` receiver → `location_off` / `location_on` at once; on `location_on` a fix
  at once and "Location is on again · Your route is being shared." (timeout 60 s).
- **Problem notification** (channel "Location problems", high): on `location_off`, `permission_off`, or the second
  `no_fix` in a row. Tap → `toyamfield://duty-alert` → the alert sheet. Title per problem ("Location is off" /
  "Location permission removed" / "Could not get your location"), like the duty card.
- **Queue:** every point goes to SQLite first, then a send (after each point and on network back). ≤ 500 per request,
  oldest first, per device credential. Only accepted ids that were in the batch are removed. 401 / 403 → the credential
  is blocked (points kept, not counted), the duty stops, the card shows off duty. Blocked points older than 31 days are
  deleted (the server would skip them).
- **Restart:** START_STICKY → `duty_resumed`. If Android refuses (no permission, background start of a location
  service), the service stops quietly (records `permission_off` + notification when that is the cause) and the app
  restarts it at the next open.

## Screens (design brief, per `~/.claude/skills/ui-design-method`)

FE outdoors, one hand, weak signal, glancing at the case list between visits. Question: "Is my location being shared?
Is anything wrong?" One action per state.

```
 Good morning, Feroz                    (·)
 2 cases · ✓ everything sent
 ┌──────────────────────────────────────┐   off duty: neutral white card
 │ Off duty                              │   card title
 │ Your location is not shared.          │   secondary
 │ [            Start duty            ]  │   primary (the morning action)
 └──────────────────────────────────────┘

 ┌──────────────────────────────────────┐   on duty, healthy: one quiet row, nothing to do
 │ ✓ On duty since 09:12    [End duty]  │   green check + body strong; small secondary button
 │   Location sent 10:40 · 3 waiting…   │
 └──────────────────────────────────────┘

 ┌─ red tint, red border ───────────────┐   problem: the card speaks up
 │ ⚠ Location is off                     │   red card title (amber for "Could not get your location")
 │   The office cannot see your route.   │
 │ [        Turn on location          ]  │   primary (Open settings / Try again per problem)
 │              End duty                 │   quiet: duty can always be ended
 └──────────────────────────────────────┘
 [ Open 2 | Completed 2 ]
```

Alert (bottom sheet, thumb zone; comes back on every foreground while the problem lasts; "Not now" hides it until then):
alert icon, "Location is off" / "You are on duty. The office cannot see your route.", **Turn on location** (Google
dialog) or **Open settings**; no-fix variant "Go under open sky and keep location on.", **Try again** / **Location
settings**. Explanation screen: the spec text, **Start duty** (primary, right) / **Not now** (quiet) in the bottom bar.

Removed / not added: no map or route on the phone (spec), no per-point list, no "last fix accuracy", no duty timer.

## Needs a phone (NOT COMPILED OR RUN HERE)

The Kotlin was never compiled (no Gradle build in this session) and nothing ran on a device; the screens were not
captured. Before the first APK: `./gradlew assembleRelease` must compile the module (watch `Priority` /
`CurrentLocationRequest` from play-services-location 21.0.1, `Location.isMock`, `getSystemService` nullability).
On a phone (Samsung and Xiaomi, Android 13 and 14+):

1. **Start duty** from the card: explanation once, permission prompt, notification prompt (13+), Google location dialog
   when location is off; ongoing "On duty · Sharing your location every 10 minutes" notification appears; first `fix`
   reaches the server; card shows "On duty since … · Location sent …". Android 14: the `location` service type is
   accepted (no SecurityException) with only while-in-use permission.
2. **Screen off 2 h** (Doze): a point every ~10 minutes (drift of a few minutes OK). If ticks stop on Samsung / Xiaomi,
   battery mode "Unrestricted" is needed → add the hint to the explanation screen (spec).
3. **Fixes with the screen off** are real (not `no_fix`): while-in-use access holds for a service started from the
   foreground.
4. **Quick settings location off / on:** `location_off` / `location_on` at once, "Location is off" notification, tap
   opens the app on the alert, Turn on location → Google dialog → "Location is on again" notification (gone after a
   minute) + immediate fix.
5. **Airplane mode 1 h** then reconnect: points queued ("N waiting to send" on the card), all arrive in order on the
   network callback, marked late on the office map.
6. **Indoors / basement:** two `no_fix` → amber card + notification; Try again takes a fix.
7. **Kill from recents** while on duty: service keeps running (or Android restarts it → `duty_resumed`); if it is gone,
   the next app open restarts it (`duty_resumed`). **Reboot** while on duty: no auto-start; next app open restarts.
8. **Revoke the location permission** in Settings while on duty (Android kills the process): `permission_off` +
   notification after the sticky restart, card "Location permission removed" + Open settings at next open.
9. **End duty:** confirm, `duty_end` sent, notification changes to "Duty ended · Sending your last locations" then
   disappears; offline: the queue is sent at the next app open.
10. **Sign out while on duty:** duty ends first; points still arrive. **Deactivate the FE** (403) or finish a remote
    sign-out (401): the service stops, card off duty, nothing dropped on the phone.
11. **Mock location app:** `mocked: true` on the fix.
12. **Battery** over a working day (compare with a day off duty).
13. **Notifications denied** (13+): duty starts, snackbar "Turn on notifications to be told when location goes off.";
    the service still runs (Android 13+ then lists it only in the notification drawer's Task Manager / "active apps");
    the problem notifications are dropped.
14. **Android 14+ users can swipe away** the ongoing notification; the service keeps running (no way to prevent it).

## SOS (D90)

Spec: `docs/26-sos.md` (decisions 1, 2, 6, 8, 9, 11; "FE phone (field app)", "SMS body", "Contracts for decision 11"). Server contract:
`supabase/functions/sos/README.md`. No phone calls of any kind (user decision).

### What runs where

| Part | Where |
|---|---|
| Words of every state, phase rule, native status parsing | `src/sos/status.ts` (pure, tested); the Kotlin copy of the words is in `SosSender.texts()` |
| SMS body (mirror of the server parser) | `src/sos/sms.ts` (tested against the server's `parseSosSms` / `formatSosSms` and its examples); Kotlin `SosSms.body()` |
| Request bodies, answer rules | `src/sos/api.ts` (tested through the server's own `handleSos`); Kotlin `SosSender.send()` / `onAnswer()` |
| Retry / SMS / fix timing (reference for both paths) | `src/sos/job.ts` (pure, tested); Kotlin `SosSender.step()` |
| JS adapter (null on an APK without the SOS functions) | `src/sos/native.ts` |
| React wiring, off-duty JS path, Send | `src/ui/SosProvider.tsx` (inside `DutyProvider` in `app/_layout.tsx`) |
| Header SOS button, red banner | `src/ui/SosBanner.tsx` (case list) |
| SOS screen | `app/sos.tsx` (also `toyamfield://sos` from the "SOS" notification) |
| SMS numbers (decision 11): read, cache, fallback, round rule, "SMS backup on (2 numbers)" | `src/sos/numbers.ts` (pure, tested); adapter `src/sos/smsNumbers.ts` (RPC `sos_sms_numbers()` with the user's JWT at app start / foreground when online and at Start duty; secure-store key `toyam.field.sos_sms_numbers`, kept across restarts and sign-out) |
| SMS permission at Start duty | `src/trail/startFlow.ts` `smsPermission` (asked only when there is an SOS SMS number: cached server numbers or `EXPO_PUBLIC_SOS_SMS_NUMBER`) |
| Notification actions, armed / status notifications | `SosNotifications.kt` (+ one line in `TrailNotifications.ongoing`) |
| Store (`toyam_sos.db`: `sos_outbox`, `sos_points`, `recent_fixes`; prefs `toyam_sos`) | `SosStore.kt` |
| Raise / update / poll / SMS fallback / own fixes / wake lock | `SosSender.kt` |
| SmsManager, sent / delivered results, one GSM-7 part | `SosSms.kt` |
| Hooks in the duty service | `TrailService.kt`: SOS actions in `onStartCommand`, `SosSender.onDutyFix` on every fix, 1-minute tick while open (`tickMs`, `scheduleSosTick`, `onSosChanged`), `SosSender.resume` at duty start |

### API additions (`ToyamTrail`)

| Call | Does |
|---|---|
| `configureSos({ smsNumbers, smsNumber, openUrl? })` → sos status | Stores the SOS SMS numbers (`smsNumbers`: ≤ 2 from `sos_sms_numbers()`, prefs `sms_numbers`; `smsNumber`: the build-time fallback, used only when `smsNumbers` is empty; both empty = SMS off) and the deep link of the "SOS" notification. JS calls it at every app start and whenever the numbers change. An older JS without `smsNumbers` leaves the stored list as it is. |
| `sendSos({ source })` → sos status | On duty only (else rejects `ERR_SOS_OFF_DUTY`; JS then uses the JWT path). Same path as the notification's Send SOS; while one is open it adds a fresh fix instead. |
| `getSosStatus()` → sos status | `{ exists, clientSosId, sosId, source, raisedAt, confirmedAt, acknowledgedAt (server ISO text), acknowledgedByName, ackNote, smsCount, smsSentAt, smsInFlight, smsBackup ("on" / "no_number" / "no_permission" / "unavailable"), smsNumberCount, lastFixAt, pending, blocked }` (latest SOS: open, or acknowledged in the last 12 h). Also resumes an SOS left open when the process died. |
| `sendSosSms({ number, body })` → `{ result }` | One SMS to one number for the off-duty JS path (JS calls it once per number per round): `sent` / `failed` / `no_permission` / `unavailable`. Works without duty. |

Event `onSos(sos status)` on every SOS change.

### Server calls (exactly)

`POST {EXPO_PUBLIC_SUPABASE_URL}/functions/v1/sos`, headers `content-type: application/json`, `apikey: <anon key>`;
native adds no Authorization (device credential in the body), JS off duty adds `Authorization: Bearer <access token>`.

```jsonc
{ "action": "raise", "device_id": "…", "secret": "…",            // native only
  "client_sos_id": "<uuid v4>", "raised_at": "2026-12-13T10:41:02.120+05:30", "battery_pct": 64,   // battery: native only
  "source": "notification" | "app", "locations": [ /* ≤ 20, newest first: trail (≤ 5, ≤ 2 h) + whatever fix is ready */ ] }
{ "action": "update", "device_id": "…", "secret": "…", "sos_id": "<from the raise answer>", "locations": [ /* ≤ 20, or [] = poll */ ] }
```

Location `{ client_point_id, source: "sos_fix" | "trail" | "update", recorded_at (with offset), lat, lon, accuracy_m?, mocked?, battery_pct? }`.
Trail fixes get a fresh id per SOS (`UUID.nameUUIDFromBytes(client_sos_id|trail point id)`), so a fix attached to two SOS
is stored twice instead of rejected.

Answers: 200 → confirmed (state `confirmed`), locations marked sent, `acknowledged: true` → state `acknowledged`, the
tick goes back to 10 minutes and the loop stops; 401 / 403 → internet path blocked (SMS still tried); 404 → raise again
(same `client_sos_id`, idempotent); 400 / 413 → those locations dropped; else retry in 15 s (429: `Retry-After`, 15–60 s).

### Timing (same in Kotlin and `src/sos/job.ts`)

- Internet: raise at once; not confirmed → retry every 15 s and at once on the network callback; confirmed → new fixes
  at once, poll every 60 s until acknowledged.
- SMS: only while not confirmed and the SMS backup is on; at once with no network (or a refused credential), else 20 s
  after the raise. Each **round** sends one SMS to each number (≤ 2, decision 11); the round counts as sent when at
  least one number's SMS was taken by the network (sent result OK); otherwise again every 60 s, at most 3 rounds per SOS.
  The screens name the numbers only as a count: "SMS backup on (2 numbers)" (duty card while on duty, SOS confirm
  screen); "SMS backup off" wording unchanged. Body:
  `TOYAM SOS <first 8 hex of client_sos_id> <lat,lon 5 dp | nofix> a<acc m> b<battery %> t<HHMM UTC>Z`, one GSM-7 part
  (≤ 160 plain characters), never divided. The server joins the SMS and the internet raise on the short id.
- Fixes: a 20 s high-accuracy fix at the SOS (`sos_fix`); the duty tick every minute while open (each trail fix is also
  an SOS `update`; handler backup 65 s if Doze delays the alarm); without a running duty service the sender takes its
  own fix every minute. Off duty (JS): a fix at once and every minute while the app is open.
- Wake lock: held by SosSender for the first 30 minutes of an open SOS (renewed every 5 s step); later the duty alarm
  and the network callback drive the retries.
- An SOS the phone never heard acknowledged stops being "open" on the phone after 24 h (both paths); the server keeps it.

### Notification words (spec)

Armed: "Send SOS to the office?" · "Tap Send SOS. The office phones will ring." [Send SOS] [Cancel]. Status (channel
"SOS", alerts once per phase, ongoing while open): "Sending SOS…" · "Trying to reach the office" (quiet) → "SOS sent ·
office phones are ringing" · "Waiting for an orchestrator" / "SOS sent by SMS" · "Trying the internet too" / "SOS not sent
yet · no signal" · "Trying again" (" · SMS backup off") → "SOS acknowledged by Rahul" · "<note>" (or "The office has your
SOS."; until tapped, 12 h at most).

### Screen brief (per `~/.claude/skills/ui-design-method`)

Person: FE in trouble, outdoors, one hand, maybe at night, maybe weak signal. Entry: header **SOS** (red outline, 44 dp,
next to the menu) or the red banner. Confirm state: light red screen, red ring icon, "Send SOS to the office?" (28 sp
bold), one sentence, SMS-backup hint only when the permission is missing, big red **Send SOS** (72 dp) at the bottom in
the thumb zone, quiet **Cancel** under it. After sending: the same place shows the status title, body and "Sent 10:41 ·
Acknowledged 10:45"; green with a check once acknowledged; one **Close**. Removed: no map, no list of locations, no
cancel of a sent SOS (decision 8), no call button (user decision).

### Needs a phone (NOT COMPILED OR RUN HERE)

The Kotlin was never compiled; nothing ran on a device. Before the first APK, `./gradlew assembleRelease` must compile
the module (watch `SmsManager` via `getSystemService` on API 31+ with the `getDefault()` fallback, the 5-argument
`registerReceiver` with `RECEIVER_NOT_EXPORTED` on 33+, `Notification.Action.Builder(Icon, …)`, `lateinit` locals).
On a phone (Samsung and Xiaomi, Android 13 and 14+):

1. **Two clicks** on duty: is the **SOS** action visible on the "On duty" notification without expanding it (the duty
   channel is low importance, Android may show it collapsed in "Silent")? Does the armed notification pop up with
   Send SOS / Cancel visible (channel "SOS confirm", high, silent)? Is the action text red? Back to "On duty" after 10 s;
   Cancel works.
2. **Lock screen**: SOS / Send SOS from the lock screen (Android may ask to unlock: acceptable).
3. **Internet path**: Send SOS → office phones ring within seconds; status notification "SOS sent · office phones are
   ringing"; acknowledgement on Toyam Alert → "SOS acknowledged by …" within a minute; tick back to 10 minutes.
4. **SMS with mobile data off**: one SMS to each of the two numbers at once (both orchestrator phones with Toyam Alert
   ring without internet, see `apps/alert/README.md`), "SOS sent by SMS · Trying the internet too"; data back on → the internet
   raise joins the same SOS on the server (short id). **Data on but the server blocked** (wrong URL build / firewall):
   SMS after 20 s.
5. **No signal at all** (airplane mode): "SOS not sent yet · no signal · Trying again"; at most 3 SMS tries, 60 s apart;
   airplane off → raise goes through.
6. **Dual SIM** (no default SMS SIM / "ask every time"): does `sendTextMessage` fail? If so, pick a subscription.
7. **SEND_SMS refused** at Start duty: snackbar "SMS backup off…"; SOS still works over the internet; SOS screen hint.
8. **Screen off 30 min** with an open SOS: a location every ~minute on the office alert screen (wake lock + handler
   backup in Doze).
9. **Kill from recents / reboot** with an unconfirmed SOS: sent at the next app open (or duty resume).
10. **Off duty** in the app: JWT raise, expo-location fix, a fix a minute while open; SMS via the module when granted.
11. Second Send SOS while one is open: no new SOS, a fresh fix appears on the alert screen.
