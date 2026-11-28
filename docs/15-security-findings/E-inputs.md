# Agent E: hostile-input findings (field app, labeller / pipeline, intake)

Tests: `apps/field/src/__tests__/sec-input.test.ts` (vitest, `it.fails` = known defect),
`services/labeller/test/sec-input.test.ts`, `services/pipeline/test/sec-input.test.ts`,
`services/intake/test/sec-input-intake.test.ts` (node:test `todo` = known defect). Remove the marker when fixed.

Common root cause of SEC-IN-2/5/10/11/13: strings that JSON-encode fine in JS but that Postgres jsonb/text refuses
(`\u0000` -> 22P05, lone surrogate -> 22P02, `+099999-…` timestamptz -> 22009, btree row > 2704 bytes -> 54000), combined with
"database error = transient = retry forever, head of line first" on every queue (relay.ts, outbox.ts, comments).
Verified against the local Postgres with direct `select` statements.

| ID | Sev | Claim | Where |
|---|---|---|---|
| SEC-IN-2 | High | One mail poisons intake. `received_at` = Date header verbatim (`Date: … 99999 …` -> `+099999-…` -> 22009; year 9999 accepted = TAT clock); NUL in subject / body / display name / attachment name (22P05); `slice(0,100_000)` splitting an emoji; claim number > ~2.7 KB (`cases` unique index, 54000; no cap). `intake_ingest` throws -> function 500 -> `relay.ts` keeps the UID and retries it every run, everything behind it waits. Needs only mail that passes the Gmail filter (substring match on From, display name counts). | `_shared/intake/mime.ts:68`, `index.ts:58-60`, `extract.ts`; `worker/relay.ts:93` |
| SEC-IN-3 | High | CPU bomb: `bodyText()` -> `htmlToText()` runs on every mail before the sender is checked; regexes (`<[^>]+>`, `<style…[\s\S]*?</style>`, `<!--…-->`, `<tr[^>]*>`) restart at each `<` -> O(n^2). 100 KB measured 6 s (edge CPU limit ~2 s -> 546, same retry-forever as above). | `_shared/intake/html.ts:24-43`, `index.ts:41` |
| SEC-IN-11 | Medium | Outbox: `classifyPgError` maps 22P05 (and 22009/54000) to `transient`; `sendItem` stops the loop on transient, so one message with NUL in `original_filename` / EXIF / device_info blocks every message behind it forever. Reachable via a share from a provider returning a NUL display name. | `outbox/server.ts:classifyPgError`, `outbox.ts:onError` |
| SEC-IN-1 | Medium | No sender authentication: intake trusts the From header; `Authentication-Results` (dkim/spf/dmarc) is never read, so a forged insurer From with a template-shaped mail takes the D26 `create_case` path without review. Look-alike domains and display-name tricks ARE correctly refused (tests pass). | `_shared/intake/detect.ts:findInsurer`, `index.ts` action selection |
| SEC-IN-7 | Medium | `field_suggest` rule `labelled()` (`\s*[:#.\-]*\s*`) is O(n^2) on "Policy No" + spaces. PDF text-layer lines are not length-capped (device OCR is capped by SQL at 20 000 chars so it is only ~1 s). 20 000 spaces = 0.9 s; a 1 MB text item blocks the single worker loop for ~half an hour. Pipeline not deployed yet. | `pipeline/src/rules.ts:labelled` |
| SEC-IN-5 | Low-Med | `parseLabelAnswer` keeps `\u0000` and slices `description`/`detail_reason` inside surrogate pairs (only `cleanTranscript` is safe). `record_llm_labels` then fails and the job is retried: each retry is a paid model call (up to `max_attempts`). | `labeller/src/prompt.ts` (description, reason) |
| SEC-IN-4 | Low | PDF text layer keeps NUL and has no cap on blocks per page: `evidence_ocr` insert fails every attempt for that file; 200 000 items -> 200 000 blocks. | `pipeline/src/media.ts:textItemsToPage` |
| SEC-IN-6 | Low | OCR / PDF text is inserted raw between `<ocr_text>` / `<document_text>`; `</ocr_text>` in the text ends the data block. Output stays limited to the category allow-list (tests pass), humans decide. | `pipeline/src/stages/label.ts:withOcr` |
| SEC-IN-8 | Low | Share intent: any `file://` path / `content://` URI is accepted and copied into the inbox (no check against the app's own `databases/`, `files/`, `/dev/zero`, `/proc`); declared `fileSize` is trusted until after the copy. A malicious app can make the operator "send" the app's own sqlite files, or fill the disk. Output goes to the firm's own case, not to the attacker. Depends on what expo-share-intent resolves natively (not run on a device). | `share/intent.ts:parseSharePayload`, `share/inbox.ts:receiveShare` |
| SEC-IN-9 | Low | `original_filename` keeps NUL, CR/LF and bidi overrides (only length-capped); shown in office thread/evidence lists (RTL spoofing). Download names are safe (`safeFileName`). | `capture/item.ts:originalName`, `share/intent.ts` |
| SEC-IN-10 | Low | EXIF strings with NUL / lone surrogates pass `cleanExif` into `p_items` (feeds SEC-IN-11). | `capture/exif.ts:cleanExif` |
| SEC-IN-12 | Low | One corrupt / wrongly shaped sqlite row makes `Outbox.init()` throw (`JSON.parse` in `load()`, `it.files` undefined), so no queued evidence is sent until the app data is cleared. | `outbox/sqliteStore.ts:load`, `outbox.ts:init` |
| SEC-IN-13 | Low | Device OCR `text.slice(0, 20000)`, block text and the 200-char description can end in half a surrogate pair -> `record_device_ocr` rejects (22P05/22P02), counted as a failed try. | `ocr/read.ts`, `ocr/describe.ts:clip` |

## Tests added (pass / known-defect)
- field: 27 tests, 20 pass, 7 `it.fails` (SEC-IN-8, 9, 10, 11 x2, 12, 13); whole field suite 332 pass + 7 expected-fail; tsc clean.
- labeller: 11 tests, 10 pass, 1 todo (SEC-IN-5).
- pipeline: 12 tests, 7 pass, 5 todo (SEC-IN-4 x2, 5, 6, 7); full pipeline suite 88 pass / 5 todo / 0 fail.
- intake: 33 tests, 21 pass, 12 todo (SEC-IN-1, 2a-d + variants, 3 x4); full intake suite 412 pass / 18 todo / 0 fail.

## Refuted / checked and fine
- Insurer match is exact-or-subdomain (`evil.com` suffix tricks, display names, Reply-To, multi-From, groups, trailing dot, zero-width characters: all refused). Envelope-sender check in `email.ts` refuses look-alikes and empty sender. ONLY_FROM cannot break out of the IMAP quoted string.
- Subject regexes in templates are safe because `mime.ts` collapses whitespace first. MIME nesting capped at 256 by postal-mime; 5 000 attachments parse in 0.8 s.
- Labeller parser: unknown categories/fields, prototype keys, huge strings, NaN/Infinity confidences, brace bombs, injected JSON in prose all fail closed. File names never enter a prompt.
- Session: AES key in SecureStore, only ciphertext in sqlite kv, fresh key per write; device secret in SecureStore; no AsyncStorage. Android backup rules include only shared prefs (databases and outbox files are not backed up).
- Copies are SHA-verified before they reach the model.
