# Security and negative testing — 2026-11-28

Six parallel agents (A database/RLS, B live API probes, C edge functions, D web app, E hostile inputs, F secrets/config) using the Trail of Bits skills (insecure-defaults, sharp-edges, variant-analysis, static-analysis/Semgrep, supply-chain-risk-auditor, audit-context-building) and the Supabase security checklist. No production code was changed; every confirmed bug has a test marked `todo` / `it.fails` with its ID, so suites stay green and the marker is removed when fixed. Details, repros and file:line are in the per-agent files.

## Ranked, deduplicated findings

| # | Sev | Finding | IDs | Area |
|---|-----|---------|-----|------|
| 1 | High | One malformed email (NUL, year 99999, broken emoji at the 100k cut, 3000-digit claim no.) makes `intake_ingest` fail; the relay retries that UID forever and intake stops. | SEC-IN-2 | intake |
| 2 | High | `htmlToText` is O(n²) on unclosed tags and runs before the sender check: 100 KB = 6 s CPU → same retry loop. | SEC-IN-3 | intake |
| 3 | Medium | **Storage path confusion breaks D44**: office writes a path into a row it controls (unlinked email, attachment, uploaded report, evidence with `storage_backend='supabase'`/`email_attachment`) and then reads — or for reports overwrites — another office's file; `evidence-view` presigns it too. Confirmed on hosted. | SEC-DB-1, SEC-DB-2, SEC-API-1, SEC-API-2 | DB / storage |
| 4 | Medium | Office can `PATCH cases` directly: status → submitted / cancelled / reopen without `reopen_case` (D46), `due_at`, `received_at`, `orchestrator_id`; can insert cases with any `case_ref`. Confirmed on hosted. | SEC-DB-4, SEC-API-3 | DB |
| 5 | Medium | Unlinked and in-scope intake records (emails, attachments, extractions) can be edited, forged or deleted by any office user, with no audit trail. | SEC-DB-5, SEC-API-4 | DB |
| 6 | Medium | Approved **uploaded** report versions can have files swapped or be deleted; the approval row cascades away. | SEC-DB-3 | DB |
| 7 | Medium | Intake trusts the `From:` header only (no DKIM/SPF/DMARC check) → a forged insurer mail can auto-create a case (D26). | SEC-EF-2, SEC-IN-1 | intake |
| 8 | Medium | Hosted Auth: password rule not applied (`aaaaaaaa` accepted), open sign-up on, leaked-password protection off. | SEC-API-5, SEC-CFG-3 | hosted config |
| 9 | Medium | No security headers on the web app (CSP, frame-ancestors, nosniff, Referrer-Policy, HSTS); `X-Powered-By` sent. | SEC-WEB-1, SEC-CFG-2 | web |
| 10 | Medium | field-drain presigns with no size cap and any extension (`html`, `svg`, `exe`). | SEC-EF-1 | edge fn |
| 11 | Medium | Field outbox treats Postgres data errors (22P05/22009/54000) as transient → one bad item (NUL in file name/EXIF) blocks all later uploads. | SEC-IN-11 (+ IN-10, IN-12, IN-13) | field app |
| 12 | Medium | Pipeline `labelled()` regex is O(n²) on long PDF text lines (not deployed yet). | SEC-IN-7 | pipeline |
| 13 | Medium | Real case data (insurer PDFs, `.eml` fixtures, photos) tracked and in git history (Q18). | SEC-CFG-1 | repo |
| 14 | Medium | Release APK signed with the debug keystore; keystore copy is world-readable. | SEC-CFG-4 | field build |
| 15 | Low | Report can be sent to any free-text address (unmasked Aadhaar in OCR text, D55); approval does not cover recipients. | SEC-WEB-6 | web |
| 16 | Low | Password change needs no current password / re-auth. | SEC-WEB-5 | web |
| 17 | Low | Access token still valid on PostgREST/Storage up to 1 h after sign-out. | SEC-API-6 | auth |
| 18 | Low | Field user's web sign-in attempt runs a global `signOut()` and logs them out on the phone. | SEC-WEB-8 | web |
| 19 | Low | Labeller output with NUL / split surrogates fails `record_llm_labels` → paid retries. PDF text keeps NUL, uncapped blocks. | SEC-IN-5, SEC-IN-4 | labeller / pipeline |
| 20 | Low | Operator tag can carry `description`/`model`/`confidence`, shown in office as the AI description. | SEC-DB-7 | DB |
| 21 | Low | Upload presigns don't sign `Content-Type`; evidence-upload/report-generate parse body before auth; in-memory rate limits per isolate. | SEC-EF-3, 4, 6 | edge fn |
| 22 | Low | Worker manual trigger compares secret with `!==` (and would accept `""` if set empty). | SEC-EF-5, SEC-CFG-8 | worker |
| 23 | Low | `authenticated` holds TRUNCATE/TRIGGER on public tables (not reachable today; defence in depth). | SEC-DB-6 | DB |
| 24 | Low | Sign-in rate limit sees Worker IPs; 11 MB body limit applies to anonymous actions; auth cookie lacks `Secure`, 400-day life. | SEC-WEB-2, 3, 4 | web |
| 25 | Low | Others: `allowBackup`, workspace name `field` collides with npm, Gmail password in repo-root `.env`, R2 CORS allows localhost, floating `supabase-js@2` in functions, share intent accepts any `file://`, `</ocr_text>` breaks the prompt block, realtime empty events leak timing, filename control chars. | SEC-CFG-5,6,7,9,10; SEC-IN-6,8,9; SEC-API-7 | various |

Info-level items (SEC-EF-7..10, SEC-WEB-9..11, SEC-CFG-11) are in the agent files.

## Held up (tested, no finding)
anon has no table/function access; every SECURITY DEFINER function pins `search_path` and none is PUBLIC-executable; no policy uses `user_metadata`/`auth.role()`; all views `security_invoker`; field rule 4 / D32 / D54 / D56 matrix (46 live probes + pgTAP); D44 on every case table, view and 24 staff RPCs (45 live probes, hosted pages and actions); evidence immutability, duplicates, trusted time, compare-and-set, D46/approval guards; forged/`alg:none` JWTs rejected; edge-function role and IDOR checks; `?next=` open redirect (14 variants); flash cookie; Server Action origin check; no XSS sinks; no secrets in git history or bundles; Semgrep 0 true positives.

## Needs a decision
- An operator whose task was cancelled/reassigned keeps seeing the thread and later files (documented in docs/11, tension with rule 4).
- Fix order and whether to tighten `p_cases_staff` / `p_emails_staff` to RPC-only writes (would touch existing web actions).

## Test inventory
| Suite | New file(s) | Result |
|---|---|---|
| pgTAP | `supabase/tests/40_sec_negative_{catalog,field,office_scope,integrity}.test.sql` | 177 assertions, 157 pass, 20 todo |
| intake | `services/intake/test/sec-edge-functions.test.ts`, `sec-input-intake.test.ts` | suite 412 pass, 18 todo, 0 fail |
| web | `apps/web/{app,lib}/__tests__/sec-*.test.ts` | suite 635 pass, 6 expected-fail, 1 todo |
| field | `apps/field/src/__tests__/sec-input.test.ts` | suite 332 pass, 7 expected-fail |
| labeller | `services/labeller/test/sec-input.test.ts` | 10 pass, 1 todo |
| pipeline | `services/pipeline/test/sec-input.test.ts` | suite 88 pass, 5 todo |
| live probes | `services/sectest/*.mjs` (`TARGET=hosted` for hosted) | — |

## Records left behind
- **Hosted** (all tagged `SECTEST-2026-11-28`): 2 fake `emails` rows inserted and deleted; INV-2026-000003 status submitted→office_review→submitted (2 history + audit rows); field2.test password set weak and restored; 2 `private.drain_rate` rows; ~30 test sign-in sessions.
- **Local**: SECTEST messages on INV-2/INV-6, a permanent fake evidence row on INV-8, sectest PDFs in the `reports` bucket (these make `04_storage` test 12 fail), status-history rows. A local `db reset` clears them.
- The hosted test passwords were displayed in two agents' tool output (local session only, not written to any file). Rotate them if wanted.

## Fix round (2026-11-29) — local only, not deployed
Fixed: findings 1–7, 9–12, 18–23 and SEC-CFG-5/6/9/10, SEC-EF-7/10, SEC-IN-4..13. Migration `20261129000000_sec_db_fixes.sql`: staff policies on `cases`, `emails`, `email_attachments`, `intake_extractions`, `reports`, `report_files`, `report_annexures` are SELECT-only (writes only through the definer RPCs; INSERT/UPDATE/DELETE revoked), storage helpers bound to the row's own id/hash/case, R2 evidence keys must sit under `cases/{case_id}/`, approved/submitted report versions locked (approvals `on delete restrict`), TRUNCATE/TRIGGER/REFERENCES revoked, operator tags cannot carry description/model/confidence. Intake: `_shared/text-safe.ts`, date bounds, permanent failures recorded instead of retried (`?op=record-failure`, `?op=retry-failed`, `RELAY_MAX_ATTEMPTS`), linear `htmlToText`, sender authentication (`_shared/intake/auth.ts`, `INTAKE_TRUSTED_AUTHSERV_PUSH`/`_IMAP`; failures go to review). Edge: field-drain caps + type list (needs `mime`, `size` from the app), presigns sign content-length + content-type, evidence-view key bound to case/sha, `userBearer()` before body parse, constant-time Worker secret, supabase-js `2.119.0`. Field: data errors are permanent (`rejected`), text sanitising, tolerant sqlite load, share path guard, `allowBackup=false`, drain presign sends mime/size. Web: security headers (CSP report-only, frame-ancestors enforced), field sign-out `scope: local`, Secure cookies. Config: `r2-cors.json` without localhost (`r2-cors.dev.json`), workspace `@toyam/field`.

Tests after the round: pgTAP 1845 (41 files) pass; intake 470 + 1 todo (SEC-EF-6); web 641 + 1 todo; field 339; labeller 53; pipeline 93. Hosted data checked read-only: 0 existing rows violate the new path rules.

Open: SEC-EF-6 (per-isolate rate limit), 8 (hosted Auth settings), 13 (Q18 history), 14 (release keystore), 15–17, 24 (body limit / sign-in rate limit), decision on operator access after cancel/reassign. Deploy together: migration, functions `intake`, `field-drain`, `evidence-upload`, `evidence-view`, `report-generate`, `report-send`, `admin-users`, Worker `toyam-intake-relay`, web, R2 CORS, and a new field APK (drain contract). After deploy: curl hosted headers, one real push mail must still create a case (Cloudflare `Authentication-Results`), wrong-size/type R2 PUT refused, browser click-through of pdfmake/preview/thumbnails under the report-only CSP.

## Phase 2 database (2026-11-30, WP7a) — local only, not deployed
[G-phase2-db.md](G-phase2-db.md): 6 Low (SEC-P2DB-1…6) fixed in `20261130800000_p2_sec_db_fixes.sql` (draft output values bound to their hashes and multi_choice judgement check, photo plan provenance, per-case limit lock across users, draft output purge on every assist call, no direct DML / TRUNCATE for `service_role` on the append-only tables, daily caps on judgements / acknowledgements); 4 Info accepted. pgTAP `50_p2_sec_db` (73).

- **H (2026-11-30, P2 WP7b): `report-assist` + `_shared/assist`** — 8 findings fixed locally (SEC-AS-1 Medium redaction gaps; SEC-AS-2..8 Low: draft output smuggling, body read before checks, base-URL SSRF / redirects, stub on hosted, `names_allowed` fail-open, draft retry past the wall clock, CPU on large cases); probes `services/sectest/19-report-assist.mjs` → [H-phase2-assist.md](H-phase2-assist.md)

- **I — Phase 2 web (WP7c, 2026-11-30):** [I-phase2-web.md](I-phase2-web.md). 0 high/medium; fixed: cross-check reply validated server-side, photo plan limited to loaded case photos, draft polling backoff + clock-skew bound, action argument caps. SEC-P2W-7 settled: formatter box copy-only (D70), "Accept all empty" removed (D71, WP10; the office's Draft click pre-fills empty boxes, marked "AI draft · not reviewed").
