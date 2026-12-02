# toyam-media (local Expo module, Android)

Video compression, metadata and poster frames for D74 (2026-12-01). Autolinked from `apps/field/modules` like
`toyam-ocr`; no config plugin, no permissions. JS adapter: `src/media/native.ts` (`videoEngine`, null when the module is
missing — then videos are sent as picked, as before D74). All decisions (keep or compress, size, bitrate, frame time,
size caps, the `media` object) are pure TypeScript in `src/capture/video.ts`, tested with a fake engine.

## API (`ToyamMedia`)

| Call | Does |
|---|---|
| `probe(uri)` → `{durationMs, width, height, rotation, bitrate, containerMime, videoMime, audioMime, frameRate, date}` | `MediaMetadataRetriever` (duration, stream size before rotation, rotation flag, average bitrate, container type, raw `METADATA_KEY_DATE`) + `MediaExtractor` (codec types, frame rate). Any value may be null. |
| `transcode(id, inputUri, outputUri, {width, height, videoBitrate, maxFrameRate})` → `null` | androidx.media3 Transformer: H.264 + AAC in MP4. `width`/`height` = upright size to scale to (0 = keep), `maxFrameRate` > 0 adds `FrameDropEffect`. Runs on the main looper (Transformer's thread); a half file is deleted on error and overwritten on a new start. |
| `progress(id)` → 0..1, -1 unknown | Polled from JS every 500 ms. |
| `cancel(id)` | Cancels; the pending `transcode` rejects with `ERR_CANCELLED`. |
| `frame(uri, outputUri, {atMs, maxEdge, quality})` → `{uri, width, height}` | Nearest sync frame at `atMs`, upright, long edge ≤ `maxEdge`, JPEG (pixels only). |

## Versions

`androidx.media3:media3-transformer` / `-effect` / `-common` **1.9.0**: the app already resolves media3-common,
-container and -muxer 1.9.0 (through expo-camera), and Media3 modules must share one version. Media3 1.9 needs
minSdk 23 (app 24) and a recent compileSdk (app 37, AGP 9.2). Unstable APIs are opted in with `androidx.annotation.OptIn`.

## Not verified yet (needs the APK on a phone)

The module has never been compiled here (no Gradle build in this session). On a phone check: a portrait 1080p clip
comes out 720 × 1280 and plays upright in the thread and on the office web; a 60 fps clip comes out ≤ 30 fps; an HDR
(HDR10 / HDR10+) Samsung clip compresses (or, after 3 failures, is sent as picked when ≤ 300 MB); the frame of a
portrait clip is upright; progress moves; killing the app mid-compression restarts it on the next start; a 2 GB pick
does not run the phone out of space.
