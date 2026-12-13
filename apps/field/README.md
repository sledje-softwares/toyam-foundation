# Field app (Android)

Expo SDK 58 (React Native 0.88, expo-router, TypeScript strict). Pieces 5.1 to 5.3 skeleton: sign-in, case list,
read-only thread. Design: `docs/11-field-app.md`. Camera, gallery, share intent, ML Kit and the offline outbox
(`src/outbox/`) come later and need native modules, so this app runs as a **custom development build**
(`expo-dev-client`), not Expo Go.

## Setup

```bash
npm install                       # at the repo root (workspaces)
cp apps/field/.env.example apps/field/.env
```

Environment (`apps/field/.env`, gitignored):

| Variable | Meaning |
| --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase API URL. Emulator: `http://10.0.2.2:54321`. Phone: `http://<computer LAN IP>:54321`. |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Anon / publishable key only. Never a service-role key (RLS is the security boundary). |
| `EXPO_PUBLIC_WEB_URL` | D88: web app origin (`https://toyam-web…workers.dev`). The camera fetches `GET /api/geo` for a signed network token; empty or unreachable = photos go without a token. |
| `EXPO_PUBLIC_SOS_SMS_NUMBER` | D90: the firm's SOS SMS number (an SMS provider's inbound number, Q39). An SOS not confirmed by the server within 20 s, or sent with no network, also goes by SMS to it (no tap; max 3 per SOS). Empty = SMS path off and no SMS permission asked. Baked in at build time. |

## Run against the local stack

1. `npx -y supabase@3.1.0 start` (then `db reset` for seed data); `npx -y supabase@3.1.0 status` shows the keys.
2. Create a field operator (web admin, or the seed) with a mobile number and password. Sign-in is
   email + password on the hosted project (`FIELD_SIGN_IN = email_password`, D52) or mobile + password on the local seed (`mobile_password`, K4); one box takes either (`src/lib/login.ts`: an "@" means email, otherwise the number is normalised to `+91...`).
3. Build and install the dev client, then start Metro:
   ```bash
   cd apps/field
   npx expo run:android     # needs the Android SDK (ANDROID_HOME), a JDK 17 and an emulator or USB device
   npm start                # Metro for the dev client
   ```
   No Android SDK was available when this was scaffolded, so the native build is untested; the JS bundle
   (`npx expo export --platform android`) is verified. No EAS account or cloud build is needed for local builds.

## Native modules of our own

`modules/toyam-ocr` — local Expo module (autolinked from `modules/`, no config plugin): ML Kit text recognition with the
bundled Latin and Devanagari models (device OCR of the original photos since D73, upright via EXIF; docs/11 "Device OCR and description").

`modules/toyam-media` — local Expo module (D74 videos): androidx.media3 Transformer 1.9.0 compresses picked / shared videos
to MP4 (H.264 + AAC, short edge ≤ 720, ~2.5 Mbit/s, ≤ 30 fps) and `MediaMetadataRetriever` gives metadata and the poster
frame. Decisions in `src/capture/video.ts`; engine wiring in `src/outbox/outbox.ts` ("Videos (D74)" in `src/outbox/README.md`);
API in `modules/toyam-media/README.md`. Without the module (older build) videos go as picked (300 MB cap, chip only).

Share target (5.6): `expo-share-intent` (config plugin in `app.json` adds the Android `SEND` / `SEND_MULTIPLE`
intent filters at prebuild), handled in `src/ui/ShareIntake.tsx`, `src/share/`, `app/share.tsx` (docs/11 "Share to Toyam").
Both need a native rebuild (`expo prebuild` + Gradle) before they can be tried on a phone.

## Scripts

`npm run start | android | typecheck | lint | test` (vitest, pure logic in `src/lib`).

## Notes

- Session storage: LargeSecureStore (AES key in Keystore via expo-secure-store, encrypted session in
  expo-sqlite key-value storage), because a session exceeds the ~2 KB SecureStore limit.
- A non-field role is signed out straight after sign-in with a message.
- Cases come from `rpc field_case_list()`. The thread reads `case_messages` directly (no thread read function
  exists yet; RLS limits it to the operator's cases and non-staff messages).
- React: the web app hoists React 19.3.1; this app needs 19.3.0 for React Native 0.88, so it has its own copy
  in `apps/field/node_modules` and `metro.config.js` forces `react` to resolve there.
- D89 duty location trail: `modules/toyam-trail` (foreground service of type location, 10-minute tick, own SQLite
  queue, sends to the edge function `location-trail` with the device credential; manifest entries from
  `plugins/with-trail.js`), JS in `src/trail/` (pure, tested) + `src/ui/DutyProvider.tsx`, `src/ui/DutyCard.tsx`,
  `app/duty-start.tsx`, `app/duty-alert.tsx`. Not compiled or run on a phone yet: checks in `modules/toyam-trail/README.md`.
- D90 emergency SOS (`docs/26-sos.md`): native part in the same module (`SosSender.kt`, `SosStore.kt`, `SosSms.kt`,
  `SosNotifications.kt`; the "On duty" notification gets SOS → Send SOS / Cancel; `SEND_SMS` from `plugins/with-trail.js`),
  JS in `src/sos/` (pure, tested: words, SMS body checked against the server parser, off-duty state machine) +
  `src/ui/SosProvider.tsx`, `src/ui/SosBanner.tsx` (header SOS button, red banner), `app/sos.tsx`. Not compiled or run
  on a phone yet: checks in `modules/toyam-trail/README.md` "SOS (D90)".
