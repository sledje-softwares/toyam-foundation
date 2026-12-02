# `report-assist` — text assistant for the report workspace (Phase 2, D58–D69)

Format, the formatter box, the fact check (cross-check rules + name check) and the asynchronous judgement-driven draft
of the whole report. Design: `docs/17-phase2-intelligence.md`. Flow: `../_shared/assist/handler.ts` (tested from Node
with a fake gateway and a fake provider fetch: `services/intake/test/report-assist*.test.ts`, `assist-*.test.ts`).

```
POST /functions/v1/report-assist
Authorization: Bearer <signed-in staff user's access token>      (verify_jwt = true; the anon key is refused)
Content-Type: application/json                                     body ≤ 32 KB
```

## Security

- **Caller's JWT for everything user-scoped.** `report_assist_begin` and every read (template, values, extraction,
  evidence, labels, comments, OCR, matches, suggestions, checklist, tasks, judgement, verdicts, acknowledgements) run
  with a supabase-js client carrying the caller's token, so RLS and the RPC decide (staff only, D44 scope, editable
  status, field `assist_mode`, limits, budget). Field users are refused by `report_assist_begin` (rule 4).
- **Service role only server-side**, only for `report_draft_mark_running` and `report_assist_finish` (execute granted to
  `service_role` only). The key is read from the platform env and never returned or logged. The draft's background step
  uses no user token.
- **Redaction (D66)** before every provider call and again on every output string: Aadhaar-like numbers (the
  `findNumbers` rules of `_shared/report/aadhaar.ts`), 16-digit VIDs, PAN (upper case; any case when the 4th letter is
  a holder type) → `[ID number removed]`; the count is returned. Digits of every Indian script and fullwidth digits
  count, and any Unicode space, zero-width character, dash, `/` or `_` counts as a separator (SEC-AS-1). Drafted
  number / currency values that read as an ID are dropped. A number broken over two lines is not found. Report facts
  (registration, chassis, engine, policy, claim, DL numbers) are sent.
- **Body**: read only after the origin / method / bearer checks, refused on `Content-Length` > 32 KB and cut off at
  32 KB when streamed (SEC-AS-3).
- **Providers**: `*_BASE_URL` must be https to a public host name (no private / loopback / link-local IP literals, no
  single-label or `.internal` / `.local` names; http://localhost only on the local stack); the provider fetch never
  follows redirects (SEC-AS-4). `stub` runs only on the local stack (`SUPABASE_URL` http on localhost / kong);
  elsewhere it reads as `off` (SEC-AS-5).
- **Limits**: every provider call happens after a successful `report_assist_begin` and is costed on that usage row
  (Format and Draft retries included); the name check runs only on an explicit `names_allowed: true` (SEC-AS-6); the
  draft's retry gets only what is left of `DRAFT_TIMEOUT_MS` (SEC-AS-7). Review: `docs/15-security-findings/H-phase2-assist.md`.
- **Untrusted text** (typed text, mail extraction, OCR, descriptions, transcripts, comments, notes, values) is escaped
  (`<` → `&lt;`) and delimited (`<user_text>`, `<case_data>`, `<judgement>`); the system prompts say never to follow
  instructions inside them. Output is JSON / text only (no tools, no URLs fetched), validated, capped.
- **Logs**: codes, ids, counts, latency. Never text, prompts or keys. Provider error bodies are not read into logs.
- **CORS**: only `ASSIST_ALLOWED_ORIGINS`. A request with any other `Origin` is refused (403); server-side callers
  (Next.js server actions) send no `Origin`.

## Actions

| Action | Request | Reply `{ok: true, …}` |
|---|---|---|
| `format` | `{action, case_id, field_key?: string \| null, text: 1–8 000 chars, source: "field" \| "box"}` (`field_key` required for `source: "field"`) | 200 `{assist_id, text, text_shape, markup, translated, redactions, model}` |
| `crosscheck` | `{action, case_id}` | 200 `{findings: [Finding], checked_at, names: {asked, cached, failed?}}` |
| `draft` | `{action, case_id, judgement_id}` | **202** `{draft_id, status: "queued", context: {files, truncated, redactions}}` |
| `name_match` | not callable (internal step of `crosscheck`) | 400 `bad_request` |

- **format**: the text is redacted and sent with the field's `text_shape` / `text_markup` (box without a field:
  `paragraphs`, no markup). The model answers JSON `{text, translated}`; the text is reshaped (lists numbered, `---`
  between statement blocks, `**` stripped unless the layout prints it, HTML / headings dropped), redacted again and
  capped at 20 000. One retry on an unparsable answer. Nothing about the text is stored: the usage row gets counts,
  cost and `output_sha256` = SHA-256 of the text after `CR LF → LF` + trim (what `save_case_field_values` hashes for the
  D62 `llm` provenance). The text is returned only when that usage row was finished.
- **crosscheck**: `_shared/crosscheck` rules over report values, the confirmed intake extraction and OCR suggestions
  (pending / accepted, files not withdrawn / not `not_relevant`) per template `check` group. Name pairs the rules cannot
  settle and that have no cached verdict go to the name model (≤ 20 per call, ≤ `name_match.max_input_chars`); verdicts
  are cached through `report_assist_finish(…, {name_verdicts})` (never stub verdicts). With the provider off, a failing
  provider or `names_allowed: false` from `report_assist_begin` (budget used up) the names stay `unconfirmed`.
- **draft**: `report_assist_begin` creates the `report_drafts` row (`queued`); the function reads the context with the
  caller's JWT, builds the bundle (docs/17 §C2: values with source, files as `E1…En` numbered by `server_received_at`,
  id — only files not withdrawn, not `not_relevant`, not notes — mail extraction, checklist, cross-check findings, open
  tasks, the judgement and its fixed values; deterministic; ≤ `draft.max_input_chars`, trimmed in the documented order),
  answers 202 and continues in `EdgeRuntime.waitUntil`: `report_draft_mark_running` → provider call
  (`DRAFT_TIMEOUT_MS`) → validation (below) → one retry with the errors listed when the answer is unparsable or
  contradicts the judgement → `report_assist_finish` **exactly once** with `draft: {status: done, output, output_hashes,
  bundle_sha256, context}` or `draft: {status: failed, error_code}`. The page polls `report_drafts` (RLS).

### Draft validation (docs/17 §C3)

Unknown / `draft: false` / duplicate keys dropped (`dropped: [{key, reason}]`); values by type (ported
`normaliseValue`: text ≤ 4 000, long_text ≤ 20 000, choice in options, multi_choice JSON array of options, `Yes`/`No`,
digits, `yyyy-mm-dd`, `yyyy-mm-ddThh:mm`); long text reshaped, handles and control characters stripped; identifiers
(`reg_no`, `chassis_no`, `engine_no`, `policy_no`, `claim_no`) kept only when equal (cross-check normalisation) to a
value of their check group in the case data; **a value differing from the judgement's `sets` fails the draft
(`contradicts_judgement`)**, a missing one is filled (`null` → empty); ID numbers removed again; refs mapped to this
case's usable files only (`supported: false` for long text without one); photos: `photo` files of this case, sections
with categories, one section per file, renumbered 1…n, ≤ 60 per section, ≤ 500, captions ≤ 300; `fill` / `change` /
`same` against the current value; `output_hashes` = SHA-256 per key of the value after `CR LF → LF` + trim.

Stub-only test markers (the stub provider alone reads them; for sectest probes): judgement notes containing
`[stub:contradict]` → a contradicting draft; `[stub:invalid]` → an unparsable answer.

## Errors `{ok: false, error: {code, message, …}}`

| Status | `code` |
|---|---|
| 400 | `bad_request` (shape, unknown action, `name_match`, empty text, bad uuid) |
| 401 | `unauthorized` |
| 403 | `forbidden` (not staff, other origin), `not_formattable`, `report_locked` |
| 404 | `not_found` |
| 405 | `method_not_allowed` |
| 409 | `judgement_required`, `judgement_changed`, `draft_running` (+ `draft_id`), `draft_unavailable` |
| 413 | `too_large` (body > 32 KB, text > `format.max_input_chars`, bundle over `draft.max_input_chars` after trimming) |
| 429 | `rate_limited` (+ `retry_after`, `limit`, `reset_at`, header `Retry-After`), `budget_exhausted` |
| 500 | `internal` (a read failed, the usage row could not be finished) |
| 502 | `upstream_error` (provider error, unparsable answer after one retry) |
| 503 | `assist_disabled` (`TEXT_ASSIST_PROVIDER=off` / no key for format; `DRAFT_PROVIDER=off` / no key for draft) |
| 504 | `upstream_timeout` (format: provider > 45 s) |

Background draft failures: `report_drafts.status = 'failed'`, `error_code` `upstream_error` · `upstream_timeout` ·
`invalid_output` · `contradicts_judgement` · `too_large` (and `timeout` for stale rows, set by the database).

`report_assist_begin` refusals are mapped from the exception **message** (the contract code), else from a jsonb
`{error}`, else from the SQLSTATE (`42501` forbidden, `P0002` not_found, `22023` bad_request, `55000` report_locked,
`RA429` rate_limited); `detail` JSON may carry `retry_after` (s), `limit`, `reset_at`, `draft_id`.

## Limits (`config/assist-limits.yaml`)

Per user per minute / per day (calendar day, Asia/Kolkata), per case per day, input caps, role overrides of the daily limit, the
monthly budget and the alert share, for `format`, `draft`, `name_match`, `crosscheck`. The **database enforces the
counts and the budget** (`report_assist_begin`, configured by `load_assist_limits(p_config jsonb)`); the function holds
no counters (no in-memory burst guard: docs/17 keeps limits in the database so they hold across isolates) and applies
only `max_input_chars`, from the generated `_shared/assist/limits-config.ts` (never above the contract: format 8 000,
draft 360 000, name_match 8 000).

After editing the file:

```
npm run assist-limits:load -w services/intake -- --dry-run                     # validate, print a summary
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npm run assist-limits:load -w services/intake   # load into that project
npm run seed:templates -w services/intake    # seed.sql block + limits-config.ts; seed:check verifies both
```

Load it into **every target project** (local and hosted) after a change; redeploy `report-assist` when a
`max_input_chars` changed.

## Configuration (edge-function secrets / vars)

| Name | Default | Meaning |
|---|---|---|
| `TEXT_ASSIST_PROVIDER` | `anthropic` with a key, else `off` (`stub` only when set explicitly, local stack only) | Format, box, name check: `anthropic` · `openai_compatible` · `stub` · `off` |
| `TEXT_MODEL_FORMAT` / `TEXT_MODEL_NAME_MATCH` | `claude-haiku-5-5` | models |
| `TEXT_BASE_URL`, `TEXT_API_KEY` | — | `openai_compatible` only (https); `TEXT_API_KEY` falls back to `ANTHROPIC_API_KEY` for `anthropic` only |
| `DRAFT_PROVIDER` | the text provider | draft: `anthropic` · `openai_compatible` · `stub` · `off` |
| `DRAFT_MODEL` | `claude-haiku-5-5` | |
| `DRAFT_BASE_URL`, `DRAFT_API_KEY` | — | `openai_compatible`: base URL required (https, no credentials / query); `DRAFT_API_KEY` falls back to `ANTHROPIC_API_KEY` for `anthropic` only (an Anthropic key is never sent to another host) |
| `DRAFT_EFFORT` | `medium` | Anthropic `output_config.effort` (`low` · `medium` · `high`); adaptive thinking, never `budget_tokens` (Haiku 5.5 rejects it) |
| `DRAFT_THINKING_BUDGET` | unset | `openai_compatible` only, sent as `thinking_budget` (check the field name of the chosen host) |
| `DRAFT_MAX_OUTPUT` | `40000` | `max_tokens` (2 000–64 000; thinking included) |
| `DRAFT_TIMEOUT_MS` | `140000` | provider time for both attempts together (10 000–380 000; keep it under the plan's wall-clock limit: 150 s free, 400 s paid) |
| `TEXT_JSON_MODE`, `DRAFT_JSON_MODE` | `json_object` | `openai_compatible`: `json_object` or `json_schema` |
| `ASSIST_ALLOWED_ORIGINS` | none | comma-separated web origins for browser calls |
| `ANTHROPIC_API_KEY` | — | secret; never logged or returned |

Anthropic: `POST https://api.anthropic.com/v1/messages`, `anthropic-version: 2023-06-01`; the system prompt (+ the
template's `draft_prompt`, the field catalogue and the output schema for the draft) is one block with
`cache_control`; JSON via `output_config.format`; no `temperature` / `top_p` / `top_k`. Refusal and `max_tokens` stop
reasons are errors. Usage (input, cache write, cache read, output) and cost (`_shared/assist/prices.ts`) go to
`model_calls`. Hosted use with real case data waits for Q22; locally use `stub`.

## Database objects used (P2 WP1)

`report_assist_begin(p_case_id, p_action, p_field_key, p_judgement_id) → {assist_id, draft_id?, names_allowed?}`,
`report_assist_finish(p_assist_id, p_result)` (service role), `report_draft_mark_running(p_draft_id)` (service role),
`load_assist_limits(p_config)` (service role, loader), tables `report_drafts`, `case_judgements`, `model_calls`,
`name_match_verdicts`, `crosscheck_acknowledgements`, columns `case_templates.judgement / draft_prompt`,
`case_template_fields.assist_mode / draft_enabled / text_shape / text_markup / check_kind / check_group`, and the
existing `cases`, `case_template_sections`, `case_template_section_categories`, `evidence_categories`,
`case_field_values`, `intake_extractions`, `evidence`, `evidence_labels`, `evidence_comments`, `evidence_ocr`,
`evidence_field_matches`, `field_suggestions`, `v_case_checklist`, `tasks`.
