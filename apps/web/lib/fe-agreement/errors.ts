/**
 * D85 error messages for the reviewer: the machine code the agreement functions raise in HINT
 * (supabase/migrations/20261214100000_fe_agreement.sql) and the fe-files edge function's error codes
 * (supabase/functions/fe-files/README.md) → one plain sentence. Pure, unit-tested.
 */
import { mapDbError, type DbErrorLike } from "@/lib/validation/db-errors";

const RELOAD = "Reload the page to see the latest state.";

export const HINT_MESSAGES: Record<string, string> = {
  not_reviewer: "Only an admin or an orchestrator can do this.",
  not_found: `This was not found. ${RELOAD}`,
  already_reviewed: `Someone already checked this. ${RELOAD}`,
  bad_reason: "Give a reason of 3 to 300 characters.",
  bad_decision: "Choose Accept or Ask again.",
  cards_not_accepted: "Accept all three cards before confirming the details.",
  full_aadhaar_refused: "A full Aadhaar number is never stored. Enter only the last 4 digits.",
  bad_details: "The details could not be read. Check the form and try again.",
  bad_full_name: "Enter the name as printed on the Aadhaar (2 to 120 characters).",
  bad_father_or_spouse_name: "Enter 2 to 120 characters for the father’s or spouse’s name, or leave it empty.",
  bad_address: "Enter the address (5 to 500 characters).",
  bad_pan_no: "Enter the PAN as 5 letters, 4 digits, 1 letter (ABCDE1234F).",
  bad_aadhaar_last4: "Enter the last 4 digits of the Aadhaar number.",
  bad_date: "Enter the dates as dd/mm/yyyy.",
  bad_dob: "The date of birth does not look right. Check it against the card.",
  bad_start_date: "Enter a start date within the next year, or leave it empty.",
  details_not_current: `The details were changed by someone else. ${RELOAD}`,
  template_not_found: "The agreement template is not loaded on this server. An admin loads it (npm run agreements:load).",
  bad_page_count: "The agreement has too many pages (at most 60).",
  bad_page_code: "The page code could not be recorded. Generate the agreement again.",
  bad_sha256: "The file could not be checked. Generate or choose it again.",
  bad_size: "The file is too large (at most 25 MB) or empty.",
  bad_key: "The file could not be stored. Generate or choose it again.",
  agreement_exists: "This agreement PDF is already recorded. Reload the page.",
  agreement_withdrawn: `This agreement was replaced or withdrawn. ${RELOAD}`,
  already_released: `This agreement was already sent to the field executive. ${RELOAD}`,
  already_withdrawn: `This agreement was already withdrawn. ${RELOAD}`,
  agreement_not_released: "Send the agreement to the field executive first.",
  already_signed: `This agreement is already signed. ${RELOAD}`,
  copy_under_review: "A signed copy is already waiting to be checked. Check that one first.",
  copy_not_finished: "This signed copy is not complete yet. The field executive is still sending it.",
  pdf_not_ready: "The page photos are still being joined into one PDF. Try again in a minute.",
  client_id_used: "This upload was already used. Choose the file again.",
  bad_request: "Something was missing. Reload the page and try again.",
};

type PgError = DbErrorLike & { hint?: string | null };

/** A database error from an agreement function → a sentence for the reviewer. */
export function feErrorMessage(error: PgError): string {
  const hint = error?.hint ?? "";
  if (hint && HINT_MESSAGES[hint]) return HINT_MESSAGES[hint];
  return mapDbError(error).message;
}

/** fe-files error codes (and `conflict` messages, which carry the HINT code) → a sentence. */
export const FE_FILES_MESSAGES: Record<string, string> = {
  unauthorized: "Your session has ended. Sign in again.",
  forbidden: "You cannot open or store this file.",
  not_found: "This file was not found.",
  no_file: "This file is not ready yet.",
  file_too_large: "The file is too large (photos at most 20 MB, PDFs at most 25 MB).",
  unsupported_type: "Only JPEG / PNG photos and PDF files can be stored.",
  invalid_input: "The file could not be stored. Try again.",
  invalid_body: "The file could not be stored. Try again.",
  rate_limited: "Too many requests at once. Wait a minute and try again.",
  storage_not_configured: "File storage is not set up on this server.",
  unavailable: "This file cannot be opened. Tell the developer.",
  upstream_error: "The server could not be reached. Try again.",
  internal: "Something went wrong. Try again.",
};

export function feFilesMessage(code: string, message?: string | null): string {
  if (code === "conflict" && message && HINT_MESSAGES[message]) return HINT_MESSAGES[message];
  return FE_FILES_MESSAGES[code] ?? "The file service could not be reached. Try again.";
}
