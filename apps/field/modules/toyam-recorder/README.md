# toyam-recorder (local Expo module, Android)

Background audio / video recording for the field app. Autolinked from `apps/field/modules` like `toyam-media`. The
manifest entries (RECORD_AUDIO, the foreground-service permissions and types, the `<service>`) are added by the config
plugin `plugins/with-recorder.js`, so they survive `expo prebuild`.

A foreground service records in fixed-length **clips** (default 60 s). Each finished clip is reported to JS and queued
on the outbox, so a long recording reaches the office in pieces, nothing is lost if the app is killed, and the operator
can lock the phone. The operator starts and stops recording; the service runs while the app is backgrounded or the
screen is locked. **Recording is never hidden:** an ongoing notification (with a Stop action) and the OS microphone /
camera indicators are shown the whole time — this module does not try to bypass those guards.

All decisions (clip length, encoding targets so the D74 pipeline keeps the clip byte for byte, which clips to keep, how
a clip becomes an outbox message) are pure TypeScript in `src/recorder/session.ts` + `segment.ts` + `controller.ts`,
tested with a fake engine (`src/recorder/recorder.test.ts`). The JS adapter is `src/recorder/native.ts`; it is null when
the module is missing (Expo Go, web, an older build), and the record screen then shows "needs the latest app".

## API (`ToyamRecorder`)

| Call | Does |
|---|---|
| `start(options)` → `{ sessionId }` | Starts `RecorderService` in the foreground. `options`: `{ video, audio, segmentMs, videoShortEdge, videoBitrate, videoFrameRate, audioBitrate, audioSampleRate, audioChannels, outputDir (file:// cache folder), notifTitle, notifBody }`. RECORD_AUDIO (and, for video, CAMERA) must already be granted — the JS screen asks first. |
| `stop()` → `null` | Finalises the current clip and stops the service. |
| `isRecording()` → `Boolean` | The service's live flag. |
| `setTorch(on)` | Light for a video recording; may be set before `start`, off again when the recording ends. |
| default view | `RecorderPreviewView` (JS: `src/recorder/RecorderPreview.tsx`): live picture of the running video recording, fitted, not cropped. Mount it only while recording (expo-camera must be unmounted: one user of the lens at a time). |

Events: `onSegment { sessionId, index, uri, mediaType, startedAtMs, durationMs, width, height }` per finished clip
(`durationMs` is the media duration read from the finished file with `MediaMetadataRetriever`, not the wall clock: D86
lays parts end to end by it; a file whose duration cannot be read is deleted and not emitted);
`onStopped { sessionId, reason }` (`'user'` = the operator stopped; anything else — `camera_lost`, `error`,
`destroyed` — the service gave up); `onError { code, message }`.

### From the "On duty" notification (D91, `RecorderShortcut.kt`)

`toyam-trail` depends on this module: its notification calls `RecorderShortcut.addActions`. `status()` (also: what is
being recorded and the notification's case), `setShortcut(caseId?, taskId?, label?, openUrl?)`, `shortcutParts()` (JSON
notes of parts waiting on disk), `ackShortcutPart(name)`, `clearShortcut()` (sign-out), `uploadsDone()`; event
`onStarted`. `RecorderUploadService` runs the JS task `ToyamRecorderUpload` after every part of any recording.

### Playback (D86, crop screen and recording bubbles)

One `android.media.MediaPlayer` for the app. Sequencing across parts and crop ranges is pure TypeScript
(`src/recording/player.ts`); the adapter is `src/recording/playerNative.ts`.

| Call | Does |
|---|---|
| `playerLoad(uri)` → `{ durationMs }` | Opens a `file://` or `https://` (evidence-view link) source, replacing what was loaded. |
| `playerPlay()` / `playerPause()` | Start / pause. |
| `playerSeek(ms)` → `null` | Seek in the loaded file. |
| `playerPosition()` → ms | Position in the loaded file. |
| `playerRelease()` | Release the player. |
| `playerPicture()` → `true` | This build has `PlayerVideoView` (older builds: a video plays its sound only). |
| view `PlayerVideoView` `{ active }` | The picture of the playing video. The player draws into the newest mounted view whose `active` is true (JS: the view of whoever owns the player); the frame is letterboxed, never cropped. |

`playerSeek` asks for the exact frame (`SEEK_CLOSEST`, Android 8+), so crops are marked to the frame.

### Picture (2026-12-19)

Where a video shows its picture on the phone: the crop screen (above the timeline, `stills="always"`), the video
recording bubble once played from it, and the file sheet of a video file (gallery / shared clip, a crop's cut file;
`src/ui/recording/VideoFilePlayer.tsx`). `src/ui/recording/VideoPicture.tsx` layers the native view, then a **still
frame** of the exact moment at the playhead whenever the video is not moving (toyam-media `frame` with `exact: true`,
`MediaMetadataRetriever.OPTION_CLOSEST`; logic in `src/recording/stills.ts`: part + offset, short evidence-view link for
server parts, 24 frames cached in `cache/toyam-stills`, wiped at sign-out), then the thread's poster before the place
was ever played. Stills are used rather than the paused MediaPlayer surface because phones differ in whether a seek
while paused (or before the first `start()`) draws a frame. An open crop shows its first and last frame beside Start /
End, made again after each ±1 s.

Event `onPlayerEnded {}` when the loaded file played to its end.

## How a clip is made

- **Audio:** `MediaRecorder` — AAC in MP4 (`.m4a`, `audio/mp4`), mono, 44.1 kHz, ~128 kbit/s.
- **Video + audio:** `MediaRecorder` (H.264 + AAC MP4) fed by a Camera2 capture session (back camera; the preview
  view is an optional second target, dropped when the app goes to the background, and the clip goes on without it;
  opening the camera is retried up to 5 times before the first clip, while expo-camera lets go of it). Short edge ≈ 720, ~2.5 Mbit/s, 30 fps, `setOrientationHint(90)`. At these settings the D74
  `toyam-media` pipeline keeps the clip byte for byte (≤ 3 Mbit/s) and only adds a poster frame — no re-compression.
- **Clip rotation:** `setMaxDuration(segmentMs)` → `MEDIA_RECORDER_INFO_MAX_DURATION_REACHED` → finalise, emit, start
  the next clip. There is a sub-second gap between clips (for video the capture session is rebuilt); acceptable for
  evidence clips. A clip too short to be valid, or whose write failed, is deleted and not emitted.

## Not verified yet (needs the APK on a phone)

- **Picture (2026-12-19):** a portrait recording plays upright and letterboxed on the crop screen, in its bubble and in
  the file sheet (no stretch); the still at the playhead matches the frame the live picture stops on; Start here, a tap
  on the timeline and ±1 s update the picture within ~0.5 s with local parts, and with a streamed part (kept parts
  gone); the first / last frame of an open crop; switching from a bubble to the crop screen moves the picture (the
  bubble folds); a gallery video still on the phone (outbox) and one only on the server play in the file sheet; a video
  whose length was unknown gets its timeline after Play; closing the sheet stops the sound.

- **D86:** `durationMs` from `MediaMetadataRetriever` matches the part's real length (±50 ms) for audio and video parts;
  a part cut short by a kill is never emitted; `playerLoad` plays a local part and an evidence-view https link, the
  completion event fires at the end of each part, seek is accurate enough to mark crops (±0.5 s).

Never compiled or run in this session (no Gradle build), like `toyam-media`. On a phone check:

- **Audio:** record 3+ minutes with the screen locked and the app backgrounded; ~1-minute `.m4a` clips arrive in the
  thread and play; the notification + mic dot stay the whole time; Stop (from the screen and from the notification
  action) finalises the last clip.
- **Video:** a hand-held portrait recording plays **upright** in the thread and on the office web, and its poster frame
  is upright (tune `setOrientationHint` per the result); clips are ≤ 720 short edge and kept byte for byte (no
  re-compression in `toyam-media`); the camera foreground-service type is accepted on Android 14+.
- **Notification bar (D91):** on duty, SOS + Video + Audio all show (Samsung, Xiaomi; expanded notification). Video and
  Audio start with the app open, in the background, swiped away from recents, and from the lock screen; the buttons turn
  into Stop and back; parts of a 3-minute recording reach the thread with the app swiped away; airplane mode while
  recording, then back online: all parts arrive; first tap without the microphone permission opens the app, asks and
  starts; SOS still works while recording, and its "Send SOS?" question is not replaced when a recording starts or stops;
  opening the camera screen during a notification video shows its picture; crop such a recording.
- **Camera screen slider (2026-12-15):** Video starts within ~1 s of the tap and the picture is upright, not stretched;
  lock the phone / switch apps while recording video and come back: the picture returns and the clip around the switch
  plays; torch on before and during a recording; after Stop the photo preview comes back and photos work; 3+ minutes
  (clip rotation) with the preview on.
- **Permissions:** first start prompts for the microphone (and camera for video) and POST_NOTIFICATIONS on Android 13+;
  denying leaves a clean "cannot start" message and no stuck service.
- **Lifecycle:** killing the app mid-recording stops the service and leaves the clips recorded so far queued (they are
  in the outbox sandbox already); low storage / another app taking the camera ends the session with `onStopped` and the
  operator is told.
- **Battery / Doze:** on OEMs with aggressive battery management (Samsung, Xiaomi), confirm the service is not killed
  during a long screen-off audio recording (the PARTIAL_WAKE_LOCK should hold the CPU).
