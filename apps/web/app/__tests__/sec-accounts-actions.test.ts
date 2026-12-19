// D93 accounts actions called directly, as a public POST endpoint would be: office and field users and signed-out
// callers never reach Supabase; malformed input is refused before a client exists; the RPC gets the request id as the
// row id and the proof path checked against it; database HINT codes come back as plain sentences.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Role = "admin" | "orchestrator" | "office" | "field";
const state = vi.hoisted(() => ({ role: "orchestrator" as Role | null, rpc: vi.fn(), createClient: vi.fn() }));

vi.mock("@/lib/auth", () => ({
  ACCOUNTS_ROLES: ["admin", "orchestrator"],
  requireRole: async (roles: string[]) => {
    if (!state.role) throw new Error("NEXT_REDIRECT /login");
    if (!roles.includes(state.role)) throw new Error("NEXT_REDIRECT /forbidden");
    return { id: "44444444-4444-4444-8444-444444444444", role: state.role, full_name: "T" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: state.createClient }));

import * as A from "@/app/(app)/accounts/actions";

const CASE = "11111111-1111-4111-8111-111111111111";
const FE = "22222222-2222-4222-8222-222222222222";
const REQ = "33333333-3333-4333-8333-333333333333";
const INS = "55555555-5555-4555-8555-555555555555";
const PROOF = `fe/${FE}/${REQ}/proof-0123456789abcdef.png`;

const pay = (o: Partial<A.RecordFePaymentInput> = {}): A.RecordFePaymentInput => ({
  requestId: REQ, caseId: CASE, caseRef: "INV-2026-000004", feUserId: FE, amountPaise: 250_000, paidOn: "2026-12-18", method: "upi", transactionRef: "UPI123456", proofPath: PROOF, note: "", ...o,
});
const receipt = (o: Partial<A.RecordReceiptInput> = {}): A.RecordReceiptInput => ({
  requestId: REQ, insurerId: INS, receivedOn: "2026-12-18", amountPaise: 900_000, tdsPaise: 100_000, method: "neft", transactionRef: "UTR0001", proofPath: null, allocations: [{ caseId: CASE, amountPaise: 1_000_000 }], ...o,
});

const calls: Record<string, () => Promise<unknown>> = {
  bill: () => A.setCaseBillAction({ caseId: CASE, caseRef: "INV-2026-000004", amountPaise: 1_000_000 }),
  fee: () => A.setFeFeeAction({ caseId: CASE, caseRef: "INV-2026-000004", feUserId: FE, amountPaise: 250_000 }),
  pay: () => A.recordFePaymentAction(pay()),
  resolve: () => A.resolveFePaymentAction({ paymentId: REQ, feUserId: FE, action: "reopen" }),
  voidPay: () => A.voidFePaymentAction({ paymentId: REQ, feUserId: FE, reason: "Wrong amount" }),
  note: () => A.noteFePaymentAction({ paymentId: REQ, feUserId: FE, note: "Called him" }),
  receipt: () => A.recordInsurerReceiptAction(receipt()),
  allocate: () => A.allocateReceiptAction({ receiptId: REQ, insurerId: INS, allocations: [{ caseId: CASE, amountPaise: 5 }] }),
  voidReceipt: () => A.voidReceiptAction({ receiptId: REQ, insurerId: INS, reason: "Entered twice" }),
};

beforeEach(() => {
  state.role = "orchestrator";
  state.rpc.mockReset();
  state.createClient.mockReset();
  state.createClient.mockImplementation(async () => ({ rpc: state.rpc }));
  state.rpc.mockResolvedValue({ data: REQ, error: null });
});

describe("SEC-D93 accounts action gates", () => {
  it.each(Object.entries(calls))("%s: office and field users are sent away before any Supabase client exists", async (_n, call) => {
    for (const role of ["office", "field"] as const) {
      state.role = role;
      await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/forbidden/);
    }
    state.role = null;
    await expect(call()).rejects.toThrow(/NEXT_REDIRECT \/login/);
    expect(state.createClient).not.toHaveBeenCalled();
  });
  it.each(Object.entries(calls))("%s: an orchestrator reaches the RPC", async (_n, call) => {
    expect(await call()).toMatchObject({ ok: true });
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });
  it("an admin may too", async () => {
    state.role = "admin";
    expect(await calls.bill()).toMatchObject({ ok: true });
  });
});

describe("SEC-D93 input checks", () => {
  it("passes the request id as the payment id with the proof path", async () => {
    await A.recordFePaymentAction(pay());
    expect(state.rpc).toHaveBeenCalledWith("record_fe_payment", expect.objectContaining({ p_client_request_id: REQ, p_proof_path: PROOF, p_amount_paise: 250_000, p_note: null }));
  });
  it.each([
    ["proof of another payment", pay({ proofPath: `fe/${FE}/${CASE}/proof-0123456789abcdef.png` })],
    ["proof of another FE", pay({ proofPath: `fe/${CASE}/${REQ}/proof-0123456789abcdef.png` })],
    ["fractional paise", pay({ amountPaise: 10.5 })],
    ["zero", pay({ amountPaise: 0 })],
    ["bad method", pay({ method: "bitcoin" })],
    ["bad id", pay({ requestId: "x" })],
    ["bad date", pay({ paidOn: "18/12/2026" })],
  ])("refuses %s before a client exists", async (_n, input) => {
    expect(await A.recordFePaymentAction(input)).toMatchObject({ ok: false });
    expect(state.createClient).not.toHaveBeenCalled();
  });
  it("refuses a receipt with a case twice or a negative line", async () => {
    expect(await A.recordInsurerReceiptAction(receipt({ allocations: [{ caseId: CASE, amountPaise: 1 }, { caseId: CASE, amountPaise: 2 }] }))).toMatchObject({ ok: false });
    expect(await A.recordInsurerReceiptAction(receipt({ allocations: [{ caseId: CASE, amountPaise: -1 }] }))).toMatchObject({ ok: false });
    expect(await A.recordInsurerReceiptAction(receipt({ tdsPaise: -1 }))).toMatchObject({ ok: false });
    expect(state.createClient).not.toHaveBeenCalled();
  });
  it("sends the split as case_id / amount_paise", async () => {
    await A.recordInsurerReceiptAction(receipt());
    expect(state.rpc).toHaveBeenCalledWith("record_insurer_receipt", expect.objectContaining({ p_allocations: [{ case_id: CASE, amount_paise: 1_000_000 }], p_tds_paise: 100_000 }));
  });
  it("needs a reason to void", async () => {
    expect(await A.voidFePaymentAction({ paymentId: REQ, feUserId: FE, reason: " x " })).toMatchObject({ ok: false });
    expect(await A.voidReceiptAction({ receiptId: REQ, insurerId: INS, reason: "" })).toMatchObject({ ok: false });
  });
  it("maps a HINT code to a sentence and never returns the raw text", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint fe_payments_ref", hint: "duplicate_transaction_ref" } });
    const r = await A.recordFePaymentAction(pay());
    expect(r).toEqual({ ok: false, error: "A payment with this transaction id is already recorded." });
  });
});
