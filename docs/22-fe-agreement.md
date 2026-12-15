# 22. Field operator joining agreement (Aadhaar, PAN, signed on paper) - D85

Status: **designed 2026-12-10, revised 2026-12-14 (signing on paper instead of Aadhaar e-Sign), not built.** User
decisions are recorded in D85 (docs/07). Open questions Q27–Q30 do not block the build; until the firm sends its text,
a DRAFT placeholder agreement is used.

## The flow in one paragraph

A new field operator (FE) must sign a joining agreement with the firm.
1. In the field app the FE photographs their Aadhaar (front and back) and their PAN card.
2. An admin or orchestrator checks the photos and accepts each one, or asks again with a reason, for example "blurred"
   or "back side missing". The FE sends a new photo; the old one is kept.
3. When all three cards are accepted, the reviewer confirms the details read from the cards: the name as on Aadhaar,
   address, date of birth, PAN and the last 4 digits of the Aadhaar.
4. The reviewer generates the agreement from the firm's template. The PDF prints the masked Aadhaar and the full PAN,
   and annexes the card photos with the Aadhaar number blacked out.
5. **The FE downloads the PDF in the app, prints it, signs every page by hand, and sends the signed copy back:** a
   photo of each page with the app's camera, or a scanned PDF. The app keeps the pages in order.
6. The reviewer compares the signed copy with the generated one. Every page carries a footer code (see "Page code"),
   so a missing or swapped page shows at once, and the PAN card shows the FE's specimen signature to compare against.
7. The reviewer accepts the signed copy, or asks again with a reason ("page 3 not signed"). On acceptance the FE
   becomes "Agreement signed".

If the FE hands the paper in at the office instead, the reviewer uploads the scan on the FE's behalf from the web.

The card photos, the generated agreement and the signed copy are kept in R2 under the FE's own prefix. Admins and
orchestrators can open them at any time, and the FE can open their own copies. Office employees see only the status.
**No paid service is involved.**

## Decisions taken (user)

| Question | Answer |
|---|---|
| Who opens the cards and the agreement ("the businessman") | **Admin + orchestrator.** Office employees: status only. The FE: their own files. (2026-12-10) |
| What the agreement takes from the cards | **Masked Aadhaar** (`XXXX XXXX 1234`), full PAN, name / address / DOB confirmed by the reviewer; card photos annexed with the Aadhaar number masked. (2026-12-10) |
| How the FE signs | **On paper:** download, print, sign, send back photos or a scan; the reviewer checks and accepts. Aadhaar e-Sign was chosen on 2026-12-10 and **dropped on 2026-12-14 because of its per-signature cost** (every route goes through a licensed e-Sign provider; UIDAI does not offer signing to businesses directly). |
| The firm's side of the agreement | **The firm's seal**, printed by the template (existing seal image). No hand signature by the owner. (2026-12-14) |
| Tasks before the agreement is signed | **Warn, don't block.** "Agreement not signed" shows next to the FE wherever a task is assigned. (2026-12-10) |

## Why the design looks like this

- **Not case evidence.** These files belong to a person, not a case. They get their own tables and their own R2
  prefix `people/{user_id}/…`. They never appear in a case thread, checklist, report, pipeline label job or AI draft,
  and `private.can_manage_case` does not govern them.
- **Same integrity rules as evidence (rule 2, rule 3).** Every file has a SHA-256 computed on the device (photos,
  picked PDFs) or in the browser / function (generated and compiled PDFs). Rows are append-only. "Ask again" is a
  set-once rejection on the old row plus a new row, so nothing is overwritten. The database sets times.
- **Rules first (D25).** Device OCR (ML Kit, already on the phone) reads the cards. Simple rules pre-fill the PAN
  (`[A-Z]{5}[0-9]{4}[A-Z]`), the Aadhaar last 4, the DOB and a candidate name. The reviewer confirms or corrects them.
  No LLM is called: about 10 FEs a year do not justify the cost or the data leaving.
- **Rule 7 amended narrowly.** The confirmed PAN and the Aadhaar **last 4 digits** are stored in columns because the
  agreement prints them. **The full Aadhaar number is never stored in a column.** It exists only in the card photo
  and its OCR text, as with case files under D55.
- **The PDF is generated in the reviewer's browser,** reusing the report builder (`_shared/report` spec → pdfmake,
  `apps/web/lib/report-build`, Aadhaar painter `mask-image.ts` with OCR boxes from `_shared/report/aadhaar.ts`). There
  is no new PDF engine, and the reviewer previews before releasing it to the FE.
- **Signed page photos become one PDF with the D83 code** (`services/pipeline/src/compiled-pdf`, pdf-lib in
  `pipeline-run`): a new job source `fe_signed_copy` with the same page fitting. The page photos themselves are kept
  as well, as the originals.
- **A human checks the signature.** A paper signature proves less than e-Sign. What it adds is cheap and enough for an
  employment-type agreement: the page codes, comparison with the PAN signature, the FE's own account and device
  uploading it, and the trusted server time. The firm can also keep the paper original (Q28).

## Page code

Every page of the generated agreement has a footer: `Toyam · Agreement A-<short user ref>-v<n> · <first 8 hex of the
PDF's content hash> · page k of N`. The hash is of the PDF's content stream before the footer is added, so the code
can be printed on the same PDF. The reviewer's screen shows the expected code beside each signed page photo. The
phone's device OCR also tries to read the code from each page photo, and the screen marks "code read, matches", "code
not read" or "different code". This is advice only, never a block: OCR can miss small print.

## States

There is no onboarding table: the status of every field profile is derived by the view `v_fe_onboarding_status` (see the build contract).

```
cards_needed ──(all 3 photos sent)──► cards_review ──(reviewer asks again)──► cards_needed
                                           │
                                    (all 3 accepted)
                                           ▼
                                    details_needed ──(details confirmed, agreement generated + released)──► awaiting_signed_copy
                                                                                                                │   ▲
                                                                                         (FE sends pages / scan)│   │(reviewer asks again,
                                                                                                                ▼   │ or withdraws and makes
                                                                                                         signed_review  a new version)
                                                                                                                │
                                                                                                        (reviewer accepts)
                                                                                                                ▼
                                                                                                             active
```

The status is derived in a view from the rows, never typed by hand. `active` is final until a new agreement is
needed (new template text, renewal): an admin may start a new agreement version. The old signed one stays.

## Data model (migration `20261214…_fe_agreement.sql`; names final in the migration)

- `fe_id_photos`: `id`, `user_id`, `kind` (`aadhaar_front | aadhaar_back | pan`), `r2_key`
  (`people/{user_id}/id/{kind}-{sha}.jpg`), `sha256`, `size_bytes`, `mime`, `client_photo_id` (idempotent),
  `consent_at` (on the first photo), `created_at` (server). Device OCR goes in `ocr_text` / `ocr_blocks` (boxes, used
  for masking), set once. `reviewed_at` / `reviewed_by` / `decision` (`accepted | ask_again`) / `reason` (required
  for ask_again, 3–300 characters) are set once. Unique `(user_id, sha256)`. Immutable except the set-once fields
  (trigger), never deleted. The current photo of a kind is the newest one that has not been asked again.
- `fe_agreement_details`: append-only confirmations: `user_id`, `full_name`, `father_or_spouse_name` (if the
  template needs it), `address`, `dob`, `pan_no` (format check), `aadhaar_last4` (4 digits), `start_date`,
  `confirmed_by`, `created_at`. The newest row is current.
- `fe_agreements`: one row per generated version: `user_id`, `version`, `template_key` + `template_version`,
  `details_id`, `page_count`, `page_code`, `r2_key` / `sha256`, `generated_by`, `created_at`, `released_at` (the FE
  can download it only after release), `withdrawn_at` / `withdrawn_by` / `withdraw_reason` (set once).
- `fe_signed_copies`: one row per attempt to send back a signed copy: `agreement_id`, `source` (`page_photos |
  scanned_pdf | office_upload`), `uploaded_by` (the FE, or the reviewer for `office_upload`), `created_at`; the
  compiled or uploaded PDF `r2_key` / `sha256` (set once by the compile job, or at upload for a PDF);
  `review_decision` (`accepted | ask_again`) / `reason` / `reviewed_by` / `reviewed_at`, set once.
- `fe_signed_pages`: per page photo of a `page_photos` copy: `copy_id`, `page_no`, `r2_key`, `sha256`,
  `code_read` (OCR text of the footer, nullable), `created_at`. Unique `(copy_id, page_no)`.
- `fe_onboarding_events` → the audit log (`FE_CARD_SENT`, `FE_CARD_ASKED_AGAIN`, `FE_DETAILS_CONFIRMED`,
  `FE_AGREEMENT_RELEASED`, `FE_SIGNED_COPY_SENT`, `FE_SIGNED_COPY_ACCEPTED`, …).
- `v_fe_onboarding_status`: `user_id`, `status`, `agreement_signed` (bool), `updated_at`. **Readable by every staff
  role** (office employees need the warning when assigning) and by the FE for their own row. It carries no files,
  names or numbers.

**RLS:** photos, details, agreements, signed copies and pages can be read by `private.current_user_role() in
('admin', 'orchestrator')` and by `user_id = auth.uid()` (agreements only once released). Office employees get
nothing. There are no direct writes; RPCs:
- FE, own rows: `record_fe_id_photo`, `record_fe_id_ocr` (once), `start_fe_signed_copy` (released, not withdrawn
  agreement, no copy under review), `record_fe_signed_page`, `finish_fe_signed_copy` (queues the compile job;
  page count may differ from the agreement's, the reviewer sees the difference).
- Admin / orchestrator: `review_fe_id_photo`, `confirm_fe_details` (all three cards accepted),
  `create_fe_agreement` (current details; hash of the uploaded PDF), `release_fe_agreement`,
  `withdraw_fe_agreement`, `record_office_signed_copy`, `review_fe_signed_copy` (accepting needs a compiled PDF).
- Service role: `record_fe_signed_copy_pdf` (compile job).

Every policy and RPC gets a pgTAP file, with negative tests: an office employee reads nothing but the status, an FE
reads no other FE and no unreleased agreement, an FE cannot review their own photos or copies, set-once fields
cannot change.

**Notifications** (existing notification rows; the bell is not built yet, so the web list shows a count): to the FE,
"Please send your Aadhaar again: \<reason\>", "Your agreement is ready: print, sign and send it back", "Please send
the signed agreement again: \<reason\>"; to admins and orchestrators, "\<name\> sent their ID cards" and "\<name\>
sent the signed agreement".

## Files and storage

- R2 bucket `toyam-evidence`, prefix `people/{user_id}/`; exact keys in the build contract below
  (`id/{kind}-{sha}.{ext}`, `agreement/{sha}.pdf`, `signed/{copy_id}/page-{k}-{sha}.{ext}`, `signed/{copy_id}/{sha}.pdf`). The presign helper refuses any key
  outside the caller's allowed prefix (same pattern as `cases/{case_id}/`, security round).
- New edge function **`fe-files`** (caller's JWT):
  - `upload`: an FE presigns their own card photo or signed page (image ≤ 20 MB) or scanned PDF (≤ 25 MB), with
    signed size and SHA-256 as in `evidence-upload`. An admin / orchestrator presigns the generated agreement PDF
    and an office-upload signed copy.
  - `view`: a 300 s presigned GET after checking access by selecting the row with the caller's JWT, as in
    `evidence-view`.
- Compile job: `pipeline-run` job source `fe_signed_copy` reuses `compiled-pdf/build.ts` (one page per photo, in
  page order), hashes the result, stores it and calls `record_fe_signed_copy_pdf`. A `scanned_pdf` or
  `office_upload` copy is stored as sent; no job.

## Agreement template

- `config/agreements/fe-joining.yaml`, versioned like the report templates and loaded with
  `npm run agreements:load -w services/intake` into `fe_agreement_templates` (key, version, active, layout jsonb).
  Rule 8 applies in spirit: change the YAML and reload, never edit the rows.
- The layout uses the existing report layout format (`config/templates/layouts/*.yaml`, docs/13): letterhead band,
  logo, headings, paragraphs with `**bold**`, a fields table, and a photo section, plus the page-code footer and a
  signature line on every page ("Signature of the field executive"). **The firm's side carries the firm's seal**,
  printed by the template from the existing asset `config/templates/layouts/assets/toyam-seal.png` (user
  2026-12-14); the owner does not sign each agreement by hand. Placeholders: `{{full_name}}`,
  `{{father_or_spouse_name}}`, `{{address}}`, `{{dob}}`, `{{pan_no}}`, `{{aadhaar_masked}}`, `{{mobile}}` (profile),
  `{{start_date}}`, `{{place}}`, `{{agreement_date}}` and the firm's details. Annexure: Aadhaar front / back (masked
  with the existing painter and OCR boxes; if no box is found, Generate stops with "Mask the Aadhaar number:
  automatic masking found no number" and offers a box the reviewer draws) and the PAN.
- **The firm supplies the agreement text (Q27).** Until then a placeholder text marked DRAFT is used.

## Screens

The `ui-design-method` skill is used, with real screenshots before the work is called done (memory: design-led UI).

### Field app - "Joining documents" (the FE's moment: first days, at the office or at home, phone in hand)

- While the status is not `active`, a card at the top of the case list reads "Complete your joining documents" with
  the next step. It does not block cases (warn, don't block).
- **Cards screen:** three slots (Aadhaar front, Aadhaar back, PAN), each with Take photo / From gallery, a preview and
  a status: Sent, Checking, Accepted, or **"Send again: \<reason\>"** in the warning colour. The camera is the existing
  one with a card frame hint. A consent line above the slots: "Your Aadhaar and PAN are kept by Toyam for your joining
  agreement and are seen only by the owner and the orchestrators." Online only; retries while the screen is open;
  device OCR runs before upload.
- **Agreement screen**, one step at a time:
  1. "Your agreement is ready." **Download PDF** (saved to Downloads, opened with the phone's PDF viewer; from there
     the FE prints or shares it to a print shop over WhatsApp). The instructions: "Print all N pages, sign at the
     bottom of every page, then send it back here."
  2. **Send signed copy:** **Photograph pages**: the camera in a page mode, "Page k of N" above the shutter, retake
     per page, a strip of thumbnails in order, Send when N pages are taken (fewer allowed with a confirm: "You took 5
     of 6 pages. Send anyway?"). Or **Choose scanned PDF** (Files picker, PDF only).
  3. After sending: "Sent, waiting for the office to check" or **"Send again: \<reason\>"**.
- After `active`: "Agreement signed on \<date\>", with **Download my copy** under ⋮ → My documents.

### Web - `/admin/field-agreements` (admin + orchestrator; the reviewer's moment: checking a new joiner's papers)

- **List:** each FE with their status; waiting-for-me first ("Cards to check", "Signed copy to check"), then
  "Waiting for the FE", then Active.
- **Detail `/admin/field-agreements/[userId]`:** one step at a time.
  1. Cards: three large photos with zoom, the OCR text below, and per card **Accept** / **Ask again** (reason,
     required). Earlier photos collapsed.
  2. Details: a form pre-filled from OCR (name, father / spouse name, address, DOB, PAN, Aadhaar last 4, start
     date), each field showing its source ("read from Aadhaar front" / "typed"). Then **Generate agreement**:
     browser build, preview with the masked annexure, then **Release to the FE**.
  3. Signed copy: generated page k and signed page k side by side, the expected page code and the OCR result per
     page, the PAN signature as a reference crop; then **Accept** / **Ask again** (reason). **Upload signed copy**
     for paper handed in at the office.
  - Every file can be downloaded at any time (cards, every agreement version, every signed copy and page photo).
- **Warning where tasks are assigned:** the operator cards on `/tasks/new`, the reassign dialog and `/tasks/[id]`
  show a small "Agreement not signed" badge. Office employees see the badge and nothing else.

## Build pieces (≤ 2 agents at a time; no APK or web builds by agents)

| Piece | Content | Agent |
|---|---|---|
| A | Migration, RLS, RPCs, status view, pgTAP (incl. negatives), types regen | Opus (security) |
| B | `fe-files` (upload / view, R2 prefix guard) and the `fe_signed_copy` compile job in `pipeline-run`, tests | Opus |
| C | Agreement template YAML + loader + page-code footer + masked annexure; web list / detail / badges | Sonnet after A |
| D | Field app: joining documents, agreement download, page-mode camera, PDF pick, my documents | Sonnet after A + B |

Order: A → B and C → D. A and B can run in parallel only if B mocks the RPCs.

## Open questions (also in docs/07)

- **Q27 Agreement text.** The firm's own agreement (Word / PDF) to convert into the template. Which fields does it
  need (father's name, address, pay terms, start date, place)?
- **Q28 The paper original.** Must the FE hand in or post the signed paper original? (The firm's side is answered:
  the template prints the firm's seal, user 2026-12-14.)
- **Q29** May the FE see their confirmed details before printing? Proposed: yes, they are in the PDF they download,
  and "Something is wrong" in the app sends a message to the reviewer.
- **Q30 Retention.** How long are the cards and agreements kept after an FE leaves, and are they then deleted or
  archived (D13)? Do FEs already working go through the same flow? Proposed: yes, with the badge until they do.

Q26 (e-Sign provider) is closed: no e-Sign.

## Risks and notes

- **Aadhaar storage.** We keep the full card photo, which shows the full number, as the firm's KYC copy. UIDAI
  guidance prefers masked copies. Only the masked number goes into the agreement. Keeping the unmasked photo was
  accepted for case files in D55; for FEs it is part of D85 (to confirm with the firm along with Q30).
- **DPDP Act 2023.** The FE consents on the cards screen, and the consent time is recorded on the first photo.
- **Paper signature strength.** Weaker than e-Sign against a later "I never signed this". Mitigations: the page
  codes, the PAN signature comparison, the upload from the FE's own account with server time, and the paper original
  if the firm keeps it (Q28). If the firm later wants e-Sign for some FEs, it can be added as a third `source`.
- **Printing.** Some FEs have no printer. The PDF opens in any viewer and can be shared to a print shop; the office
  can also print it and have the FE sign there, then use **Upload signed copy**.
- **Not offline.** Onboarding happens once and online. It does not go through the case outbox.

## Build contract for pieces A and B (fixed 2026-12-14; both agents build against it)

Names below are binding; A implements them in SQL, B calls them. A change needs both sides updated.

**Migration** `supabase/migrations/20261214100000_fe_agreement.sql`, pgTAP `supabase/tests/71_fe_agreement.test.sql`.
No new enum types (text + check constraints), so one migration is enough.

**R2 keys** (bucket `toyam-evidence`; `{uid}` = the FE's user id, `{sha}` = 64 lower-case hex, `{ext}` = `jpg | png`):
- card photo `people/{uid}/id/{kind}-{sha}.{ext}`, `kind` = `aadhaar_front | aadhaar_back | pan`
- generated agreement `people/{uid}/agreement/{sha}.pdf`
- signed page photo `people/{uid}/signed/{copy_id}/page-{k}-{sha}.{ext}` (`k` = 1..60)
- signed copy PDF (scan, office upload or compiled) `people/{uid}/signed/{copy_id}/{sha}.pdf`

**Tables** (public, RLS on, no direct INSERT / UPDATE / DELETE for `authenticated`; all writes through the functions):
`fe_id_photos`, `fe_agreement_details`, `fe_agreement_templates` (key, version, active, layout jsonb, loaded_at;
unique (key, version); one active per key), `fe_agreements`, `fe_signed_copies`, `fe_signed_pages`,
`fe_signed_copy_jobs` (queue like `compiled_pdf_jobs`: status `queued | running | done | failed | skipped`,
attempts, max_attempts 3, run_after, lease_until, worker, error, finished_at). Columns as in "Data model" above,
plus `mime` / `size_bytes` beside every `r2_key`. Read: admin + orchestrator all rows; the FE their own rows
(`fe_agreements` only when `released_at is not null`; pages / copies of their own agreements); office: nothing.
`fe_agreement_templates`: admin + orchestrator read.

**View** `v_fe_onboarding_status` (security invoker over a definer helper so every staff role can read it):
`user_id, full_name (profile), status, agreement_signed boolean, current_agreement_id, updated_at` for every
profile with role `field`. Status, first match wins: `active` (a copy accepted on a not-withdrawn agreement) →
`signed_review` (a copy finished and not reviewed) → `awaiting_signed_copy` (a released, not withdrawn agreement) →
`details_needed` (all three kinds have an accepted current photo) → `cards_review` (any current photo waits for
review; changed by `20261215100000_fe_status_cards_review`, before: all three sent and some unreviewed) →
`cards_needed`. Readers: all staff; the FE their own row.

**Functions (public, security definer, `set search_path = ''`):**

FE (own rows only; `auth.uid()` must be an active field profile):
- `record_fe_id_photo(p_kind text, p_r2_key text, p_sha256 text, p_size_bytes bigint, p_mime text,
  p_client_photo_id uuid, p_consent boolean) returns uuid`: idempotent on `client_photo_id` (same id → same row);
  key must match the layout for the caller and `p_kind` / `p_sha256`; consent required on the caller's first photo;
  refused while a non-asked-again photo of that kind is still unreviewed or accepted (`photo_not_needed`).
- `record_fe_id_ocr(p_photo_id uuid, p_text text, p_blocks jsonb, p_source_width int) returns void`: once.
- `start_fe_signed_copy(p_agreement_id uuid, p_source text, p_client_copy_id uuid) returns uuid`: `p_source` =
  `page_photos | scanned_pdf`; agreement own, released, not withdrawn, not already accepted, no other copy
  waiting for review; idempotent on `client_copy_id`.
- `record_fe_signed_page(p_copy_id uuid, p_page_no int, p_r2_key text, p_sha256 text, p_size_bytes bigint,
  p_mime text, p_code_read text) returns uuid`: copy own, `page_photos`, not finished; same page_no + sha → same row.
- `finish_fe_signed_copy(p_copy_id uuid, p_pdf_r2_key text default null, p_pdf_sha256 text default null,
  p_pdf_size_bytes bigint default null) returns void`: `page_photos` → ≥ 1 page, queues one
  `fe_signed_copy_jobs` row and wakes the pipeline (`private.wake_pipeline()`); `scanned_pdf` → the PDF args are
  required and stored. Sets `finished_at`; notifies admins + orchestrators.

Admin + orchestrator:
- `review_fe_id_photo(p_photo_id uuid, p_decision text, p_reason text) returns void` (`accepted | ask_again`;
  reason 3–300 required for ask_again; notifies the FE on ask_again).
- `confirm_fe_details(p_user_id uuid, p_details jsonb) returns uuid`: keys `full_name, father_or_spouse_name,
  address, dob, pan_no, aadhaar_last4, start_date`; status must be at least `details_needed`; PAN
  `^[A-Z]{5}[0-9]{4}[A-Z]$`, last4 `^[0-9]{4}$`; **any 12-digit run in any value is refused** (no full Aadhaar).
- `create_fe_agreement(p_user_id uuid, p_details_id uuid, p_template_key text, p_template_version int,
  p_page_count int, p_page_code text, p_r2_key text, p_sha256 text, p_size_bytes bigint) returns uuid`: details
  must be the user's current row; version = max + 1; an earlier unreleased or released-but-unsigned agreement is
  withdrawn automatically with reason `replaced`.
- `release_fe_agreement(p_agreement_id uuid) returns void` (notifies the FE),
  `withdraw_fe_agreement(p_agreement_id uuid, p_reason text) returns void`.
- `record_office_signed_copy(p_agreement_id uuid, p_r2_key text, p_sha256 text, p_size_bytes bigint,
  p_client_copy_id uuid) returns uuid`: source `office_upload`, finished at once.
- `review_fe_signed_copy(p_copy_id uuid, p_decision text, p_reason text) returns void`: copy finished and, for
  `page_photos`, its PDF recorded; accepted → FE `active`; ask_again notifies the FE.

Files (used by the `fe-files` edge function with the caller's JWT):
- `fe_upload_allowed(p_r2_key text, p_mime text, p_size_bytes bigint) returns boolean`: FE → own `id/…` and own
  `signed/{copy}/…` of an unfinished copy of theirs; admin / orchestrator → any `agreement/…` of a field user and
  `signed/{copy}/…` for an office upload (the copy row does not exist yet, so any uuid under a field user). Images
  ≤ 20 MB (`image/jpeg`, `image/png`), PDFs ≤ 25 MB (`application/pdf`), matching extension.
- `fe_file_for_view(p_kind text, p_id uuid) returns table(r2_key text, mime text, file_name text)`, **security
  invoker** so RLS decides; `p_kind` = `id_photo | agreement | signed_copy | signed_page`.

Service role only (compile job, mirrors the D83 job functions): `claim_fe_signed_copy_jobs(p_limit int, p_worker
text, p_lease_minutes int)`, `fe_signed_copy_context(p_job_id uuid) returns jsonb` (`{job, copy, agreement:
{user_id, version, page_count, page_code}, pages: [{page_no, r2_key, sha256, mime, size_bytes}]}`),
`record_fe_signed_copy_pdf(p_job_id uuid, p_worker text, p_r2_key text, p_sha256 text, p_size_bytes bigint)`,
`release_fe_signed_copy_job(p_job_id uuid, p_worker text)`, `complete_fe_signed_copy_job(p_job_id uuid, p_worker
text, p_status text, p_error text, p_final boolean)`. `private.wake_pipeline()` also wakes for due
`fe_signed_copy_jobs`; the 5-min sweep picks them up too.

Template loading (service role): `load_fe_agreement_template(p_key text, p_version int, p_layout jsonb, p_activate
boolean) returns uuid`.

Audit: every staff and FE function writes the audit log (`FE_*` actions); notifications use the existing
`notifications` table.

**`fe-files` edge function** (`supabase/functions/fe-files`, verify JWT on, caller's JWT only, never the service
role for the access decision): `POST {action: "upload", r2_key, mime, size_bytes, sha256}` → presigned PUT bound to
size / sha / type (reuse `_shared/r2/presign.ts`) after `fe_upload_allowed`; `POST {action: "view", kind, id,
download?}` → 300 s presigned GET after `fe_file_for_view` (read token). Same rate limit and error shape as
`evidence-view`. Contract in its README.

**Compile job** `services/pipeline/src/fe-signed-copy/` (job source `fe_signed_copy`), registered in
`supabase/functions/pipeline-run/index.ts` `SOURCES`; reuses `compiled-pdf/build.ts` (planPages / buildPdf, one A4
page per photo in page order); reads each page from R2 and checks its hash; writes the PDF to
`people/{uid}/signed/{copy_id}/{sha}.pdf` with a presigned PUT bound to its hash; calls `record_fe_signed_copy_pdf`.
Off (jobs stay queued) without the R2 write and read tokens.

## Files and compile job (piece B, built)

Built 2026-12-14 against the build contract above (piece A's migration did not exist yet; every RPC is faked in the
tests). Not deployed, not run in Deno or against a database.

- **`fe-files`** edge function (`supabase/functions/fe-files/index.ts`, contract in its `README.md`; pure code in
  `supabase/functions/_shared/fe-files/logic.ts` + `handler.ts`; `[functions.fe-files]` `verify_jwt = true` in
  `supabase/config.toml`). `upload` → layout / type / size / hash checks in the function (exact key regexes,
  extension ↔ type, `{sha}` = `sha256`, images ≤ 20 MB, PDFs ≤ 25 MB; card and page photos under another user's prefix
  are refused before the database), then `fe_upload_allowed` with the caller's JWT, then a 600 s PUT bound to size /
  SHA-256 / type (write token). `view` → `fe_file_for_view` with the caller's JWT, the returned key checked against the
  layout of its kind, then a 300 s GET (read token), type from the key's extension, `download: true` → attachment
  with the sanitised `file_name`. Errors as `evidence-view` (`{ok:false, error:{code, message, field?}}`), plus
  `404 not_found`, `409 no_file` (signed copy not compiled yet), `502 unavailable` (stored key off the layout).
  Rate limit 60 requests a minute per user per isolate.
- **`fe_signed_copy`** job source (`services/pipeline/src/fe-signed-copy/index.ts`), registered in `pipeline-run`
  `SOURCES` after `compiled_pdf`. Uses `planPages` / `buildPdf` from `compiled-pdf/build.ts` (the photo itself, one A4
  page each, page order; PDF title and footer "Signed agreement v{n} · {page_code} · Page k of N · Received …").
  Each page key must name this FE, this copy, this page number and this hash. **Unlike D83 no page is skipped**: a
  missing photo fails the job non-final (tried again, max_attempts), a hash mismatch, a page off the layout, a page
  that is not a JPEG / PNG or is over the builder's original cap (JPEG 12 MB, PNG 4 MB), and a PDF over 25 MB fail it
  for good. A copy that already has its PDF is `skipped`; a non-`page_photos` copy fails. Deadline / abort → released.
  Off without the R2 write and read tokens, or with `FE_SIGNED_COPY=off`.
- **Assumptions for piece A** (no renames): `record_fe_signed_copy_pdf` also marks the job `done` (as
  `record_compiled_pdf` does); `complete_fe_signed_copy_job` is called only with `failed` / `skipped`;
  `fe_signed_copy_context` returns `copy.id` (required), and may return `copy.source`, `copy.r2_key`,
  `copy.created_at` (PDF date, so a retry gives the same bytes and key) and `pages[].created_at`;
  `fe_file_for_view` returns a row with `r2_key` null for a signed copy whose PDF is not compiled yet (else the
  answer is 404 instead of 409).
- **For piece D:** page photos over 12 MB (JPEG) / 4 MB (PNG) upload fine but cannot be compiled, and 60 pages must
  fit in 25 MB: send page photos as JPEG, long edge about 2048 px (~0.4 MB each). **For piece C:** the R2 CORS rule
  (`config/r2-cors.json`) allows only GET / HEAD, so the browser-built agreement PDF needs PUT added to the rule (with
  the `content-type` and `x-amz-content-sha256` headers) or an upload through the web server. "Files and storage"
  above still shows older key names (`agreement/v{n}-{sha}.pdf`, `signed/v{n}-{copy}/…`); the build contract's keys
  are the ones built.
- Tests: `services/intake/test/fe-files.test.ts` (24), `services/pipeline/test/fe-signed-copy.test.ts` (12, real
  pdf-lib). Suites: intake 900 pass + 1 todo (the 5 000-attachment timing test failed once at load average 16 and
  passed when run alone), pipeline 234 pass.

## Database (piece A, built)

Built 2026-12-14 by an agent; not committed and not pushed to hosted.

- **Migration** `supabase/migrations/20261214100000_fe_agreement.sql`. It adds the seven tables of the contract (RLS
  on, select only for `authenticated` / `service_role`, guard triggers: no delete or truncate, core columns fixed,
  set-once columns change only from null, server `created_at`), the view `v_fe_onboarding_status` over
  `private.fe_onboarding_rows()`, and every function of the contract with its signature. Readers are checked by
  `private.fe_is_reviewer()`, the only place with the role list (admin, orchestrator). `private.wake_pipeline()` is
  redefined with `fe_signed_copy_jobs` added (all earlier conditions kept), so the `pipeline-sweep` cron picks the
  queue up as well.
- **Errors** carry a machine-readable code in `HINT`, for example `photo_not_needed`, `consent_required`,
  `bad_key`, `bad_sha256`, `bad_mime`, `bad_size`, `same_photo`, `client_id_used`, `already_reviewed`,
  `bad_reason`, `cards_not_accepted`, `full_aadhaar_refused`, `details_not_current`, `template_not_found`,
  `agreement_withdrawn`, `already_released`, `already_withdrawn`, `agreement_not_released`, `already_signed`,
  `copy_under_review`, `copy_finished`, `page_already_sent`, `pages_missing`, `pdf_not_ready`, `not_found`,
  `not_field`, `not_reviewer`. The job functions raise `22023` without a hint.
- **Audit actions** (`audit_log`; ids, kind, decision and reason only, never card numbers or details values):
  `FE_CARD_SENT`, `FE_CARD_OCR_RECORDED`, `FE_CARD_ACCEPTED`, `FE_CARD_ASKED_AGAIN`, `FE_DETAILS_CONFIRMED`,
  `FE_AGREEMENT_CREATED` (lists the agreements it replaced), `FE_AGREEMENT_RELEASED`, `FE_AGREEMENT_WITHDRAWN`,
  `FE_SIGNED_COPY_STARTED`, `FE_SIGNED_PAGE_SENT`, `FE_SIGNED_COPY_SENT`, `FE_SIGNED_COPY_UPLOADED`,
  `FE_SIGNED_COPY_COMPILED`, `FE_SIGNED_COPY_ACCEPTED`, `FE_SIGNED_COPY_ASKED_AGAIN`, `FE_TEMPLATE_LOADED`.
- **Notification kinds:** `fe_cards_sent`, `fe_signed_copy_sent` and `fe_signed_copy_failed` go to admins and
  orchestrators. `fe_card_ask_again`, `fe_agreement_ready`, `fe_signed_copy_ask_again` and `fe_agreement_signed` go
  to the FE.

**Where the build differs from the contract or fills a gap.** No function or table was renamed.
1. **Copy id = client copy id.** The id of a `fe_signed_copies` row is the `p_client_copy_id` passed in, and the
   check `id = client_copy_id` enforces this. The id is part of the R2 keys, so the client knows it before the
   call. In `record_office_signed_copy` the key must be `people/{uid}/signed/{p_client_copy_id}/{sha}.pdf`.
2. **`review_fe_signed_copy`** needs the compiled PDF only for `accepted`. `ask_again` also works on a
   `page_photos` copy whose PDF has not been made, so a compile that fails for good does not leave the reviewer
   stuck. This follows the data model line "accepting needs a compiled PDF".
3. **`record_office_signed_copy`** needs a released agreement (`agreement_not_released`). The contract does not
   say either way.
4. **`finish_fe_signed_copy`** for `page_photos` needs pages numbered 1..n with no gap (`pages_missing`), so a
   page whose upload is still pending cannot be skipped by mistake. Fewer pages than the agreement has is still
   allowed. Finishing again is a no-op retry.
5. **`fe_upload_allowed`** is stricter than the contract:
   - The target must be an active field profile.
   - An FE may upload page photos only into a `page_photos` copy and a PDF only into a `scanned_pdf` copy.
   - A card photo is allowed only while that kind is needed, or when the same key is already recorded (a retry).
   - An office-upload key is refused when the copy id already exists and is not an office upload for that user.
6. **Status view.** `signed_review` counts only copies of agreements that are not withdrawn (the contract says this
   for `active` only). `current_agreement_id` is the newest signed agreement that is not withdrawn. Without one,
   it is the newest released agreement that is not withdrawn, else null. When an admin makes a new version for an
   FE who is already `active`, the signed version is not replaced and the FE stays `active`. The FE app finds the
   new released version in `fe_agreements`.
7. **The 12-digit refusal** also catches an Aadhaar written as 4 + 4 + 4 with separators, and Devanagari or
   full-width digits. A table check on the details' name, father / spouse name and address repeats it.
8. **Extra columns beyond the contract:**
   - `fe_agreement_details.seq`: an identity column. The newest confirmation is the highest `seq`, because rows in
     one transaction share `created_at`.
   - `fe_agreements.released_by`.
   - `fe_id_photos.ocr_source_width` and `ocr_at`.
   - `fe_signed_copies.pdf_recorded_at`.
   - `fe_signed_pages.user_id` and `fe_signed_copy_jobs.user_id`, copied from the copy for RLS and checked by a
     trigger.
9. **Smaller behaviour choices:**
   - `release_fe_agreement` a second time raises `already_released`. It is not a no-op.
   - The claim lease is between 1 and 60 minutes.
   - `fe_signed_copy_context` also returns `agreement.id`, `agreement.withdrawn`, `copy.user_id` and `copy.source`.

**Tests.**
- `supabase/tests/71_fe_agreement.test.sql` has 171 assertions. It covers:
  - the whole flow on three paths: page photos with the compile job, a scanned PDF with ask again, and an office
    upload followed by a new version and a withdrawal;
  - every status of the view;
  - the negative cases: office reads only the view, an FE cannot reach another FE's rows or an unreleased
    agreement, role checks, set-once and immutability, direct writes, key layouts, full Aadhaar, and the job and
    template functions closed to `authenticated`.
- `supabase/tests/34_performance.test.sql` now plans 114 assertions instead of 107, because its access matrix adds
  one assertion per table with policies.
- The full suite passes: 3716 assertions in 71 files.
- `apps/web/lib/database.types.ts` was regenerated.

## Field app (piece D, built)

Built 2026-12-14 (committed with the rest of D85 in edc5311, finished after it). Not run on a phone, not deployed.
**Hidden while the server lacks D85:** when `v_fe_onboarding_status` / `fe_*` cannot be read (migration not pushed,
offline), the app shows no joining card and no menu entry; cases are never blocked.

**Screens and how they are reached** (brief: person = a new joiner in the first days, at the office, at home or at
a print shop, phone in one hand, maybe weak signal; one question and one primary action per screen):

| Screen | Question / primary action | Reached from |
|---|---|---|
| Card on the case list (under the SOS banner, above the duty card) | "What is the next step?" Title "Complete your joining documents" (or "Sign your new agreement" for a new version after `active`) + one sentence; a button only when the FE must act (Add photos / Send again / Open agreement), amber when the office asked for something again; no card once signed | case list (`app/index.tsx`) |
| `app/joining/cards.tsx` "Aadhaar and PAN" | "Which card photos does the office still need?" Consent line on top, three slots (preview, name, Not sent yet / Sent / Checking / Accepted / "Send again: \<reason\>" in amber); Take photo (primary on the next card: a "send again" first) / From gallery | card, while cards are needed or checked |
| `app/joining/agreement.tsx` "Joining agreement" | Step 1 of 2 "Your agreement is ready": Download PDF + "Print all N pages, sign at the bottom of every page, then send it back here."; step 2 of 2 "Send the signed agreement": Photograph pages / Choose scanned PDF (office's reason first when it asked again); while sending only "Sending page k of N" + progress; after: "Sent, waiting for the office to check" | card, from `awaiting_signed_copy` on |
| `app/joining/documents.tsx` "My documents" | "Is my agreement signed, can I get my copy?" "Agreement signed on \<date\>", Download my copy (404 → "not ready yet") | case list ⋮ → My documents (only once signed) |
| Camera modal (`src/ui/joining/JoiningCamera.tsx`) | card mode: card-shaped frame, shot shown with Use photo / Retake ("Can you read every line…?"); page mode: A4 frame, "Page k of N" above the shutter, numbered thumbnail strip in page order, tap a page to retake it (amber "Retake page k of N"), Remove last, Send N pages; fewer → "You took 5 of 6 pages. Send anyway?" | Take photo / Photograph pages |

**Code.** Pure (tested): `src/joining/view.ts` (slots, phase, case-list card, route, agreement step, consent line),
`pages.ts` (page mode), `files.ts` (keys, guards, JPEG plan, page budget, footer code), `errors.ts` (fe-files codes
and HINT codes → message + retry kind), `flow.ts` (send flows + retry). Thin: `api.ts` (reads under RLS, `fe-files`,
PUT, rpc), `native.ts` (image manipulator, hash, ML Kit, document picker copy, downloaded flags), `useJoining.ts`.
Other files touched (additive): `app/_layout.tsx` (3 routes), `app/index.tsx` (card + ⋮ entry + pull-to-refresh
reload), `src/ui-logic/caseListMenu.ts` (+ test: optional `documents` entry).

**How it sends** (online only, never the case outbox; tried again 2 / 5 / 10 / 20 / 30 s while the screen is open):
- Card: camera or gallery → JPEG, long edge ≤ 2048 px (quality 0.85 → 0.7 → 1600 px until ≤ 3 MB) → app folder
  `documents/joining/cards/` → SHA-256 of those bytes → device OCR → `fe-files` upload → PUT → `record_fe_id_photo`
  (new `client_photo_id` per photo, kept across retries; `p_consent` true with every photo, the server records it on
  the first) → `record_fe_id_ocr` (text, line boxes, source long edge; a refusal is ignored, it is advice).
- Pages: each page prepared while the FE goes on: JPEG ≤ 2048 px stepped down to a share of 23 MB (0.35–2 MB per
  page; ≤ 12 MB for the compile job), footer OCR → `p_code_read` (best effort); total ≤ 23 MB checked before
  sending; `start_fe_signed_copy` (copy id = client copy id) → per page upload + `record_fe_signed_page` →
  `finish_fe_signed_copy`. Every step resumes after a dropped signal without a second row.
- Scan: `expo-document-picker` (already installed; PDF only, ≤ 25 MB) → hash → `start_fe_signed_copy('scanned_pdf')`
  → upload → `finish_fe_signed_copy` with the PDF.
- Leaving the agreement screen while sending asks "Stop sending?". Photos live in `documents/joining/…` only while
  their screen is open (cleared on open and close).

**Deviations.**
1. **Download PDF opens the presigned link (`download: true`) with the phone's browser**, which saves it to Downloads
   and offers Open / Share; `expo-sharing` and `expo-intent-launcher` are not installed (no new packages), and RN's
   `Linking` cannot hand a `content://` file to a viewer. The same way as the D81 PDFs on the case screen. The
   agreement screen remembers per agreement that it was downloaded on this phone (`joining-downloads.json`) and then
   opens on step 2; "I have printed and signed it" skips step 1.
2. The camera is a new modal on the app's own `expo-camera` + access screen (`cameraAccess.ts`) rather than
   `app/camera.tsx`, which is bound to the case outbox and drafts.
3. Card photos are always re-encoded to JPEG (a PNG / HEIC from the gallery too).
4. "Sent" = this card is in but others are missing; "Checking" = all three are in and not reviewed.
5. A new released version after `active` shows the card again ("Sign your new agreement"); My documents keeps the
   signed version.
6. Not done: "Something is wrong" (Q29); clearing a joining folder on sign-out (it is cleared the next time the
   screen opens); no notification handling for the `fe_*` notification rows (no bell in the app).

**Tests.** `src/joining/joining.test.ts` (48): slots from photo rows, status → phase / card / route, agreement step,
page mode (order, retake in place, late result of a replaced page, fewer-pages confirm, failed page, cap 60), keys
checked against the server's `parseFeKey`, size / type guards, page budget, JPEG plan, footer code, error mapping,
the three flows with a fake server incl. resume after a dropped reply, retry stop rules; `caseListMenu.test.ts` +1.
Field suite 816 passing (62 files); `npx tsc --noEmit` clean; `npx expo export --platform android` clean (4.8 MB
bundle). `npx expo lint` not run: it crashes on every file under ESLint 10 (known, not D85). No screenshots: the
field app has no web renderer and no phone was connected.

**Phone checklist** (needs migration `20261214100000_fe_agreement` and `fe-files` on the server, a field user and an
admin / orchestrator on the web):
1. Before D85 is on the server: no card, no My documents, cases as before.
2. New FE: the card "Complete your joining documents · Photograph your Aadhaar (front and back) and your PAN card."
   above the duty card; tap Add photos.
3. Cards screen at 360 dp and with large font: consent line readable, three slots, only the first Take photo is
   blue; From gallery reachable with one thumb.
4. Card camera: permission screen on first open (deny → Open settings), frame shape on a 20:9 phone, torch, Use
   photo / Retake, Android Back from the preview returns to the camera, Back from the camera closes it.
5. Send each card in airplane mode, then reconnect: "No signal. Trying again…" then "Photo sent"; one row per card
   on the server (no duplicate after retries); `consent_at` on the first; OCR text and boxes recorded (Aadhaar
   number read, boxes upright on a portrait photo).
6. Gallery pick of a PNG / HEIC / 12 MP photo: sent as JPEG ≤ 2048 px.
7. Office asks again with a reason: amber card on the list, "Send again: \<reason\>" on the slot; a new photo is
   accepted; the old one stays on the server.
8. All accepted: "The office is preparing your agreement."; after release: "Open agreement".
9. Download PDF: the browser downloads `agreement-v1.pdf`; opens in a PDF viewer; Share → WhatsApp works; coming
   back to the app shows step 2.
10. Page camera with a 6-page print: "Page k of N", strip in order, retake page 3 in place, Remove last, Send with 5
    → "You took 5 of 6 pages. Send anyway?"; pages upright; footer code read (check `fe_signed_pages.code_read`);
    each page ≤ 2 MB; compiled PDF appears for the reviewer.
11. Switch off data while sending page 3: retries, then completes; leaving asks "Stop sending?".
12. Choose scanned PDF (≤ 25 MB, and a 30 MB file refused with the message).
13. After sending: "Sent, waiting for the office to check"; office asks again → amber "Send the signed agreement
    again: \<reason\>" and the send step opens.
14. Accepted: card gone; ⋮ → My documents → "Agreement signed on \<date\>" → Download my copy (before the compile job
    finishes: "not ready yet").
15. Photos removed from `documents/joining/` after leaving the screens; nothing in the gallery.

## Web (piece C, built)

Built 2026-12-14/15 (library, file routes, template and loader committed in edc5311; screens, actions, badges, tests
and this note after it, not committed). Not deployed; nothing run against hosted.

**Brief** (ui-design-method): the reviewer is the owner or an orchestrator at a desk, a few times a month, checking
one new joiner's papers. List: "whose papers need me?" → open the person. Detail: one step open at a time under a
4-step bar (ID cards · Details · Agreement · Signed copy), one primary action per step, every file under a collapsed
"All files" at the bottom.

**Route and access.** `/field-agreements` and `/field-agreements/[userId]`, **outside `/admin`** because the `/admin`
layout is admin-only and stays so. Pages and actions call `requireRole(["admin", "orchestrator"])`; office staff are
sent to `/forbidden` (checked in a browser), and RLS returns them nothing anyway. Sidebar "FE agreements" in the Admin
group for admin + orchestrator, badge = FEs whose status is `cards_review`, `details_needed` or `signed_review` (one
head-count read of `v_fe_onboarding_status` in the app layout).

**Screens** (`app/(app)/field-agreements/`, `components/fe-agreement/`):
| Step | Question / primary action | Notes |
|---|---|---|
| List | "Whose papers need me?" | Groups: Waiting for you (Cards to check, Agreement to make, Signed copy to check; oldest first) → Waiting for the field executive → Signed. |
| 1 ID cards | "Can I read every card clearly?" Accept / Ask again per card | Three large photos (zoom: fit / actual size / download / close), "Text read from the card", earlier photos collapsed with their reasons; Ask again needs a reason (3–300). |
| 2 Details | "Are these the details on the cards?" Confirm details | Pre-filled by rules from the accepted cards' OCR (`lib/fe-agreement/prefill.ts`: PAN regex with O/0, I/1, S/5, B/8 fixes; Aadhaar last 4; labelled DOB; name above the DOB line / PAN labels; father's name from PAN or S/O·W/O·D/O·C/O; address from "Address" to the PIN). Each field says "Read from Aadhaar front / back / PAN card", "Typed" once changed, or "Not read from the cards: type it". Cards stay beside the form. **No field accepts a full Aadhaar number** (12 digits or 4+4+4, any script): refused as you type, before submit and again by the database. |
| 3 Agreement | "Is the agreement right? Send it." Generate agreement → Release to \<FE\> | Built in the browser (`lib/fe-agreement/build.ts`): card bytes through fe-files links, SHA-256 checked, Aadhaar masked with the report painter from `fe_id_photos.ocr_blocks`; no number box → stops with "Mask the Aadhaar number" and a box editor (drag over the digits; boxes in the photo's pixels, added to the automatic ones; "Cover more on the Aadhaar" reopens it). Preview in an iframe, nothing stored until Release: presigned PUT from fe-files → `create_fe_agreement` → `release_fe_agreement`. An agreement made but not released shows with its own Release. |
| 4 Signed copy | Waiting: Upload signed copy (paper handed in). Review: "Is every page there and signed?" Accept signed copy / Ask again | Generated page k beside signed page k (photos, or the scan's page k), "Code read, matches / Code not read / Different code" per page photo (advice), "k of N pages sent" warning, PAN signature as a crop of the PAN photo, "Not ready yet" while the compile job runs (Accept disabled), compile failure shown with Ask again. |
| Done | — | "Agreement signed on \<date\>", download signed copy / agreement. |

**Page code** (`lib/fe-agreement/code.ts`): `A-<first 6 hex of the user id>-v<n>-<first 8 hex of SHA-256 of the
canonical JSON of {template key + version, user, version, every bound value except the code, SHA-256 of each annexure
image as placed}>`, printed as "Toyam · Agreement \<code\> · page k of N"; `page_count` is read from the PDF's page
tree. `n` = highest existing version + 1; if `create_fe_agreement` gives another number (two reviewers at once) the
new row is withdrawn and the reviewer generates again.

**Badges.** "Agreement not signed" (`components/tasks/agreement-badge.tsx`, warning only) on the operator cards of
`/tasks/new` and Reassign (`loadOperators` reads `v_fe_onboarding_status` once) and next to the operator on
`/tasks/[id]`; seen as office staff too.

**Files.** `/files/people/{id_photo|agreement|signed_copy|signed_page}/{id}[?download=1]` (admin + orchestrator only)
asks fe-files for a 5-minute link and redirects. The app's own pages refuse framing, so stored PDFs are fetched and
shown from `blob:` URLs (`use-pdf-blob.tsx`). **Development only:** with `FE_FILES_DEV_DIR` set, files go to that local
folder instead of R2 (PUT `/files/people/dev-upload`). It answers 404 unless all hold: `process.env.NODE_ENV ===
"development"` (inlined at build time, so a production bundle always returns 404 there), `NEXT_PUBLIC_SUPABASE_URL`
is the local stack (127.0.0.1 / localhost / ::1), and the folder is an absolute path without `..`. It still needs a
reviewer session, `fe_upload_allowed` with the user's JWT, the exact key layout, type and SHA-256. No service-role key
is used anywhere in the web.

**Template.** `config/agreements/fe-joining.yaml` v1 (DRAFT text, Q27; seal on the firm's side; signature line and
page code in every footer; annexure Aadhaar front + back side by side, PAN below; 3 pages with sample data), loader
`npm run agreements:load -w services/intake` (`agreements:check` = dry run; `src/agreement-config.ts` validates fields,
annexure sections, footer code / page numbers / signature line, seal; assets from `config/templates/layouts/assets/`),
seeded through `seed:templates` (block GENERATED AGREEMENTS; `seed:check` passes).

**Deploy steps (all done on hosted 2026-12-16):** apply `config/r2-cors.json` to the bucket (now GET / HEAD / **PUT** with headers
`content-type`, `x-amz-content-sha256`: the browser PUTs the agreement PDF and office scans straight to R2; without
it Release fails with "The PDF could not be stored"), push the migration, deploy `fe-files`, run
`agreements:load` on hosted, then the web.

**Deviations / gaps.**
1. Route `/field-agreements` instead of `/admin/field-agreements` (see above).
2. DB gap: `v_fe_onboarding_status` says `cards_needed` while one card is asked again even if the other two still
   wait for review, so the list shows that FE under "Waiting for the field executive" (the detail page still offers
   Accept / Ask again on them). Proposed: `cards_review` whenever a current photo is unreviewed.
3. The box editor shows the original photo; the automatic boxes are applied but not drawn in it (the preview shows the
   result).
4. Not built: withdrawing an agreement without making a new version (a new version withdraws the old one); a sticky
   action bar on phones for the signed-copy review (Accept / Ask again sit after the pages).

**Tests.** `apps/web/lib/fe-agreement/fe-agreement.test.ts` (26: OCR pre-fill rules, the no-full-Aadhaar guard and
form checks, page code / canonical JSON / code check / page count, keys against `parseFeKey`, status → list group and
step, card slots, signed-copy state, HINT and fe-files error mapping, mask verdict and drag-to-box, the dev-store
guard); `nav-counts.test.ts` updated; `services/intake/test/agreement-config.test.ts` (6, incl. a real render with
the pdfmake browser build). Web: tsc clean, eslint 0 errors (1 warning in another session's file), vitest 1135 + 1
todo (83 files).

**Seen in headless Chrome** on the local stack with demo rows (fictional cards drawn with real OCR boxes, files in
the dev store), `screenshots/fe-agreement/` (git-excluded): list (1440, 390), cards + zoom + ask again + accept,
details pre-filled (1440, 390) and the full-Aadhaar refusal, generate → preview → release (agreement PDF built in the
browser, Aadhaar masked automatically, page codes in the footers: `generated-pdf-pages.png`), the box editor and its
result (`generated-annexure-manual-boxes.png`), waiting for the signed copy, office upload of a scan → review side by
side → accept → done, page-photo review with code checks and "Not ready yet", the badge on `/tasks/new`, `/tasks/[id]`
and Reassign as office staff, office refused on `/field-agreements`. Fixed from them: Release was below a 75vh preview
(moved above it), stored PDFs did not show in frames (X-Frame-Options; now `blob:`), the zoom dialog had no Close, the
box editor's buttons were below the photo, synthetic pointer events broke the drag (pointer capture now optional).
**Not verified:** R2 (presigned PUT / GET, CORS) and the `fe-files` function itself (dev store instead), Chrome's PDF
viewer on other browsers, a real phone's OCR blocks, a compiled page-photo PDF (job not run), "Correct the details and
make a new version" after release, the race path of the version check.

## Status fix (2026-12-15)

`20261215100000_fe_status_cards_review.sql` redefines `private.fe_status`: `cards_review` whenever a current card photo
(newest not-asked-again photo of a kind) waits for review, so an FE with one card asked again and two unreviewed shows
under the reviewer's "Cards to check" instead of "Waiting for the field executive" (gap found by piece C). pgTAP 71
[28] and [42] updated; all 72 files pass (3768 assertions).
