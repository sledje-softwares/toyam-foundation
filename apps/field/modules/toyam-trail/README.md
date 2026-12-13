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
