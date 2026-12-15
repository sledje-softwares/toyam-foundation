# `evidence-upload` — presigned R2 PUTs for signed-in users (build plan 1.4)

The field app's outbox (`apps/field/src/outbox`, `evidenceUploadPresigner`) calls this before it PUTs
each file to R2, then posts the files with `post_thread_message()`. Deactivated operators use
`field-drain` `presign` instead (D43). Both sign with `_shared/r2/presign.ts`.

```
POST /functions/v1/evidence-upload
Authorization: Bearer <signed-in user's access token>      (verify_jwt = true)
{ "task_id": uuid, "case_id": uuid,
  "files": [ { "sha256": 64 lower-case hex, "size": bytes, "mime": "image/jpeg", "device_captured_at": ISO 8601 } ] }   1–30 files
```

Order of checks, all made **with the caller's JWT** (no service-role key, rule 4):

1. Session, **before the body is parsed or the storage configuration is revealed** (SEC-EF-4): the bearer
   must look like a user access token (not the project's anon / publishable key, which the gateway's
   `verify_jwt` accepts; payload role `authenticated` with a `sub`), then `auth.getUser(token)`; otherwise
   401. Only a body over 64 000 characters is refused (400) before this check.
2. `can_upload_evidence_at(task_id, device_captured_at)` for each distinct capture time: the open-task
   rule, or the D43 late-upload window. Any `false` → 403 `upload_window_closed`, nothing signed.
3. `evidence_upload_target(task_id, sha256[])` (migration `20261114500000_evidence_upload.sql`): the
   task's case (must equal `case_id`, else 400) and which hashes that case already stores.
4. For each new file, a PUT URL for `cases/{case_id}/tasks/{task_id}/{sha256}.{ext}` (the key scheme of
   docs/05 and field-drain), valid 600 s, with `x-amz-content-sha256` (= the file's hash),
   `content-length` (= `size`) and `content-type` (= the normalised mime type, SEC-EF-3) as signed
   headers. The extension comes from the mime type, not from the client. `field-drain` `presign` uses
   the same allow-list, caps and signed headers (`checkUploadFile`, SEC-EF-1).

## Reply 200

```json
{ "ok": true, "case_id": "…",
  "files": [
    { "sha256": "…", "status": "upload", "storage_path": "cases/…/tasks/…/….jpg", "method": "PUT",
      "url": "https://<account>.r2.cloudflarestorage.com/<bucket>/cases/…", "headers": { "content-type": "image/jpeg", "x-amz-content-sha256": "…" },
      "expires_in": 600 },
    { "sha256": "…", "status": "already_stored", "storage_path": "cases/…/tasks/…/….pdf" } ] }
```

- PUT the file body to `url` with exactly `headers` (including `content-type`, byte for byte: no
  `; charset` added); the HTTP client sets `Content-Length` from the file.
- `already_stored`: the case already holds this hash (rule 6). Skip the PUT; post the file as usual with
  `storage_path`. `post_thread_message()` skips a file already stored on the case (no 23505), like the
  late / drain path, and still stores the message.

## Shrunk copies of photos (`derivatives`, D51, D73)

The app makes two JPEG copies of every image it sends (long edge 1024 px for viewers and vehicle / scene
photos in reports, 512 px for labelling and thumbnails; D73; the original itself is at most 2048 px and is
what reports use for document photos). APKs before D73 made 1600 px and 384 px copies; those widths are
still accepted. It uploads
them **after** the original is stored and `post_thread_message()` has succeeded, and records each with
`record_device_derivative()`. Copies are a rebuildable cache, not evidence; the server never decodes images.
They travel in their own request (`files` is `[]` or absent; mixing is a 400):

```
{ "task_id": uuid, "case_id": uuid, "files": [],
  "derivatives": [ { "original_sha256": 64 hex, "width": 512 | 1024 (384 | 1600 from older APKs), "sha256": 64 hex (of the copy), "size": bytes } ] }   up to 60,
                                                                                   at most 30 distinct originals, one entry per (original, width)
```

Checks, again with the caller's JWT only: `device_derivative_target(task, originals[])` (migration
`20261117300000_device_derivative_target.sql`) says whether the caller may upload copies on this case
(same rule as `record_device_derivative`: the operator still sees the case, or is inside the D43 late window
of a task they held there) and which originals are usable (a photo on the case, captured by the caller, not
withdrawn) with the widths already recorded. Staff and deactivated phones are refused (`field-drain` does not
handle copies).

```json
{ "ok": true, "case_id": "…", "files": [],
  "derivatives": [
    { "original_sha256": "…", "width": 1024, "sha256": "…", "status": "upload",
      "storage_path": "derived/{case_id}/{original_sha256}/w1024-{copy_sha256}.jpg", "method": "PUT",
      "url": "https://…", "headers": { "content-type": "image/jpeg", "x-amz-content-sha256": "<copy hash>" }, "expires_in": 600 },
    { "…": "…", "status": "already_stored", "storage_path": "…" },
    { "…": "…", "status": "skipped" } ] }
```

- `upload`: PUT the copy with exactly `headers`; `content-length` (= `size`), `content-type: image/jpeg` and the hash are signed (600 s).
  Then call `record_device_derivative(case_id, original_sha256, width, storage_path, sha256, size_bytes,
  pixel_width, pixel_height)` (`recorded: false` = already recorded, fine).
- `already_stored`: the copy of that width is already recorded: nothing to do.
- `skipped`: the original is not usable here (not the caller's photo or video, a document, withdrawn), or the
  width is one that original does not take (a video takes only 512): drop the copy.
- The key contains the copy's own hash, so a re-upload with different bytes gets another key and can never
  overwrite a recorded copy.
- Image JPEG only, at most 3 MB per copy (`MAX_DERIVATIVE_BYTES`; 413 `file_too_large`). Closed window or no
  access: 403 `upload_window_closed` / `forbidden`; the app drops its copies silently.

### Video poster frames (D74)

The app transcodes a video to ≤ 720p MP4 and makes **one** poster frame of it: a JPEG, long edge ≤ 512 px. It travels
exactly like a photo's copy, as a `derivatives` entry with `width: 512` and the **video's** SHA-256 as
`original_sha256`, signed under the same key scheme (`derived/{case_id}/{video_sha256}/w512-{frame_sha256}.jpg`,
`image/jpeg`, 3 MB cap), then recorded with `record_device_derivative(…, width 512, …)`. Any other width for a video is
`skipped`. `device_derivative_target` lists the caller's usable videos next to their photos: each entry of `originals`
is either a plain list of recorded widths (a photo; the answer before D74) or `{ "evidence_type": "photo" | "video",
"widths": [...] }` (`copyRule` in `_shared/evidence-upload/logic.ts`; any other type or shape is `skipped`).

## Files added by office staff (`scope: "case"`, D92)

The office web app (server action, staff member's own JWT) adds files to a case without a task:

```
{ "scope": "case", "case_id": uuid,
  "files": [ { "sha256": 64 hex, "size": bytes, "mime": "image/jpeg",
               "copies": [ { "width": 512 | 1024, "sha256": 64 hex (of the copy), "size": bytes } ] } ] }   1–30 files
```

- `office_upload_target(case_id, sha256[])` decides with the caller's JWT: staff in scope (D44) and the case not closed
  or cancelled, else 403 `forbidden` with a message for the person. It also names the files the case already holds.
- Keys: `cases/{case_id}/files/{sha256}.{ext}`; copies `derived/{case_id}/{sha256}/w{width}-{copy_sha256}.jpg`. A photo
  takes a 512 and a 1024 copy, a video its 512 poster frame, other types none.
- Types: the table below plus `doc`, `docx`, `xls`, `xlsx` (25 MB; `OFFICE_MIME_EXT` in `_shared/evidence-upload/office.ts`,
  same list in `private.office_file_type()`). They are download-only in `evidence-view`.
- The answer lists per file `upload` (url, headers, `copies[]` each with url and headers) or `already_stored`.
- After every PUT the app calls `post_office_files()`, which records files, copies, label and message in one step.
- The browser PUTs to R2 directly: the bucket needs the CORS rule in `config/r2-cors.json`.

## Errors `{ok:false, error:{code, message, field?}}`

| Status | `code` | Outbox class |
|---|---|---|
| 400 | `invalid_body`, `invalid_input`, `unsupported_type` | rejected (held for the office) |
| 401 | `unauthorized` (no / invalid session, expired JWT) | auth |
| 403 | `upload_window_closed` (+ `refused: [sha256]`) | window_closed (split / held, D43) |
| 403 | `forbidden` (no access to the task) | rejected |
| 413 | `file_too_large` | rejected |
| 502 | `upstream_error` (database call failed) | transient |
| 503 | `storage_not_configured` | transient |
| 405 | `method_not_allowed` | — |

## Types and size caps

| Family | Types (extension) | Max |
|---|---|---|
| image | jpeg (jpg), png, webp, heic, heif | 20 MB |
| application | pdf | 25 MB |
| audio | mp4 (m4a), aac, mpeg (mp3), ogg, opus, amr, 3gpp (3gp), webm | 50 MB |
| video | mp4, 3gpp (3gp), quicktime (mov), webm | 300 MB |

Camera photos are compressed to ~0.5–1 MB on the phone (docs/11); the caps are for gallery and shared
files. Change them in `_shared/evidence-upload/logic.ts` (`MIME_EXT`, `MAX_BYTES`).

## Secrets

Same as `field-drain`: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (an R2 API
token limited to object write on the evidence bucket). `SUPABASE_URL` and `SUPABASE_ANON_KEY` come from
the platform. The R2 secret only signs; it is never returned or logged. Logs carry codes and ids only.

```
npx -y supabase@3.1.0 secrets set R2_ACCOUNT_ID=… R2_BUCKET=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=…
```

## Tests

- Logic and flow: `services/intake/test/evidence-upload.test.ts` (fake gateway).
- Database: `supabase/tests/14_evidence_upload.test.sql`.
- App side: `apps/field/src/outbox/server.test.ts`, `outbox.test.ts`.

## To confirm against the real bucket

- R2 enforces the signed `content-length` and refuses a body whose SHA-256 differs from
  `x-amz-content-sha256` (S3 does both; check R2 with a wrong-size and a wrong-hash PUT).
- expo-file-system `uploadAsync` (OkHttp) sends `Content-Length` for a file body with
  `BINARY_CONTENT` and passes `x-amz-content-sha256` and `content-type` through unchanged (no
  charset or multipart type added; otherwise every PUT fails with SignatureDoesNotMatch).
- R2 bucket CORS is not needed (native client), but the token must allow `PutObject` on the bucket.
