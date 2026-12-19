# Accounting (D93)

User request (2026-12-19): "implement accounting into the app on the side of orchestrator. For each case give us a way to show payment has been made by us to the FE; upload a proof with transaction id, which the FE approves in the case. Also input that payment has been made by the insurer to us; show it in an important way in the dashboard; create a separate accounts dashboard to manage money and go into depth of the FE and the insurers."

User decisions (2026-12-19):

1. **Who sees money:** orchestrator + admin only. Office employees see nothing about money, not even on their own cases. A field operator sees only their own fees and payments.
2. **Insurer payments:** one bank transfer can pay many cases. Record the transfer once and split it across cases (a one-case transfer is the same thing with one line).
3. **Amounts owed are held:** per case, the bill to the insurer and the agreed fee of each FE, so the dashboards show what is outstanding, with ageing.
4. **FE response:** "Received" or "Not received / wrong amount" (note required). The second flags the payment for the orchestrator.

Defaults (not asked; change if the user says so): money is INR in whole **paise** (`bigint`), shown as ₹ with Indian grouping (₹1,23,456.00); TDS deducted by the insurer recorded per transfer; GST is not modelled (the bill amount is what the insurer owes, as invoiced); an FE sees their own agreed fee per case; payment records are never edited or deleted: a wrong one is **voided** with a reason and entered again (same spirit as evidence, rule 2); no money appears in the case thread (the office owner reads the thread).

Out of scope now: invoice PDF generation, GST returns, bank-statement import, expenses / reimbursements other than an FE payment's note, push notifications (5.12 not built; the field app shows a badge when it opens).

## Who uses it, and when

| Person | Moment | First question | Main action |
|---|---|---|---|
| Orchestrator / admin, office desk, after paying an FE by UPI / NEFT | right after the bank app says "paid" | "Which case and FE was this for?" | Record payment: amount, date, method, transaction id, proof screenshot |
| Same, when the insurer's money lands | reading the bank statement or the insurer's remittance mail | "Which cases does this transfer pay?" | Record receipt: UTR, date, amount credited, TDS, proof; tick the cases and split |
| Same, start of the day / month | dashboard | "How much came in, how much is still owed to us, whom do we owe?" | Open the oldest outstanding item |
| Field operator, on the phone | gets a payment notice when the app opens | "Did this money reach me?" | Received / Not received |

## Data model (migration `2026122xxxxxxx_accounting.sql`; enums in their own migration first)

All tables: RLS on; **select / write only through `private.is_accounts_user()`** (`current_user_role() in ('orchestrator','admin')`, security definer, `search_path = ''`), except the FE read rules below. Writes go through security-definer RPCs only (no direct `insert` / `update` grants to `authenticated`), each audited in `audit_log` (`ACCOUNTS_*` actions). Use `where true` on any bulk update/delete (safeupdate).

- **`case_bills`**: one per case. `case_id` unique, `amount_paise bigint > 0`, `invoice_no text null`, `invoice_date date null`, `note`, `created_by`, `created_at`, `updated_by`, `updated_at`. Editable (it is what is owed, not money that moved) through `set_case_bill(case_id, amount_paise, invoice_no, invoice_date, note)`; every change audited with old and new values. Cannot go below the amount already allocated from receipts.
- **`fe_fees`**: agreed fee per FE per case. Unique `(case_id, fe_user_id)`; `fe_user_id` must be a `field` profile that holds or held a task on the case. `amount_paise > 0`, `note`. RPC `set_fe_fee(...)`, audited; cannot go below what is already paid and not voided. FE reads own rows.
- **`fe_payments`**: money we sent to an FE. `id uuid`, `case_id`, `fe_user_id`, `amount_paise > 0`, `paid_on date` (not in the future), `method` enum `fe_payment_method` (`upi`, `neft`, `imps`, `rtgs`, `bank_transfer`, `cheque`, `cash`, `other`), `transaction_ref text` (required unless `cash`; trimmed, 3–64 chars), `proof_path text null` (storage path, required unless `cash`), `note`, `created_by`, `created_at` (database time), `client_request_id uuid unique` (idempotent like `client_message_id`), state columns `status` enum `fe_payment_status` (`awaiting_fe`, `confirmed`, `disputed`, `void`), `void_reason`, `voided_by`, `voided_at`. **Core columns immutable** (trigger); only the state columns change, and only through the RPCs. Duplicate guard: unique `(fe_user_id, transaction_ref)` where not void and method <> 'cash'. FE reads own rows (not `created_by`).
  - `record_fe_payment(...)` (accounts user): case must not be `cancelled`; warns (not blocks) in the web when the total would exceed the agreed fee; status `awaiting_fe`.
  - `respond_fe_payment(payment_id, response, note)` (the FE themself, `auth.uid() = fe_user_id`): `response` `received` → `confirmed`; `not_received` / `wrong_amount` → `disputed`, note required (3–500). Only from `awaiting_fe`. Appends to **`fe_payment_events`** (append-only log: `payment_id`, `kind` (`recorded`, `received`, `not_received`, `wrong_amount`, `reopened`, `voided`, `office_note`), `note`, `by`, `at`). A dispute inserts a `notifications` row (new kind `fe_payment_disputed`) for every active orchestrator and admin.
  - `resolve_fe_payment(payment_id, action, note)` (accounts user) on a `disputed` payment: `reopen` (back to `awaiting_fe`, e.g. after the FE checks again / bank delay) or `void` (with reason, then record a fresh payment).
  - `void_fe_payment(payment_id, reason)` (accounts user): from `awaiting_fe` or `disputed`; a `confirmed` payment cannot be voided.
- **`insurer_receipts`**: a transfer from an insurer. `id`, `insurer_id`, `received_on date`, `amount_paise` (credited to the bank, > 0), `tds_paise >= 0`, `method` (same enum), `transaction_ref` (UTR; unique per insurer where not void), `proof_path null`, `note`, `created_by`, `created_at`, `client_request_id unique`, `void_reason`, `voided_by`, `voided_at`. Immutable core columns.
- **`insurer_receipt_allocations`**: `receipt_id`, `case_id`, `amount_paise > 0` (gross settled for that case, i.e. credited + its share of TDS). Unique `(receipt_id, case_id)`. Case's insurer must equal the receipt's insurer. Sum of allocations ≤ `amount_paise + tds_paise`; per case, allocations ≤ the case bill when a bill exists (otherwise allowed and flagged "no bill"). Written only by `record_insurer_receipt(insurer_id, received_on, amount_paise, tds_paise, method, transaction_ref, proof_path, note, client_request_id, allocations jsonb [{case_id, amount_paise}])` in one transaction. Unallocated remainder is allowed (shown as "on account") and can be allocated later by `allocate_insurer_receipt(receipt_id, allocations)`; voiding a receipt voids its allocations (`void_insurer_receipt(receipt_id, reason)`).
- **Views (security invoker, accounts users only)**: `v_case_money` (per case: bill, received, insurer outstanding, FE fee total, FE paid (confirmed + awaiting), FE outstanding, flags: `no_bill` for submitted / closed cases, `disputed`, `awaiting_fe`), `v_insurer_money` (per insurer: billed, received, TDS, outstanding, oldest unpaid bill age, unallocated receipts), `v_fe_money` (per FE: fees, paid, confirmed, awaiting, disputed, outstanding). Ageing buckets from `invoice_date` (fallback: submission date): 0–30, 31–60, 61–90, 90+ days.
- **Field view** `v_field_payments` (security invoker; FE sees own rows): payment id, case_ref, insured name, amount, paid_on, method, transaction_ref, status, has_proof, the agreed fee for that case; nothing about insurers.

### Proof files

Private Storage bucket **`payment-proofs`** (images + PDF, 10 MB): paths `fe/{fe_user_id}/{payment_id}/{file}` and `insurer/{insurer_id}/{receipt_id}/{file}`. Storage RLS: accounts users read / insert both; an FE reads only `fe/{own id}/…` objects whose payment row is theirs; nobody updates or deletes. The web uploads first with a generated id, then calls the RPC with that id and path (the RPC checks the path matches). pgTAP for every policy, trigger and RPC (`supabase/tests/74_accounting.test.sql`, including: office sees nothing; FE sees only own; FE cannot respond to another's payment; immutable columns; void rules; allocation sums; insurer mismatch; idempotency; safeupdate-style `where true`).

## Office web (orchestrator + admin only; office gets 404 / forbidden and no nav item)

Money uses tabular numerals, right-aligned, ₹ with Indian grouping. Green only for "settled", amber for "awaiting / ageing", red for "disputed / 90+ days". No decorative charts; one small bar per ageing row at most.

1. **Main dashboard** (`FirmDashboard`, orchestrator + admin): a **Money band at the top**, above the case tiles: *Received this month* (largest figure, with last month beside it), *Insurers owe us* (with 90+ part in red), *We owe FEs*, *Disputed FE payments* (count, red when > 0, links to the list). Whole band links to `/accounts`. Office dashboard unchanged.
2. **`/accounts`** (sidebar item "Accounts", section with Dashboard): question "where is money stuck?". Top: the same four figures. Then two tables side by side (stacked on mobile): **Insurers** (billed, received, outstanding, 90+, oldest) and **Field operators** (owed, awaiting confirmation, disputed). Below: **Needs attention**: disputed payments, submitted / closed cases without a bill, cases with FE work done but no fee, receipts with an unallocated remainder. Buttons: **Record insurer payment**, **Record FE payment**. Month filter for the "received / paid" figures (IST).
3. **`/accounts/insurers/[id]`**: ledger for one insurer: outstanding by ageing bucket, cases with bill / received / outstanding (filter: outstanding only, default), receipts with their splits, proof links, void.
4. **`/accounts/fe/[userId]`**: one FE: cases with fee / paid / status, payments with events (what the FE said and when), proof links, Reopen / Void on disputed ones, Record payment.
5. **`/accounts/receipts/new`**: record an insurer transfer: insurer → its cases with an outstanding amount listed oldest first with a tick and an amount box pre-filled with the outstanding; running total vs credited + TDS; "on account" remainder shown; proof drop / paste; Enter-nav as elsewhere.
6. **Case page: "Money" tab** (only rendered for accounts users; not in the office user's markup at all): bill (set / change, invoice no. / date), insurer receipts allocated to this case, one row per FE who holds / held a task: fee, payments, status, **Record payment** (dialog: amount pre-filled with what is still owed, date today, method, transaction id, proof by drop / paste / pick, note).
7. Notifications for `fe_payment_disputed` link to `/accounts/fe/[userId]`.

## Field app (operator sees own only)

- Case list: a small chip on a case card when a payment for it is `awaiting_fe` ("Payment ₹2,500 — check"). ⋮ menu gains **Payments**.
- **`app/payments.tsx`**: own payments newest first, awaiting ones on top; each shows case ref, amount, date, method, transaction id, status. Tap → detail with the proof (open via a short-lived signed URL from Storage), and two buttons on an awaiting one: **Received** and **Not received / wrong amount** (sheet: choice + note). Online only (show "needs signal" otherwise; no outbox). Also the agreed fee and total paid for that case.
- Case screen: a "Payment" row in the case info when the FE has any payment / fee for that case, opening the same detail.
- No APK build by agents; JS + tests + `tsc` + `expo export` only.

### Field app as built (piece D, 2026-12-20; not in any APK, not seen on a phone)

Person and moment: field operator outdoors, cheap Android, one hand, weak signal; "did this money reach me?".

| Screen | Question | Primary action |
|---|---|---|
| Case list card chip "Payment ₹2,500 — check" (amber; "2 payments — check" when several wait on one case) | "Is there money for me to check?" | tap → that payment (several → Payments) |
| ⋮ → **Payments** / "Payments (1 to check)" (`app/payments.tsx`) | "Which payments came, which wait for me?" | open a row. TO CHECK section first, then EARLIER (newest first). Row: amount (strong) + status chip, "case ref · dd/mm/yyyy · method", "Txn …" |
| **Payment** (`app/payment/[id].tsx`) | "Did this money reach me?" | bottom bar `[Not received / wrong amount] [Received]` (awaiting only). Amount 30 sp + chip, case ref · insured, Paid on / Method / Transaction ID / Note from the office; outcome box (green "Received"; red "You said not received / wrong amount. The office will contact you."; grey "Cancelled by the office" + void reason); proof (image inline, tap = full size in the browser; PDF row opens the phone's viewer via a fresh 300 s signed link); THIS CASE: Agreed fee / Sent so far / Still to come; other payments on the case |
| Case screen → Case info: **Payment** row | "Was I paid for this case?" | "Agreed fee ₹5,000 · sent ₹2,500" + chip → the awaiting payment (else the newest); fee only: "Agreed fee ₹5,000 · not paid yet", not tappable |

- **Received** asks once ("Did ₹2,500 reach you?", final; cash: "only if you have the cash in hand"). **Not received / wrong amount** opens a sheet: two radio choices + note (3–500, counter, error under the box) → `respond_fe_payment`. HINT codes → plain text (`answerError`); `bad_status` / `not_found` reload the payment.
- Online only: offline the buttons are disabled with "Answering needs signal…", the list shows a no-signal banner; nothing is queued. Lists reload on focus, on pull and when the app returns to the foreground.
- Void reason: read from the operator's own `fe_payments` row (the view has no `void_reason`). The operator's own dispute note / which of the two answers is not readable back (events are accounts-only), so the disputed text names both.
- Code: `apps/field/src/ui-logic/payments.ts` (+ test: ₹ formatting, order, chips, rows, detail, case row, note, HINT texts), `src/payments/api.ts`, `src/payments/usePayments.ts`, `src/ui-logic/caseListMenu.ts`, `app/index.tsx`, `src/ui/case/CaseInfoSheet.tsx`, `app/case/[id].tsx`, `app/_layout.tsx`.
- **Phone checks (none done; no phone connected, no screenshots):** chip on the right case card and tapping it (not the card) opens the payment; ⋮ count; Payments order with one awaiting + one confirmed + one void; payment screen at font scale 1.3 (amount line, two-line "Not received / wrong amount" button); proof image (portrait UPI screenshot, upright, height capped) and PDF opening in the phone's viewer; Received → confirm → green box, chip gone from the case list after Back; dispute sheet with the keyboard up (note box and Send visible), error under a 2-letter note; airplane mode: disabled buttons + line, no-signal banner, then reconnect and pull; leave the app, record a payment on the web, come back → chip appears without a pull; TalkBack reads the amount as rupees.

## Build pieces

| Piece | What | Depends on |
|---|---|---|
| A | Migrations, RLS, RPCs, views, bucket + storage policies, pgTAP 74, regenerated `database.types.ts` | spec |
| B | Web `lib/accounts/*`: money formatting / parsing (₹ ⇄ paise), ageing, dashboard builders, allocation helper, with vitest | spec (types per spec; switch to generated types after A) |
| C | Web pages 1–7 + server actions + proof upload | A, B |
| D | Field app Payments + chips + respond | A |
| E | Docs: D93 in docs/07, 06 data model, CLAUDE.md status | all |

## Database contract (as built, piece A, 2026-12-19)

Migrations `20261219090000_accounting_enums.sql`, `20261219100000_accounting.sql`; pgTAP `74_accounting` (133). Every RPC is security definer, `authenticated` only; errors carry a code in HINT: `not_accounts_user`, `not_field`, `not_found`, `not_field_user`, `fe_not_on_case`, `case_cancelled`, `bad_amount`, `bad_date`, `bad_method`, `bad_request_id`, `ref_required`, `bad_ref`, `proof_required`, `bad_proof_path`, `proof_missing`, `duplicate_transaction_ref`, `client_request_id_reused`, `fee_below_paid`, `bill_below_allocated`, `bad_status`, `payment_confirmed`, `bad_response`, `bad_action`, `note_required`, `bad_note`, `bad_invoice_no`, `bad_allocations`, `insurer_mismatch`, `over_allocated`, `over_bill`, `already_allocated`, `receipt_void`.

- `set_case_bill(p_case_id, p_amount_paise, p_invoice_no?, p_invoice_date?, p_note?) → uuid`
- `set_fe_fee(p_case_id, p_fe_user_id, p_amount_paise, p_note?) → uuid`
- `record_fe_payment(p_case_id, p_fe_user_id, p_amount_paise, p_paid_on, p_method, p_transaction_ref, p_proof_path, p_note, p_client_request_id) → uuid`. **The row id is `p_client_request_id`**: generate the uuid, upload the proof to `payment-proofs` at `fe/{fe_user_id}/{client_request_id}/{file}`, then call. The RPC checks the object exists. Types JPEG / PNG / WebP / PDF, 10 MB.
- `respond_fe_payment(p_payment_id, p_response 'received'|'not_received'|'wrong_amount', p_note?) → fe_payment_status` (own FE only, from `awaiting_fe`; note 3–500 required for the two negative answers)
- `resolve_fe_payment(p_payment_id, p_action 'reopen'|'void', p_note?)`, `void_fe_payment(p_payment_id, p_reason)`, `note_fe_payment(p_payment_id, p_note)`
- `record_insurer_receipt(p_insurer_id, p_received_on, p_amount_paise, p_tds_paise, p_method, p_transaction_ref, p_proof_path, p_note, p_client_request_id, p_allocations jsonb [{case_id, amount_paise}]) → uuid` (id = request id; proof optional at `insurer/{insurer_id}/{id}/{file}`; UTR required unless cash); `allocate_insurer_receipt(p_receipt_id, p_allocations) → int` (one line per case per receipt); `void_insurer_receipt(p_receipt_id, p_reason)`
- Notes / reasons 3–500 chars; amounts 1 … 10^11 paise; dates not in the future (IST), not before 2000; transaction ref duplicates compared case-insensitively.
- Views (accounts users only): `v_case_money` (case_id, case_ref, insurer_id, insurer_name, status, received_at, office_owner_id, insured_name, bill_paise, invoice_no, invoice_date, submitted_at, ageing_from, received_paise, insurer_outstanding_paise, age_days, ageing_bucket `0_30|31_60|61_90|90_plus|null`, fe_fee_paise, fe_paid_paise, fe_confirmed_paise, fe_awaiting_paise, fe_disputed_paise, fe_outstanding_paise, awaiting_count, disputed_count, no_bill, received_without_bill, fe_without_fee, disputed, awaiting_fe); `v_insurer_receipts` (… gross_paise, voided, allocated_paise, unallocated_paise, case_count); `v_insurer_money` (billed, received, credited, tds, outstanding + four bucket columns, oldest_unpaid_from / _days, cases_billed, cases_outstanding, no_bill_cases, unallocated_paise, unallocated_receipts, last_received_on); `v_fe_money` (fe_user_id, full_name, phone, region, is_active, fee, paid, confirmed, awaiting, disputed, outstanding, awaiting_count, disputed_count, cases_with_fee, last_paid_on). Tables `fe_payments`, `fe_payment_events`, `fe_fees`, `case_bills`, `insurer_receipt_allocations` readable by accounts users.
- FE: `v_field_payments` (payment_id, case_id, case_ref, insured_name, amount_paise, paid_on, method, transaction_ref, status, has_proof, proof_path, note, created_at, fee_paise, case_paid_paise); own `fe_payments` / `fe_fees` rows; reads only the exact `proof_path` of own payments (signed URL from Storage). FEs do not read `fe_payment_events`.
- Dispute notification: `notifications.kind = 'fe_payment_disputed'`, `case_id` set, `dedupe_key = 'fe_payment_disputed:{fe_user_id}:{payment_id}'`.

## Office web (as built, piece C, 2026-12-20)

Not committed, not deployed; checked on the local stack in headless Chrome (`screenshots/accounting/`, git-excluded).

- Routes: `/accounts` (month arrows `?month=YYYY-MM`; figures, **Needs attention** (placed above the two tables: disputes are the most urgent thing on the page), Insurers, Field operators), `/accounts/insurers/[id]` (`?show=all`), `/accounts/fe/[userId]`, `/accounts/receipts/new` (`?insurer=` to start with one; `?receipt=<id>` splits an earlier transfer's on-account remainder with `allocate_insurer_receipt`), case tab `/cases/[ref]/money`, proof links `/files/payment-proof/{fe|receipt}/{id}` (60-second signed URL, accounts users only). All gated with `requireRole(ACCOUNTS_ROLES)` (`lib/auth.ts`); office users get `/forbidden`, no sidebar item and no Money tab in their markup.
- Dashboard: Money band at the top of `FirmDashboard` (`components/accounts/money-ui.tsx`); `fe_payment_disputed` notifications are in the Escalations card and open `/accounts/fe/{id}` (id parsed from `dedupe_key`).
- Actions `app/(app)/accounts/actions.ts` (role gate first, input checks, HINT → sentence via `lib/accounts/errors.ts`); proof upload in the browser (`components/accounts/proof-picker.tsx`): `proof-<16 hex of SHA-256>.<ext>` under the request id made once per form, an existing object (409) counts as uploaded, then the RPC.
- Server reads `lib/accounts/load.ts`; pure logic `lib/accounts/*` now uses the generated view types and the DB bucket keys (`0_30|31_60|61_90|90_plus`).
