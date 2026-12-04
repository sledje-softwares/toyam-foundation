# Intake test: forwarded insurer mail (2026-12-04)

Test only: this records what happened. Nothing was changed to make it pass.

**Mail:** the IGI OD referral (subject `Fwd: OD || <claim no> || <insured> || GCV`), forwarded by a test sender (a personal `gmail.com` address that is on the Worker's `ONLY_FROM` list) to the test inbox. Sent 06:15:57 UTC.
**Row:** `emails.id 57d82cc7-912c-43c5-88a5-12806d8956a5`. No personal details are copied here (Q18).

## What passed

| Step | Result |
|---|---|
| Worker relay (push, `email()`) | Delivered. One `intake` POST at 06:16:34, 200, 12.1 s |
| Raw mail stored | Yes, with `raw_sha256` |
| Attachments | All 5 PDFs stored with SHA-256 (largest 13.5 MB; about 18 MB in total) |
| Headers | `In-Reply-To` / `References` saved |

## What did not pass

1. **Sender not matched to an insurer, so the mail was ignored.** `status ignored`, `classification other`, note `Sender domain does not belong to a known insurer`. The intake service picks the insurer only from the `From` domain (`findInsurer` in `supabase/functions/_shared/intake/detect.ts`). No extraction and no review item were created, and no case was made. `ONLY_FROM` lets a test sender through the Worker, but the intake service has no matching rule for that sender. A forwarded mail from a non-insurer address can never reach the template parser.
2. **A `Fwd:` subject counts as a reply.** Even with an insurer sender, `isReplyOrForward` (and the `In-Reply-To` header here) would set `action = attach_to_case`. It would try to attach the mail to an existing case and never create one.
3. **The original insurer header is not in the body.** There is no `---------- Forwarded message ----------` block and no insurer address in `body_text` (it starts at the subject line and ends with two firm signatures). Nothing in the mail itself tells which insurer sent it.
4. **Phone-number links from Gmail are in the plain text.** The claim number and phone fields read `<claim no> <(nnn)%20nnn-nnnn>` (Gmail turned them into phone links). If values were read from the plain text (`No HTML table` path), the claim number and mobile fields would carry this extra text. This is a risk only: the parser never ran on this mail.
5. **Attachments not used as evidence.** `is_evidence false` on all 5 (expected for an unmatched mail). No D77 mail analysis, because no case was linked.
6. **No Gmail thread id.** The mail came by push, which has no `X-GM-THRMID`. Replying on the insurer's thread depends on the hourly IMAP poll's copy.
7. **Not checked: the hourly IMAP poll.** There was no `intake` call at 06:17 (expected: a duplicate delivery from the :17 poll, which would be dropped). Worker logs could not be read (Cloudflare connector not authorised), so it is unknown whether the poll ran or which inbox it reads.

## Note

The stored `To` address differs by one character from the address quoted in the test request.

## Change for the retest (2026-12-04, user request)

`gmail.com` was added to IGI's `sender_domains` on hosted, with a direct SQL update. The admin form refuses public mail domains, but the database does not. **Remove it after testing:**
`update public.insurers set sender_domains = array_remove(sender_domains, 'gmail.com'::public.citext) where code = 'IGI';`

While it is set, every `gmail.com` sender that gets past the Worker is read as IGI. The Worker's `ONLY_FROM` keeps this to the 2 test senders. Gmail's DKIM passes for `gmail.com`, so these senders count as authenticated, and a mail without `Fwd:` can create a case automatically.

The stored mail cannot be run again: `request_intake_retry` accepts only `failed` rows, and the same Message-ID would be a duplicate. The retest needs a new send.

## Retest result (06:25:57 UTC send)

Row `emails.id 46b1746b-47ef-4e43-b65b-3a666c0cd90c`. This was a **different mail**: an **ICICI Lombard** OD referral (`Fwd: OD Investigation Case No - MOT… // <reg no> // <insured> #Business#`), not the IGI one.

| Step | Result |
|---|---|
| Relay + storage | OK: about 30 s from send, 3 attachments stored |
| Insurer | **IGI (wrong)**: `gmail.com` is mapped to IGI, so this ICICI mail was read as IGI. The body mentions `icicilombard`, but intake does not look at the body |
| Template | **None**: `No template of IGI matches the subject`. The active ICL OD template's subject pattern would have matched this subject, `Fwd:` included |
| Action | `attach_to_case` (a `Fwd:` subject and `In-Reply-To` count as a reply). No case has this claim number, so it went to the **review queue** (`intake_extractions` `pending_review`, no template, no fields extracted). `classification reminder` |
| Attachments | all 3 marked `is_evidence true` |
| Case | none created |
| Forwarded header | again absent from `body_text` |

What did not pass:
1. Mapping is by sender domain only, so one test sender can stand for only one insurer. Mail from any other insurer sent by that sender gets the wrong insurer and no template.
2. A `Fwd:` subject never creates a case; it goes to review.
3. Fields are not pre-filled in review when no template matched. The reviewer has to pick a template, and the reparse reads the stored mail again.

## Retest of the first mail (06:28:43 UTC send)

Row `emails.id fd616bd7-c3ea-4381-af29-5ab313823fca`. Arrived after about 33 s (one `intake` call).

| Step | Result |
|---|---|
| Insurer / template | **IGI, motor OD v5: passed** |
| Fields | **13 extracted, no required field missing**: claim no., policy no., vehicle no., insured name, make, model, class, policy type, policy period, loss type, intimation date-time, loss date-time, cause of loss. All with confidence 0.95–1 |
| Gmail phone links | **Not in the values.** The claim number came out as plain `<claim no>`, and no `No HTML table` note was added. The concern from the first run did not happen |
| Sender authentication | passed (no "not authenticated" note) |
| Attachments | all 5 stored, `is_evidence true` |
| Action | **`attach_to_case` → review queue** (`pending_review`, template filled in, values pre-filled). `classification additional_docs`. **No case created** |

What did not pass:
1. **No case was created automatically, only because of the `Fwd:` subject and the `In-Reply-To` header** (counted as a reply). Without them, everything else needed for `create_case` (D26) was there.
2. **`loss_datetime` = `20-Nov-2026 17 0`**: the mail gives the time of loss as `17` and `0` on separate lines, and the parser joined them with spaces. This is not a usable date-time (expected `20-Nov-2026 17:00`).
3. No Gmail thread id (push), same as before.

## New mail, sent without `Fwd:` (06:42:04 UTC send)

Row `emails.id 9a12a37e-6cc5-42c3-9498-33cb7f17d463`. Subject `OD || <claim no> || <insured> || GCV`, no `In-Reply-To`. Arrived after about 34 s.

**Passed end to end through intake:**

| Step | Result |
|---|---|
| Intake | IGI motor OD v5, `create_case`, extraction `confirmed`, no required field missing, no notes |
| Case | **INV-2026-000009** created automatically (D26). Status `assigned`, TAT due 2026-12-19, 13 field values saved |
| Assignment | automatic to an office user (`assignment_method auto`), with a staff-only system message in the thread |
| Evidence | all 5 attachments became evidence (`email_attachment`) |
| Text pipeline (D76) | the 3 PDFs with a text layer: `text_extract` done, `field_suggest` done |
| Mail analysis (D77) | one Haiku call (ok, $0.010). It labelled 4 of 5 files (their per-file label jobs were skipped as `labelled_by_mail_analysis`) and made 10 staff-only field-work suggestions: spot, police station, hospital, garage, chassis plate, odometer, driver's licence, plus two contradictions it found (time of loss 17:00 in the mail vs 05:00 am on the claim form; a different policy no. on the estimate) |

**What did not pass:**
1. **`1234.pdf` (13.5 MB scanned PDF) has no label at all.** `label` was skipped with `pdf_too_large_for_document`, and no text layer, no OCR engine and no field suggestions exist for it. The mail analysis did not cover it either.
2. **Scanned PDFs get no OCR.** `4273_…pdf` (claim form + KYC, handwritten) and `1234.pdf`: `ocr skipped no_ocr_engine_configured` → `field_suggest skipped no_ocr_text` (D76 has no server OCR, by design for now).
3. **`incident_date` is empty on the case.** `loss_datetime` = `20-Nov-2026 17 0` (hour and minute split across lines in the mail), so the incident-date sync could not read it.
4. **Label quality:** the insurer's claim intimation letter was labelled `reminder_letter` (0.8). There is no "intimation" category; `claim_form` or `other` would be closer. `4273_…pdf` also got a second label `id_document` (0.6) with no description.
5. **The earlier review item is still open.** The `Fwd:` copy (`fd616bd7…`, `pending_review`) has the same claim no. and is not linked to INV-2026-000009. If a reviewer confirms it, it will hit the duplicate claim-no. rule; it should be rejected or attached.
6. No Gmail thread id (push delivery). Sending the report on the insurer's thread depends on the IMAP poll filling it in; not checked.

**Follow-up (06:52 UTC, user request):** the `Fwd:` review item `33f4a577…` (email `fd616bd7…`) was rejected through `reject_intake`, run as Test Orchestrator, with reason "Duplicate…INV-2026-000009". The email is now `ignored`. Still pending: the ICICI `Fwd:` review item `80125d7e…` (email `46b1746b…`, wrongly read as IGI).

**Correction on scanned PDFs (items 1–2 of the case-creation run):** the AI layer is meant to read scans (D76: a PDF with no text layer goes to the model as a `document` block).
- `4273_…pdf` (2.9 MB, handwritten claim form) **was** read by Haiku, through the mail analysis, which is why it has a description. But the AI answer is only a label and a description. Field suggestions (`field-suggest.ts`) run only on OCR text (PDF text layer, device OCR or server OCR), so a document the AI read still gives no suggestions. A transcript is produced only for statements, on the Sonnet escalation.
- `1234.pdf` (13.5 MB) **did not reach the AI.** `LABEL_PDF_DOCUMENT_MAX_MB` defaults to 10 MB, and the edge function has no PDF renderer to fall back on, so `label.ts` skips it as `pdf_too_large_for_document` without downloading it. The mail analysis did not label it either; the reason was not checked.

**Fix applied (07:08 UTC, user request):** secret `LABEL_PDF_DOCUMENT_MAX_MB=20` set on hosted. The code default stays 10; `MAX_FILE_MB` stays at its edge default of 20, which is now the real ceiling. Label job 209 for `1234.pdf` was re-queued with a direct SQL update (same pattern as `video_frame_requeue_label`). It ran in 13 s with Haiku, `done`:
- `vehicle_photo` 0.8: "26-page photo set of a damaged truck's suspension, cabin and engine, plus a trailer on roadside ground, stamped <highway, village> <date>"
- `spot_photo` 0.6 and `chassis_engine_photo` 0.3

Still open on this file: `needs_detail true` ("timestamps, engine plate text and any number plates across the 26-page photo set"), but **no Sonnet escalation ran**. Also, `field_suggest` stays `no_ocr_text`: an AI reading does not feed field suggestions.

**Why no Sonnet pass (checked in `services/pipeline/src/stages/label.ts:327-334`):** the label job did reach the escalation decision. Sonnet is called only when (a) the first answer is unusable, (b) the top confidence is below `LABEL_ESCALATION_THRESHOLD` (0.6), or (c) the file is a statement (`written_statement`, or a `detail_reason` that names prose; `wantsTranscript` in `services/labeller/src/prompt.ts`). Here the top label was `vehicle_photo` at 0.8 and the reason ("timestamps, engine plate text, number plates") is not prose, so none applied. `needs_detail` on its own is only stored as a flag; it never escalates. Behaviour as designed. Whether photo sets with plate or timestamp text should escalate is a design question.

**What Haiku recorded for `1234.pdf`:** it did read the photo stamp ("<highway, village> <date>", in the description). No plate number, engine number or chassis number is stored anywhere. The Haiku label answer has no place for read values: it holds labels, field relevance (`evidence_field_matches`: findings 0.6, spot_details 0.4, loss_datetime 0.3, vehicle_make 0.25; these are "this file relates to the field" scores, not values), `needs_detail` and a one-line description. Only the Sonnet escalation writes a transcript, and only for statements. Haiku itself marked the plates, engine plate text and timestamps as needing a closer look. So it is unknown whether Haiku could read them: the prompt never asks it to write them down.

## D78 relabel on hosted (07:36 UTC)

After the migration push and the `pipeline-run` deploy, all 5 label jobs of INV-2026-000009 were re-queued. All `done` within about 35 s; 3 were escalated to Sonnet (`1234.pdf`, the claim form + KYC, the policy copy).
- `1234.pdf`: Sonnet, `vehicle_photo` 0.9, a fuller description, and details = photo stamp place (<highway, village, district>) + first and last stamp times (two times about 35 min apart). **No plate or engine number recorded** (the model listed none as readable).
- Claim form + KYC: 20 details (the maximum), including registration no., policy no. and period, driver's name, DOB and DL no., insured PAN and phone, garage and phone, financier, and the accident date / time (a time that differs from the mail).
- Estimate: chassis no., the policy no. as printed (differs from the schedule), amounts (grand total, labour), garage and phone.
- Policy copy: engine and chassis no., IDV, premium, hypothecation, covernote no.
- Claim intimation letter: claim no., policy no., date (still labelled `reminder_letter`).

Seen, not fixed:
1. On the claim form, the accident date / place went into `stamp_datetime` / `stamp_place`, which are meant for stamps printed on photos (should be `document_date` / `other`).
2. A voter ID no. went into `other` (there is no kind for it).
3. The rupee sign from the policy's text layer came out as a backtick (`` ` 4,900,600.00 ``).
4. 3 of 5 escalated to Sonnet (the reason is in the function logs; not checked).
