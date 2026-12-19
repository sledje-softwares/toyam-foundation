"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast, useConfirm } from "@/components/ui";
import { noteFePaymentAction, resolveFePaymentAction, voidFePaymentAction, voidReceiptAction } from "@/app/(app)/accounts/actions";
import { formatInr } from "@/lib/accounts/money";

const LINK = "min-h-11 rounded-full px-3 text-sm font-medium transition-colors disabled:opacity-50 sm:min-h-8";
const REASON = { label: "Reason", minLength: 3, maxLength: 500 } as const;

/**
 * Reopen / Void / Add note on one FE payment. Disputed: Reopen (the FE checks again, e.g. a bank delay) or Void (then
 * record it again). Awaiting: Void. A confirmed payment is final; only a note can be added.
 */
export function PaymentActions({ payment, feName }: { payment: { id: string; status: string; fe_user_id: string; amount_paise: number }; feName: string }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [pending, start] = useTransition();
  const amount = formatInr(payment.amount_paise);

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) toast(r.error, "error");
      else {
        toast(done);
        router.refresh();
      }
    });

  async function reopen() {
    const note = await confirm({
      title: `Ask ${feName} to check again?`,
      body: `The ${amount} payment goes back to "Awaiting FE" and they can answer again in the app.`,
      confirmLabel: "Ask again",
      reason: { label: "Note for the history (optional)", required: false, maxLength: 500 },
    });
    if (note === null) return;
    run(() => resolveFePaymentAction({ paymentId: payment.id, feUserId: payment.fe_user_id, action: "reopen", note }), "Sent back to the field operator.");
  }
  async function voidIt() {
    const reason = await confirm({
      title: `Void this ${amount} payment?`,
      body: "It stays in the history as voided and no longer counts as paid. Record the right payment afterwards.",
      confirmLabel: "Void payment",
      tone: "danger",
      reason: REASON,
    });
    if (reason === null) return;
    run(
      () => (payment.status === "disputed" ? resolveFePaymentAction({ paymentId: payment.id, feUserId: payment.fe_user_id, action: "void", note: reason }) : voidFePaymentAction({ paymentId: payment.id, feUserId: payment.fe_user_id, reason })),
      "Payment voided.",
    );
  }
  async function note() {
    const text = await confirm({ title: "Add a note to this payment", confirmLabel: "Add note", reason: { label: "Note", minLength: 3, maxLength: 500 } });
    if (text === null) return;
    run(() => noteFePaymentAction({ paymentId: payment.id, feUserId: payment.fe_user_id, note: text }), "Note added.");
  }

  if (payment.status === "void") return null;
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {payment.status === "disputed" && (
        <button type="button" disabled={pending} onClick={reopen} className={`${LINK} border border-slate-200 bg-surface text-slate-700 hover:bg-slate-50`}>
          Ask again
        </button>
      )}
      {(payment.status === "disputed" || payment.status === "awaiting_fe") && (
        <button type="button" disabled={pending} onClick={voidIt} className={`${LINK} text-danger hover:bg-danger-soft`}>
          Void
        </button>
      )}
      <button type="button" disabled={pending} onClick={note} className={`${LINK} text-blue-700 hover:bg-primary-soft`}>
        Add note
      </button>
    </span>
  );
}

/** Void a transfer entered wrongly; its splits stop counting. */
export function VoidReceiptButton({ receipt }: { receipt: { id: string; insurer_id: string; amount_paise: number } }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [pending, start] = useTransition();
  async function go() {
    const reason = await confirm({
      title: `Void this ${formatInr(receipt.amount_paise)} transfer?`,
      body: "Its split across cases is voided with it, so those cases show as owed again. Record the right transfer afterwards.",
      confirmLabel: "Void transfer",
      tone: "danger",
      reason: REASON,
    });
    if (reason === null) return;
    start(async () => {
      const r = await voidReceiptAction({ receiptId: receipt.id, insurerId: receipt.insurer_id, reason });
      if (!r.ok) toast(r.error, "error");
      else {
        toast("Transfer voided.");
        router.refresh();
      }
    });
  }
  return (
    <button type="button" disabled={pending} onClick={go} className={`${LINK} text-danger hover:bg-danger-soft`}>
      Void
    </button>
  );
}
