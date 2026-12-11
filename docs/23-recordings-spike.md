# 23 — Recordings spike (D86 piece A): cutting MP4 parts without re-encoding

Status: **spike done 2026-12-10, not committed.** Code: `services/pipeline/src/recording-cut/` (pure TypeScript, no
dependencies, Deno + Node rules of CLAUDE.md). Tests: `services/pipeline/test/recording-cut.test.ts` (19, all
passing). Fixtures and tools: `services/pipeline/test/fixtures/recording/` (164 KB).

## Answer in one paragraph

**Our own small cutter is enough; no library is needed.** It copies samples byte for byte and writes a new index
(moov first, then mdat). It cuts inside one part, joins 2–3 consecutive parts into one file, handles audio-only
`.m4a`, and keeps audio and video in sync. Chrome 158 decodes and plays every output. GStreamer's `qtdemux` reads every
output with the expected sample counts and timings. **A 10-minute crop cannot be built in memory in an edge
function.** The output alone is ~190 MB, against a 256 MB limit. **Streamed part by part, it fits:** about 20 MB for
one part plus an 8 MiB upload buffer, and ~0.65 s CPU on a slow laptop. Piece C should call
`planCut` + `writeCut` with ranged / whole-part R2 GETs and an R2 multipart upload.

## What was built

| File | What |
|---|---|
| `src/recording-cut/boxes.ts` | Box reader (32/64-bit sizes) and writer helpers |
| `src/recording-cut/parse.ts` | `parseMp4` / `parseMoov`: moov → flat per-sample tables (offsets, sizes, dts, ctts, sync, sample-entry index), edit list (empty edit + one media edit) → presentation offset; `locateMoov(head, size)` finds the moov from a 64 KB ranged GET; refuses fragmented files, `stz2`, non-H.264 / non-AAC, odd edit lists with `Mp4Error(code)` |
| `src/recording-cut/aac.ts` | AudioSpecificConfig, a **silent AAC-LC frame** (mono / stereo) to fill audio gaps at joins |
| `src/recording-cut/cut.ts` | `planCut(parts, {startMs, endMs}, opts)` → header bytes (ftyp + moov + mdat header) + copy list per part + report; `writeCut(plan, read(part), sink(chunk))` streams the output one part at a time; `cutInMemory(files, range)` for tests / small crops |
| `test/recording-fixtures.ts` | A muxer that writes files the way Android's MPEG4Writer does (see below) + synthetic B-frame / co64 / ctts v1 tracks |
| `test/fixtures/recording/*.mp4, *.m4a` | 3 video parts (3 s, 128×96, 30 fps, IDR every 30 frames, AAC mono 44.1 kHz) + 1 part with a different SPS (160×96) + 3 audio parts |
| `test/fixtures/recording/tools/` | `gen-h264.mjs` (real H.264 from Chrome WebCodecs / OpenH264; frames carry grey-level marks of frame and part number), `make-fixtures.ts`, `verify-chrome.mjs` (decode + play + read the marks back in headless Chrome), `bench.ts` (10-minute crop) |

How it cuts (details in the header of `cut.ts`):

- **Timeline:** the parts are laid end to end (docs/23 §1). Part *n* starts at the sum of the earlier parts' lengths,
  each length read from the file (presentation length after edit lists). Each part's piece is mapped onto the
  output with **one shift shared by both tracks**, so A/V stay in sync inside a part exactly as recorded.
- **Video start** snaps back to the sync sample at or before the crop start. The video end keeps a decode-order
  prefix, so no B-frame loses its references.
- **Audio** is cut at AAC frame boundaries (frame midpoint rule, ±11.6 ms at 44.1 kHz). By default the audio of the
  keyframe pre-roll is **dropped**: the audio track starts at the requested start, delayed by an empty edit, so the
  extra ≤ 1 s of video plays silent and no speech from before the crop is kept. `preRollAudio: 'keep'` keeps it.
- **Joins:** the last video frame of a part is held until the next part's first frame. Audio stays contiguous:
  silent AAC frames fill a gap of half a frame or more, and trailing frames are dropped on an overlap. The A/V error
  at a join stays under half an AAC frame (measured ≤ 8 ms).
- **Output:** `ftyp` (brands of the first part), `moov` (mvhd, per track tkhd with the **rotation matrix kept**, an
  edts / elst only when needed, mdhd, hdlr, stsd copied, stts / ctts / stss / stsz / stsc / stco (co64 above 4 GB)),
  then `mdat`, interleaved in 0.5 s chunks. User data (`udta`, `meta` com.android.*) is not copied.

## 1. Does it work?

Checked three ways: the cutter's own re-parse (box order, every sample inside mdat, sample bytes equal to the
source, durations), **GStreamer `qtdemux`** (an independent demuxer: sample counts and running times of both tracks,
edit lists applied), and **Chrome 158 headless**. In Chrome the `<video>` metadata loads, it plays to the end with
no error, Web Audio decodes the audio, and the grey-level marks read after a seek show which part and frame is on
screen.

| Case | Result |
|---|---|
| Cut inside one part (1.5–2.5 s) | ✔ starts at the keyframe at 1.0 s (frame 30 on screen at t=0, frame 45 at t=0.5), 45 frames, audio from 1.5 s (empty edit 0.5 s), plays in Chrome |
| Crop starting exactly on a keyframe | ✔ pre-roll 0 |
| Crop starting just after a keyframe | ✔ **pre-roll 990 ms** (worst case = one GOP; ~1 s on MediaRecorder's default) |
| Crop spanning 3 parts (1.5–7.7 s) | ✔ one file, 200 frames, part 2 / part 3 frames appear exactly at the joins in Chrome, max audio join error 8 ms, one silent frame inserted (a part whose audio was 25 ms shorter than its video) |
| Crop spanning 2 parts, starting mid-part 2 | ✔ snaps to part 2's keyframe (its video starts 20 ms late via an empty edit) |
| Audio-only `.m4a`, 1.234–5.0 s across 2 parts | ✔ exact to one AAC frame (3.762 s out), pre-roll 0 |
| Part whose audio ends 120 ms before its video | ✔ 5 silent frames inserted, A/V end together, plays in Chrome |
| Parts written by another muxer (GStreamer `mp4mux`) | ✔ same cut, plays in Chrome |
| Audio starting 40 ms after video (MPEG4Writer empty edit) | ✔ kept as an empty edit; `qtdemux` starts the audio at 40 ms |
| Moov at the front (reserved space) / at the end | ✔ both parsed; `locateMoov` finds it from a 64 KB head |
| B-frames (ctts v0 / v1, edit `media_time`), co64 input | ✔ on **synthetic tables only** (keyframe snap, ctts kept, first frame presented at 0) |
| Different SPS in one part (avcC differs) | refused by default (`codec_config_mismatch`); see §3 |
| Truncated part (no moov), fragmented MP4, range outside, audio part joined to a video part | refused with an `Mp4Error` code |

**Proven:** the container work on MediaRecorder-*style* files with real H.264 bitstreams (Constrained Baseline,
OpenH264) and valid AAC-LC bitstreams, decoded by Chrome and demuxed by qtdemux.

**Not proven:**

- A **real Android MediaRecorder file** has never been seen. The fixtures follow what MPEG4Writer is known to write:
  mp42/isom brands, 90 kHz video clock with jittered frame times, ~1 s interleave, empty edit on the later track,
  rotation matrix, udta. The first job on a phone's parts may still find a surprise. Mitigation: every unknown
  layout is refused with a code, never guessed.
- **Real AAC content:** the fixtures are silent AAC-LC frames with varied sizes (fill elements). That is structurally
  identical for the container, but it was never heard. HE-AAC and stereo are not tested (silent frames exist for
  stereo LC).
- **Real B-frame streams:** only the sample tables are tested; OpenH264 cannot make B-frames.
- **Chrome A/V sync with empty edits:** Chrome plays those files without error, and qtdemux shows the right timings,
  but the sync was not measured inside Chrome.
- **Deno itself:** Deno is not installed here. The code follows the shared-TS rules (no `node:` imports in `src/`, no
  enums, no parameter properties, `.ts` imports) and `tsc` passes on the new files.

## 2. Memory and time of a 10-minute crop

Supabase Edge Functions (docs, checked 2026-12-10): **256 MB memory, 2 s CPU per request (async I/O excluded),
150 s wall clock (free) / 400 s (paid)**. `pipeline-run` uses a 110 s deadline.

`bench.ts`: 11 synthetic 60 s parts at 2.5 Mbit/s video (IDR ~60 KB once a second, P ~9 KB) + 128 kbit/s AAC, 18.8 MB
each. The crop runs 0:30–10:30, giving **188 MB out**. Measured with Node 22 on an i3-8130U, which has **no SHA
instructions** (a slow case for hashing):

| | in memory (all parts + whole output) | streamed (`planCut` + `writeCut`, one part at a time) |
|---|---|---|
| Plan (parse 11 moovs + build moov 184 KB) | — | 117–153 ms |
| Copy + SHA-256 of the output | 377 ms cut + 495 ms hash (WebCrypto 592 ms) | 510–526 ms together |
| Peak RSS | **741 MB** (inputs 207 MB + output 188 MB) | 209–230 MB, of which ~173 MB is Node + two 19 MB part templates + generator garbage → **cutter ≈ 40–55 MB** (one 18.8 MB part + 8 MiB upload buffer + tables) |

Extrapolation, per minute of crop: ~19 MB of output, ~50 ms CPU (mostly SHA-256), ~12 ms to plan. Streamed memory
stays flat at about one part + the upload buffer, whatever the crop length.

**Is 10 minutes feasible?**

- **In memory: no.** The output buffer alone is 188 MB, and any one-buffer approach also needs the current part, the
  hash and a PUT body. That is far over 256 MB. In memory is safe only up to about **3 minutes** (~60 MB out).
- **Streamed: yes for memory and CPU**, with caveats:
  - CPU: ~0.65 s here for the cutter + hash. TLS for ~400 MB of transfer (207 MB in, 188 MB out) also costs CPU if
    the runtime counts it to the isolate (unknown). Re-hashing the inputs against `evidence.sha256` (rule 3) would
    add ~0.5 s. That is close to the 2 s limit: measure on hosted before deciding.
  - Wall clock: 207 MB down + 188 MB up must fit in ~100 s, so at least ~4 MB/s each way between Supabase (Mumbai)
    and R2. This is not measured.
- **Proposal:** keep the 10-minute cap in the UI, but make piece C measure its first real crops. If the hosted
  numbers are tight, lower the cap to **5 minutes** (≈ 95 MB, half of every cost). On the paid plan (400 s) the
  wall clock stops mattering.

**Streaming design (piece C), sketched:**

```ts
// 1. index pass: no part is held; ~100-200 KB per 60 s part
const heads = await Promise.all(parts.map((p) => r2.get(p.key, { range: [0, 65535] })));
const idx = await Promise.all(parts.map(async (p, i) => {
  const r = locateMoov(heads[i], p.size_bytes);                    // moov in front, or after mdat at the end
  const moov = r && r.end - r.start <= heads[i].length - r.start ? heads[i].subarray(r.start, r.end)
             : await r2.get(p.key, { range: [r!.start, r!.end - 1] });
  return parseMoov(moov);                                          // chunk offsets stay absolute
}));
const plan = planCut(idx.map((index) => ({ index })), crop, { onConfigMismatch: 'inband' });

// 2. write pass: one whole-part GET at a time, output streamed into an R2 multipart upload (8 MiB parts:
//    R2 wants equal part sizes except the last); each UploadPart is signed with its own x-amz-content-sha256
const up = await r2.createMultipartUpload(tmpKey);
const hash = createHash('sha256');                                 // node:crypto works in Deno edge
const parts8 = new PartBuffer(8 << 20, (bytes, n) => up.uploadPart(n, bytes));
await writeCut(plan, (i) => r2.get(parts[i].key), async (chunk) => { hash.update(chunk); await parts8.write(chunk); });
await parts8.flush(); await up.complete();
const sha = hash.digest('hex');                                    // evidence.sha256 (computed on the server, docs/23 §4)
await r2.copyObject(tmpKey, `cases/${c}/tasks/${t}/${sha}.mp4`); await r2.delete(tmpKey);
```

- The key holds the hash, which is known only at the end. Upload under a temporary key and **CopyObject** it to
  `{sha}.mp4` (server side, no transfer), or drop the hash from crop-file keys.
- The multipart helpers (`createMultipartUpload`, `uploadPart`, `complete`, `copyObject`) do not exist yet. They are
  needed in `_shared/r2/presign.ts`, which only signs GET / PUT today. The `PartBuffer` helper is new code too.
- One crop per job. A crop that cannot finish within one invocation cannot resume its hash (no serialisable SHA-256
  state in WebCrypto / node:crypto). That is one more reason for a cap that fits one run.
- `bench.ts` simulates this pass (incremental hash + 8 MiB buffer: 24 uploads for 188 MB).

## 3. What in the recorder's output could break this, and what `RecorderService.kt` should set

| Risk | Status in the cutter | Recommendation |
|---|---|---|
| **GOP length** (pre-roll = up to one GOP) | Snaps back to the previous sync sample; `report.preRollMs` says how much | `MediaRecorder` has **no public keyframe-interval setter**. StagefrightRecorder defaults to 1 s, but vendor encoders may differ. Check `stss` spacing on the test phone. If it is > 1 s, the options are to live with it (Q34) or to move video to `MediaCodec` + `MediaMuxer` with `KEY_I_FRAME_INTERVAL = 1` (a bigger change) |
| **B-frames / ctts** (some High-profile encoders, Android 10+ MPEG4Writer writes ctts + an edit) | Handled (synthetic tests) | Optional: `rec.setVideoEncodingProfileLevel(AVCProfileBaseline, AVCLevel31)` (API 26+) guarantees no B-frames, at ~10–15 % more bitrate for the same quality. Not required |
| **Edit lists** (empty edit on the later-starting track) | Handled and tested; refused if there is more than one media edit or rate ≠ 1 | None |
| **co64 / moov position** | Both handled | None |
| **avcC differs between parts** (same settings normally give identical bytes: Chrome's OpenH264 did across sessions; MediaRecorder is unverified) | Default refuses. `'inband'`: one `avc3` sample entry, each keyframe carries its SPS/PPS in-band; Chrome plays it, including seeks back across the switch. `'multi_entry'` (two sample entries + in-band SPS/PPS) also plays in Chrome. **Without in-band SPS on every keyframe, Chrome failed after seeking back** across a switch | Piece C: use `'inband'` and log `report.video.configs > 1`. Check that the phone's parts have identical avcC; the camera size is chosen per part by `chooseVideoSize`, so it stays constant |
| **AAC config differs between parts** | Refused (AAC cannot switch in-band; sample rates must match) | Settings are fixed (44.1 kHz mono): fine |
| **Part durations:** `onSegment.durationMs` is wall clock (`System.currentTimeMillis()` delta, includes recorder start latency), not the file's length | The cutter lays parts end to end using **the file's own length** | Phone and server must use the same timeline. Store `media_info.duration_ms` from the file (e.g. `MediaMetadataRetriever.METADATA_KEY_DURATION`), not the wall-clock delta. The crop screen should play the parts back to back with the player's durations. Piece C should warn when `media_info.duration_ms` and the parsed length differ by > 100 ms |
| **Sub-second gap between parts** (camera session rebuilt) | The gap is dropped: the crop file jumps over it (spec: "gaps ignored") | None, per docs/23 §1 |
| **Part without moov** (app killed mid-part, `stop()` never ran) | `parseMp4` refuses (`no_moov`); the part is unplayable anyway | Mark such parts at upload / label time so the crop UI cannot select them; the job fails clearly otherwise |
| **Rotation** (`setOrientationHint(90)`) | tkhd matrix copied | None |
| **Audio of the pre-roll** | Dropped by default (empty edit) | Answers part of Q34: the extra ≤ 1 s is silent video only |

## 4. Recommendation

- **Use the own cutter, no library.** It is ~1 150 lines of source (+ ~600 of tests), has no dependencies, and is
  limited on purpose to our recorder's format (H.264 + AAC, non-fragmented, simple edit lists). It refuses everything
  else with a code. mediabunny / mp4box.js would add a dependency and bundle weight. Both are general demuxers /
  muxers: neither gives "snap to keyframe, join parts, keep sync with silent AAC, stream one part at a time" out of the
  box, and we would still write that logic. No dependency was added.
- **Piece C (`recording_cut` job) should call:** for each crop, `locateMoov` + `parseMoov` on ranged GETs of every
  part in the crop, then `planCut(parts, {startMs, endMs}, { onConfigMismatch: 'inband' })`, then
  `writeCut(plan, get-whole-part, sink)` into an R2 multipart upload with an incremental SHA-256. Store
  `plan.report` (actual start / end, `preRollMs`, silent frames, joins, notes) with the crop file, e.g. in
  `media_info` or the job result, so the office can see "starts 0.6 s before the mark".
- Before piece C ships: (1) record 2–3 parts on the test phone and run `parseMp4` / `cutInMemory` on them (first real
  MPEG4Writer files; check `stss` spacing, ctts, avcC equality across parts); (2) one hosted run of a 10-minute
  streamed crop to measure CPU and wall clock against the 2 s / 150 s limits, then confirm or lower the cap.

Open item outside this spike: `test/compiled-pdf.test.ts` fails here because `pdf-lib` (a devDependency) is not
installed in this checkout (`npm ci` needed). Unrelated to this change; the other 181 pipeline tests pass.

## Piece C notes (2026-12-11, `recording_cut` job built, not deployed)

- **Code:** job source `services/pipeline/src/recording-cut-job/index.ts` (registered in `pipeline-run` before the
  evidence source); R2 client with SigV4 Authorization-header signing `supabase/functions/_shared/r2/s3.ts` (ranged
  GET, CreateMultipartUpload, UploadPart, CompleteMultipartUpload, AbortMultipartUpload, CopyObject, DeleteObject;
  checked against AWS's four documented S3 signing examples and `@smithy/signature-v4`); migration
  `20261210120000_recordings_runner.sql` (`record_recording_cut_frame`, pgTAP 67).
- **Timeline:** the cutter gets `startS` = the part's `start_ms` from the database (the phone's recorded lengths), so
  the parts it uses are the crop's `part_ids` (`evidence_sources`). A part whose own length differs from its recorded
  length by > 100 ms is logged (`recording_part_length_differs`); the join rules absorb the difference.
- **Flow per job:** check every crop still to cut first (nothing is written if one fails) → per crop: ranged GETs of
  each part's head (64 KB) and moov → `planCut(..., { onConfigMismatch: 'inband' })` → `writeCut` with whole-part GETs
  (next part prefetched; each part re-hashed against `evidence.sha256`, `RECORDING_CUT_VERIFY_PARTS=off` skips it) into
  an incremental SHA-256 (`node:crypto`) + multipart upload (8 MiB parts, one in flight, 3 tries on 5xx / 429) under
  `tmp/recording-cut/{job}/crop{n}.{ext}` → CopyObject to `{storage_dir}{sha}.{ext}` → delete the temp key (abort the
  upload on any failure) → `record_recording_cut_file` (`builder` = `toyam-cut/1 s=… e=… pre=… [sil=…] [cfg=…]`, ≤ 60
  chars; D74 `media` for video, size from the first part's `media_info`, else its tkhd) → poster frames → 
  `erase_recording_parts` → DELETE the returned keys (only under `cases/{case}/` or `derived/{case}/`) →
  `complete_recording_cut_job('done')`.
- **Poster frame:** a part's w512 frame is from the middle of the part (D74). If that middle lies inside the crop's
  requested range, the frame is copied on R2 to the crop file's D51 key and recorded with `record_recording_cut_frame`
  (same bytes, so same copy hash; its insert re-queues the label job). Several candidates: the one nearest the crop's
  middle. None (or audio): no frame, the label job skips `no_video_frame`.
- **Parts removed by the operator:** a crop that needs a withdrawn / deleted part fails the job **final** with
  `source_removed` (orchestrators / admins are notified by `complete_recording_cut_job`; nothing is cut or erased; an
  office restore + "Try again" runs it again). A removed part no crop needs is erased with the rest.
- **Failure codes:** final — `source_removed`, `source_erased`, `part_missing`, `part_too_large`, `hash_mismatch`,
  `too_large`, `already_on_case`, `mp4_<cutter code>`; retried — `deadline`, `crop_files_missing`,
  `r2_<op>_http_<status>[_<S3 code>]`, other errors.
- **Time:** a crop starts only if its estimate ((part bytes + kept share) / `RECORDING_CUT_MBPS` (default 8 MiB/s) +
  5 s) fits the time left; otherwise the job is handed back (not charged) and the next run continues. The first crop
  of a job in a run starts anyway when ≥ `PIPELINE_DEADLINE_S` − 20 s is left (a crop too big for any estimate must
  still be tried). The deadline in the middle of a crop fails the attempt as `deadline` (charged), so a crop that
  never fits ends failed after `max_attempts`; shutdown and the deadline outside a crop hand the job back.
- **UploadPart signing:** `UNSIGNED-PAYLOAD` (TLS protects the body; the whole file is hashed once for
  `evidence.sha256`); a per-part payload hash would cost another ~0.5 s CPU per 190 MB.
- **Not done / unproven until a hosted run:** R2 multipart / copy / ranged GET with real credentials (only fakes and
  signature vectors); throughput between `pipeline-run` (Mumbai) and R2; CPU of a 10-minute crop with part
  re-hashing (cutter + 2 hashes ≈ 1.2 s on the slow laptop, plus TLS) against the 2 s limit; a real MediaRecorder part.
  Archive copies (`archive_location`) cannot be erased: no archive writer exists yet (D13), the job logs
  `recording_archive_copy_not_erased`. A crash between CreateMultipartUpload and abort leaves an incomplete upload
  under `tmp/recording-cut/` (R2's default lifecycle aborts those after 7 days; add a `tmp/` lifecycle rule).
  **Deploy order:** push `20261210100000`…`20261210120000` before deploying `pipeline-run`, `evidence-view` and
  `report-assist` (all three also read the D86 columns with a 42703 fallback; without `20261210120000` the cut
  files just get no frame).
