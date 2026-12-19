"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, DateField, FormField, InlineAlert, ModalDialog, Select, TextInput, Textarea, toast } from "@/components/ui";
import { recordFePaymentAction } from "@/app/(app)/accounts/actions";
import { formatInr, paiseToInput } from "@/lib/accounts/money";
import { istDayKey } from "@/lib/accounts/ist";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL, validateFePayment, type FePaymentCheck } from "@/lib/accounts/fe-payment";
import { ProofPicker, uploadProof } from "./proof-picker";

export type RecordFePaymentProps = {
  caseId: string;
  caseRef: string;
  fe: { id: string; name: string };
  /** Agreed fee for this FE on the case; null = none set. */
  feePaise: number | null;
  /** Already paid and not void (awaiting, confirmed, disputed). */
  alreadyPaidPaise: number;
  /** What is still owed (fee − confirmed − awaiting); pre-fills the amount. */
  owedPaise: number;
  variant?: "primary" | "secondary";
  label?: string;
};

/**
 * Record payment (orchestrator / admin, right after the bank app says "paid"): amount pre-filled with what is still
 * owed, date today, method, transaction id, proof by drop / paste / pick, note. The proof goes to Storage first under
 * a request id made once per dialog; the same id is the payment's id, so pressing Record again after a failure never
 * records the payment twice.
 */
export function RecordFePaymentButton(p: RecordFePaymentProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={p.variant ?? "primary"} onClick={() => setOpen(true)}>
        {p.label ?? "Record payment"}
      </Button>
      {open && <RecordFePaymentDialog {...p} onClose={() => setOpen(false)} />}
    </>
  );
}

function RecordFePaymentDialog({ caseId, caseRef, fe, feePaise, alreadyPaidPaise, owedPaise, onClose }: RecordFePaymentProps & { onClose: () => void }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<{ file: File; path: string } | null>(null);
  const [amount, setAmount] = useState(owedPaise > 0 ? paiseToInput(owedPaise) : "");
  const [paidOn, setPaidOn] = useState(() => istDayKey(new Date()));
  const [method, setMethod] = useState("upi");
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<FePaymentCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "uploading" | "saving">("idle");
  const [, start] = useTransition();
  const cash = method === "cash";

  const validate = () => validateFePayment({ amount, paid_on: paidOn, method, transaction_ref: ref, has_proof: !!file, note }, { now: new Date(), agreed_fee_paise: feePaise, already_paid_paise: alreadyPaidPaise });
  const live = check ? validate() : null; // after the first try, errors follow the typing
  const errors = (live ?? check)?.errors ?? {};
  const warnings = validate().warnings;
  const noteLen = note.trim().length;
  const noteErr = noteLen > 0 && noteLen < 3 ? "Write at least 3 characters, or leave the note empty." : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (step !== "idle") return;
    const c = validate();
    setCheck(c);
    setError(null);
    if (!c.value || noteErr) {
      form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
      return;
    }
    const v = c.value;
    let proofPath: string | null = null;
    if (file) {
      if (uploaded.current?.file === file) proofPath = uploaded.current.path;
      else {
        setStep("uploading");
        const up = await uploadProof(file, "fe", fe.id, requestId);
        if (!up.ok) {
          setStep("idle");
          setError(up.error);
          return;
        }
        uploaded.current = { file, path: up.path };
        proofPath = up.path;
      }
    }
    setStep("saving");
    const r = await recordFePaymentAction({
      requestId,
      caseId,
      caseRef,
      feUserId: fe.id,
      amountPaise: v.amount_paise,
      paidOn: v.paid_on,
      method: v.method,
      transactionRef: v.transaction_ref,
      proofPath,
      note: v.note ?? undefined,
    });
    setStep("idle");
    if (!r.ok) {
      setError(r.error);
      return;
    }
    toast({ message: `${formatInr(v.amount_paise)} to ${fe.name} recorded. They are asked to confirm it in the app.` });
    onClose();
    start(() => router.refresh());
  }

  const busy = step !== "idle";
  return (
    <ModalDialog
      open
      onClose={() => !busy && onClose()}
      title={`Pay ${fe.name}`}
      description={
        <>
          {caseRef} · {feePaise === null ? "no fee agreed yet" : <>fee {formatInr(feePaise)}, paid {formatInr(alreadyPaidPaise)}</>}
        </>
      }
      closeOnBackdrop={!busy}
      initialFocus="input[name=amount]"
    >
      <form ref={form} onSubmit={submit} data-enter-nav noValidate className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Amount (₹)" required error={errors.amount}>
            {(f) => <TextInput {...f} name="amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="text-right tabular-nums" />}
          </FormField>
          <FormField label="Paid on" required error={errors.paid_on}>
            {(f) => <DateField {...f} name="paid_on" value={paidOn} onValueChange={setPaidOn} max={istDayKey(new Date())} required />}
          </FormField>
          <FormField label="Method" required error={errors.method}>
            {(f) => <Select {...f} name="method" value={method} onChange={(e) => setMethod(e.target.value)} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABEL[m] }))} />}
          </FormField>
          <FormField label="Transaction id" required={!cash} error={errors.transaction_ref}>
            {(f) => <TextInput {...f} name="transaction_ref" autoComplete="off" spellCheck={false} value={ref} onChange={(e) => setRef(e.target.value)} placeholder={cash ? "Optional for cash" : "UPI ref / UTR"} />}
          </FormField>
        </div>
        <ProofPicker file={file} onFile={setFile} required={!cash} error={errors.proof} pasteTarget={form} />
        <FormField label="Note" error={check ? noteErr : null}>
          {(f) => <Textarea {...f} name="note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </FormField>
        {warnings.length > 0 && <InlineAlert tone="warning">{warnings.join(" ")}</InlineAlert>}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={busy} data-enter-nav-skip>
            Cancel
          </Button>
          <Button type="submit" disabled={busy} aria-disabled={busy}>
            {step === "uploading" ? "Uploading proof…" : step === "saving" ? "Recording…" : "Record payment"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
