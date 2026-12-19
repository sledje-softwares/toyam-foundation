# 23 — Audio / video recordings: live upload, crop on the phone, cut parts erased (D86)

Status: **built 2026-12-11 (pieces A–E), local only: not committed, not deployed, never run on a phone or against
real R2.** Spike report and piece C notes: `docs/23-recordings-spike.md`.

| Piece | Where | Tests |
|---|---|---|
| A cutter | `services/pipeline/src/recording-cut/` (own MP4 remuxer, no dependency; streams one part at a time) | 19 |
| B database | migrations `20261210100000_recordings_enum`, `20261210110000_recordings`; pgTAP 66 | 129 |
| C cut job | `services/pipeline/src/recording-cut-job/`, `_shared/r2/s3.ts` (multipart, copy, delete, ranged GET), migration `20261210120000_recordings_runner` (server poster frame), pgTAP 67; `evidence-view` answers 410 `gone` for erased files; pipeline / report-assist readers skip cropped-out parts | 25 + 17 + 19 |
| D field app | `apps/field/src/recording/`, `app/crop.tsx`, recorder parts carry `recording_id` / part / file duration, parts kept on the phone, crop queue, player in `toyam-recorder` | field 682 |
| E office web | `apps/web/lib/recordings*.ts`, `components/evidence/recording-player.tsx`, thread / Evidence / viewer / report panel; screenshots `screenshots/recordings/` | web 1029 |

Choices made while building: crops snap back to a keyframe and the extra ≤ 1 s of video plays **silent** (Q34);
no drag handles on the phone (Start here / End here + ±1 s); a video recording shows its picture on the
phone's crop screen (live while playing, the exact frame at the playhead when stopped, first / last frame of an open crop
beside Start / End; added 2026-12-19, see `modules/toyam-recorder/README.md` "Picture"); a crop is saved only once parts 1..n are all on the server; a crop needing a part the
operator deleted fails the job (`source_removed`, nothing erased, orchestrator notified).

**Deploy order:** migrations `20261210100000`…`20261210120000` → `pipeline-run`, `evidence-view`, `report-assist` →
web → APK. Suggested: an R2 lifecycle rule on `tmp/recording-cut/` (abandoned multipart uploads). **First checks:**
cut 2–3 real phone parts with the cutter; R2 throughput and CPU of a 10-minute crop on hosted (lower the cap to 5 min
if tight).

## What the user asked (2026-12-10)

> "the audio and video being captured on clicking on recording autostreams them from the app to our online server in
> compressed format which may be cropped later in FE phone which is then applied to the server copy; if net is not
> available it should be queued to be sent"

Decisions (user, 2026-12-10):

| # | Question | Answer |
|---|---|---|
| 1 | How does a crop reach the server copy? | **Crop marks**: the phone sends only the kept ranges; no re-upload |
| 2 | Who sees the cut-away parts? | **Nobody: erased from the server after 2 days** |
| 3 | What can be cut? | **Multiple crops** (user 2026-12-10, replaces "middle sections"): the operator marks several crops; **each crop becomes its own file**; everything outside the crops is erased. Nothing is joined across a removed section |
| 4 | Until when? | **Until the task is done** |

## 1. Recording and live upload (already built, to verify on a phone)

- The operator taps **Record audio or video** in the composer menu. A foreground service records with the screen
  locked or the app in the background. Android's notification and microphone / camera dots are always shown.
- The recording is cut into **parts** of 60 s (`DEFAULT_SEGMENT_MS`). Each finished part is compressed as it is
  recorded (no transcoding step): video H.264 + AAC MP4, short edge 720, ~2.5 Mbit/s, 30 fps, which stays inside the
  D74 "keep as is" limits. Audio is AAC `.m4a`, mono, 128 kbit/s. The part is hashed (rule 3) and queued on the outbox
  straight away, so it starts uploading while recording goes on.
- **No network:** the part waits in the outbox like any photo (D43 backoff, ✓ / ✓✓, late window) and is sent when the
  phone is back online. Nothing is lost if the app is killed: finished parts are already in the outbox sandbox.
- "Autostream" here means near-live: the office gets each part about 60 s after it starts. A shorter part (e.g. 30 s)
  arrives sooner but costs one more upload and one more AI label per part (Q31).

**New in D86:** every part carries the recording it belongs to, so the server and the office can treat the parts as
one recording:

- `evidence.recording_id uuid` (the phone's session id) and `evidence.recording_part int` (1, 2, …), plus the part's
  `media_info.duration_ms`. Set at insert only (`evidence_guard`, like `media_info`), checked in
  `post_thread_message` items. Old files: null.
- The recording timeline is the parts laid end to end: part *n* starts at the sum of the durations of parts 1…n-1.
  The sub-second gaps between parts are ignored.

### From the notification bar (D91, 2026-12-15)

> User: "the exact place where the sos is built to be activated in shortcut, we needed to have a video recording and a
> audio recording switch to be present there"

- The ongoing "On duty" notification (D89) carries **SOS**, **Video**, **Audio** (three buttons is Android's limit). A
  tap starts recording without opening the app; while anything records, Video / Audio become one **Stop video** /
  **Stop audio** button. The recorder's own notification (with Stop) and Android's microphone / camera dots show as
  always: never hidden. Off duty there is no such notification, so no buttons (same as SOS).
- **Which case:** the operator's only case with an open task (user 2026-12-19, Q41). The expanded notification names it
  ("Video and audio go to Asha Verma"). Two or more cases with an open task → no default, not even the case opened
  last: every tap opens the app (`/record-shortcut`), which asks and then starts; the answer is not remembered. The
  default comes back by itself when only one case is open again (checked whenever the app reads the open tasks).
  Microphone / camera not allowed yet → the tap also opens the app. Recordings from here have no checklist
  category.
- **Parts never depend on the app being open:** each finished part is saved in the app's private files with a note
  (recording, part number, case, task) and stays until the outbox has its own copy. After every part a headless JS task
  (`RecorderUploadService` → `src/recorder/uploadTask.ts`) puts it on the outbox and sends it, also with the app closed
  or the screen off. No network → it waits; tried again when the network is back, every 10 minutes on duty, by the
  15-minute background task and whenever the app opens. Cropping (§2) works as for any recording.
- Signing out stops a running recording and counts its parts as unsent files (sign-out refuses until they are sent).
- Code: `modules/toyam-recorder` `RecorderShortcut.kt`, `RecorderUploadService.kt`; `modules/toyam-trail`
  `TrailNotifications.kt`; `src/recorder/shortcut.ts` (tested), `shortcutRuntime.ts`; app entry `apps/field/index.js`.

## 2. Cropping on the phone

- Where: the operator's own recording in the case thread (one bubble per recording, parts grouped) → **Crop**.
- Allowed **while the task is open** (`pending` / `in_progress`). The button disappears once the task is done. A crop
  made offline before the task was done is accepted if it reaches the server within the D43 late window (72 h).
- The crop screen shows one timeline for the whole recording. The operator plays it and **adds crops**: each crop is
  a start and an end (drag handles, or "Start here" / "End here" while playing). Each crop may get a short name
  (optional, ≤ 80 characters, e.g. "Driver statement") and a checklist item of the task (default: the recording's).
  The list shows the crops in time order with their length. **Each crop will become its own file.** What lies outside
  every crop will be erased.
- Rules: 1 to 20 crops; each at least 1 s and at most 10 min (server memory, §4); crops may not overlap (touching is
  fine); a crop may span parts. To keep the whole recording, the operator does not crop. To throw all of it away,
  the operator deletes the files (D80).
- **Playback source:** the phone keeps the recording's parts after upload while their task is open, so cropping
  works offline. The low-storage guard can free them earlier. Without a local copy the screen streams the parts from
  the server (`evidence-view`, needs a connection).
- Saving queues a **crop request** carrying the whole crop list. It is sent like comments / PDF requests (own queue,
  idempotent on `client_crop_id`). Saving again replaces the list until the erase has run (§4).

## 3. Server: crop marks, hidden at once

- `public.recording_crops`: append-only, one row per save. Columns: recording_id, task_id, case_id, `crops` jsonb
  `[{start_ms, end_ms, name, checklist_item_id}]` (sorted, non-overlapping, inside the recording, rules of §2), actor,
  `client_crop_id` (unique), server `created_at`. The current crop list is the latest row. RPC
  `set_recording_crops(p_recording_id, p_crops, p_client_crop_id)`. Field callers only, for their own recording. The
  task must be open or inside the caller's late window.
- **From the moment a crop list is recorded, everything outside the crops is hidden from everyone,** the operator
  included (it is their choice; their phone shows the crops):
  - the recording is shown as its **crops** (one tile each, playing its range across the parts), not as the parts;
  - a part that lies outside every crop counts as not in use (like D80 delete: hidden from the thread, checklist,
    reports, AI draft, other operators). Its pending label jobs are skipped;
  - office staff see "Cropped by operator · 3 crops · 4:10 kept of 7:45 · rest erased on 12/12/2026 14:05". They see
    no content outside the crops and cannot restore it.
- Readers of `recording_crops`: staff in scope (D44) and the operator who made it.

## 4. Erase after 2 days

**Amends rule 2.** A pipeline job (`pipeline-run`, job source `recording_cut`, queued by `pg_cron` hourly) runs
**48 h after the latest crop save** of a recording. Then:

1. **For each crop, one new file** with only that range, joined across parts when the crop spans them. The new file is
   new evidence like a D83 compiled PDF: `capture_source = recording_cut` (new enum value), uploaded_by = the operator,
   same task, the crop's checklist item (else the recording's) and category, `original_filename` = the crop's name (or
   `REC_<start>_crop<n>`) + extension, same `recording_id`, part number = crop number. Posted into the thread as the
   operator's message. **Exception to rule 3: its SHA-256 is computed on the server**; `evidence_sources` links it to
   every part it was cut from. It gets the normal label job (D74 poster frame from the crop).
2. **Then every part of the recording is erased.** Parts fully inside one crop are replaced too, so a cropped
   recording ends as exactly its crop files.

After the job the crops are final: the recording can no longer be cropped. Each crop file can still be deleted by the
operator (D80).

- **Cutting without re-encoding:** the MP4 is remuxed (samples copied, no transcoding) in the edge function; a crop
  spanning parts is joined from the same encoder settings. Audio is cut at AAC frame boundaries (~23 ms). **Video can
  only start at a keyframe:** a crop's start is moved back to the keyframe before it (MediaRecorder ≈ 1 keyframe a
  second), so **up to ~1 s before a crop may remain.** A crop is at most 10 min (≈ 190 MB of video), so the job holds
  one crop in memory at a time. The library is still to be chosen and proven in the spike (piece A).
- **Erase** = new set-once state on `evidence`: `content_erased_at`, `content_erased_reason = 'operator_crop'`. The R2
  original, its copies and the video poster frame (`evidence_derivatives`) are deleted. The **row stays**: hash, size,
  times, uploader and the crop saves remain as the audit trail of what existed and why it was removed. Audit event
  `RECORDING_CUT_ERASED`. `evidence-view` answers `gone` for an erased file. A hash-verified archive copy (D13), if one
  exists by then, is erased too.
- **AI text about cut content:** labels, descriptions and transcripts of an erased part may describe what was cut.
  Labels are immutable today. Proposed (Q32): the erase also clears `description`, `transcript`, `transcript_en`,
  `details`, `ocr_text` of that part's label rows (a narrow, set-once exception), so no text of the cut remains.
- Failure: retried like other jobs; after the last attempt the orchestrator / admin is notified. **No part is erased
  before every crop file of the recording is stored.**

## 5. Office

- Thread and Evidence board: an uncropped recording is one tile (poster of part 1, play glyph, length, "n parts");
  the player plays the parts in sequence. A cropped recording shows one tile per crop (name, length); before the
  erase it plays the crop's range from the parts, after the erase the crop file.
- Reports: recordings are not embedded (videos never go into photo sections, D74). Each crop / recording is listed in
  the annexures with its name and length.
- The AI draft gets the labels of parts / crop files in use only.

## 6. Not decided / open

- **Q31** Part length for "autostream": keep 60 s, or 30 s (sooner, but twice the uploads and AI labels per minute)?
- **Q32** Clear the AI text (description, transcript, details) of an erased part as well (proposed: yes)?
- **Q33** Chain of custody: insurers may ask why a recording was shortened. The audit trail keeps the crop events and
  the original hashes. Should the report state "recording shortened by the investigator", or should the firm
  approve a crop before the erase?
- **Q34** Video keyframe widening leaves up to ~1 s of cut video before a crop. Is that acceptable, or must the edge be exact
  (needs re-encoding, i.e. a server with a video tool, against D76)?

## Build pieces

Run as in the project workflow: at most two agents at a time, no APK / gradle builds by agents.

| Piece | What | Agent model | Depends on |
|---|---|---|---|
| **A spike** | Prove an MP4 remux (H.264 + AAC, `.m4a`) with no re-encoding in the Deno edge runtime, cutting a range and joining ranges from consecutive parts: a library (candidates: mediabunny, mp4box.js), a 10 min crop (~190 MB) from 60 s parts, memory and time inside `pipeline-run` limits; keyframe widening. Ask before adding the dependency | Opus | — |
| **B database** | Migration: `recording_id` / `recording_part` on evidence + item checks, `recording_crops` + `set_recording_crops`, "in use" rules for parts outside every crop (`v_case_checklist`, `task_upload_count`, field views, report / draft sources), `content_erased_*` + guard, `recording_cut` enum (own migration), job source + pg_cron, `evidence-view` `gone`; pgTAP | Opus | — |
| **C pipeline** | `recording_cut` job: one file per crop (cut + join), upload, record evidence + sources, then erase every part's R2 objects, audit, retries; tests | Opus | A, B |
| **D field app** | Parts carry `recording_id` / part; keep parts while the task is open; recording bubble; crop screen (timeline, add / name / remove crops, preview); crop queue; tests | Opus (UI per `ui-design-method`) | B |
| **E office web** | Recording tile + sequential player, one tile per crop (range player before the erase), "Cropped by operator" line, erased state, annexure line; tests + screenshots | Sonnet | B |

Wave 1: A + B. Wave 2: C + D. Wave 3: E, then docs (06, 10, 11, 12, CLAUDE.md).

## Verify on a phone (after an APK)

Everything in `modules/toyam-recorder/README.md` "Not verified yet", plus: two crops (one spanning parts) offline then reconnect, crop after the
task is done is refused, each crop plays correctly on the office web, and the erase after 48 h leaves one playable
file per crop with the right length.
