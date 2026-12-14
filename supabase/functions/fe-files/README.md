# `fe-files` — field operator joining documents on R2 (D85)

Spec: `docs/22-fe-agreement.md` ("Files and storage", "Build contract for pieces A and B"). Presigned R2 links for the
files of a field operator's (FE's) joining agreement, kept under the FE's own prefix `people/{user_id}/…` in the
evidence bucket. These files are **not case evidence**: they never appear in a thread, checklist, report or label job.

- The **field app** calls it with the FE's session: upload card photos (Aadhaar front / back, PAN), signed page photos
  and a scanned signed PDF; open / download their own released agreement and their own files.
- The **web server** (admin / orchestrator) calls it with the reviewer's session: upload the agreement PDF built in
  the browser and a signed copy handed in at the office; open / download every file of an FE.

Every access decision is made by the database **with the caller's JWT** (no service-role key, rule 4):
`fe_upload_allowed(...)` for uploads, `fe_file_for_view(...)` (security invoker, so RLS decides) for views. Office
employees get nothing (RLS returns no rows), only the status view `v_fe_onboarding_status`.

```
POST /functions/v1/fe-files
Authorization: Bearer <signed-in user's access token>      (verify_jwt = true)
```

## Key layout

Bucket `toyam-evidence`; `{uid}` = the FE's user id, `{copy_id}` = a `fe_signed_copies` id (lower-case UUIDs),
`{sha}` = 64 lower-case hex (SHA-256 of the file's bytes):

| File | Key | Types |
|---|---|---|
| card photo | `people/{uid}/id/{kind}-{sha}.{jpg\|png}`, `kind` = `aadhaar_front \| aadhaar_back \| pan` | `image/jpeg`, `image/png` |
| generated agreement | `people/{uid}/agreement/{sha}.pdf` | `application/pdf` |
| signed page photo | `people/{uid}/signed/{copy_id}/page-{k}-{sha}.{jpg\|png}`, `k` = 1..60 (no leading zero) | `image/jpeg`, `image/png` |
| signed copy PDF (scan, office upload, compiled) | `people/{uid}/signed/{copy_id}/{sha}.pdf` | `application/pdf` |

The function checks the layout **itself, before the database**: an exact match (anchored regular expressions, no
`..`, no upper case, no other prefix), the extension's type equals `mime` (`jpg` ↔ `image/jpeg`, `png` ↔ `image/png`,
`pdf` ↔ `application/pdf`), and the `{sha}` in the key equals `sha256`. Card photos and signed page photos are only
ever written by the FE for themself: a key under **another user's prefix** is refused with `403 forbidden` without
asking the database. Agreement PDFs and signed copy PDFs go to `fe_upload_allowed`, which knows the caller's role.
Helpers: `supabase/functions/_shared/fe-files/logic.ts` (`parseFeKey`, `idPhotoKey`, `agreementKey`,
`signedPageKey`, `signedPdfKey`).

## `upload`

```json
{ "action": "upload", "r2_key": "people/<uid>/id/aadhaar_front-<sha>.jpg",
  "mime": "image/jpeg", "size_bytes": 2400000, "sha256": "<sha>" }
```

Limits: photos (`image/jpeg`, `image/png`) ≤ **20 MB**, PDFs (`application/pdf`) ≤ **25 MB** (as `evidence-upload`).
`mime` is normalised (lower case, parameters dropped). Then `fe_upload_allowed(p_r2_key, p_mime, p_size_bytes)` with
the caller's JWT must answer `true`: the FE for their own `id/…` and for `signed/{copy}/…` of an unfinished copy of
theirs; an admin / orchestrator for `agreement/…` of a field user and `signed/{copy}/{sha}.pdf` for an office upload.

Reply 200: a presigned **PUT** (R2 write token `R2_ACCESS_KEY_ID`), valid 600 s, bound to the size, the SHA-256 and the
type (signed headers `content-length`, `content-type`, `x-amz-content-sha256`; `presignEvidencePut` in
`_shared/r2/presign.ts`): R2 refuses other bytes, another size or another type.

```json
{ "ok": true, "action": "upload", "r2_key": "people/<uid>/id/aadhaar_front-<sha>.jpg", "method": "PUT",
  "url": "https://<account>.r2.cloudflarestorage.com/toyam-evidence/people/…?X-Amz-…",
  "headers": { "content-type": "image/jpeg", "x-amz-content-sha256": "<sha>" }, "expires_in": 600 }
```

Send exactly `headers` with the PUT (the HTTP client sets `content-length` from the body). After the PUT, record the
file with the matching RPC (`record_fe_id_photo`, `record_fe_signed_page`, `finish_fe_signed_copy`,
`create_fe_agreement`, `record_office_signed_copy`); the function records nothing.

**Browser uploads.** The bucket CORS rule (`config/r2-cors.json`) allows only `GET` / `HEAD` from the web origins. The
agreement PDF is built in the reviewer's browser, so either the browser PUTs to R2 (add `PUT` + the request headers
`content-type`, `x-amz-content-sha256` to the rule and re-apply) or the web server forwards the bytes. Piece C decides.

## `view`

```json
{ "action": "view", "kind": "id_photo" | "agreement" | "signed_copy" | "signed_page", "id": "<row uuid>", "download": false }
```

`fe_file_for_view(p_kind, p_id)` with the caller's JWT (security invoker: RLS decides; the FE reads their own rows and
their agreements only once released). No row → `404 not_found` (missing and "not yours" look the same). A visible
row without a file yet (a signed copy whose PDF is still being compiled) → `409 no_file`. The row's `r2_key` is signed
only when it follows the layout for that kind (`id_photo` → card key, `agreement` → agreement key, `signed_copy` →
signed PDF key, `signed_page` → page key); otherwise `502 unavailable` (logged), never a link. The key never comes
from the request.

Reply 200: a presigned **GET** (R2 read token `R2_READ_*`, else the write pair as `evidence-view`), valid **300 s**,
with signed `response-content-type` (from the key's extension, never from the row or the uploader) and
`response-content-disposition`: `inline`, or `attachment` with `download: true`. The file name is the row's
`file_name` made safe (no path, no control characters or quotes, ≤ 120 characters; `safeFileName` of
`evidence-view`), or by kind: `aadhaar_front.jpg`, `agreement.pdf`, `signed-copy.pdf`, `page-3.jpg`.

```json
{ "ok": true, "action": "view", "kind": "agreement", "id": "…", "url": "https://<account>.r2.cloudflarestorage.com/…",
  "expires_at": "2026-12-14T10:05:00.000Z", "expires_in": 300, "content_type": "application/pdf",
  "file_name": "Agreement v1.pdf", "disposition": "attachment" }
```

## Order of work

1. `POST` only (405); a user bearer token (`userBearer`: not the anon / publishable key) (401); body ≤ 4 000 characters.
2. Session: `auth.getUser(token)`, before the body is parsed (SEC-EF-4) (401).
3. Rate limit per user (in memory, per isolate, sliding minute): **60 requests**, every authenticated request counts
   (429 + `Retry-After`). Best effort, like `evidence-view`.
4. Parse and validate (400 / 413), own-prefix check (403), R2 token present (503), the database check, presign.

## Errors `{ok:false, error:{code, message, field?}}`

| Status | `code` |
|---|---|
| 400 | `invalid_body`, `invalid_input` (+ `field`: `action`, `r2_key`, `mime`, `size_bytes`, `sha256`, `kind`, `id`, `download`), `unsupported_type` (`field: "mime"`) |
| 401 | `unauthorized` (no / invalid session, expired JWT) |
| 403 | `forbidden` (another user's card / page prefix, `fe_upload_allowed` not `true`, or 42501 from the database) |
| 404 | `not_found` (view: no row visible — **also an uncompiled signed copy**: `fe_file_for_view` returns no row while `r2_key` is null, so callers treat 404 on `signed_copy` as "not ready yet"; or P0002 from the database) |
| 405 | `method_not_allowed` |
| 409 | `no_file` (view: the row has no file yet), `conflict` (55000 / 23505 from the database; `message` is the machine code from HINT, e.g. `photo_not_needed`) |
| 413 | `file_too_large` (`field: "size_bytes"`) |
| 429 | `rate_limited` (+ `Retry-After` header) |
| 500 | `internal` |
| 502 | `upstream_error` (a database call failed), `unavailable` (view: the stored key is off the layout) |
| 503 | `storage_not_configured` (upload without the write token, view without a read token) |

The function has **no CORS**: the field app is native and the web calls it server-side.

## Secrets

`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (uploads), `R2_READ_ACCESS_KEY_ID`,
`R2_READ_SECRET_ACCESS_KEY` (views); all already set for `evidence-upload` / `evidence-view`. `SUPABASE_URL`,
`SUPABASE_ANON_KEY` come from the platform. The R2 secrets only sign; they are never returned or logged.

```
npx -y supabase@3.1.0 functions deploy fe-files --use-api --yes     # after migration 20261214100000_fe_agreement
```

## Tests

`services/intake/test/fe-files.test.ts` (key layout incl. traversal and other prefixes, type / size / hash rules, upload
allowed / refused with a fake rpc, view path, rate limit, error shape). Not run in Deno or against the database.
