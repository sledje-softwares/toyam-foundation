# Toyam Alert (Android)

A small app for office staff, orchestrators and admins whose only job is to **ring** when a field operator sends an
SOS, until an orchestrator acknowledges (D90, spec `docs/26-sos.md`). Expo SDK 58 / React Native 0.88 / expo-router,
same pinned versions as `apps/field`; own package `in.toyam.alert`, scheme `toyamalert`, own signing key. The ring is
native (`modules/toyam-alarm`) and works with the JS side dead.

## Design brief (per `~/.claude/skills/ui-design-method`)

2026-12-13 · draft (not yet seen on a phone)

### Person and setting

- **Who:** office staff, orchestrators, admins of the firm. Orchestrators (and admins) can stop the ring; office
  staff cannot.
- **Device:** their own mid-range Android phone, portrait, often locked, in a pocket, on a desk, or on the bedside
  table at night.
- **Moment:** almost never opened on purpose. It opens itself: a loud alarm, the screen lights up over the lock screen,
  the person is startled, maybe half-asleep, maybe in a meeting. They need three facts in one look and one action.
- **Other moment:** once, at installation: sign in, allow notifications / full-screen alerts / battery, Test ring.
  Then occasionally: "is this still working?"

### Principles

1. **The alarm screen answers "who, where, has anyone answered?" in that order, top to bottom.**
2. One strong element per area: the name (header), the latest location (first card, Open in Maps), the bottom action.
3. Red means an open SOS, green means acknowledged, blue means "you can do this", amber means "a setting needs you".
   Never colour alone.
4. Night-proof: large name (28), 56 dp buttons in the thumb zone, nothing to read twice, no hidden gestures.
5. No way to silence the ring except acknowledging (decision 4): no dismiss button, no sign-out while ringing.

### Visual system

Same tokens as the field app (`apps/field/src/theme.ts`): grey screen `#EEF1F4`, white cards with 1 dp borders,
radius 14, text `#101828` / `#475467` / `#667085`, 16 dp gutter, 4 dp grid, Roboto. Differences: red `#B42318` is
reserved for an open SOS (header, banners), green `#067647` for acknowledged, the alert screen's name is 28/34 extra
bold and its main buttons are 56 dp. No icon set: words, plus a drawn ✓ / ! mark beside the status title. Kit:
`src/ui/kit.tsx` (Card, Button primary / secondary / quiet in action / SOS / done tones, Chip, SectionLabel,
StatusMark, MoreButton). Motion: screen fade; the alert slides up.

### Screens

#### Sign in — "Get this phone ready to ring."

Primary action: **Sign in**.

```
  Toyam Alert                                  red, 32 bold (the only brand moment)
  Rings this phone when a field operator
  sends an SOS.
 ┌──────────────────────────────────────┐
 │ Work email                            │
 │ [ name@toyaminvestigation.in       ]  │
 │ Password                              │
 │ [ ••••••••                    Show ]  │
 │ The email or password is not right.   │  red, only on error
 │ [              Sign in             ]  │
 └──────────────────────────────────────┘
  For office staff, orchestrators and admins.
```

Field operator → "Toyam Alert is for office staff. Field operators use the Toyam Field app." (signed out again).
Removed: mobile-number sign-in (staff have email accounts), "remember me", forgot-password flow ("ask the admin").

#### Setup — one step per screen, only the steps this phone needs

Primary action: the step's button (bottom, thumb). Steps: notifications (13+), full-screen alerts (14+), battery
"Unrestricted". "Not now" skips; Home keeps showing what is missing. Shown once per user.

```
  STEP 2 OF 3
  Allow full-screen alerts                     22 bold
  So the alert shows over the lock screen. In
  the next screen, turn on "Allow full screen
  notifications".

 [            Open settings             ]      56 dp, bottom
               Not now
```

#### Home — "Will this phone ring?"

Primary action: none when all is well (it just says so); otherwise the fix button of the first problem. Test ring is
secondary.

```
 Toyam Alert                              ⋮     ⋮ = name, role, Sign out
┌─ red ──────────────────────────────────────┐  only while an SOS is open, one per SOS
│ SOS · Feroz Khan                      Open │
│ Raised 10:41 · waiting for an orchestrator │
└────────────────────────────────────────────┘
┌────────────────────────────────────────────┐
│ (✓) Alerts are on                           │  green mark; red "!" + "Not ready for SOS"
│ This phone rings for SOS from field staff.  │  when something blocks
│ ─────────────────────────────────────────── │
│ Battery saver may delay alerts              │  amber warning (still rings)
│ Set Battery to "Unrestricted"…              │
│ [Open settings]                             │  one fix per item
│ [              Test ring               ]    │  5 s, same sound and notification
└────────────────────────────────────────────┘
 RECENT SOS
┌────────────────────────────────────────────┐
│ Feroz Khan                      10:41      │
│ [Open]                                     │  red chip
│ Ravi Patil                 12 Dec 18:02    │
│ [Acknowledged by Rahul]                    │  green chip
└────────────────────────────────────────────┘
```

Problems, most decisive first: no alarm module in this build · no Firebase in this build · notifications off ·
"SOS alarms" channel turned down · not registered (Register) · no internet (Check again). Warnings (still rings):
registering… · full-screen alerts off (Allow) · battery (Open settings). States: loading ("Checking this phone…"),
no SOS yet, list not loaded / not up to date (offline line), pull to refresh. Removed: a settings page, history
filters, map (the web `/tracks` map has the full day).

#### Alert — "Who needs help, where, and has anyone answered?"

Opens by itself over the lock screen (full-screen intent `toyamalert://sos/<id>`), from a Home banner, or from Recent.
Primary action: orchestrator / admin **Acknowledge** (stops every phone); office none (the screen says why).

```
┌─ red (2 SOS open: switcher strip above) ─────┐
│ SOS · Feroz Khan                          ×  │  28 extra bold, white
│ Raised 10:41 · 3 min ago                     │
│ [            Call Feroz                   ]  │  white button, 56 dp (hidden without a phone)
└──────────────────────────────────────────────┘
 LOCATIONS
┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓  first = latest, 2 dp dark border, bigger
┃ LATEST                                       ┃
┃ 10:46 · 1 min ago                            ┃
┃ ± 12 m   Battery 33 %   [Fake location]      ┃  amber chip only when mocked
┃ [            Open in Maps                 ]  ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
┌──────────────────────────────────────────────┐
│ 10:41 · 5 min ago                            │
│ Accuracy unknown  [At the SOS]               │  the fix taken when the SOS was sent
│ [Open in Maps]                               │
└──────────────────────────────────────────────┘
──────────────────────────────────────────────── bottom bar (thumb zone)
 orchestrator / admin:
 [ Note (optional), e.g. Calling him now      ]
 [              Acknowledge                   ]   56 dp blue
 office:
        Ringing until an orchestrator acknowledges.
 acknowledged (all roles; header turns green):
 Acknowledged by Rahul at 10:45                    green
 Calling him now
 [                 Close                      ]
```

States: no location yet ("No location yet. Their phone sends one every minute while the SOS is open."), not up to
date (offline line; reloads by itself on realtime events and every 30 s), not found / could not load (Try again,
Close), several open SOS (strip "2 SOS open · [Feroz Khan · 10:41] [Ravi Patil · 10:42]"). Removed: a map widget,
the FE's case list, coordinates as numbers (Open in Maps instead), a confirm dialog before Acknowledge (one tap; the
note is optional), any dismiss / snooze.

### Verification

**Not done:** no screen of this app has been captured (no device / emulator build in this session; the 7 GB laptop
does not build APKs in agent sessions). Before calling the UI done: capture Sign in, each Setup step, Home (all on /
each problem / open SOS / empty Recent), Alert (orchestrator, office, acknowledged, no location, two open SOS, over
the lock screen at night brightness) on a real phone at 360 and 412 dp, review against
`~/.claude/skills/ui-design-method/review-checklist.md`, fix, capture again.

## Setup (once)

1. **Firebase** (free; docs/26 "Setup"): create a project, add an Android app with package `in.toyam.alert`, download
   `google-services.json` to `apps/alert/google-services.json` (gitignored). Without it `expo prebuild` stops with a
   clear message; `ALERT_SKIP_FIREBASE=1` builds without push (Test ring and ringing while the app is open only).
2. Firebase → Project settings → Service accounts → Generate new private key → Supabase secret
   `FCM_SERVICE_ACCOUNT_JSON`; Vault `sos_dispatch_url` / `sos_dispatch_secret` + function secret
   `SOS_DISPATCH_SECRET` (server side, see `supabase/functions/sos-dispatch/README.md`).
3. `cp apps/alert/.env.example apps/alert/.env` and set the hosted values:

| Variable | Meaning |
| --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase API URL (hosted project URL; emulator `http://10.0.2.2:54321`). Also given to the native alarm for `alert-device`. |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Anon / publishable key only. Never a service-role or `sb_secret_` key. |

4. Build the APK with its **own keystore** (not the field app's), the same way as the field app
   (`npx expo prebuild --platform android`, then `./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`;
   on this laptop only detached, see CLAUDE.md). Install on every office / orchestrator / admin phone, sign in, finish
   setup, **Test ring**.

Development: `npm install` at the repo root (workspaces), then `npm run start -w apps/alert` against a dev client.
Checks: `npm run typecheck -w apps/alert`, `npm run lint -w apps/alert`, `npm test -w apps/alert`,
`npx expo export --platform android` (from `apps/alert`). Regenerate the sound / icons: `npm run sound` /
`npm run icons` (sharp from the workspace).

## Code map

| Part | Where |
|---|---|
| Screens | `app/sign-in.tsx`, `app/setup.tsx`, `app/index.tsx` (Home), `app/sos/[id].tsx` (Alert), gate in `app/_layout.tsx` |
| **All server names** (RPCs, tables, realtime) | `src/server.ts` (one adapter) |
| Session, role, field refusal | `src/auth.tsx`, `src/lib/roles.ts` (Q38 role list: `ACK_ROLES`) |
| Registration, setup state, SOS data, realtime, ring / stop reconciliation, sign-out | `src/ui/AlarmProvider.tsx` |
| Pure logic (tested) | `src/setup/status.ts` (Home card, setup steps), `src/sos/view.ts` (alert screen / Recent), `src/sos/parse.ts`, `src/sos/payload.ts` (FCM payload, Maps / tel links), `src/sos/reconcile.ts`, `src/alarm/registration.ts`, `src/alarm/ringing.ts`, `src/lib/time.ts` (India time), `src/lib/chunkedStore.ts` (session in SecureStore chunks) |
| Native adapter (null without the module) | `src/alarm/native.ts` |
| Native module | `modules/toyam-alarm` (README there) |
| Config plugin (manifest, services, Firebase) | `plugins/with-alarm.js` |
| Generated assets | `scripts/make-alarm-sound.mjs` → `modules/toyam-alarm/android/src/main/res/raw/sos_alarm.wav`; `scripts/make-icons.mjs` → `assets/*.png` |

## Server names used (checked against `supabase/migrations/20261213100000_sos.sql`)

- JWT (supabase-js): `register_alert_device(p_fcm_token, p_app_version)` → `{device_id, secret}`;
  `unregister_alert_device(p_device_id)`; `active_sos()`; `sos_history(p_limit, p_before)` (Recent, 20);
  `acknowledge_sos(p_sos_id, p_note)`; tables `sos_alerts` / `sos_locations` (alert screen detail, staff RLS) and
  `profiles` (FE / acknowledger names and phone); realtime `postgres_changes` on `sos_alerts` (all events) and
  `sos_locations` (insert).
- Native, no JWT: `POST {url}/functions/v1/alert-device` with headers `content-type`, `apikey`; bodies
  `{action:"state", device_id, secret}` and `{action:"token", device_id, secret, fcm_token}`; answer
  `{ok:true, sos:[{sos_id, …, acknowledged, acknowledged_at, latest:{lat, lon, accuracy_m, …}}]}`; 401 / 403 =
  credential refused.
- FCM data from `sos-dispatch`: `type` (`sos_ring` | `sos_stop`), `sos_id`, `fe_name`, `raised_at`, `lat`, `lon`,
  `accuracy_m` (strings; `""` when no location yet).

## Needs a real phone (nothing here was compiled or run on a device)

The Kotlin in `modules/toyam-alarm` **was never compiled** (no Gradle build in this session). First build: watch the
Firebase BoM version (`34.4.0`) resolving, `MediaPlayer.create(…, AudioAttributes, sessionId)`,
`setForegroundServiceBehavior`, `canUseFullScreenIntent` / `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT` (API 34),
`ToyamAlarmPackage` being picked up by autolinking (lock-screen flags), `R.raw.sos_alarm` from the module's
resources. Then on Samsung and Xiaomi phones, Android 13 and 14+:

1. Sign in as office, orchestrator, admin (each registers: an `alert_devices` row); a field user is refused.
2. Setup steps on 13 (notifications), 14+ (full-screen intent settings page opens for a sideloaded APK), battery
   Unrestricted page; Home "Alerts are on".
3. **Test ring**: 5 s at alarm volume in silent / vibrate mode; volume back afterwards.
4. **Killed from recents + locked + silent mode**: an SOS rings at alarm volume and the alert shows full screen over the
   lock screen; the volume keys do not silence it; no way to dismiss the notification.
5. **Doze 1 h**, then an SOS: the high-priority push wakes the phone and the foreground service starts (else the
   fallback notification appears without sound: note which phones).
6. Acknowledge on one phone (with a note): every other phone stops within seconds (stop push) or ≤ 20 s (poll) with
   the stop push blocked (airplane mode on the server side is not possible: block FCM with a firewall / data saver).
7. Office user: "Ringing until an orchestrator acknowledges.", no button; cannot sign out while ringing.
8. Two SOS at once: one notification "2 SOS open", the switcher strip, rings until both are acknowledged.
9. Phone offline 30 min while ringing: the sound stops after 30 min, notification stays; back online → the next push
   / poll rings again if still open.
10. New FCM token (clear Google Play services data): `alert-device token` updates the row; next app open keeps the
    registration.
11. Sign out: `unregister_alert_device`, no more rings; sign in as another user on the same phone: old row replaced.
12. Realtime: a new location appears on the open alert screen within seconds; acknowledgement turns it green.
13. Process killed while ringing (sticky restart): one poll restores the ring.
14. Do Not Disturb on: the alarm stream still sounds with default DND settings ("Alarms" allowed).

## Not built / open

- Screens not captured (see Verification).
- No iOS. No SMS / voice escalation (Q39, Q40).
- The ringing notification does not show the FE's latest location text (only name + raised time); the alert screen
  does.
- Session storage uses chunked SecureStore instead of the field app's aes-js + SQLite (fewer dependencies); first
  sign-in on a real phone should confirm the session survives a restart.
