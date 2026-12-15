# Toyam Alert (Android)

A small app for office staff, orchestrators and admins whose only job is to **ring** when a field operator sends an
SOS, until an orchestrator acknowledges (D90, spec `docs/26-sos.md`). Since decision 11 it also **rings for an SOS
sent by SMS** to this phone (one of the two SOS SMS numbers), with no internet on either side. Expo SDK 58 / React Native 0.88 / expo-router,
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
"Unrestricted", **Read SOS SMS** (phones that can receive SMS; `RECEIVE_SMS`; "Lets this phone ring for an SOS sent by
SMS when there is no internet. Toyam Alert only looks at messages that start with "TOYAM SOS" and never sends SMS.",
button **Allow**; after "Don't ask again" the app's settings page opens). "Not now" skips; Home keeps showing what is
missing. Shown once per user (users who finished setup before decision 11 see the Home warning instead).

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
registering… · full-screen alerts off (Allow) · battery (Open settings) · **"Cannot read SOS SMS"** ("Without internet
this phone does not ring for an SOS sent by SMS.", Allow; only on a phone that can receive SMS).

SOS SMS banners (decision 11) sit above the server SOS banners, same red: "SOS · Feroz Khan" (or "SOS · Unknown
sender · check before acting") / "Received by SMS 10:41 · not yet confirmed by the server", **Open**: an SMS this phone
received that the server has not linked yet and nobody acknowledged (last 24 h). States: loading ("Checking this phone…"),
no SOS yet, list not loaded / not up to date (offline line), pull to refresh. Removed: a settings page, history
filters, map (the web `/tracks` map has the full day).

#### SMS-only alert (decision 11) — same question, from what the SMS carries

Route `/sos/sms:<short id>` (the full-screen alert of an SMS ring, a Home banner). Shown while the server has not
linked the SMS to its SOS (no internet, or not forwarded yet); once linked it moves to the normal alert screen.

```
┌─ red ────────────────────────────────────────┐
│ SOS · Feroz Khan                          ×  │  or "SOS · Unknown sender · check before acting" (smaller)
│ Received by SMS 10:41 · 3 min ago            │
│ From +91 99999 00001                         │
│ [            Call Feroz                   ]  │  "Call the sender" when unknown (tel: of the SMS sender)
└──────────────────────────────────────────────┘
┌ amber ───────────────────────────────────────┐
│ Not yet confirmed by the server              │  or why the server did not raise it (unknown number, …)
│ Received by SMS on this phone. Other phones  │
│ ring once it reaches the server.             │
└──────────────────────────────────────────────┘
 LOCATION
┏ the one fix in the SMS: time, ± m, battery, [From the SMS], Open in Maps ┓   or "No location in the SMS. …"
 bottom: orchestrator / admin: note + Acknowledge (works offline: stops THIS phone; sent when online)
         office: "Ringing until an orchestrator acknowledges."
         acknowledged here: "Acknowledged on this phone at 10:45" · note · "Will be sent to the office when this
         phone is online." / "Sent to the office." · Close
```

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
| **All server names** (RPCs, tables, realtime) | `src/server.ts` (one adapter); the native module's `alert-device` calls in `modules/toyam-alarm/.../AlarmClient.kt` |
| SOS by SMS (decision 11): parser copy, ring ids, queue view, SMS-only screen | `src/sms/sosSms.ts` (tested against the server parser), `src/sms/alerts.ts` (tested), `src/ui/SmsAlertScreen.tsx`; native `SmsReceiver.kt`, `SmsAlerts.kt`, `SosSmsParser.kt` |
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
- Decision 11 (checked against `supabase/migrations/20261214200000_sos_sms_numbers.sql` and
  `supabase/functions/_shared/sos/alert-device.ts`, 2026-12-14):
  - JWT: `sos_sms_senders()` → rows `{profile_id, fe_name, e164}` (staff only), read at app start / foreground (and at
    most every 10 min on refresh) when online, handed to native (`setSmsSenders`); kept until sign-out.
  - Native, device credential: `{action:"sms", device_id, secret, from, body, received_at}` (`received_at` = the SMS
    timestamp, epoch ms) → `200 {ok:true, outcome, duplicate, sos_id, acknowledged}`; `outcome` `raised` / `joined`
    (with `sos_id`) or `unknown_sender` / `ambiguous_sender` / `rate_limited` / `not_sos` (no `sos_id`: nothing raised,
    the ring stays on this phone only). 400 / 413 → not sent again. 401 / 403 → kept, credential marked refused.
  - `state` entries carry `sms_short_id` and `client_short_id` (8 hex): the poll links a ringing `sms:<short id>` to
    that `sos_id` (also when another phone forwarded the SMS).
  - Offline acknowledgement, when online again (JS, user's JWT): forward the SMS first if not done (for the `sos_id`),
    then `acknowledge_sos(p_sos_id, p_note)`; a forwarded SMS that raised nothing is just marked done.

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

Acknowledge within reach every time (2026-12-16):

- **Locked**: the SOS screen itself opens (not Home), with Acknowledge at the bottom.
- **Unlocked, another app in front**: the pop-up notification has **Acknowledge** (orchestrator / admin phones; office
  phones have none). Tap → the app opens, the SOS turns green, every phone stops. On a locked phone Android may ask to
  unlock first.
- **A second SOS while one rings**: it pops up again (or opens full screen when locked); one notification, with
  "Acknowledge <first name>" for each.
- App opened from its icon while ringing: the alert screen opens by itself; × closes it and it stays closed until the
  app was in the background.
- Alert phone in airplane mode for over an hour, then open the app: still signed in (not the Sign in page).

Quick SMS check without the field app: from any phone, text `TOYAM SOS` to the Alert phone. It must ring as "Unknown
sender". If not, the Alert phone cannot read SMS (Android 15+, app installed from a file: App info → ⋮ → Allow
restricted settings → Permissions → SMS).

SOS by SMS (decision 11; the Kotlin `SmsReceiver`, `SmsAlerts`, `SosSmsParser` were never compiled either — watch
`Telephony.Sms.Intents.getMessagesFromIntent`, `SmsMessage.timestampMillis`, `goAsync`, the captured `var`s in
`SmsAlerts`, `registerDefaultNetworkCallback`). Two orchestrator phones with Toyam Alert set as the two SOS SMS numbers
(the web admin page is not built yet: an admin calls `set_sos_sms_numbers` for now), test numbers only:

15. **Mobile data off on both phones** (FE phone and receiving phone): SOS from the FE → both receiving phones ring at
    once, full screen over the lock screen: FE name (FE list cached earlier), "Received by SMS 10:41", the SMS location
    with Open in Maps, "Not yet confirmed by the server". Check the foreground-service start from the
    `SMS_RECEIVED` broadcast on Android 12, 13, 14+ (Samsung and Xiaomi): if refused, the notification shows without
    the looping sound — note which phones.
16. Data back on, receiving phone: within seconds (forward) the ring switches to the server SOS (same notification,
    the screen moves to `/sos/<id>`), and every other Toyam Alert phone and the web ring.
17. **Two phones forwarding the same SOS** (both numbers received it): one SOS on the server (`sos_alerts` one row, two
    `sos_sms_messages` rows joined), both phones link to it; acknowledging it once stops both.
18. **Offline acknowledge**: orchestrator on a receiving phone with data off → Acknowledge with a note → that phone stops,
    screen "Acknowledged on this phone … Will be sent to the office when this phone is online"; the other phone keeps
    ringing. Data back on (app open or not: the app sends it at the next open / network event while alive) → the
    acknowledgement reaches the server with the note, all phones stop. Office user on a receiving phone: no button.
19. **Dual-SIM receiving phone**: the SOS SMS to either SIM rings (one receiver for both SIMs); a multi-part (long)
    SMS typed by hand starting "TOYAM SOS" is joined and rings.
20. Unknown number: an SMS "TOYAM SOS" from a number not in the FE list rings with "Unknown sender · check before
    acting" and "The server does not know this number" after the forward; no other phone rings.
21. Other SMS (OTP, bank) never ring and stay in the inbox untouched; the default SMS app still shows the SOS SMS.
22. Process killed while an SMS ring is unlinked: the sticky restart rings it again from the queue.

## SOS by SMS (decision 11) — how it works on this phone

1. `SmsReceiver` (manifest receiver for `android.provider.Telephony.SMS_RECEIVED`, `android:permission`
   `BROADCAST_SMS`, permission `RECEIVE_SMS` from Setup; never `READ_SMS` / `SEND_SMS`) joins the PDUs of each sender
   (`Telephony.Sms.Intents.getMessagesFromIntent`) and keeps only texts starting with `TOYAM SOS` (any case, after
   trimming).
2. `SmsAlerts.onSms` parses it (`SosSmsParser`, port of the server parser; the JS copy `src/sms/sosSms.ts` is tested
   against the server on the same examples), names the sender from the cached FE list (one exact E.164 match, else
   "Unknown sender · check before acting": it still rings), stores it (prefs `toyam_alarm_sms`, 7 days) and **rings at
   once** under the ring id `sms:<short id>` (no short id in the text → first 8 hex of SHA-256 of sender | text |
   minute). A second SMS of the same SOS (another round, the other number) does not ring again once it is answered.
3. Forward to `alert-device` `sms` with the device credential: at once from the receiver (`goAsync`, 4 s timeouts),
   then before every 20 s poll while ringing, on the network callback (registered while something waits), and from
   the app (refresh). The answer's `sos_id` replaces the `sms:` ring with the server id (or stops it when acknowledged);
   the poll does the same from `sms_short_id` / `client_short_id`. A ring id `sms:…` is never stopped for "not listed"
   (neither by the poll nor by the app's reconcile).
4. Acknowledge while offline (orchestrator / admin only; the role is cached from sign-in): stops **this** phone's ring
   and queues it; when online the app forwards the SMS (if needed) and calls `acknowledge_sos`. Meanwhile the linked
   server SOS does not ring again on this phone. Office users see "Ringing until an orchestrator acknowledges."
5. After a process kill, unlinked SMS rings come back from the queue (sticky restart); the 30-minute sound cap applies
   as for any SOS without a server answer.

## Not built / open

- Screens not captured (see Verification). SMS-only alert screen, Setup "Read SOS SMS" and the Home SMS banner/warning
  also not seen.
- No iOS. No voice escalation (Q40).
- An SOS already linked to a server id cannot be acknowledged offline (only an `sms:` ring can).
- The FE list is cached only after the app has been opened online once since the last sign-in; before that every SOS SMS
  shows "Unknown sender".
- Google Play would not accept `RECEIVE_SMS` for this use without a declaration; the APK is sideloaded.
- The ringing notification does not show the FE's latest location text (only name + raised time); the alert screen
  does.
- Session storage uses chunked SecureStore instead of the field app's aes-js + SQLite (fewer dependencies); first
  sign-in on a real phone should confirm the session survives a restart.
