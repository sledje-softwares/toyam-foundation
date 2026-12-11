# 22. Field operator joining agreement (Aadhaar, PAN, e-Signed agreement) - D85

Status: **designed 2026-12-10, not built.** User decisions are recorded in D85 (docs/07). Before the e-Sign part can go
live, Q26–Q30 need answers. Everything else can be built and tested with the `stub` e-Sign provider.

## The flow in one paragraph

A new field operator (FE) must sign a joining agreement with the firm. In the field app the FE photographs their
Aadhaar (front and back) and PAN card. An admin or orchestrator checks the photos and accepts each one, or asks again
with a reason (for example "blurred" or "back side missing"). The FE then sends a new photo, and the old one is kept.
After every card is accepted, the reviewer confirms the details read from the cards: the name as on Aadhaar, address,
date of birth, PAN and the last 4 digits of the Aadhaar. The reviewer then generates the agreement from the firm's
template. The PDF carries the masked Aadhaar and the full PAN, and card photos are annexed, with the Aadhaar number
blacked out. The FE opens the agreement in the app and signs it with **Aadhaar e-Sign** (an OTP to their
Aadhaar-linked mobile, through a licensed e-Sign provider). The signed PDF comes back to us automatically. The
reviewer accepts it, and the FE becomes "Agreement signed". The card photos, the generated agreement and the signed
agreement are kept in R2 under the FE's own prefix. Admins and orchestrators can open them at any time. The FE can
open their own copies. Office employees see only the status.

## Decisions taken (user, 2026-12-10)

| Question | Answer |
|---|---|
| Who opens the cards and the agreement ("the businessman") | **Admin + orchestrator.** Office employees: status only. The FE: their own files. |
| What the agreement takes from the cards | **Masked Aadhaar** (`XXXX XXXX 1234`), full PAN, name / address / DOB confirmed by the reviewer; card photos annexed with the Aadhaar number masked. |
| How the FE signs | **Aadhaar e-Sign** through a provider (API, OTP on the Aadhaar-linked mobile). |
| Tasks before the agreement is signed | **Warn, don't block.** "Agreement not signed" shows next to the FE wherever a task is assigned. |

## Why the design looks like this

- **Not case evidence.** These files belong to a person, not a case. They get their own tables and their own R2
  prefix `people/{user_id}/…`. They never appear in a case thread, checklist, report, pipeline or AI draft, and
  `private.can_manage_case` does not govern them.
- **Same integrity rules as evidence (rule 2, rule 3).** Every file has a SHA-256 computed on the device (photos) or
  in the browser / function (PDFs). Rows are append-only. "Ask again" is a set-once rejection on the old photo plus a
  new row, so nothing is overwritten. The database sets times.
- **Rules first (D25).** Device OCR (ML Kit, already on the phone) reads the cards. Simple rules pre-fill the
  PAN (`[A-Z]{5}[0-9]{4}[A-Z]`), the Aadhaar last 4, the DOB and a candidate name. The reviewer confirms or corrects
  them. No LLM call is needed, because about 10 FEs a year does not justify the cost or the data leaving.
- **Rule 7 amended narrowly.** The confirmed PAN and the Aadhaar **last 4 digits** are stored in columns because the
  agreement prints them. **The full Aadhaar number is never stored in a column.** It exists only in the card photo
  and in its OCR text, as with case files under D55.
- **The PDF is generated in the reviewer's browser,** reusing the report builder (`_shared/report` spec → pdfmake,
  `apps/web/lib/report-build`, Aadhaar painter `mask-image.ts` with OCR boxes from `_shared/report/aadhaar.ts`). There
  is no new server-side PDF engine, and the reviewer previews before sending.
- **The e-Sign provider sits behind an adapter** (`off | stub | <provider>`), like the text-assist adapters (D59). The
  provider is not chosen yet (Q26). The rest of the flow is built and tested against `stub`.

## States

One `fe_onboarding` row per field user, created automatically when a field profile exists (trigger + backfill).

```
cards_needed ──(all 3 photos sent)──► cards_review ──(reviewer asks again)──► cards_needed
      ▲                                    │
      │                             (all 3 accepted)
      │                                    ▼
      │                             details_needed ──(details confirmed, agreement generated + sent)──► awaiting_signature
      │                                                                                                    │
      │                     (reviewer withdraws / changes details: new agreement version)  ◄──────────────┤
      │                                                                                                    │
      │                                                                              (provider: signed)    ▼
      └──────────────(reviewer rejects the signed copy, e.g. wrong person) ◄────────────────────── signed_review
                                                                                                           │
                                                                                                 (reviewer accepts)
                                                                                                           ▼
                                                                                                        active
```

The status is derived in a view from the rows, never typed by hand. `active` is final until a new agreement is
needed (template change, renewal): an admin may start a new agreement version. The old signed one stays.

## Data model (migration `2026121010…_fe_agreement.sql`)

Proposed names. Final names go in the migration.

- `fe_id_photos`: `id`, `user_id`, `kind` (`aadhaar_front | aadhaar_back | pan`), `r2_key`
  (`people/{user_id}/id/{kind}-{sha}.jpg`), `sha256`, `size_bytes`, `mime`, `client_photo_id` (idempotent),
  `created_at` (server). Device OCR goes in `ocr_text` and `ocr_blocks` (boxes, used for masking), set once.
  `reviewed_at` / `reviewed_by` / `decision` (`accepted | ask_again`) / `reason` (required for ask_again, 3–300
  characters) are set once. Unique `(user_id, sha256)`. Immutable except the set-once fields (trigger), never deleted.
  The current photo of a kind is the newest one that has not been asked again.
- `fe_agreement_details`: append-only confirmations. `user_id`, `full_name`, `father_or_spouse_name` (if the
  template needs it), `address`, `dob`, `pan_no` (checked format), `aadhaar_last4` (4 digits), `confirmed_by`,
  `created_at`. The newest row is current. Read by admin, orchestrator and the FE themself (Q29: may the FE see and
  dispute their details before signing? Proposed: yes, read-only, with a "Something is wrong" message to the
  reviewer).
- `fe_agreements`: one row per generated version. `user_id`, `version`, `template_key` + `template_version`,
  `details_id`, `unsigned_r2_key` / `unsigned_sha256`, `generated_by`, `created_at`. Provider fields:
  `esign_provider`, `esign_request_id`, `esign_status` (`not_sent | sent | signed | failed | expired | withdrawn`).
  Signed copy: `signed_r2_key` / `signed_sha256` / `signed_at` / `signer_name` (from the e-Sign certificate) /
  `signer_name_matches` (compared with `full_name`, normalised). Review: `accepted_at` / `accepted_by` or
  `rejected_at` / `rejected_by` / `reject_reason`. All provider and review fields are set once and written only by
  RPCs or the service role.
- `fe_agreement_events`: an append-only log (sent, signer opened, OTP failed, signed, webhook received, accepted,
  rejected). Each event is also written to the audit log as `FE_*`.
- `v_fe_onboarding_status`: `user_id`, `status`, `agreement_signed` (bool), `updated_at`. **Readable by every staff
  role** (office employees need the warning when assigning) and by the FE for their own row. It carries no files,
  names or numbers.

**RLS:** photos, details, agreements and events can be read by `private.current_user_role() in ('admin',
'orchestrator')` and by `user_id = auth.uid()`. Office employees get nothing. There are no direct writes; RPCs:
`record_fe_id_photo` (FE, own), `record_fe_id_ocr` (FE, own, once), `review_fe_id_photo` (admin / orch),
`confirm_fe_details` (admin / orch, all three cards accepted), `create_fe_agreement` (admin / orch, current
details, hash of the uploaded PDF), `withdraw_fe_agreement`, `accept_fe_agreement` / `reject_fe_agreement` (admin /
orch, signed copy present; accepting with `signer_name_matches = false` needs a typed reason).
`record_fe_esign_result` is for the service role only. Every policy and RPC gets a pgTAP file. That includes
negative tests: an office employee reads nothing, an FE reads no other FE, an FE cannot review their own photos, and
the set-once fields cannot change.

**Notifications:** the FE gets "Please send your Aadhaar again: \<reason\>" or "Your agreement is ready to sign".
Admins and orchestrators get "\<name\> sent their ID cards" and "\<name\> signed the agreement". These use the
existing notifications rows. The bell is not built yet, so for now the web list page shows a count.

## Files and storage

- R2 bucket `toyam-evidence`, prefix `people/{user_id}/`:
  `id/{kind}-{sha}.jpg`, `agreement/v{n}-unsigned-{sha}.pdf` and `agreement/v{n}-signed-{sha}.pdf`. The presign
  helper refuses any key outside the caller's allowed prefix (same pattern as `cases/{case_id}/`, security round).
- New edge function **`fe-files`** (caller's JWT):
  - `upload`: an FE presigns their own card photo (image only, ≤ 20 MB, signed size and SHA-256 as in
    `evidence-upload`). An admin / orch presigns the unsigned agreement PDF (≤ 25 MB).
  - `view`: returns a 300 s presigned GET after checking RLS through a select on the row with the caller's JWT, as
    in `evidence-view`. Variants: original, and `masked` for the Aadhaar photo is not needed because masking happens
    only in the agreement PDF.
- New edge function **`fe-esign`**:
  - `send` (admin / orch JWT): reads the unsigned PDF from R2, checks its hash, calls the provider's create request
    with the signer's name, the signature position (last page plus an initial on each page, if the provider supports
    it) and a redirect URL to the field app deep link `toyam://agreement/signed`. It stores the request id and
    returns a sign URL for the FE.
  - `sign-url` (FE JWT, own agreement in `sent`): returns the provider's sign URL. Some providers make one per
    session.
  - `webhook` (no JWT; provider signature / shared secret checked, `--no-verify-jwt`): on "signed" it downloads the
    signed PDF, computes the SHA-256, puts it at `signed_r2_key` and calls `record_fe_esign_result`. It is
    idempotent on the request id.
  - A **poll** fallback (pg_cron every 15 min while any agreement is `sent`) asks the provider for status, so a lost
    webhook does not leave an FE stuck.
  - Adapters: `off` (default; Send is disabled with "e-Sign not set up"), `stub` (local stack only: the sign URL is a
    local page with a "Sign" button that stamps a "STUB SIGNED" footer and calls the webhook), and the real provider
    after Q26.
  - Secrets: `ESIGN_PROVIDER`, `ESIGN_API_KEY` / `ESIGN_API_SECRET`, `ESIGN_WEBHOOK_SECRET`.

## Agreement template

- `config/agreements/fe-joining.yaml`, versioned like the report templates and loaded with
  `npm run agreements:load -w services/intake` into `fe_agreement_templates` (key, version, active, layout jsonb).
  Rule 8 applies in spirit: change the YAML and reload, never edit the rows.
- The layout uses the existing report layout format (`config/templates/layouts/*.yaml`, docs/13): letterhead band,
  logo, headings, paragraphs with `**bold**`, a fields table, and a photo section. Placeholders: `{{full_name}}`,
  `{{father_or_spouse_name}}`, `{{address}}`, `{{dob}}`, `{{pan_no}}`, `{{aadhaar_masked}}`, `{{mobile}}` (profile),
  `{{start_date}}`, `{{place}}`, `{{agreement_date}}` and the firm's details. Annexure: Aadhaar front / back (masked
  with the existing painter and OCR boxes; if no box is found, Generate stops with "Mask the Aadhaar number:
  automatic masking found no number" and offers a manual box) and the PAN.
- **The firm supplies the agreement text (Q27).** Until then a placeholder text marked DRAFT is used.

## Screens

The `ui-design-method` skill is used, with real screenshots before the work is called done (memory: design-led UI).

### Field app - "Joining documents" (the FE's moment: first day, at the office or at home, phone in hand)

- After sign-in, while the status is not `active`, a card at the top of the case list reads "Complete your joining
  documents" with the next step. It does not block cases (warn, don't block).
- **Cards screen:** three slots (Aadhaar front, Aadhaar back, PAN), each with Take photo / From gallery, a preview and
  a status: Sent, Checking, Accepted, or **"Send again: \<reason\>"** in the warning colour. The camera is the existing
  one, with a card frame hint. It works online only, retries while the screen is open, and the device OCR runs before
  upload.
- **Sign screen:** "Your agreement is ready". Read the PDF (in-app viewer), then the primary button **Sign with
  Aadhaar**, which opens the provider in an in-app browser. A note explains: "You will get an OTP on the mobile
  number linked to your Aadhaar." On return: "Signed, waiting for the office to check" or "Not signed, try again".
- After `active`: "Agreement signed on \<date\>", with **Download my copy** (signed PDF) in ⋮ → My documents.

### Web - `/admin/field-agreements` (admin + orchestrator; the reviewer's moment: checking a new joiner's cards)

- **List:** each FE with their status, waiting-for-me first ("Cards to check", "Signed copy to check"), then
  "Waiting for the FE", then Active.
- **Detail `/admin/field-agreements/[userId]`:** one step at a time.
  1. Cards: three large photos with zoom, the OCR text below, and per card **Accept** / **Ask again** (reason,
     required). History of earlier photos is collapsed.
  2. Details: a form pre-filled from OCR (name, father / spouse name, address, DOB, PAN, Aadhaar last 4, start
     date), each field showing its source ("read from Aadhaar front" or "typed"). Then **Generate agreement**:
     browser build, preview with the masked annexure, then **Send for e-Sign**.
  3. Signature: the status from the provider, the signer name from the certificate and whether it matches. Signed
     PDF preview, then **Accept** / **Reject** (reason).
  - All files can be downloaded at any time (cards, every agreement version, signed copies).
- **Warning where tasks are assigned:** the operator cards on `/tasks/new`, the reassign dialog and `/tasks/[id]`
  show a small "Agreement not signed" badge. Office employees see the badge and nothing else.

## Build pieces (≤ 2 agents at a time; no APK or web builds by agents)

| Piece | Content | Agent |
|---|---|---|
| A | Migration, RLS, RPCs, onboarding trigger + backfill, status view, pgTAP (incl. negatives), types regen | Opus (security) |
| B | `fe-files` + `fe-esign` (adapters `off` / `stub`, webhook secret, poll cron, R2 prefix guard), tests | Opus |
| C | Agreement template YAML + loader + bind to report spec; masked annexure; web list / detail / badges | Sonnet after A |
| D | Field app joining documents, sign screen, deep link return, my documents | Sonnet after A + B |
| E | Real provider adapter once Q26 is answered; sandbox run; then hosted (needs approval) | after Q26 |

Order: A → B and C → D → E. A and B can run in parallel only if B mocks the RPCs.

## Open questions (also in docs/07)

- **Q26 e-Sign provider.** Candidates with public API docs and pay-per-use pricing: Setu (upload PDF → signature
  request → redirect + notification → download signed), Cashfree Secure ID e-Sign, Leegality (list price about ₹25
  per Aadhaar signature), Digio, eMudhra (about ₹5 per document listed). At about 10 FEs a year the cost is
  negligible, so choose on API quality and on Indian data handling. The firm must open the account (KYC of the
  business), and we need sandbox keys.
- **Q27 Agreement text.** The firm's own agreement (Word / PDF) to convert into the template. Which fields does it
  need (father's name, address, pay terms, start date, place)?
- **Q28 Does the firm countersign?** Options: (a) the firm's seal and signature image printed by the template
  (assets exist), (b) the owner also e-Signs as a second signer (one more signature fee per FE).
- **Q29** May the FE see their confirmed details before signing (proposed: yes, read-only, with "Something is
  wrong")?
- **Q30 Retention.** How long are the cards and agreements kept after an FE leaves, and are they then deleted or
  archived (D13)? Also: existing FEs already working sign through the same flow (proposed: yes, with the badge until
  they do).

## Risks and notes

- **Aadhaar storage.** We keep the full card photo, which shows the full number, as the firm's KYC copy. UIDAI
  guidance prefers masked copies. The masked number is what goes into the agreement and to the e-Sign provider. Keeping
  the unmasked photo was accepted for case files in D55; for FEs it is part of D85 (to confirm with the firm along
  with Q30).
- **DPDP Act 2023.** The FE consents on the cards screen ("Your Aadhaar and PAN are kept by Toyam for your joining
  agreement and are seen only by the owner and the orchestrators"), and the consent time is recorded on the first
  photo.
- **e-Sign failure modes:** no Aadhaar-linked mobile, OTP not received, or a name mismatch (Aadhaar name ≠ typed
  name). The reviewer sees the event log and the mismatch, and can withdraw, correct the details and resend.
- **Not offline.** Onboarding happens once and online. It does not go through the case outbox.
