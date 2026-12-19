import { describe, expect, it } from "vitest";
import { isProofPathFor, proofFileName, proofPath, proofProblem } from "./proof";
import { ACCOUNTS_HINT_MESSAGES, accountsErrorMessage, isAlreadyUploaded, proofUploadMessage } from "./errors";

const fe = "0b6f2c1e-1111-4a4a-8b8b-1234567890ab";
const pay = "7c1d2e3f-2222-4b4b-9c9c-abcdefabcdef";

describe("proof files", () => {
  it("accepts images and PDF up to 10 MB", () => {
    expect(proofProblem({ type: "image/png", size: 1000 })).toBeNull();
    expect(proofProblem({ type: "application/pdf", size: 10 * 1024 * 1024 })).toBeNull();
    expect(proofProblem({ type: "image/heic", size: 10 })).toMatch(/JPEG/);
    expect(proofProblem({ type: "image/jpeg", size: 10 * 1024 * 1024 + 1 })).toMatch(/10 MB/);
    expect(proofProblem({ type: "image/jpeg", size: 0 })).toMatch(/empty/);
  });
  it("builds the path the RPC checks", () => {
    const name = proofFileName("image/jpeg", "ab".repeat(32));
    expect(name).toBe("proof-abababababababab.jpg");
    const p = proofPath("fe", fe.toUpperCase(), pay, name);
    expect(p).toBe(`fe/${fe}/${pay}/${name}`);
    expect(isProofPathFor(p, "fe", fe, pay)).toBe(true);
    expect(isProofPathFor(p, "insurer", fe, pay)).toBe(false);
    expect(() => proofPath("fe", "x", pay, name)).toThrow();
    expect(() => proofFileName("text/plain", "ab".repeat(32))).toThrow();
  });
});

describe("accounts errors", () => {
  it("maps every HINT code in the contract", () => {
    const codes = "not_accounts_user not_field not_found not_field_user fe_not_on_case case_cancelled bad_amount bad_date bad_method bad_request_id ref_required bad_ref proof_required bad_proof_path proof_missing duplicate_transaction_ref client_request_id_reused fee_below_paid bill_below_allocated bad_status payment_confirmed bad_response bad_action note_required bad_note bad_invoice_no bad_allocations insurer_mismatch over_allocated over_bill already_allocated receipt_void".split(" ");
    for (const c of codes) expect(ACCOUNTS_HINT_MESSAGES[c], c).toBeTruthy();
    expect(accountsErrorMessage({ code: "23505", message: "x", hint: "duplicate_transaction_ref" })).toMatch(/already recorded/);
    expect(accountsErrorMessage({ code: "42501", message: "permission denied for table fe_payments" })).not.toMatch(/permission denied/);
  });
  it("reads storage errors", () => {
    expect(isAlreadyUploaded({ statusCode: "409", message: "The resource already exists" })).toBe(true);
    expect(isAlreadyUploaded({ message: "new row violates row-level security policy" })).toBe(false);
    expect(proofUploadMessage({ message: "The object exceeded the maximum allowed size" })).toMatch(/10 MB/);
  });
});
