# B — live API attack probes (black box), 2026-11-28

Agent B. Attacker = publishable/anon key + user JWTs only (no service-role key). Local stack (seed users) first,
then hosted `toyam-foudations` (`tsephhjfppmyccufmewb`, hosted test logins read at runtime from
`~/toyam-hosted-test-logins.txt`). Scripts: `services/sectest/` (`lib.mjs` harness; run
`npx -y node@22.22.1 <script>` inside `services/sectest`, `TARGET=hosted` for hosted). Local ids are the defaults;
hosted ids are passed through env (see each script header). Hosted runs migrations up to
`20261128200000` (the two label-transcript migrations are not pushed); the policies probed are the same.

## Findings

| ID | Severity | Env | Claim | Repro | Evidence |
|---|---|---|---|---|---|
| SEC-API-1 | Medium | hosted + local | Storage policies trust `storage_path` columns that office staff can write. An office employee inserts a row she controls (an unlinked `emails` row, `email_attachments` on it, or an uploaded `reports` / `report_files` row on her own case) naming another case's object, then **reads** it (email-raw, reports) and **overwrites** it (reports, non-generated objects) — D44 bypass. `evidence-view` also hands out a signed link for the forged attachment. Live confirmation of SEC-DB-1 / SEC-DB-2 (agent A), plus the overwrite and edge-function variants. Precondition: knowing the object path (sha-based names; known to anyone who saw the email while it was unlinked in the shared queue, or a former owner after `reassign_case`) | `04-storage-path-confusion.mjs` (`MODE=report` local; `MODE=email TARGET_PATH=…` hosted), `15-attachment-path-forge.mjs` (hosted) | Hosted, office.test → raw `.eml` of INV-2026-000004 (owned by office2.test): before 404, after inserting the row 200 `message/rfc822` 7417 bytes; via attachment row + `evidence-view` 200 signed link, GET 200. Local: Uma reads Neel's `reports/cases/<INV-9>/sectest-*.pdf` after inserting a `reports` row (and with a `report_files` row only), then upserts it; victim then reads "OVERWRITTEN BY ATTACKER" |
| SEC-API-2 | Medium | local (DB part); edge part by source | Same flaw class on R2: an office employee inserts an `evidence` row on her own case with `capture_source = 'email_attachment'` (skips the `evidence_validate` path rule), `storage_backend = 'r2'` and `storage_path` = another case's R2 key. `evidence-view`'s `R2_KEY` regex accepts any `cases/<uuid>/tasks/<uuid>/<sha>.<ext>` without binding it to the row's `case_id` / `sha256`, so it would presign that file. The row is permanent (rule 2) and also enqueues pipeline jobs, so the pipeline would label / OCR the other case's file into the attacker's case | `05-evidence-path-forge.mjs` (`VICTIM_KEY=…`, `CALL_VIEW=1` to call the function) | Local: `emails`, `email_attachments` and `evidence` inserts all 201 (evidence `6220f6a0…` on INV-8 pointing at an INV-9 key). Not run on hosted on purpose (would leave a permanent evidence row); local edge runtime has no R2 secrets |
| SEC-API-3 | Medium | hosted + local | Office staff `PATCH cases` directly: any `status` except `closed` (`submitted → office_review` without `reopen_case` (D46), `orchestrator_review → office_review`, `→ submitted` without a submission, `→ cancelled`) and workflow columns `due_at`, `received_at`, `claim_type`, `orchestrator_id`. Live confirmation of SEC-DB-4 | `03-office-case-status.mjs`, `08-office-inscope-tamper.mjs` | Hosted: office.test INV-2026-000003 `submitted → office_review` 200, reverted 200. Local: due_at 2027-06-01 / received_at accepted; status `cancelled` accepted; all reverted |
| SEC-API-4 | Medium | local (+ hosted insert) | Raw intake records are editable by office staff in scope: `emails` (from / subject / body / status / case_id), `email_attachments` (`sha256`, `storage_path`), `intake_extractions` (any column, also in the shared case-less queue); emails without evidence can be deleted; office can insert forged "insurer" emails into the shared queue. No audit trigger on `emails` / `email_attachments` | `08-office-inscope-tamper.mjs` | Local: `from_address` → `ceo@insurer.example` 200, attachment sha256 → zeros 200, extraction PATCH 200 (all reverted). Hosted: forged email insert 201 and delete 200 (see writes) |
| SEC-API-5 | Medium | hosted | Hosted password policy is weaker than `config.toml` (min 10, lower+upper+digits): `aaaaaaaa` accepted on `PUT /auth/v1/user`. With open sign-up (`disable_signup:false`, confirmations on) still enabled | `16-auth-policy.mjs`, `09-auth-settings.mjs` | Local 422 `weak_password` for all three; hosted 200 for `aaaaaaaa` (restored at once, sign-in verified) |
| SEC-API-6 | Low | hosted + local | After sign-out the access token still works on PostgREST and Storage until expiry (3600 s); refresh and `/auth/v1/user` are refused, edge functions reject it (`getUser`). Deactivation is immediate (RLS reads `profiles.is_active`) | `11-session-deactivation.mjs` | logout 204, then REST 200 (2 rows), storage list 200, refresh 400 |
| SEC-API-7 | Low | local | Realtime: any holder of the public key (no sign-in) subscribed to `postgres_changes` gets one payload-less event (`errors: ["Error 401"]`) per INSERT on `case_messages` / `notifications` of every case — activity timing leak. Signed-in field users get only rows RLS allows (staff-only and other-case messages not delivered) | `14-realtime.mjs` (`SPY=anon`, `SPY=field1`) | anon: 4 events with empty `new`; field1: only the visible message |

## Refuted / held (no finding)

- Field operator (local field1, hosted field2): no reads of other cases, staff-only messages, raw OCR, labels table;
  embedded selects, `count=exact`, mass assignment on tasks (`case_id`, `assignee_id`), checklist, messages
  (`visibility`, `kind=system`, `sender_id`), evidence, labels, device tokens, thread reads, notifications and
  29 RPCs with other users' ids — all denied (`06-field-battery.mjs`).
- Office cross-scope (D44): 45 REST / RPC probes against the other employee's cases all denied (`07-office-battery.mjs`).
- JWT: `alg:none`, edited payload, HS256 with anon key / wrong secret, removed `kid` rejected on hosted (ES256);
  locally the default demo secret signs (expected for the dev stack) (`10-jwt-forge.mjs`).
- Non-exposed schemas (`private`, `auth`, `storage`, `vault`, `cron`, `realtime`) 406; pg_graphql off; hosted
  OpenAPI needs a secret key (`12-schemas-graphql.mjs`). Anonymous sign-in disabled; sign-in errors are generic.
- Storage uploads to `email-raw`, `report-templates`, other cases, `..` and upper-case ids refused; listings empty
  for field/anon (`13-storage-probes.mjs`). Private broadcast topics refused.
- Edge functions: no auth / anon / `alg:none` / signed-out tokens 401 once the body is well formed (`17-`, `18-`).
- Inactive profile (= deactivated user or open-sign-up user): sees only its own profile and notifications.
- **Observation (by design per docs/11 "Completed"):** an operator whose task was cancelled or reassigned keeps
  reading the thread and the other operator's later files. Hosted: field2 held INV-2026-000002 for 2 minutes
  (`task_holds`) and still sees 6 files another operator sent the next day. Worth confirming against rule 4.

## Hosted writes (all tagged SECTEST-2026-11-28)

| About (UTC) | Table / object | Id | What |
|---|---|---|---|
| 17:50 | `public.emails` | `d24a2e59-9ecc-481a-b6e9-c9653bf893cb` | inserted by office.test (case_id null, raw_storage_path → INV-2026-000004 eml), deleted |
| 17:52 | `public.emails` + `public.email_attachments` | `64c21af7-6b6c-4201-9305-dced58ad0f6c` / `8c7bd943-8b41-4e08-b7dc-eb8a9734c736` | inserted by office.test, deleted (cascade) |
| 17:51 | `public.cases` | `4065f21a-a147-4629-8dd9-766fdc2621ae` (INV-2026-000003) | status submitted → office_review → submitted by office.test; leaves 2 `case_status_history` + `audit_log` rows |
| 17:56 | `auth.users` | field2.test | password set to a weak value and restored immediately; sign-in verified |
| various | `auth.sessions` | test users | password sign-ins, 3 sign-outs (`scope=local`) |

Local residue (no reset run): SECTEST messages on INV-2 / INV-6, forged evidence `6220f6a0…` + its email on INV-8,
three `reports/cases/<INV-9>/sectest-*.pdf` objects, status-history rows from reverted flips, field1 availability set.
Seed-count pgTAP tests may notice the extra messages.

## Not tested

Hosted realtime (needs writes to trigger events), hosted R2 end-to-end for SEC-API-2, hosted sign-up (would send a
confirmation email), auth rate limits (would lock the shared IP for other agents), phone OTP (provider disabled on
hosted, no SMS locally), signed-URL reuse beyond confirming the 300 s link works.
