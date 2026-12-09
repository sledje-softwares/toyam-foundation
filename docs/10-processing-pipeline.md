# 10 — Processing Pipeline (D21, D30, D34, D35, D37, D38, D56, D76)

Every file that reaches a case (field thread, staff upload, insurer attachment) is read and labelled so that the report workspace can place it beside the right section and offer its text for tap-to-fill. The developer optimises the implementation; this document fixes the **contract** so stages can be replaced without touching the apps.

## Principle (revised 2026-11-14, D30)

One vision LLM call per image returns its **labels** (the template's own categories), the **report fields** it is evidence for (and through them and the categories, its **sections**), and a **short description only where needed** (D35). Exact, free signals (insurer file names, operator tags) are used first so the LLM is not called when the label is already known; such files get their field matches from the template's category → field map instead (gap 26, "Field matches from the template map"). Since D78 (2026-12-04) the LLM also records the important values it can read (`details`: plates, chassis / engine numbers, odometer, photo stamps, document numbers / dates / amounts, personal ID numbers, handwritten notes); OCR + rules still fill report fields. Latency matters: a label within seconds lets the operator's pinned checklist tick itself on site.

Volume (revised 2026-11-14): 250–300 files per case × ~300 cases ≈ 75–90k a month.

## Models and order (D34)

1. **Label first, each image on its own, at low resolution** (~512 px long edge, D73). At small-model prices a single low-resolution image costs a fraction of a paisa; labelling all 90k images costs ≈ $7 a month on Haiku 5.5 with the prompt cached. **Numbered 6×6 collages are tested as a bake-off arm (D36)** and adopted only if they meet the same pass marks; even then, files an operator is waiting on go singly.
2. **OCR only where it is needed**, after the label (`ocr_wanted()`). Device OCR (ML Kit) sent with the file is used first; server OCR is a dedicated OCR model (PaddleOCR family) on the fixed-cost CPU worker (container only; **dropped on the edge runner, D76**). Dedicated OCR models read documents better than general vision models and invent fewer characters.
3. **Numbers come from OCR + rules; the vision model is a second opinion** (below).
4. **Escalate uncertain labels (D37)**: below the confidence threshold chosen in the bake-off, the image goes immediately to Claude Sonnet 5.5 on the standard API under a new `pipeline_version`; the Sonnet label replaces Haiku's (Haiku's row is deactivated, kept) (expected ~10 % of images). No Batch API: labels must arrive within seconds. **D56:** Sonnet gets a high-resolution image (the field app's 1024 px copy, else a legacy 1600 px copy or the original shrunk to `LABEL_ESCALATION_EDGE`, default 1024, at most 2576; D73), and written statements are always escalated so Sonnet can transcribe them.
5. ~~Embedding classifier later~~ — not planned (D35): every image needs the LLM call for its field matches anyway.

The model is chosen by the bake-off (`services/labeller/README.md`) on real cases labelled by the office; whether images may go to an external provider is the client's decision (Q21). Every label stores its `model`; the provider sits behind one adapter (`services/labeller/src/providers.ts`) so it can be swapped.

## Earlier principle: cheapest first

| Need | Order of attempts | Cost |
|---|---|---|
| Text | PDF text layer → on-device OCR (sent with the file) → server OCR (dedicated OCR model) **only where `ocr_wanted()`** | Free → free → fixed |
| Label | Operator tag / file-name rules (exact, free) → **small vision model** on a ~512 px image, constrained to the template's categories + short description + `needs_detail` (D30, D34) → larger model / higher resolution when confidence is low | Free → ≈ $0.0001 per image |
| Field matching | **The same LLM call** returns the fields the image is evidence for → `evidence_field_matches` (D35); files labelled without the LLM get their matches from the **template's category → field map** (below); sections = sections of those fields + sections whose categories include the label | Included in the label call / free |
| Field values | Pattern rules on OCR text (dates, amounts, DL / RC / policy / chassis numbers) → LLM only if asked | Free |

A stage records what it did; the next one decides whether more work is needed (e.g. skip server OCR when device OCR confidence is high, skip the model when a rule already labelled the file).

## Stages (run order `private.stage_rank()`: text_extract → label → ocr → field_suggest)

| Stage | Input | Output | Default for |
|---|---|---|---|
| `text_extract` | Document file | `evidence_ocr` (engine `pdf_text_layer`), or `skipped` | documents |
| `label` | File name, PDF text, image at ~512 px, OCR excerpt, the case template's categories and fields | `evidence_labels` (category, confidence, source `llm` / `filename_rule` / `operator`, pipeline_version, **description** (only where needed), **needs_detail**, **detail_reason**, **model**) and `evidence_field_matches` (field, confidence, model) | all except notes |
| `ocr` | Photo / scanned page | `evidence_ocr` per page (engine name + version, text, blocks); `skipped` when `ocr_wanted()` is false or device OCR is good enough (a current `mlkit_device` row; `record_device_ocr()` already sets the queued job `skipped`, `last_error = 'device OCR present'`, when the phone's text has a mean confidence ≥ `device_ocr_skip_confidence_pct`, default 70) | photos, documents |
| `field_suggest` | OCR blocks + the matched fields' pattern rules | `field_suggestions` (field, value, confidence, block index) — values for the fields the label stage matched | photos, documents |

Jobs are created automatically when evidence is inserted (`trg_evidence_enqueue`). A stage becomes claimable once earlier stages (by rank) of the same file and pipeline version are no longer queued or running; a permanently failed stage does not block later ones. The enum keeps its original order (Postgres cannot reorder an enum); only the rank decides.

## Labeller contract (D34)

- **Request:** one image, resized to ~512 px on the long edge (JPEG), plus the system prompt built per template version (`buildSystemPrompt(categories, template)`: categories with their `description`, then the template's fields grouped by section, ≈ 2,200 tokens). **The system prompt must be cached** (it is ~90 % of the input); send a case's images close together so the cache stays warm.
- **Answer:** `{"labels":[{"code","confidence"}], "fields":[{"key","confidence"}], "needs_detail", "detail_reason", "description", "details", "transcript", "transcript_en"}`, parsed by `parseLabelAnswer()`: unknown codes and field keys dropped, at most 3 labels and 5 fields, best first; a missing `needs_detail` counts as true (an extra OCR run is cheaper than a missed number). `description` is `null` unless it adds something (damage and where, a scene, a person, an uncertain or "other" image). **`details` (D78, `label-v5`, mail `mail-v2`):** up to 20 `{kind, value, label}` read from the file and copied as written (kinds in `DETAIL_KINDS`: registration_no, chassis_no, engine_no, odometer_km, stamp_datetime, stamp_place, stamp_gps, document_no, document_date, amount, aadhaar_no, pan_no, dl_no, phone_no, handwritten_note, other; value ≤ 200 chars, a `handwritten_note` ≤ 1000 in its original script; `label` ≤ 60, required for `other`); never guessed, an over-long value is dropped (a note is cut); stored in `evidence_labels.details` on the first row (`20261204000000_label_details.sql`, `record_llm_labels` cleans and never fails the write), read by staff and by field users through `v_field_evidence_labels`. A whole statement is not copied into details (D56 transcript). The model never judges the claim.
- **Stored:** one `evidence_labels` row per label (source `llm`), with `needs_detail`, `detail_reason`, `description` and `model` (`provider/model-id`); one `evidence_field_matches` row per matched field (`score` = the model's confidence). Sections are derived (`sectionsFor()`), not stored.
- **Escalation (D37):** when the top confidence is below the bake-off threshold, label again immediately with Claude Sonnet 5.5 on the standard API under a new `pipeline_version`; the Sonnet label replaces Haiku's (Haiku's row deactivated, kept). No Batch API.
- **Transcripts (D56):** the first answer calls for one when its labels include a statement category (`STATEMENT_CATEGORIES` = `written_statement`; pipeline `LABEL_TRANSCRIBE_CATEGORIES`) or `needs_detail` is set with a `detail_reason` naming handwritten prose (`TRANSCRIBE_REASON`: "handwritten…", "declaration", "statement by…"). Such a file is escalated even when confident (not a PDF with a text layer: its text is already stored). The escalation request always uses the high-resolution image (1600 px copy; else the original or a scanned PDF's page 1 at `LABEL_ESCALATION_EDGE`; a lower edge shrinks the copy) and `TRANSCRIBE_INSTRUCTION`; the answer's optional `transcript` is the text verbatim in its original language (Hindi in Devanagari), paragraphs kept, `[illegible]` for unreadable words, at most 8000 characters; the description then says briefly what the text is ("…; transcript below"). Only the escalation model's transcript is stored (the 384 px answer's is dropped). Stored in **`evidence_labels.transcript`** on the first row of the answer (`record_llm_labels`, `20261128300000_label_transcript.sql`; only `llm` rows may carry one; immutable like the rest of the row). **Staff-only (rule 4):** staff in scope read it on `evidence_labels`; field users no longer select `evidence_labels` and read their files' labels through `v_field_evidence_labels` (category, source, description; no transcript, confidence or model). After an office relabel the LLM rows are inactive: read the transcript from the latest `llm` row regardless of `is_active`.
- **Translation (D75):** in the same escalation answer, `transcript_en` is the English translation of a transcript that is not in English (null otherwise, dropped without a transcript), at most 12 000 characters, stored by `record_llm_labels` on the transcript's row (`evidence_labels.transcript_en`). Only its length is logged (`transcript_en_chars`), never the text. `LABEL_ESCALATION_MAX_TOKENS` defaults to 40 000 to fit transcript, translation and thinking.

## Runner (D76; supersedes the container of D38)

The pipeline runs as the Supabase edge function **`pipeline-run`** (contract `supabase/functions/pipeline-run/README.md`),
not as an always-on container. The database wakes it:

- a statement-level trigger on `processing_jobs` (every insert; an update that leaves a job `queued` with
  `run_after <= now()`) and the `pg_cron` job `pipeline-sweep` every 5 minutes (back-off ended, stale `running` jobs,
  lost wakes) call **`private.wake_pipeline()`**: nothing to do (no due / running `processing_jobs`, `compiled_pdf_jobs`
  (D83) or `email_analysis_jobs` (D77, since `20261208900000`)) → return; Vault secrets `pipeline_run_url` /
  `pipeline_run_secret` missing → return (local stack); at most one call per 10 s (`FOR UPDATE SKIP LOCKED` on a
  one-row state table, never blocks an inserter); `net.http_post` with the header `x-pipeline-secret`; any error is a
  WARNING, never the caller's failure (migration `20261203000000_pipeline_runner.sql`, pgTAP 56);
- the function checks the secret in constant time, answers **202** and works in `EdgeRuntime.waitUntil` under a
  deadline: `PIPELINE_DEADLINE_S` (110 s; free plan wall clock 150 s, 2 s CPU, 256 MB). It claims with
  `claim_processing_jobs` (2 at a time) until `PIPELINE_CLAIM_CUTOFF_S` (45 s) before the deadline, polls an empty queue
  for `PIPELINE_MIN_RUN_S` (15 s: absorbs debounced wakes), completes with `complete_processing_job`; at the deadline
  the running jobs (and their model calls) are aborted and handed back with **`release_processing_job`** (queued at
  once, the attempt counted; `failed` once `max_attempts` is reached; log `deadline_exceeded` with a hint). A run that
  ran out of time with work done POSTs to itself for the next run. Stale `running` jobs older than `STALE_MINUTES`
  (5 on the edge) are handed back with `complete_processing_job('failed')`.
- **Job sources:** the evidence stages are one `JobSource` (`services/pipeline/src/job-source.ts`,
  `evidence-source.ts`); another queue (e.g. mail analysis) is added with one line in the function's `SOURCES`.

The container entry (`services/pipeline/src/main.ts`, Dockerfile) runs the same core (`EvidenceJobSource`) without a
deadline and keeps what the edge cannot: sharp resizing, page-1 rendering of scans, the PaddleOCR sidecar, the manual
model. Do not run both against one database without reason (stale timeouts differ: 30 min vs 5 min).

**Edge differences (D76):** server OCR is dropped (`ocr` jobs end `skipped` unless they wait behind `label`); no
resizer — the 512 / 1024 copies are sent as they are, an original without a copy is sent as is when jpeg / png / gif /
webp, ≤ `LABEL_ORIGINAL_MAX_MB` (7.5) and ≤ 8000 px a side, with EXIF / XMP / IPTC / text chunks removed byte-wise
(`src/image-asis.ts`; a sideways original stays sideways), else `skipped` (`original_too_large_no_resizer`,
`original_too_large_px_no_resizer`, `unsupported_image_type`, `unreadable_image`); no renderer — a PDF without a
text layer goes to the model as a **document block** (`input_source` `pdf_document`, ≤ `LABEL_PDF_DOCUMENT_MAX_MB`
10, Anthropic / Gemini only; else `pdf_without_text_layer_no_renderer` / `pdf_too_large_for_document`); the PDF text
layer uses pdf.js 6.5.438 from jsDelivr (lazy, first PDF only; `PIPELINE_PDF_TEXT=off` skips it with `pdf_text_off`).

**Free-plan wall clock and long transcriptions.** A statement escalation to Sonnet with a high
`LABEL_ESCALATION_MAX_TOKENS` can run past the deadline. The job's abort signal is the model call's timeout (the
remaining budget). An escalation cut this way keeps the first answer and is queued as its own `<version>+esc` job,
which gets a whole run (≥ 45 s, up to 110 s) for the one call; if that overruns too, it is handed back and ends
`failed` after `max_attempts` (5) with `deadline: …` in `last_error`. The function warns at start when the cap is
above 16 000. Remedies: lower the cap, run the container for transcripts, or a batch path later (the escalation model
is one injected `LabelModel`, so a Message Batches implementation can replace it without touching the stage).



**Stages as built (`services/pipeline`, run / env / deploy in its README; edge function not deployed yet). The descriptions below are the container path; the edge differences are above:**

- **Loop** (`src/worker.ts`): `claim_processing_jobs` for the enabled stages up to `PIPELINE_CONCURRENCY`, idle and error back-off (`POLL_MS` → `POLL_MAX_MS`), `complete_processing_job` with a short machine-readable reason in `last_error` (also for `skipped`), stale `running` jobs handed back (this worker's own at start, others after `STALE_MINUTES`), SIGTERM drain with a grace period, then abort and hand back with `release_processing_job` (D76; no back-off). Since D76 the loop is a thin wrapper around the shared `EvidenceJobSource` (`src/evidence-source.ts`) that the edge function runs too. Health `GET /healthz`. JSON logs with ids, counts and durations only.
- **`text_extract`**: pdf.js text layer → `evidence_ocr` (engine `pdf_text_layer`, blocks in page points, top-left origin), one row per page with text; `skipped` / `no_text_layer` for scans, `not_pdf` otherwise.
- **`label`**: input is the field app's 512 px copy (`evidence_derivatives`, hash-checked; else a legacy 384 px copy); without one the original is fetched, hash-checked and shrunk to 512 with sharp (EXIF and GPS dropped); a PDF with a text layer is labelled from its text (same cached system prompt, text in the user turn), a scan from page 1 rendered at 512 px. **OCR text the file already has** (device OCR first, else server OCR or the text layer) goes after the image as an excerpt (`LABEL_OCR_EXCERPT_CHARS`, default 600; whatever exists when the job runs — device OCR arriving later is not waited for), so a 512 px screenshot of a document is labelled correctly; text is sent as read (D55: no masking before the report step; the system prompt tells the model not to copy personal numbers into its output). File names are not sent. **Operator comments (D54) are not sent:** they are for the office and the AI report drafting step (later phase); a comment does not re-queue or re-run labelling. The system prompt is built once per template version (all active categories, the template's fields by section) and cached in memory; the Anthropic adapter marks it `cache_control`. The answer goes through `parseLabelAnswer()` and is written atomically by **`record_llm_labels()`** (migration `20261119300000_pipeline_writers.sql`): earlier active `llm` labels deactivated, one row per label with `needs_detail` / `detail_reason`, `description` on the first row, `model` = `provider/model-id`; the file's **LLM** field matches replaced by the answer's (rows whose model is one of the file's LLM label models; the table has no `is_active` and readers take every row); matches from other sources, e.g. the per-template category → field map (model `category_map`, for files labelled by file name, operator or office), are never replaced, and an LLM match that collides with one is not written; stored **inactive** when the office has already set a `human` label. **Escalation (D37, D56):** top confidence below `LABEL_ESCALATION_THRESHOLD` (default 0.6, from the 2026-11-26 Haiku test), an unusable answer, or a statement (D56, above) → the escalation model at once, with the high-resolution input (`input_source` `copy_1024` / `copy_1600` (legacy) / `resized_original` / `pdf_render`, `input_edge` and `escalation_reason` in the `model_call` log; `transcript_chars`, never the text) and `LABEL_ESCALATION_MAX_TOKENS` (default 40000: transcript, English translation (D75) and thinking) output room, under `<version>+esc`; the first answer is stored inactive in the same transaction. If the escalation call itself fails, the first answer is kept and a `label` job for `<version>+esc` is queued (`enqueue_reprocessing`), which then uses the escalation model only. Defaults: `anthropic/claude-haiku-5-5` → `anthropic/claude-sonnet-5-5`. **Without a model key (or `LABEL_PROVIDER=off`) the worker does not claim `label` jobs**: they stay queued, and the later stages of those files wait behind them. **`manual` provider** for development (Q21 not approved): request + image / PDF text + prompt are written to a folder outside the repository and the answer is read from a JSON file (README); escalation requests (`LABEL_MANUAL_ESCALATION`, default on) get the high-resolution image and the transcript instruction too.
- **`ocr`**: `skipped` when `ocr_wanted()` is false (`ocr_not_wanted`), when a PDF text layer exists (`pdf_text_layer`) or a current device OCR row exists (`mlkit_device`, made on the phone from the original, Latin + Devanagari: `device_ocr_present`) unless its mean confidence is below `OCR_DEVICE_MIN_CONFIDENCE` (default 0.5; no confidence reported counts as present). Server OCR is therefore for insurer attachments, scans and low-confidence device reads (where insurer attachments are OCR'd is still open). Pluggable engine: `none` (default) completes as `skipped` / `no_ocr_engine_configured`; `http` posts the original at full resolution to the PaddleOCR sidecar (`services/pipeline/ocr-sidecar`, contract in `src/ocr-engine.ts`) and stores one `evidence_ocr` row per page. The sidecar's HTTP contract is tested in a fake-engine mode; **PaddleOCR itself has not been run** (not installed in the development environment).
- **`field_suggest`**: rules (`src/rules.ts`) on the current OCR rows of any engine (PDF text layer, `mlkit_device`, server OCR; rows with text but no blocks are read line by line and their suggestions carry no `block_index`) for the fields the label matched (score ≥ `FIELD_MATCH_MIN_SCORE`) plus the fields of sections that list the file's active categories (so file-name-labelled insurer attachments also get suggestions): Indian registration numbers (incl. BH series), 17-character VIN (no I/O/Q), engine no. after its label, DL numbers (15-character and older formats), policy / claim numbers after their label, dates (day first, and ISO) returned as ISO `yyyy-mm-dd`, amounts after ₹ / Rs / INR, odometer readings. Dates and amounts rank by a hint on the same line (e.g. "DOB" for `driver_dob`). Written by **`record_field_suggestions()`**: pending `text_rule` suggestions of the file replaced, decided ones kept, a decided value not suggested again. `skipped` when OCR is not wanted or there is no OCR text.
- **Costs:** one `model_call` log line per call with tokens and `cost_usd`; **no cost table yet** (6.10).
- **Not built:** the vision second opinion on numbers (below); re-queuing OCR after an office label correction (above, "OCR skip rule"); audio labels (`skipped`).
- **Videos (D74):** a video is labelled from the **poster frame** its phone uploads (the 512 px copy: one JPEG from the middle of the clip). The user turn adds the note that the image is a single frame from the middle of a video (with file name and duration when known); model call `input_source` is `video_frame`; the Sonnet re-check reuses the same frame; no statement transcript and no OCR from frames. Without a frame the job is `skipped` with `no_video_frame` (insurer email videos, older APKs). Recording the frame queues the label job again (database trigger), and a `skipped` label job whose frame arrived while it ran is put back by `complete_processing_job`. Three frames per video are not built.

## OCR skip rule — `ocr_wanted(evidence)`

True for documents, for files without an active label, and for files with an active label whose category has `needs_ocr` (from `ocr:` in `_categories.yaml`; documents by default; also odometer, chassis / engine, timeline and e-Challan photos) or with `needs_detail`. False for withdrawn files. An office correction to such a category makes OCR wanted again; the worker queues it with `enqueue_reprocessing()`.

## Second opinion on numbers

For identifier and amount fields (registration, chassis, engine, DL, policy and claim numbers, amounts, dates), the suggested value comes from OCR text and the field's pattern rule. When the file `needs_detail`, the vision model also reads the field at full resolution:

| OCR rule value vs. vision reading | Suggestion |
|---|---|
| Same | One suggestion, high confidence |
| Different | Both shown to the office; neither pre-selected |
| Only one of them | That value, normal confidence |
| Handwritten (no usable OCR) | Vision reading, marked for checking |

## Worker API (service role only)

```sql
-- claim up to N jobs of the given stages (FOR UPDATE SKIP LOCKED; attempts += 1)
select * from public.claim_processing_jobs(array['ocr','label']::processing_stage[], 10, 'worker-1');

-- finish: done | skipped | failed (failed re-queues with 2^attempts minutes back-off until max_attempts)
select public.complete_processing_job(:job_id, 'done');

-- hand back a claimed job that could not finish (deadline, shutdown; D76): queued now, attempt kept; failed at max_attempts
select public.release_processing_job(:job_id, 'deadline: …');

-- wake the edge runner (trigger + 5-minute pg_cron sweep call it; not executable by API roles)
select private.wake_pipeline();

-- re-run stages with a new pipeline version (e.g. improved labeller) — previous outputs stay
select public.enqueue_reprocessing(array[:evidence_ids], array['label']::processing_stage[], 'v2');

-- one LLM answer for a file, atomically (labels, field matches; optional superseded first answer, D37)
select public.record_llm_labels(:evidence_id, '{"pipeline_version":"v1+esc","model":"anthropic/claude-sonnet-5-5",
    "labels":[{"code":"dl_document","confidence":0.96}],"fields":[{"key":"dl_number","confidence":0.9}],
    "needs_detail":true,"detail_reason":"DL number","description":null}', :superseded_or_null);

-- replace the pending OCR-rule suggestions of a file
select public.record_field_suggestions(:evidence_id, '[{"ocr_id":"…","field_key":"dl_number","value":"MH1220110012345","confidence":0.8,"block_index":3}]');
```

Outputs are written with the service role: `evidence_ocr` rows directly, labels + field matches through `record_llm_labels()`, suggestions through `record_field_suggestions()` (both atomic and idempotent per file).

## Insurer mail analysis (D77)

A second queue next to the per-file stages: `email_analysis_jobs`, one job per (insurer email, case), queued by triggers
when an email is linked to a case (`emails.case_id` set, not internal, not ignored) or an email attachment becomes case
evidence; the runner is woken through `private.wake_pipeline()` when that function exists. The job source
`services/pipeline/src/mail/` (`mailAnalysisSource`, a `JobSource` run by `pipeline-run` next to the evidence stages):

1. `email_analysis_context(job)`: mail (subject, body, received date, sender domain), case status / template, active
   categories, template sections and fields, the checklist items offered for the case (standard and extra), the
   attachment files with their active labels.
2. Plan: files in arrival order, numbered 1..n over the mail; skipped with a reason when the API cannot take them
   (`unsupported_type`, `image_too_large` > 7.5 MB, `pdf_too_large` > 10 MB, later `image_too_large_px` > 8000 px,
   `hash_mismatch`, `not_an_image`, `not_a_pdf`, `download_refused`); calls of at most 20 files and 18 MB
   (`MAIL_MAX_BLOCKS`, `MAIL_CHUNK_MB`). A mail without usable attachments gets one text-only call.
3. Each call: cached system prompt (per template version: categories, fields, checklist keyed C1…, answer format,
   rules), then the mail text (ID numbers removed, D66; cached, identical in every call of the job), then per file a
   line ("label this file" / "already labelled: read for the suggestions only") and the `image` or `document` block,
   then the instruction. Haiku 5.5 (`MAIL_MODEL`), `max_tokens` 16 000 (`MAIL_MAX_OUTPUT_TOKENS`).
4. Answer `{"files":[{n, labels, fields, needs_detail, detail_reason, description}], "suggestions":[{action, reason,
   category, duplicate_of}]}`; parsed strictly (`parseLabelAnswer` per file; only numbers asked for; unknown codes,
   fields and checklist keys dropped; suggestions cleaned, ID numbers removed, deduplicated, ≤ 10).
   **`mail-v3` (2026-12-06, user):** the model is told never to suggest work a standard checklist item already
   covers (it is done anyway); `duplicate_of` is only for extra items the mail gives a reason for. A suggestion still
   marked as a standard item is dropped by the parser (`standardKeys`, problem "suggestion repeats a standard
   checklist item"). Suggestions recorded before stay and show as "Already on the checklist" on `/tasks/new`.
5. `record_email_analysis(job, worker, result)` per call, atomically: labels through `record_llm_labels` for files of
   the call that still have no active label (version `mail-v1`), their per-file label jobs `skipped`
   (`labelled_by_mail_analysis`); suggestions insert-only (deduplicated per job); files sent / skipped; one
   `model_calls` row (feature `mail_analysis`). A record without `usage` notes skips only.
6. `complete_email_analysis_job(job, worker, status)`: `failed` re-queues with 2^attempts minutes back-off until
   `max_attempts` (5); any final status releases the attachments' held label jobs.

**No double model call per file:** while a mail job is queued or running, the queued `label` jobs of its attachments
without an active label have `run_after = 'infinity'` (a BEFORE INSERT trigger holds jobs queued later too), so the
per-file stage never claims them; ocr / field_suggest wait behind them as usual. Labelled by the mail job → skipped;
not labelled (skipped file, unusable answer, final failure) → released (`run_after = now()`).

**Deadline:** a call is started only with `MAIL_MIN_CALL_S` (60 s) left; a call still running at the deadline is
aborted and the job handed back with `release_email_analysis_job` (attempt not charged); files already sent stay done,
so the next run continues with the next call. A running job whose runner died is claimed again after
`MAIL_LEASE_MINUTES` (15).

**Off:** without `ANTHROPIC_API_KEY` (Q21) or with `MAIL_ANALYSIS=off` the source claims nothing: jobs stay queued and
so do their attachments' label jobs (labelling needs the same key). If mail analysis is switched off for good while
labelling runs, `select public.skip_pending_email_analysis()` finishes the queued jobs and releases the files.
Old mails: `select public.enqueue_email_analysis(:email_id)`.

Runner API (service role only): `claim_email_analysis_jobs(limit, worker, lease_minutes)`,
`email_analysis_context(job)`, `record_email_analysis(job, worker, result)`, `release_email_analysis_job(job, worker)`,
`complete_email_analysis_job(job, worker, status, error)`, `mail_analysis_pending(evidence)`,
`enqueue_email_analysis(email)`, `skip_pending_email_analysis(reason)`. Staff: `add_mail_suggestion_to_task`,
`link_mail_suggestions`, `dismiss_mail_suggestion` (docs/12-office-pages).

## Compiled PDFs (D83)

Job source `compiled_pdf` (`services/pipeline/src/compiled-pdf/`), registered in `pipeline-run` before the evidence source (an
operator is waiting). Claims `compiled_pdf_jobs` one at a time while ≥ 30 s are left; reads `compiled_pdf_context`; plans pages
(`planPages`: document categories the original, else the 1024 copy, else the original; JPEG / PNG only; over 25 MB document
originals give way to copies, else final failure `too_large`); downloads 4 at a time from R2 with the read token, checking each
hash (a missing / bad original falls back to its copy; otherwise the page is skipped with a reason); builds the A4 PDF with pdf-lib
(`buildPdf`; deterministic: dates = the request's time, so a retry gives the same hash and key); PUTs it to R2 with a presigned URL
bound to hash / size / type (write token `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`); records it with `record_compiled_pdf`. Off
(jobs stay queued) without the R2 read and write tokens or with `COMPILED_PDF=off`. Final failures: `no_pages`, `too_large`,
`already_on_case`; others retry with back-off (3 attempts). `wake_pipeline()` also wakes the runner for due / running compiled PDF
jobs. Measured in Node (test `compiled-pdf.test.ts`): 30 pages of 1024 px JPEGs (11.3 MB) → 11.4 MB PDF, about 0.3-1.7 s in all,
`buildPdf` 50-350 ms wall / 110-240 ms CPU; well inside the 110 s deadline (edge CPU not measured).

## Data shapes

`evidence_ocr.blocks` — array of `{ "text": "...", "bbox": [x, y, w, h], "conf": 0.0–1.0, "line": n }` in image pixel coordinates (page coordinates for PDFs). The workspace highlights blocks and copies `text` on tap. A new row for the same file and page supersedes the previous one (`is_current`).

**Device OCR path (gap 35, `20261119600000_device_ocr.sql`):** the field phone reads every photo's **original** (≤ 2048 px, D73; earlier APKs read the 1600 px copy) with ML Kit (Latin + Devanagari, bundled) and calls `record_device_ocr()` once the original and its copies are stored: engine `mlkit_device`, page 1, `source_width` = long edge in px of the upright image read (blocks are in those pixels; 1600 from older APKs), `summary` = a short description built on the phone from the operator's tag and the first text lines (applies to the original and both copies). The text is stored as read (D55; earlier rows keep their masked text; `private.mask_aadhaar` is unused upstream). One device row per file (retries return `recorded: false`). If a server row is already current the device row is stored beside it with `is_current = false`; otherwise it is current, and with text and mean confidence ≥ 70 % the queued `ocr` job is `skipped`. A running job is left to the worker, which should also skip a file with a current `mlkit_device` row. Field-originated OCR through any other path (the legacy `ocr` item of `post_thread_message`, late / drain posting, direct inserts) is dropped by a trigger. Details: docs/11 "Device OCR and description".

`evidence_labels` — several active labels per file are allowed (a photo can show both the odometer and the chassis plate). `source` is one of `operator`, `filename_rule`, `text_rule`, `model`, `llm`, `human`.

`field_suggestions` — `field_id` refers to `case_template_fields` of the case's template version; `block_index` points into the current OCR blocks of that file.

## Rules engine (free path)

- File-name rules: `evidence_categories.filename_patterns` (case-insensitive regex). Insurer attachments are named descriptively (e.g. ICICI `Front View(1)_…`, `DRIVING LICENSE(1)_…`, `ECLAIM_MOT…`). **Applied in the database at arrival** (`20261117200000_filename_rule_labels.sql`): an AFTER INSERT trigger on `evidence` for `capture_source = 'email_attachment'` calls `private.apply_filename_labels()`, which inserts active `filename_rule` labels (confidence 0.9, one per matching category, several allowed). The name is normalised first: extension dropped, lower-cased, `(n)` counters removed, split on `_`, tokens carrying identifiers (4+ digits in a row, or 3+ digits in all: timestamps, ids, claim numbers, dates) dropped; patterns are tried against the tokens joined with `_` and with a space. Nothing matches means no label and the file goes the normal way. A human or operator label is never overridden; the call is idempotent; an invalid regex is skipped with a warning and never blocks the insert. When a file is labelled by rule its queued `label` job is set to `skipped`, so the LLM labeller never sees it; OCR still follows `ocr_wanted()`. Field-app files are not touched. `public.backfill_filename_labels(limit)` (service role) labels existing unlabelled email attachments.
- Text rules: `evidence_categories.text_patterns` against OCR text (e.g. "Registration Certificate", "First Information Report", "Discharge Summary").
- Field patterns: per field type and key (e.g. `dl_number` ~ Indian DL format, `chassis_no` ~ 17-character VIN, dates in `dd.mm.yyyy` / `dd-Mon-yyyy`).

## Field matches from the template map (`20261119500000_category_field_map.sql`, gap 26)

Each template version carries a category → field map with scores (`case_template_category_fields`, from `config/templates/maps/*.yaml`, docs/09). The database applies it to every labelled file, so a file labelled by file name, by the operator or by the office has field matches at no per-file cost:

- **When:** an AFTER trigger on `evidence_labels` (insert, and `is_active` changes) recomputes the file's map rows with `private.derive_category_field_matches(evidence)`; the trigger never fails the label write (a warning instead).
- **Rows:** one `evidence_field_matches` row per field, `model = 'category_map'`, `pipeline_version = 'map-v1'`, `category_id` = the category that gave it, `score = map score × label confidence` (confidence null → 1; e.g. a `filename_rule` DL at 0.9 × `dl_number` 0.95 = 0.855). Several labels mapping to one field keep the best. Idempotent (upsert on `(evidence_id, field_id, pipeline_version)`).
- **Which labels count:** active labels of source `operator`, `filename_rule`, `text_rule` and `human` always; labels of source `llm` / `model` **only while the file has no model-produced match** — the map is a fallback for an LLM answer with no fields. When the model's matches arrive (an insert of a non-`category_map` row, trigger `trg_field_matches_model`), the fallback rows built from LLM labels are removed; rows from non-LLM labels stay beside the model's.
- **Corrections:** `set_evidence_labels()` deactivates the old labels and adds human ones; the trigger recomputes, so map rows of removed categories are **deleted** and the new categories' rows added. Map rows are derived data (re-creatable from labels + template), not evidence, so deleting them is safe; the labels themselves stay as history. Rows written by a model are never touched by the map (a correction does not remove the LLM's own field matches; open decision: whether a human correction should also hide them).
- **No template on the case** → no map rows. Cases keep their template version, so a later map change does not alter their matches.
- **Backfill:** `public.backfill_category_field_matches(limit)` (service role) fills files labelled before the map existed (e.g. the filename-labelled ICICI attachments on hosted); call until it returns 0.
- **UI:** the report workspace shows a map-derived best match as "match 86% (from label)"; placement uses the same 0.5 threshold as model matches.

## Feedback loop

- Office corrections go through `set_evidence_labels()`: previous labels are deactivated (kept), human labels added. These rows are the evaluation and training set.
- Suggested values accepted or rejected in the workspace update `field_suggestions.status` (stamped with user and time).
- Measure per label source and category: precision against human corrections; use it to decide where a model or LLM is worth calling.

## Ticks in the field app

`v_evidence_processing.state` per file: `none` (no jobs), `pending`, `processing`, `failed`, `done`. The app shows ✓✓ when every file of the message is `done` (or `none`).

## Operating notes

- Withdrawn evidence still has jobs; workers may skip it (`skipped`).
- Keep engines and versions in `evidence_ocr.engine/engine_version` and `evidence_labels.pipeline_version` so results can be compared.
- Language: ML Kit and PaddleOCR handle printed Latin and Devanagari; handwritten registers are unreliable — the vision model's reading is offered for checking and the workspace falls back to a zoom viewer.
- Data: images go to the labelling provider only as approved by the client (Q21); the bake-off follows the same rule.

## Task intention in the label call (D84, `label-v6`)

`db.getEvidence` also reads the file's task intention (`tasks!evidence_task_id_fkey(intention)`). When there is one, `ask()` appends `intentionInstruction(intention)` (labeller `prompt.ts`) to the user turn after the instruction and the OCR excerpt: a `<task_intention>` block (tags inside neutralised), "a focus, not a limit", and the two extra keys. The system prompt is unchanged (shared cache). `parseLabelAnswer(..., {intention: true})` reads `intention_answered` / `intention_note` (a bad or missing verdict is noted in `error` and dropped, never fails the answer); `record_llm_labels` stores them on the first row (an invalid verdict is dropped there too). Primary and escalation alike; the superseded first answer keeps its own. Log field `intention` = verdict or `none` (no text). Files without a task (insurer mail) or without an intention: request identical to `label-v5`.

**Token cost per file** (Haiku, estimate): without an intention, unchanged. With one: about 230 tokens for the fixed suffix text plus the intention itself (about 1 token per 4 characters: a 300-character intention is about 75 tokens), all uncached input, and about 40-80 output tokens for the verdict and note. At Haiku 5.5 prices that is roughly $0.0005 more per labelled file.
