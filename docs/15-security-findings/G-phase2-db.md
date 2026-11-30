# G — Phase 2 database (2026-11-30)

Agent WP7a. Scope: migrations `20261130000000_template_field_assist` … `20261130600000_report_photo_choices`
(template assist attributes, `model_calls` / `assist_limits` / `load_assist_limits` / `report_assist_begin` /
`report_assist_finish`, `save_case_field_values(…, p_assist)` + 3-argument wrapper, cross-check tables +
`acknowledge_crosscheck`, `case_judgements` + `record_case_judgement`, `report_drafts` + `report_draft_mark_running`,
`report_photo_choices` + `set_report_photo_choices` + `prepare_report_version`) and their pgTAP 43–49.
Method: catalog sweep on the local stack (definer functions, `proconfig`, function / table ACLs incl. default
privileges, policies, realtime publication), reading every function against CLAUDE.md rules 2/4/5/6 and docs/17
(D62–D69), probes as each role inside rolled-back transactions, a two-session concurrency test, EXPLAIN ANALYZE of
the limit / budget queries on 200 000 synthetic `model_calls` rows (rolled back). Fixes in
`supabase/migrations/20261130800000_p2_sec_db_fixes.sql`, negative tests in `supabase/tests/50_p2_sec_db.test.sql`
(73 assertions). Nothing on hosted was touched.

## Findings

| ID | Sev | Finding | Fix | Test (50) |
|---|---|---|---|---|
| SEC-P2DB-1 | Low | `report_assist_finish` (draft) trusted the edge function on two points: `output.fields[].value` was never compared with `output_hashes` (the office could be shown one text while provenance accepted another as unedited AI text), and the rule-5 check of the judgement's fixed values ran on hashes of **string** values only, so a `multi_choice` value contradicting `sets` (e.g. `["a"]` for `["a","b"]`) was stored as `done`. Service-role input, so defence in depth for rule 5 / D62. | Every output field needs a unique key, a text value and the hash of that value; `sets` are compared with the output values (lists as sets, any order; `''` = empty list) via `private.judgement_value_matches`, falling back to the hash for a fixed field without an output entry; `context` capped at 20 000 chars. | 38–46 |
| SEC-P2DB-2 | Low | `set_report_photo_choices(…, p_draft_id)` accepted any `done` draft of the case as the source, whatever photos were sent, and also after the output was purged: hand-picked photos could be recorded as the AI photo plan (provenance forgery, audit `REPORT_PHOTOS_CHOSEN.draft_id`). | With a draft id: output must still be kept (< 14 days, not purged; else `Draft is out of date`) and every photo must be in that draft's plan **for that section** (positions / captions may change). Test 49 fixture updated so its draft carries the plan it accepts. | 48–54 |
| SEC-P2DB-3 | Low | `report_assist_begin` serialises calls **per user** (advisory lock; verified with two sessions: the second call of the same user blocks, another user's call does not). The **per-case** daily limit was therefore not serialised across users: two users of one case could pass `per_case_per_day` together. Draft was safe (per-case draft lock + one active draft per case); `format` / `crosscheck` / `name_match` with a configured `per_case_per_day` were not (none configured today). | `private.assist_limit_check` takes `report_assist_case:<action>:<case>` when the action has `per_case_per_day`. Lock order is always user → draft case → action case, so no deadlock. | 18, 20 |
| SEC-P2DB-4 | Low | D66 retention: draft outputs (case facts) were cleared after 14 days only inside `report_assist_begin('draft')`. Without a new draft anywhere, old outputs stayed readable by staff indefinitely. | `private.purge_report_draft_outputs()` runs on **every** assist call (crosscheck runs whenever a report workspace opens). A scheduled purge (pg_cron or the pipeline worker) is still recommended when one exists. | 53 |
| SEC-P2DB-5 | Low | Supabase default privileges left `service_role` with INSERT / UPDATE / DELETE / **TRUNCATE** on `case_judgements`, `crosscheck_acknowledgements`, `name_match_verdicts`, `report_drafts`, `report_photo_choices` and DELETE / TRUNCATE on `model_calls`. TRUNCATE skips the append-only row guards (variant of SEC-DB-6 for the service key). The edge function only calls RPCs. | Revoked; `service_role` keeps SELECT (and INSERT / UPDATE on `model_calls` for the pipeline, 6.10). | 5, 6 |
| SEC-P2DB-6 | Low | No volume bound on the append-only office writes `record_case_judgement` (notes ≤ 4 000) and `acknowledge_crosscheck` (note ≤ 500): unbounded rows / audit rows per case, and each judgement invalidates drafts. | Caps per case per India day in the insert guards (every path counts): 50 judgements, 200 acknowledgements; `55000` with a sentence for people (shown by `mapDbError`). | 57–64 |
| SEC-P2DB-7 | Info | Monthly budget hard stop counts finished calls only; calls in flight (and `crosscheck` rows before their tokens are recorded, for the name-check limit) are not counted, so concurrent calls can overshoot by about (calls in flight × cost per call), i.e. cents (draft ≈ 0.007 USD). | Accepted. | — |
| SEC-P2DB-8 | Info | The budget sum scans the month's `model_calls` by `created_at` (148 ms at 85 000 rows / month; expected volume is ~10 000). The per-user / per-case / per-minute counts use `ix_model_calls_user` / `ix_model_calls_case` (< 0.5 ms). | Accepted; when the pipeline writes `label` rows (6.10), add a partial index `(created_at) include (cost_usd) where feature <> 'label'`. | — |
| SEC-P2DB-9 | Info | `report_assist_begin` is callable directly through PostgREST (by design: the edge function uses the caller's JWT). A direct call creates a row that is never finished: it only uses the caller's own quota, and for `draft` a queued row that blocks drafting of that case for 2 minutes and counts toward the case's daily draft limit — only for users who already manage the case. | Accepted. | — |
| SEC-P2DB-10 | Info | Normalisation differs slightly: the edge function trims with JS `trim()` (all Unicode spaces), the database with `btrim(' \t\r\n')`. Leading / trailing NBSP etc. in an accepted value make it count as edited (`source = 'office'`) — fails safe. | Accepted. | — |

## Held up (tested, no finding)

- Every Phase 2 security-definer function pins `search_path = ''`; none is executable by anon or PUBLIC; `report_assist_finish`, `report_draft_mark_running`, `load_assist_limits` are service-role only; private helpers are closed to `authenticated` (only the pure `judgement_value_error` is granted, for the invoker `load_case_template`). (50: 1–4)
- No direct writes for `authenticated` on any Phase 2 table; anon holds nothing; none of the tables is in the realtime publication. (7, 8)
- Caller checks read `auth.uid()` / `private.can_manage_case` / `is_staff()` (all require `is_active`), never `current_user`. An office user out of scope gets `not_found` from `report_assist_begin` for **every** action (format with / without field, crosscheck, name_match, draft with the right judgement id), and is refused by `record_case_judgement`, `acknowledge_crosscheck`, `set_report_photo_choices`; RLS returns no judgement, draft, choice or acknowledgement row. Field users (even with a task on the case) are refused by every Phase 2 RPC and read no Phase 2 row (rule 4). (23–33, 55)
- Limits: rows are inserted with server time and can be neither deleted nor changed by any client; failed calls count; role overrides apply; the day starts at midnight India time; per-user calls are serialised (two-session test). (15–21)
- Provenance: a format id works only for its own user, case and field and only once finished with a hash; a draft id only for its case, `done`, not purged, < 14 days, with a hash for the key and the case's **latest** judgement; refs are copied from the stored row. (9–14; 45/48 tests)
- `report_assist_finish` validates counts, cost, evidence ids (files of the call's case), name verdicts (≤ 20, verdict values, reason ≤ 200), once per call; `load_assist_limits` validates even though only the service role can call it. (65–73)
- Append-only / set-once guards hold for the table owner (judgements, acknowledgements, verdicts, finished drafts / usage rows). (63, 64; 47/48)
- Audit rows carry ids, keys and counts only: no judgement notes, acknowledgement notes or values. (35, 36)
- `prepare_report_version`: chosen photos are re-checked at read time (photo of this case, not withdrawn, not `not_relevant`, section of the template); scope via `private.report_generation_case`; `create_report_version` re-validates the photos it is given. No cross-case leak.
- Size bounds: `p_values` ≤ 300 keys × 20 000 chars, `p_assist` ≤ 300, `p_photos` ≤ 60 entries with checked keys / captions, notes ≤ 4 000 / 500, draft output ≤ 2 MB (service role), limits config service role only.

## Notes for the user

- `supabase test db` on the shared local stack: `49_report_photo_choices` [11]/[12] ("every seeded case has no choices") fail while seeded case INV-2026-000008 carries photo choices made during another agent's browser check; with those rows removed in the test transaction all 52 pass. A `db reset` clears them.
- No `db reset` was run. Migration applied with `migration up`; hosted not touched.
