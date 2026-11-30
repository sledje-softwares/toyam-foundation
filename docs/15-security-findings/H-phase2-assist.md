# Security review H: Phase 2 text assistant (2026-11-30, P2 WP7b)

Scope: edge function `report-assist` (`supabase/functions/report-assist/index.ts`), the shared code in
`supabase/functions/_shared/assist/*` (adapters anthropic / openai_compatible / stub / off, config, redaction, prompts,
bundle, draft validation, limits), `_shared/crosscheck/*` (read only), `config/assist-limits.yaml` with its loader
(`services/intake/src/assist-limits.ts`, `services/intake/scripts/load-assist-limits.ts`) and the tests
`services/intake/test/assist-*.test.ts`, `report-assist.test.ts`. The database side (`report_assist_begin`,
`report_assist_finish`, `report_drafts`, RLS) was read where the function relies on it but is not part of this review.

Method: code read with the audit-context-building, sharp-edges, insecure-defaults and variant-analysis checklists;
handler tests with a fake gateway and a fake provider fetch; a differential run of the old and new redaction on the
same inputs; Semgrep (`p/typescript`, `p/secrets`) on the 28 files in scope (0 results). Everything in this round was
fixed locally with tests (`services/intake/test/assist-sec.test.ts`, one `describe` per ID). Nothing was deployed and
hosted was not touched.

## Findings

| ID | Sev | Finding | Fix | Test |
|---|---|---|---|---|
| SEC-AS-1 | Medium | **Redaction missed common ways of writing an ID number** (D66, rule 7). The Aadhaar / VID separators were only space, `-` and `.`. These forms reached the provider unredacted: no-break or thin spaces (which PDF and OCR text often contain), zero-width characters, soft hyphens, en dashes, `/`, `_`, and tabs. Digits in Gujarati, Bengali, Tamil and the other Indian scripts were missed, and so were fullwidth digits (only Devanagari was read). A VID with spaced dashes was missed, as were a lower-case PAN (`abcpe1234f`) and a PAN in fullwidth letters. Grouped digits glued to a letter (`no.x2345 6789 0123`) were also kept, because the chassis rule applied to them. All of these were confirmed by running the old and new code on the same inputs. | `redact.ts`: numbers are searched in a same-length folded copy of the line (`foldForIds`: Indian-script / Arabic-Indic / fullwidth digits → ASCII, every Unicode space / zero-width / soft hyphen → space, dashes, minus, `/`, `_`, `\` → `-`, fullwidth letters → ASCII). The spans found are replaced in the original. A PAN is matched in any case when its 4th letter is a holder type (P C H F A T B L J G). The chassis exception covers plain digit runs only. | `assist-sec` SEC-AS-1 (14 forms + VID + PAN + kept facts + glued) |
| SEC-AS-2 | Low | **The draft output could carry free text past validation.** For an unknown field, `dropped[].key` stored up to 80 characters of the model's `key` string, unredacted and with control characters. Anything could go there, including an ID number or bidi text, and it was stored in `report_drafts.output` and shown to staff. A `number` / `currency` value is digits only, so redaction never changed it, and a 12-digit Aadhaar number was accepted as an "odometer". `key in sets` also read `Object.prototype` members. | `draft-validate.ts`: a key is echoed only if it matches `^[a-z][a-z0-9_]{0,79}$` (otherwise `''`). Number / currency values that read as an ID are dropped (`reads as an ID number`). `hasOwnProperty` is used for `sets` (and in the stub). | SEC-AS-2 |
| SEC-AS-3 | Low | **The body was read whole before any check.** `index.ts` ran `await req.text()` before the origin, method and bearer checks, and the 32 KB cap applied only after the whole body was in memory. An unauthenticated caller could make the isolate buffer bodies of any size, chunked or not, up to the platform limit. | `handler.ts readBodyCapped()`: a `Content-Length` over 32 KB is refused without reading, and a stream is cancelled at 32 KB. The handler calls the lazy reader only after the CORS, method and `userBearer` checks. | SEC-AS-3 |
| SEC-AS-4 | Low | **SSRF and key forwarding through the provider base URL.** `cleanBaseUrl` accepted https to any host: private, loopback, link-local or metadata IP literals (`169.254.169.254`, `10.x`, `[::1]`, `0x7f000001`), single-label docker names (`kong`, `db`) and `*.internal`. It also accepted `http://localhost` on a hosted project. The provider fetch followed redirects, so a 30x could send the bearer / `x-api-key` header to a different host. The base URL is a secret set by an admin, so the attacker would be a misconfiguration or a compromised provider. | `config.ts`: https only to a public host name (`internalHost()`), and http://localhost only when `isLocalStack()`. `provider.ts timedFetch`: `redirect: 'error'`. | SEC-AS-4 |
| SEC-AS-5 | Low | **The stub provider could run on hosted.** With `TEXT_ASSIST_PROVIDER=stub` or `DRAFT_PROVIDER=stub` on a hosted project, the stub's echoed text would be saved as AI text (D62 provenance `llm`), and the `[stub:contradict]` / `[stub:invalid]` test markers would be live. **Decision:** the stub runs only on the local stack. | `config.ts`: `stub` counts only when `SUPABASE_URL` is http on localhost / 127.0.0.1 / kong / host.docker.internal. Otherwise it reads as `off` (`disabled: 'stub is for the local stack only'`, so it answers 503 `assist_disabled`). Without `SUPABASE_URL` the check fails closed. | SEC-AS-5 |
| SEC-AS-6 | Low | **The name-check permission failed open.** `crosscheck` called the name model unless `report_assist_begin` returned `names_allowed: false` exactly. A missing key, `null` or a string would allow the call past the name_match limits and the budget. Today the RPC always sets the key, so this is defence in depth. | `handler.ts`: the call is made only on an explicit `names_allowed === true`. | SEC-AS-6 |
| SEC-AS-7 | Low | **A draft retry could outlive the isolate, so its cost went unrecorded.** The retry on invalid or contradicting output got a fresh `DRAFT_TIMEOUT_MS` (140 s by default), so the two attempts could take up to 280 s, past the 150 s wall clock on the free plan. The isolate would then be stopped before `report_assist_finish`, and the paid provider call(s) would never reach `model_calls.cost_usd`, so the monthly budget would undercount. The draft row is released after 10 minutes, but the usage row stays unfinished. | `draft.ts runDraft`: both attempts share `DRAFT_TIMEOUT_MS`. The retry gets only what the first attempt left, and is skipped below `min(20 s, timeout / 4)`. README: keep `DRAFT_TIMEOUT_MS` under the plan's wall clock. | SEC-AS-7 |
| SEC-AS-8 | Low | **CPU on large cases (DoS / timeouts).** (a) The bundle redacted each OCR, transcript, description, comment and note string at full length, then clipped it, up to 4 times (once per trim level). One multi-MB OCR text cost seconds of CPU. (b) `buildFiles` filtered every label, comment, OCR and match row once per file (2 000 files × 8 000 labels). (c) The cross-check compares every pair of a group's values, hashing each unsettled name pair. Suggestions come from files anyone on the case can upload (up to 2 000 rows), so a group could produce millions of pairs. | (a) `bundle.ts`: clip to `max + 64` → redact → clip to `max`. The margin is longer than any ID number, so a number cut at the margin lies wholly beyond `max`. (b) `context.ts`: rows are grouped by file once. (c) `checks.ts`: identical OCR values of a field count once, at most `MAX_OCR_VALUES_PER_GROUP = 24` per group. | SEC-AS-8 (3 MB texts, 2 000 × 8 000 rows, 2 000 suggestions) |

## Checked and holding

- **Auth.** `verify_jwt = true`. `userBearer()` refuses the anon or publishable key before anything else. `auth.getUser` checks the token. `report_assist_begin` and every read run with a supabase-js client that carries the caller's JWT (RLS, staff, D44 scope, status, `assist_mode`, limits, budget). The service-role client is used only for `report_draft_mark_running` and `report_assist_finish`, and it is never returned or logged. Field users are refused by `report_assist_begin` (rule 4): probe P1.
- **Every provider call has a successful begin.** Format makes up to 2 calls and the draft up to 2 calls. The crosscheck name check makes 1 call, ≤ 20 pairs and ≤ `name_match.max_input_chars`, only when `names_allowed`. Every call happens after `report_assist_begin` and is summed (tokens and cost) on that call's single usage row. `name_match` is not callable on its own (400). Every path after begin finishes the usage row exactly once: early failures, read errors, provider errors, invalid output, a mark-running failure, and a background throw (`finishDraft` guard).
- **Input caps.** `format.max_input_chars` is checked on the raw text before redaction and before begin (413). Names are clipped to 200 characters each and to the call cap. The draft bundle is capped after the documented trims (`too_large`). The body is capped at 32 KB (now while streaming).
- **Prompt injection.** Every untrusted string (text, values, extraction, OCR, descriptions, transcripts, comments, task titles, checklist, findings, judgement notes) is redacted, then `<` `>` `&` are escaped inside `<user_text>`, `<case_data>` and `<judgement>`, so `</user_text>` in user text cannot close the block (existing test). The output is JSON only. Format reads `text` and `translated` only. Names read known ids and enum verdicts only. In the draft, keys are checked against the template's drafted fields, values against the types and options, and identifiers against the case data. A value that differs from `judgement.sets` fails the draft server-side (`contradicts_judgement`, also after the retry). Refs and photos resolve only through the bundle's handles, which are files of this case that are not withdrawn, not `not_relevant` and not notes (probe P4).
- **Keys and errors.** Provider error bodies are never read into logs or replies. Replies carry fixed messages and allow-listed extras (`limit`, `reset_at`, `retry_after`, `draft_id`). Logs carry codes, ids, counts and latency only, and `describeConfig` prints no key. `model_calls` gets counts, cost and hashes only. An Anthropic key never goes to an openai_compatible host.
- **CORS.** Only `ASSIST_ALLOWED_ORIGINS` (exact match, trailing slash ignored). Any other `Origin`, including `null`, gets 403. Server-side callers send no Origin, and CORS is not the auth boundary.
- **Redaction of outputs.** Format text, name reasons, draft text / long_text, notes, captions and gaps are redacted again. Choice, multi_choice, boolean, date and datetime values are constrained by type, and number / currency are now checked (SEC-AS-2).
- **Limits file and loader.** The YAML is validated (unknown keys refused, ceilings enforced) in the loader and again in `load_assist_limits`. The loader needs the service-role key from the environment and prints the server's reply only to the operator's terminal.
- **Semgrep** `p/typescript` + `p/secrets`: 0 results on the 28 files.

## Residual risks and notes (not fixed)

- **Numbers broken over two lines** ("2345 6789\n0123") are not found. Joining lines would also remove columns of 4-digit amounts in OCR text. The same goes for digit-by-digit spacing in model output ("2 3 4 5 …").
- **A public host name that resolves to a private address** passes `cleanBaseUrl`. Without resolving DNS this cannot be checked, but redirects are refused.
- **Name verdicts are cached per case and pair.** A crafted name in OCR could steer the model to "same". The verdict is advisory (the badge reads "name check says…"), and the office can acknowledge or recheck.
- **name_match counting (DB).** `assist_limit_state` counts a crosscheck row as a name call only once it is finished with input tokens. Parallel crosschecks in flight are not counted against `name_match` until they finish. The crosscheck per-minute limit (10) bounds this.
- **Lookalike brackets** (`＜/case_data＞`) are not escaped. The delimiters are the ASCII tags only, and the system prompt treats everything inside them as data.
- **Isolate stop during the first draft attempt.** If `DRAFT_TIMEOUT_MS` is set near the plan's wall clock, the usage row of a stopped isolate stays unfinished and its cost is uncounted. Keep the default (140 s) on the free plan.

## Probes (`services/sectest/19-report-assist.mjs`)

`TARGET=local` (default) needs `supabase functions serve` with `TEXT_ASSIST_PROVIDER=stub`. With `TARGET=hosted` only
the read-only probes run.

| Probe | Expectation |
|---|---|
| P1 | field user (field1 on INV-7, where they hold a task): 403 `forbidden` for format / crosscheck / draft; anon key as bearer: 401 |
| P2 | office out of scope (Uma on Neel's INV-6): 403 / 404 for every action |
| P3 | judgement notes with `[stub:contradict]` → draft `failed`, `contradicts_judgement` (local) |
| P4 | a stub draft's refs and photos are all usable files of the same case (local) |
| P5 | format text > 8 000 → 413; body > 32 KB → 413; chunked body > 32 KB → 413 |
| P6 | 21+ formats in a minute → 429 `rate_limited` + numeric `Retry-After` + `limit` (local) |
| P7 | budget 0.01 USD + one usage row finished at 0.02 USD (service role) → 429 `budget_exhausted`; crosscheck still answers without the name check; the YAML is reloaded afterwards (local) |

**Not run in this round:** `report-assist` was not being served on the local stack (the gateway answered 503 "name
resolution failed"), and a second `functions serve` was not started. The probes are syntax-checked and ready to run.

## Tests

`services/intake/test/assist-sec.test.ts`: 36 tests, all passing (intake suite 724 pass + 1 todo, was 688). Before its fix, each test failed or (for SEC-AS-8)
took seconds. The existing stub configurations in `assist-adapters.test.ts` and `report-assist.test.ts` now set a local
`SUPABASE_URL`, and the fake gateway's crosscheck begin returns `names_allowed: true`.
