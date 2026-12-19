"use server";

/**
 * D93 accounts actions (orchestrator + admin). Every write goes through the accounting functions with the user's own
 * session; the database checks the role again (not_accounts_user) and every money rule. Proof files are uploaded by
 * the browser to Storage first (lib/accounts/proof.ts); these actions pass the path and the request id, which is also
 * the new row's id, so a retry after a lost answer records nothing twice.
 */
import { revalidatePath } from "next/cache";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { accountsErrorMessage } from "@/lib/accounts/errors";
import { isProofPathFor } from "@/lib/accounts/proof";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/accounts/fe-payment";

export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const RELOAD = "Reload the page and try again.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The functions accept 1 … 10^11 paise (₹100 crore). */
const MAX_PAISE = 100_000_000_000;
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isPaise = (v: unknown, allowZero = false): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= (allowZero ? 0 : 1) && v <= MAX_PAISE;
const isMethod = (v: unknown): v is PaymentMethod => typeof v === "string" && (PAYMENT_METHODS as readonly string[]).includes(v);
const text = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
// The RPCs declare optional text arguments; null is what they expect for "none".
const nil = <V>(v: V | null): V => v as V;

function refresh(paths: (string | null | undefined)[]) {
  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  for (const p of paths) {
    if (!p) continue;
    if (p.includes("[")) revalidatePath(p, "page");
    else revalidatePath(p);
  }
}
const casePath = (ref: unknown) => (typeof ref === "string" && /^[A-Za-z0-9-]{1,40}$/.test(ref) ? `/cases/${ref}/money` : null);

/** Set or change the bill to the insurer for a case. */
export async function setCaseBillAction(input: { caseId: string; caseRef: string; amountPaise: number; invoiceNo?: string; invoiceDate?: string; note?: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.caseId) || !isPaise(input.amountPaise)) return fail(RELOAD);
  if (input.invoiceDate && !DAY.test(input.invoiceDate)) return fail("Enter the invoice date as dd/mm/yyyy.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_case_bill", {
    p_case_id: input.caseId,
    p_amount_paise: input.amountPaise,
    p_invoice_no: nil(text(input.invoiceNo, 64)),
    p_invoice_date: nil(input.invoiceDate || null),
    p_note: nil(text(input.note, 500)),
  });
  if (error) return fail(accountsErrorMessage(error));
  refresh([casePath(input.caseRef), "/accounts/insurers/[id]"]);
  return { ok: true };
}

/** Set or change the agreed fee of a field operator on a case. */
export async function setFeFeeAction(input: { caseId: string; caseRef: string; feUserId: string; amountPaise: number; note?: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.caseId) || !isId(input.feUserId) || !isPaise(input.amountPaise)) return fail(RELOAD);
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_fe_fee", {
    p_case_id: input.caseId,
    p_fe_user_id: input.feUserId,
    p_amount_paise: input.amountPaise,
    p_note: nil(text(input.note, 500)),
  });
  if (error) return fail(accountsErrorMessage(error));
  refresh([casePath(input.caseRef), `/accounts/fe/${input.feUserId}`]);
  return { ok: true };
}

export type RecordFePaymentInput = {
  requestId: string;
  caseId: string;
  caseRef: string;
  feUserId: string;
  amountPaise: number;
  paidOn: string;
  method: string;
  transactionRef: string | null;
  proofPath: string | null;
  note?: string;
};

/** Record money sent to a field operator (proof already uploaded at fe/{fe}/{requestId}/…). */
export async function recordFePaymentAction(input: RecordFePaymentInput): Promise<ActionResult<{ paymentId: string }>> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.requestId) || !isId(input.caseId) || !isId(input.feUserId) || !isPaise(input.amountPaise) || !isMethod(input.method)) return fail(RELOAD);
  if (!DAY.test(input.paidOn ?? "")) return fail("Enter the date the money was sent.");
  if (input.proofPath && !isProofPathFor(input.proofPath, "fe", input.feUserId, input.requestId)) return fail(RELOAD);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_fe_payment", {
    p_case_id: input.caseId,
    p_fe_user_id: input.feUserId,
    p_amount_paise: input.amountPaise,
    p_paid_on: input.paidOn,
    p_method: input.method,
    p_transaction_ref: nil(text(input.transactionRef, 64)),
    p_proof_path: nil(input.proofPath || null),
    p_note: nil(text(input.note, 500)),
    p_client_request_id: input.requestId,
  });
  if (error || typeof data !== "string") return fail(error ? accountsErrorMessage(error) : RELOAD);
  refresh([casePath(input.caseRef), `/accounts/fe/${input.feUserId}`]);
  return { ok: true, paymentId: data };
}

/** A disputed payment: back to the FE (reopen) or void it (reason required). */
export async function resolveFePaymentAction(input: { paymentId: string; feUserId: string; action: "reopen" | "void"; note?: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.paymentId) || !isId(input.feUserId) || (input.action !== "reopen" && input.action !== "void")) return fail(RELOAD);
  const supabase = await createClient();
  const { error } = await supabase.rpc("resolve_fe_payment", { p_payment_id: input.paymentId, p_action: input.action, p_note: nil(text(input.note, 500)) });
  if (error) return fail(accountsErrorMessage(error));
  refresh([`/accounts/fe/${input.feUserId}`, "/cases/[ref]/money"]);
  return { ok: true };
}

/** Void a payment the FE has not confirmed (awaiting or disputed). */
export async function voidFePaymentAction(input: { paymentId: string; feUserId: string; reason: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.paymentId) || !isId(input.feUserId)) return fail(RELOAD);
  const reason = text(input.reason, 500);
  if (!reason || reason.length < 3) return fail("Write a reason of 3 to 500 characters.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("void_fe_payment", { p_payment_id: input.paymentId, p_reason: reason });
  if (error) return fail(accountsErrorMessage(error));
  refresh([`/accounts/fe/${input.feUserId}`, "/cases/[ref]/money"]);
  return { ok: true };
}

/** An office note on a payment's history. */
export async function noteFePaymentAction(input: { paymentId: string; feUserId: string; note: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.paymentId) || !isId(input.feUserId)) return fail(RELOAD);
  const note = text(input.note, 500);
  if (!note || note.length < 3) return fail("Write a note of 3 to 500 characters.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("note_fe_payment", { p_payment_id: input.paymentId, p_note: note });
  if (error) return fail(accountsErrorMessage(error));
  refresh([`/accounts/fe/${input.feUserId}`, "/cases/[ref]/money"]);
  return { ok: true };
}

export type AllocationInput = { caseId: string; amountPaise: number };

function allocationsOk(list: unknown): list is AllocationInput[] {
  if (!Array.isArray(list) || list.length > 500) return false;
  const seen = new Set<string>();
  for (const a of list) {
    if (!a || !isId(a.caseId) || !isPaise(a.amountPaise) || seen.has(a.caseId)) return false;
    seen.add(a.caseId);
  }
  return true;
}

export type RecordReceiptInput = {
  requestId: string;
  insurerId: string;
  receivedOn: string;
  amountPaise: number;
  tdsPaise: number;
  method: string;
  transactionRef: string | null;
  proofPath: string | null;
  note?: string;
  allocations: AllocationInput[];
};

/** Record one transfer from an insurer and its split across that insurer's cases, in one go. */
export async function recordInsurerReceiptAction(input: RecordReceiptInput): Promise<ActionResult<{ receiptId: string }>> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.requestId) || !isId(input.insurerId) || !isPaise(input.amountPaise) || !isPaise(input.tdsPaise, true) || !isMethod(input.method)) return fail(RELOAD);
  if (!DAY.test(input.receivedOn ?? "")) return fail("Enter the date the money reached the bank.");
  if (!allocationsOk(input.allocations)) return fail("The split across cases could not be read. Check the amounts and try again.");
  if (input.proofPath && !isProofPathFor(input.proofPath, "insurer", input.insurerId, input.requestId)) return fail(RELOAD);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_insurer_receipt", {
    p_insurer_id: input.insurerId,
    p_received_on: input.receivedOn,
    p_amount_paise: input.amountPaise,
    p_tds_paise: input.tdsPaise,
    p_method: input.method,
    p_transaction_ref: nil(text(input.transactionRef, 64)),
    p_proof_path: nil(input.proofPath || null),
    p_note: nil(text(input.note, 500)),
    p_client_request_id: input.requestId,
    p_allocations: input.allocations.map((a) => ({ case_id: a.caseId, amount_paise: a.amountPaise })),
  });
  if (error || typeof data !== "string") return fail(error ? accountsErrorMessage(error) : RELOAD);
  refresh([`/accounts/insurers/${input.insurerId}`, "/cases/[ref]/money"]);
  return { ok: true, receiptId: data };
}

/** Split the "on account" remainder of an earlier transfer across cases. */
export async function allocateReceiptAction(input: { receiptId: string; insurerId: string; allocations: AllocationInput[] }): Promise<ActionResult<{ lines: number }>> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.receiptId) || !isId(input.insurerId)) return fail(RELOAD);
  if (!allocationsOk(input.allocations) || input.allocations.length === 0) return fail("Tick at least one case and enter its amount.");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("allocate_insurer_receipt", {
    p_receipt_id: input.receiptId,
    p_allocations: input.allocations.map((a) => ({ case_id: a.caseId, amount_paise: a.amountPaise })),
  });
  if (error) return fail(accountsErrorMessage(error));
  refresh([`/accounts/insurers/${input.insurerId}`, "/cases/[ref]/money"]);
  return { ok: true, lines: typeof data === "number" ? data : input.allocations.length };
}

/** Void a transfer entered wrongly (its splits are voided with it). */
export async function voidReceiptAction(input: { receiptId: string; insurerId: string; reason: string }): Promise<ActionResult> {
  await requireRole(ACCOUNTS_ROLES);
  if (!isId(input?.receiptId) || !isId(input.insurerId)) return fail(RELOAD);
  const reason = text(input.reason, 500);
  if (!reason || reason.length < 3) return fail("Write a reason of 3 to 500 characters.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("void_insurer_receipt", { p_receipt_id: input.receiptId, p_reason: reason });
  if (error) return fail(accountsErrorMessage(error));
  refresh([`/accounts/insurers/${input.insurerId}`, "/cases/[ref]/money"]);
  return { ok: true };
}
