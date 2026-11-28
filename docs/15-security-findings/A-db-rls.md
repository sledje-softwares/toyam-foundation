# A — database / RLS negative testing (2026-11-28)

Agent A. Scope: RLS policies, storage policies, security-definer functions, guards and grants of the local
stack (all migrations through `20261128400000`). Method: catalog sweep (policies, grants, definer functions,
views), probes as every role inside rolled-back transactions, then negative pgTAP tests. Each candidate
was traced to the deciding policy / function and tried for a refutation; only what survived is listed.
Real gaps are kept in the tests as pgTAP `todo('SEC-DB-n: …')` so the suite stays green and the TODO
starts passing once fixed. No production code or migration was changed.

## Findings

| ID | Sev | Claim | Cause |
|---|---|---|---|
| SEC-DB-1 | Medium | An office employee can read **any** `email-raw` object (raw insurer mails and attachments of cases owned by other employees, D44) by writing the path into a row they may write; Storage then authorises it. | `private.can_read_email_object` (`20261115500000_office_case_scope.sql:105-119`) trusts `emails.raw_storage_path`, `email_attachments.storage_path` and `evidence.storage_path`, all writable by office: `p_emails_staff` / `p_attach_staff` (unlinked emails are shared, `20261128100000_performance.sql:235-246`), `p_evidence_staff_w` (no backend / path check for `storage_backend = 'supabase'`, `evidence_validate` only checks R2 paths, `20261113000100_revised_flow.sql:846`) |
| SEC-DB-2 | Medium | Same pattern on bucket `reports`: an office employee inserts an uploaded `reports` / `report_files` row on their own case whose `storage_path` names another case's object, then reads it and may overwrite (UPDATE) non-generated-scheme objects. | `private.can_access_report_object` (`20261117000000_report_versions.sql:577-592`) accepts `reports.storage_path` / `report_files.storage_path` matches; `p_reports_staff` / `p_rfiles_staff` let office write those columns on uploaded versions |
| SEC-DB-3 | Medium | An **approved** uploaded report version stays mutable: the owner can swap its `storage_path` / `report_files` after approval, or delete it (the approval row cascades away). Rule 5 / approval-before-send can be sidestepped via PostgREST. | `private.generated_reports_guard` (`20261117000000_report_versions.sql:529`) protects only `origin = 'generated'`; `report_approvals.report_id` is `on delete cascade` |
| SEC-DB-4 | Medium | Office staff write `cases.status` directly (and insert cases directly): `submitted` without a submission (hides an overdue case, `v_case_dashboard.is_overdue`), `submitted → office_review` without `reopen_case` (D46: no reason, no notification), `cancelled`; direct insert skips `create_case_direct` checks and may choose `case_ref`. Only `closed` is guarded. Status history still records `changed_by`. | `p_cases_staff` FOR ALL (`20261128100000_performance.sql:167`); `private.cases_closed_guard` (`20261119100000_task_complete_case_close.sql:201`) is the only status guard |
| SEC-DB-5 | Medium | Every office employee can **delete** (cascading attachments + extractions), **forge** or **edit** an unlinked intake email directly. `emails` has no audit trigger, so a claim can vanish from the queue without trace; a forged mail can be confirmed into a case. | `p_emails_staff` FOR ALL with `case_id is null` branch (`20261128100000_performance.sql:235`); no trigger on `emails` |
| SEC-DB-6 | Low | `authenticated` holds TRUNCATE / TRIGGER / REFERENCES on every public table (94 grants), incl. `evidence`, `case_messages`, `audit_log`. TRUNCATE bypasses RLS and the row-level `evidence_guard`. Not reachable through PostgREST or any current RPC (no dynamic SQL in invoker functions); defence in depth. | Supabase default privileges; `20261111100000_security_hardening.sql:344-346` revokes only from anon |
| SEC-DB-7 | Low | A field operator's tag (`source = 'operator'`) may carry `description`, `model`, `confidence`; the office UI falls back to a non-LLM description as the "AI description" (`apps/web/lib/evidence-item.ts` `aiTextFromLabels`) and the field app shows it. | `p_labels_field_w` (`20261113000100_revised_flow.sql:1641`); `private.evidence_labels_guard` (`20261128300000_label_transcript.sql:34`) restricts only `transcript` |

### Repro (as the office user, signed in; plain PostgREST / Storage API)

```sql
-- SEC-DB-1: X = an email of a case owned by someone else (ids/paths are visible while it sat unlinked)
update emails set raw_storage_path = 'emails/<X>/raw.eml' where id = '<any unlinked email>';
-- or: insert into evidence (case_id, evidence_type, capture_source, storage_backend, storage_path, mime_type, size_bytes, sha256, captured_by)
--     values ('<own case>', 'document', 'web_upload', 'supabase', 'emails/<X>/claim.pdf', 'application/pdf', 1, '<64 hex>', auth.uid());
select name from storage.objects where bucket_id = 'email-raw' and name = 'emails/<X>/raw.eml';  -- 1 row → GET /storage/v1/object/authenticated/email-raw/...
-- SEC-DB-2
insert into reports (case_id, version, storage_path, uploaded_by) values ('<own case>', 9, '<other case>/<report id>/report.pdf', auth.uid());
-- SEC-DB-3 (after an orchestrator approved uploaded version R)
update reports set storage_path = 'cases/<own case>/swapped.pdf' where id = '<R>';   delete from reports where id = '<R>';
-- SEC-DB-4
update cases set status = 'submitted' where id = '<own case>';
-- SEC-DB-5
delete from emails where id = '<any unlinked email>';
```

Exploitability notes: 1/2 need an object path. Raw mail paths are `emails/{email_id}/{file}` and every
office user sees them in the shared queue before assignment; generated report paths need the other case's
id and a random report id (hard to learn), so SEC-DB-2 is mostly the overwrite / uploaded-path case.

### Variant analysis (root cause: "access decided by a path column the caller can write")

Searched every storage policy and helper (`email_raw_staff_select`, `reports_staff_*`, `report_templates_*`,
`can_read_email_object`, `can_access_report_object`, `generated_report_object_case`) and every writer of the
referenced columns. Hits: `emails.raw_storage_path`, `email_attachments.storage_path`, `evidence.storage_path`
(supabase backend), `reports.storage_path`, `report_files.storage_path` (all in the TODO tests). Not affected:
`report-templates` (admin only), `evidence_derivatives.storage_path` (no API writes; scheme bound to the
evidence row), R2 keys (evidence-view rechecks `cases/{case_id}/…` against the row; field inserts are path
checked). Field operators cannot use the pattern (`can_read_email_object` is false for field; the pipeline
re-verifies the SHA-256, which an operator does not know).

### Refuted / not reported

Anon has no table, view or project-function access; all public definer functions pin `search_path = ''`
and none keeps PUBLIC execute; service-role functions are closed to `authenticated`; no policy reads
`user_metadata`, JWT claims or `auth.role()`; roles come from `profiles` (`app_metadata` at sign-up), so
deactivation or a role change is immediate. Field: no staff-only message, email, extraction, OCR, match,
template, report, approval, submission row; `v_field_evidence_labels` has no confidence / model column; task
moves / hand-offs / direct completion refused. D44 out-of-scope tables, views and 24 staff RPCs refused.
Evidence core fields, delete, withdraw-once, set-once archive, relevance-by-field, append-only messages and
comments, duplicates, server time, compare-and-set, D46 and approval guards hold.
Observations below the bar: `evidence_upload_target` tells an operator whether a hash they already hold is
stored on their case (incl. staff-only files); `save_case_field_values` locks the case row before the scope
check (P0002 vs 42501 oracle by UUID); orchestrators can edit approval `comments` after deciding; field users
read `processing_jobs` rows (stage, `last_error`) and `parties` of their cases (not listed in docs/06 access model).

## Tests added

| File | Assertions | Pass | TODO |
|---|---|---|---|
| `supabase/tests/40_sec_negative_catalog.test.sql` | 16 | 14 | 2 (SEC-DB-6) |
| `supabase/tests/40_sec_negative_field.test.sql` | 52 | 50 | 2 (SEC-DB-7) |
| `supabase/tests/40_sec_negative_office_scope.test.sql` | 61 | 45 | 16 (SEC-DB-1…5) |
| `supabase/tests/40_sec_negative_integrity.test.sql` | 48 | 48 | 0 |

Full suite (`npx -y supabase@3.1.0 test db`, 40 files, 1787 assertions): all new files pass; the only failure
is `04_storage` test 12, caused by an object another agent committed to the `reports` bucket during
parallel probing (`cases/d0000000-…-000000000106/sectest-….pdf`), not by these tests.

Not tested: Storage HTTP API and edge functions end to end (storage RLS is what the Storage API applies);
Realtime channel authorisation; hosted project settings (open sign-up, phone provider).
