# Security review C: edge functions (2026-11-28)

Scope: `admin-users`, `evidence-upload`, `evidence-view`, `field-drain`, `intake`, `report-generate`, `report-send`, and
`supabase/functions/_shared` (R2 presign, intake parser, report writers, send/MIME/SMTP). The intake Worker
(`services/intake/worker`) is covered only where it calls these functions. Method: code read with the insecure-defaults,
sharp-edges and variant-analysis checklists, Semgrep (OSS rules), handler tests with fakes, and live probes on the hosted
project (`tsephhjfppmyccufmewb`). Nothing was fixed in this round.

Tests: `services/intake/test/sec-edge-functions.test.ts` (54 tests: 48 pass, 6 `todo` that point at the findings below).

## Findings

| ID | Severity | Claim | Where |
|---|---|---|---|
| SEC-EF-1 | Medium | `field-drain` presigns R2 PUTs **without `content-length`** and with **any 1-8 character extension** (`html`, `svg`, `exe`). This is the sibling of the caps in `evidence-upload`. A drained device can store an object of any size (R2 allows up to 5 GB for one PUT) once per SHA-256 for 7 days, named `cases/{case}/tasks/{task}/{sha}.html`. Nothing in the database checks size or type (`evidence_validate` checks only the key pattern; `drain_authorize_upload` never sees the extension). | `supabase/functions/_shared/field-drain/handler.ts:99`, `_shared/field-drain/logic.ts:178,212` |
| SEC-EF-2 | Medium (not tested live) | Intake picks the insurer from the **header `From:` domain** only (`insurerFor`), and nothing checks DKIM, ARC or `Authentication-Results`. The push Worker accepts any mail whose **envelope** sender equals `GMAIL_USER`, and anyone can set that value in SMTP `MAIL FROM`. A forged mail "from" an insurer domain that gets past Cloudflare Email Routing or Gmail can create a case automatically (D26). The attack was not tried, because no mail may be sent in this round. | `_shared/intake/detect.ts:23`, `services/intake/worker/email.ts:59-62` |
| SEC-EF-3 | Low | R2 PUT presigns sign `host`, `content-length` and `x-amz-content-sha256`, but **not `Content-Type`** (or `Content-Disposition`, `x-amz-meta-*`). The uploader chooses the stored object's type. This is mitigated because every read goes through a presigned GET that overrides `response-content-type` with the database type. | `_shared/r2/presign.ts:479` |
| SEC-EF-4 | Low | `evidence-upload` and `report-generate` parse and validate the body, and `evidence-upload` also reports whether R2 is configured (503), **before** checking the caller. The gateway's `verify_jwt` accepts the public anon key as a JWT. Confirmed on hosted: the anon key as bearer got `400 task_id must be a UUID` / `case_id must be a UUID`. | `_shared/evidence-upload/handler.ts:37-53`, `_shared/report-generate/handler.ts:100-112` |
| SEC-EF-5 | Low | The Worker `fetch()` compares `x-intake-secret` with `!==`, which is not constant-time. It also **fails open** if `INTAKE_SECRET` were ever set to `""`, because an empty header then matches. In `intake`, `safeEqual` returns early on a length mismatch, which leaks only the length. | `services/intake/worker/index.ts:86`, `supabase/functions/intake/index.ts:44-49` |
| SEC-EF-6 | Low | The `evidence-view` rate limit (and the one in `report-generate`) lives in memory per isolate. Parallel isolates each start from zero. This is documented as best-effort. | `_shared/evidence-view/logic.ts:493` |
| SEC-EF-7 | Info | The `report-send` sweep answers `503 not_configured` before it checks `x-send-secret`, so an unauthenticated caller learns the configuration state. `mode` shows `SEND_TEST_TO` to any staff user (by design for the UI). | `_shared/report-send/handler.ts:371-375` |
| SEC-EF-8 | Info | `text/plain` is in the inline allow-list. R2 sends no `X-Content-Type-Options: nosniff`. Modern browsers do not sniff `text/plain` into HTML, and R2 is a separate origin. | `_shared/evidence-view/logic.ts:381` |
| SEC-EF-9 | Info | Configuration cliff: a mistyped `FIELD_SIGN_IN` value (`email-password`, `EMAIL_PASSWORD`) silently falls back to `mobile_password`, and hosted Auth has the phone provider disabled. | `_shared/admin-users/logic.ts:229-231` |
| SEC-EF-10 | Info | Error detail is returned to callers. `intake` returns raw Postgres and Storage messages on 500 / 409, but only to holders of the secret. `evidence-upload` and `field-drain` `mapDbError` repeat the Postgres message for 22023 / 22P02 / 22007 / 23514. | `supabase/functions/intake/index.ts:79,85,103,199`; `_shared/evidence-upload/logic.ts:337` |

Design notes (not findings): `device_captured_at` comes from the client and decides the D43 late and drain windows (by
design, and `server_received_at` stays trusted). In live mode `report-send` builds `RCPT TO` from the untrimmed stored
addresses, while the headers use normalised ones. Line breaks can only lead or trail, because `buildMime` rejects
anything else first, so no SMTP command injection was found.

## Checked and holding

- **JWT:** a missing or forged signature is refused by the gateway (`UNAUTHORIZED_*`). For the anon key, an expired token or a token
  `auth.getUser` cannot verify, each handler returns 401. `report-send` (verify_jwt off) returns 401 in every case (live).
- **Roles:** field, office and orchestrator calls to `admin-users` get 403 before any service-role call (live and tests).
  Field calls to `report-send mode` get 403.
- **IDOR:** `evidence-upload` returns 403 for field2 on another operator's task and for an office user on another office's case.
  `evidence_upload_target` / `can_upload_evidence_at` called directly are refused or return false (D44 holds). `evidence-view`
  returns `not_found` for field2 on an INV-1 file and for an office user on an INV-2 file (all live).
- **Presign tampering** (`evidence-upload`): size caps per type family, mime allow-list (HTML, SVG, XML and JS refused),
  the extension taken from the allow-list, strict UUID/hex so no `../` in keys, other `case_id` returns 400, the hash and size are
  signed, and the secret never appears in replies.
- **evidence-view:** HTML, SVG, XHTML, XML and JS are always served as attachments (R2 and Storage). Malformed types become
  `octet-stream`. Keys outside the scheme or with traversal are not signed. `Content-Disposition` cannot be injected.
  There is a 50-id cap and a body cap.
- **intake secret:** missing, empty and wrong values all return 401 (live). An empty configured secret never matches.
- **report-send:** an unset `SEND_MODE` gives test mode, which needs `SEND_TEST_TO`. A mistyped mode or a list or injected
  `SEND_TEST_TO` is refused. A test envelope only reaches the test address. An empty `SEND_SECRET` never matches.
  Hosted runs in test mode.
- **field-drain:** the secret must be 64 hex characters before the database is called. A wrong secret returns 401 and nothing else runs.
  Locks return 429 with Retry-After clamped to one day. An unknown `drain_check` result fails closed, and the secret is never logged.
- **CORS:** no function sends CORS headers, and `OPTIONS` returns 405, so browsers cannot call them cross-origin. Only the
  platform gateway's own 401 replies carry `access-control-allow-origin: *`.
- **Report writers:** every value is escaped, layout colours are validated, image types are taken from the bytes, and a CSP of
  `default-src 'none'; img-src data:` applies.

## Semgrep

`semgrep --config p/typescript --config p/secrets --config p/owasp-top-ten supabase/functions services/intake`
scanned 65 files and gave 3 results, all `raw-html-format`: `_shared/report/html.ts:201,206` and `_shared/report/docx.ts:321`.
All 3 are **false positives**: the interpolated values are already escaped (`escapeHtml` / `escapeXml`) or are numbers
the writer built itself. There were no secrets findings. One parse error: `_shared/intake/index.ts:6` (`import type`), which semgrep could not parse.

## Hosted writes (SECTEST-2026-11-28)

- Password sign-ins (new auth sessions) for `orchestrator.test`, `office.test` and `field2.test`.
- `field-drain` `status` with the unknown device `5ec7e570-2026-4128-8000-000000000001`: `drain_check` wrote 2
  `private.drain_rate` counter rows. There was no lock.
- Nothing else: the probes made no PUT to R2, no send, no intake ingest and no admin change.
