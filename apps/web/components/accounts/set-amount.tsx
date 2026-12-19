"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, DateField, FormField, InlineAlert, ModalDialog, TextInput, Textarea, toast, type ButtonVariant } from "@/components/ui";
import { setCaseBillAction, setFeFeeAction } from "@/app/(app)/accounts/actions";
import { formatInr, MONEY_ERROR_TEXT, paiseToInput, parseInrInput } from "@/lib/accounts/money";
import { istDayKey } from "@/lib/accounts/ist";

type Bill = { amount_paise: number; invoice_no: string | null; invoice_date: string | null; note: string | null };

function AmountForm({
  title,
  description,
  initial,
  minPaise,
  minText,
  withInvoice,
  invoice,
  note: initialNote,
  onSave,
  onClose,
}: {
  title: string;
  description: React.ReactNode;
  initial: number | null;
  minPaise: number;
  minText: string;
  withInvoice?: boolean;
  invoice?: { no: string | null; date: string | null };
  note: string | null;
  onSave: (v: { amountPaise: number; invoiceNo?: string; invoiceDate?: string; note?: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(initial ? paiseToInput(initial) : "");
  const [no, setNo] = useState(invoice?.no ?? "");
  const [date, setDate] = useState(invoice?.date ?? "");
  const [note, setNote] = useState(initialNote ?? "");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const parsed = parseInrInput(amount, { allowZero: false });
  const amountErr = !parsed.ok ? MONEY_ERROR_TEXT[parsed.error] : parsed.paise < minPaise ? minText : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (amountErr || !parsed.ok) return;
    setError(null);
    start(async () => {
      const r = await onSave({ amountPaise: parsed.paise, invoiceNo: no, invoiceDate: date || undefined, note });
      if (!r.ok) setError(r.error);
      else onClose();
    });
  }

  return (
    <ModalDialog open onClose={() => !pending && onClose()} title={title} description={description} size="sm" initialFocus="input[name=amount]">
      <form onSubmit={submit} data-enter-nav noValidate className="space-y-4">
        <FormField label="Amount (₹)" required error={tried ? amountErr : null}>
          {(f) => <TextInput {...f} name="amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="text-right tabular-nums" />}
        </FormField>
        {withInvoice && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Invoice no.">{(f) => <TextInput {...f} name="invoice_no" autoComplete="off" maxLength={64} value={no} onChange={(e) => setNo(e.target.value)} />}</FormField>
            <FormField label="Invoice date">{(f) => <DateField {...f} name="invoice_date" value={date} onValueChange={setDate} max={istDayKey(new Date())} />}</FormField>
          </div>
        )}
        <FormField label="Note">{(f) => <Textarea {...f} name="note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</FormField>
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={pending} data-enter-nav-skip>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

/** Set / change what the insurer is billed for a case (never below what it has already paid). */
export function SetBillButton({ caseId, caseRef, insurerName, bill, receivedPaise, variant = "secondary" }: { caseId: string; caseRef: string; insurerName: string; bill: Bill | null; receivedPaise: number; variant?: ButtonVariant }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        {bill ? "Change bill" : "Set bill"}
      </Button>
      {open && (
        <AmountForm
          title={bill ? "Change the bill" : "Bill the insurer"}
          description={`${caseRef} · ${insurerName}`}
          initial={bill?.amount_paise ?? null}
          minPaise={Math.max(1, receivedPaise)}
          minText={`The insurer has already paid ${formatInr(receivedPaise)} for this case; the bill cannot be less.`}
          withInvoice
          invoice={{ no: bill?.invoice_no ?? null, date: bill?.invoice_date ?? null }}
          note={bill?.note ?? null}
          onClose={() => setOpen(false)}
          onSave={async (v) => {
            const r = await setCaseBillAction({ caseId, caseRef, amountPaise: v.amountPaise, invoiceNo: v.invoiceNo, invoiceDate: v.invoiceDate, note: v.note });
            if (r.ok) {
              toast(`Bill of ${formatInr(v.amountPaise)} saved.`);
              router.refresh();
            }
            return r;
          }}
        />
      )}
    </>
  );
}

/** Set / change the agreed fee of one field operator on a case (never below what is already paid). */
export function SetFeeButton({
  caseId,
  caseRef,
  fe,
  fee,
  paidPaise,
  variant = "link",
}: {
  caseId: string;
  caseRef: string;
  fe: { id: string; name: string };
  fee: { amount_paise: number; note: string | null } | null;
  paidPaise: number;
  /** link: a quiet text button beside the fee (tables, FE rows). */
  variant?: ButtonVariant | "link";
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const label = fee ? "Change" : "Set fee";
  return (
    <>
      {variant === "link" ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={fee ? `Change ${fe.name}'s fee on ${caseRef}` : `Set ${fe.name}'s fee on ${caseRef}`}
          className="ml-1 inline-flex min-h-11 items-center rounded px-1 text-[13px] font-medium text-blue-700 hover:underline sm:min-h-0"
        >
          {label}
        </button>
      ) : (
        <Button variant={variant} onClick={() => setOpen(true)}>
          {fee ? "Change fee" : "Set fee"}
        </Button>
      )}
      {open && (
        <AmountForm
          title={fee ? `Change ${fe.name}'s fee` : `Agree a fee with ${fe.name}`}
          description={caseRef}
          initial={fee?.amount_paise ?? null}
          minPaise={Math.max(1, paidPaise)}
          minText={`${formatInr(paidPaise)} is already paid on this case; the fee cannot be less.`}
          note={fee?.note ?? null}
          onClose={() => setOpen(false)}
          onSave={async (v) => {
            const r = await setFeFeeAction({ caseId, caseRef, feUserId: fe.id, amountPaise: v.amountPaise, note: v.note });
            if (r.ok) {
              toast(`Fee of ${formatInr(v.amountPaise)} saved.`);
              router.refresh();
            }
            return r;
          }}
        />
      )}
    </>
  );
}
