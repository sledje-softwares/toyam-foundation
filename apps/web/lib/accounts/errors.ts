/**
 * D93 error messages: the code the accounting functions raise in HINT (docs/27 "Database contract") → one plain
 * sentence for the orchestrator / admin. Pure, unit-tested.
 */
import { mapDbError, type DbErrorLike } from "@/lib/validation/db-errors";

const RELOAD = "Reload the page to see the latest state.";

export const ACCOUNTS_HINT_MESSAGES: Record<string, string> = {
  not_accounts_user: "Only an orchestrator or an admin can record money.",
  not_field: "Only the field operator who was paid can answer this.",
  not_found: `This was not found. ${RELOAD}`,
  not_field_user: "This person is not a field operator.",
  fe_not_on_case: "This field operator has never held a task on this case.",
  case_cancelled: "The case is cancelled, so no payment can be recorded on it.",
  bad_amount: "Enter an amount between ₹0.01 and ₹100 crore.",
  bad_date: "The date cannot be in the future or before 2000.",
  bad_method: "Choose how the money was sent.",
  bad_request_id: "Something was missing. Close the form and try again.",
  ref_required: "Enter the transaction id (UTR / UPI reference). Only a cash payment can go without one.",
  bad_ref: "The transaction id must be 3 to 64 letters or digits.",
  proof_required: "Add the proof (screenshot or PDF). Only a cash payment can go without one.",
  bad_proof_path: "The proof file could not be linked. Choose it again.",
  proof_missing: "The proof file did not finish uploading. Try again.",
  duplicate_transaction_ref: "A payment with this transaction id is already recorded.",
  client_request_id_reused: "This form was already used for a different entry. Close it and start again.",
  fee_below_paid: "The fee cannot be less than what is already paid to this field operator on the case.",
  bill_below_allocated: "The bill cannot be less than what the insurer has already paid for this case.",
  bad_status: `This payment has already moved on. ${RELOAD}`,
  payment_confirmed: "The field operator confirmed this payment, so it cannot be voided.",
  bad_response: "Choose Received or Not received.",
  bad_action: "Choose Reopen or Void.",
  note_required: "Write a reason of 3 to 500 characters.",
  bad_note: "A note must be 3 to 500 characters (or left empty).",
  bad_invoice_no: "The invoice number can be at most 64 characters.",
  bad_allocations: "The split across cases could not be read. Check the amounts and try again.",
  insurer_mismatch: "One of the cases belongs to another insurer.",
  over_allocated: "The cases add up to more than the transfer (credited + TDS).",
  over_bill: "One of the amounts is more than that case still owes.",
  already_allocated: `This transfer already settles one of these cases. ${RELOAD}`,
  receipt_void: "This transfer was voided.",
};

type PgError = DbErrorLike & { hint?: string | null };

export function accountsErrorMessage(error: PgError): string {
  const hint = error?.hint ?? "";
  if (hint && ACCOUNTS_HINT_MESSAGES[hint]) return ACCOUNTS_HINT_MESSAGES[hint];
  return mapDbError(error).message;
}

/** Storage upload errors (bucket payment-proofs: images + PDF, 10 MB). */
export function proofUploadMessage(error: { message?: string; statusCode?: string | number } | null | undefined): string {
  const msg = (error?.message ?? "").toLowerCase();
  if (/size|too large|exceeded/.test(msg)) return "The proof is too large (at most 10 MB).";
  if (/mime|type/.test(msg)) return "Only JPEG, PNG or WebP images and PDF files can be used as proof.";
  if (/row-level|policy|unauthor|403/.test(msg)) return "You cannot store this proof. Reload the page and try again.";
  return "The proof could not be uploaded. Check the connection and try again.";
}

/** An object that already exists at the path means an earlier try uploaded it: fine for a retry. */
export function isAlreadyUploaded(error: { message?: string; statusCode?: string | number } | null | undefined): boolean {
  return !!error && (String(error.statusCode) === "409" || /already exists|duplicate/i.test(error.message ?? ""));
}
