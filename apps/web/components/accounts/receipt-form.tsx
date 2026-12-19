"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, DateField, FormField, InlineAlert, Select, StickyActions, TextInput, Textarea, toast, useUnsavedChangesGuard } from "@/components/ui";
import { allocateReceiptAction, recordInsurerReceiptAction } from "@/app/(app)/accounts/actions";
import { formatInr, MONEY_ERROR_TEXT, paiseToInput, parseInrInput } from "@/lib/accounts/money";
import { daysBetween, istDayKey } from "@/lib/accounts/ist";
import { autoFillOldestFirst, computeAllocation } from "@/lib/accounts/allocation";
import { methodLabel, PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from "@/lib/accounts/fe-payment";
import { formatDate } from "@/lib/format";
import type { OpenCase } from "@/lib/accounts/load";
import { ProofPicker, uploadProof } from "./proof-picker";

type Line = { ticked: boolean; amount: string };
type Existing = { id: string; received_on: string; amount_paise: number; tds_paise: number; method: string; transaction_ref: string | null; unallocated_paise: number };

function filled(total: number, cases: OpenCase[]): Record<string, Line> {
  const next: Record<string, Line> = {};
  const list = cases.map((c) => ({ case_id: c.case_id, outstanding_paise: c.outstanding_paise, has_bill: c.bill_paise !== null }));
  for (const l of autoFillOldestFirst(total, list)) next[l.case_id] = { ticked: l.amount_paise > 0, amount: l.amount_paise > 0 ? paiseToInput(l.amount_paise) : "" };
  return next;
}

const paiseOr0 = (s: string) => {
  const p = parseInrInput(s, { allowZero: true });
  return p.ok ? p.paise : 0;
};

/**
 * Record an insurer transfer and split it across that insurer's open cases (oldest first), or (existing) split the
 * "on account" remainder of an earlier transfer. Lines are filled from the oldest case until the money runs out, until
 * the user changes a line; "Fill oldest first" does it again. The running total shows what is split and what is left.
 */
export function ReceiptForm({ insurers, insurer, cases, existing }: { insurers: { id: string; name: string }[]; insurer: { id: string; name: string } | null; cases: OpenCase[]; existing?: Existing }) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<{ file: File; path: string } | null>(null);
  const today = istDayKey(new Date());

  const [receivedOn, setReceivedOn] = useState(today);
  const [credited, setCredited] = useState("");
  const [tds, setTds] = useState("");
  const [method, setMethod] = useState("neft");
  const [utr, setUtr] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [lines, setLines] = useState<Record<string, Line>>(() => (existing ? filled(existing.unallocated_paise, cases) : {}));
  const [manual, setManual] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "uploading" | "saving">("idle");
  const [done, setDone] = useState(false);
  const busy = step !== "idle" || done;

  const allocCases = useMemo(() => cases.map((c) => ({ case_id: c.case_id, outstanding_paise: c.outstanding_paise, has_bill: c.bill_paise !== null })), [cases]);
  const creditedP = existing ? existing.unallocated_paise : paiseOr0(credited);
  const tdsP = existing ? 0 : paiseOr0(tds);

  const fill = (total: number) => setLines(filled(total, cases));
  // Until a line is touched, the split follows the amounts typed above.
  const auto = (c: string, t: string) => {
    if (!manual) fill(paiseOr0(c) + paiseOr0(t));
  };

  const lineOf = (id: string): Line => lines[id] ?? { ticked: false, amount: "" };
  const setLine = (id: string, l: Partial<Line>) => {
    setManual(true);
    setLines((s) => ({ ...s, [id]: { ...lineOf(id), ...l } }));
  };

  const result = computeAllocation({
    credited_paise: creditedP,
    tds_paise: tdsP,
    lines: allocCases.map((c) => {
      const l = lineOf(c.case_id);
      return { ...c, amount_paise: l.ticked ? paiseOr0(l.amount) : 0 };
    }),
  });

  // field checks (the transfer); the split's own checks come from computeAllocation
  const fieldErr: Record<string, string | null> = {};
  if (!existing) {
    const cp = parseInrInput(credited, { allowZero: false });
    fieldErr.credited = cp.ok ? null : MONEY_ERROR_TEXT[cp.error];
    const tp = tds.trim() ? parseInrInput(tds, { allowZero: true }) : ({ ok: true, paise: 0 } as const);
    fieldErr.tds = tp.ok ? null : MONEY_ERROR_TEXT[tp.error];
    const ahead = daysBetween(today, receivedOn);
    fieldErr.received_on = ahead === null ? "Enter the date the money reached the bank." : ahead > 0 ? "The date cannot be in the future." : null;
    const ref = utr.trim();
    fieldErr.utr = method === "cash" ? (ref.length > 64 ? "At most 64 characters." : null) : !ref ? "Enter the UTR / transaction id." : ref.length < 3 || ref.length > 64 ? "The UTR must be 3 to 64 characters." : null;
    const n = note.trim().length;
    fieldErr.note = n > 0 && n < 3 ? "Write at least 3 characters, or leave the note empty." : null;
  }
  const lineErr = (id: string) => {
    const l = lineOf(id);
    if (!l.ticked || !l.amount.trim()) return null;
    const p = parseInrInput(l.amount, { allowZero: true });
    if (!p.ok) return MONEY_ERROR_TEXT[p.error];
    return result.issues.find((i) => i.case_id === id && i.severity === "error")?.message ?? null;
  };
  const badLines = allocCases.some((c) => lineErr(c.case_id));
  const fieldsOk = Object.values(fieldErr).every((e) => !e);
  const dirty = !!(credited || utr || file || note || manual);
  useUnsavedChangesGuard(dirty && !busy, { title: "Discard this payment?" });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !insurer) return;
    setTried(true);
    setError(null);
    if (!fieldsOk || badLines || !result.ok) {
      formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
      return;
    }
    const allocations = allocCases
      .map((c) => ({ caseId: c.case_id, amountPaise: lineOf(c.case_id).ticked ? paiseOr0(lineOf(c.case_id).amount) : 0 }))
      .filter((a) => a.amountPaise > 0);
    if (existing) {
      if (allocations.length === 0) return setError("Tick at least one case and enter its amount.");
      setStep("saving");
      const r = await allocateReceiptAction({ receiptId: existing.id, insurerId: insurer.id, allocations });
      setStep("idle");
      if (!r.ok) return setError(r.error);
      toast(`${formatInr(result.allocated_paise)} split across ${allocations.length} ${allocations.length === 1 ? "case" : "cases"}.`);
      setDone(true);
      router.push(`/accounts/insurers/${insurer.id}#receipts`);
      return;
    }
    let proofPath: string | null = null;
    if (file) {
      if (uploaded.current?.file === file) proofPath = uploaded.current.path;
      else {
        setStep("uploading");
        const up = await uploadProof(file, "insurer", insurer.id, requestId);
        if (!up.ok) {
          setStep("idle");
          return setError(up.error);
        }
        uploaded.current = { file, path: up.path };
        proofPath = up.path;
      }
    }
    setStep("saving");
    const r = await recordInsurerReceiptAction({
      requestId,
      insurerId: insurer.id,
      receivedOn,
      amountPaise: creditedP,
      tdsPaise: tdsP,
      method,
      transactionRef: utr.trim() || null,
      proofPath,
      note: note.trim() || undefined,
      allocations,
    });
    setStep("idle");
    if (!r.ok) return setError(r.error);
    toast({ message: `${formatInr(creditedP)} from ${insurer.name} recorded.`, action: { label: "Open ledger", href: `/accounts/insurers/${insurer.id}#receipts` } });
    setDone(true);
    router.push(`/accounts/insurers/${insurer.id}`);
  }

  const show = (k: string) => (tried ? fieldErr[k] : null);
  const total = result.total_paise;
  const summary = (
    <span className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm tabular-nums">
      <span>
        <span className="text-text-muted">Split </span>
        <span className="font-semibold">{formatInr(result.allocated_paise)}</span>
        <span className="text-text-muted"> of {formatInr(total)}</span>
      </span>
      {result.over_paise > 0 ? (
        <span className="font-semibold text-danger">Over by {formatInr(result.over_paise)}</span>
      ) : result.on_account_paise > 0 ? (
        <span className="text-warning">{formatInr(result.on_account_paise)} left on account</span>
      ) : total > 0 ? (
        <span className="text-success">Fully split</span>
      ) : null}
    </span>
  );
  const submitLabel = step === "uploading" ? "Uploading proof…" : step === "saving" ? "Recording…" : existing ? "Save split" : "Record payment";

  return (
    <form ref={formRef} onSubmit={submit} noValidate data-enter-nav className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-6">
      <section aria-labelledby="transfer-h" className="dash-card space-y-4 p-4 sm:p-5 lg:sticky lg:top-4">
        <h2 id="transfer-h" className="text-base font-semibold">
          {existing ? "Transfer" : "The transfer"}
        </h2>
        {existing ? (
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">{insurer?.name}</dt>
              <dd>{formatDate(existing.received_on)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">{methodLabel(existing.method)}</dt>
              <dd className="font-mono text-[13px]">{existing.transaction_ref ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-muted">Credited + TDS</dt>
              <dd className="tabular-nums">{formatInr(existing.amount_paise + existing.tds_paise)}</dd>
            </div>
            <div className="flex justify-between gap-3 border-t border-slate-100 pt-2">
              <dt className="font-medium">On account, to split</dt>
              <dd className="font-semibold tabular-nums">{formatInr(existing.unallocated_paise)}</dd>
            </div>
          </dl>
        ) : (
          <>
            <FormField label="Insurer" required>
              {(f) => (
                <Select
                  {...f}
                  name="insurer"
                  value={insurer?.id ?? ""}
                  placeholder="Choose the insurer"
                  options={insurers.map((i) => ({ value: i.id, label: i.name }))}
                  onChange={(e) => router.replace(e.target.value ? `/accounts/receipts/new?insurer=${e.target.value}` : "/accounts/receipts/new")}
                />
              )}
            </FormField>
            {insurer && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <FormField label="Credited (₹)" required error={show("credited")}>
                    {(f) => (
                      <TextInput
                        {...f}
                        name="credited"
                        inputMode="decimal"
                        autoComplete="off"
                        autoFocus
                        value={credited}
                        onChange={(e) => {
                          setCredited(e.target.value);
                          auto(e.target.value, tds);
                        }}
                        className="text-right tabular-nums"
                      />
                    )}
                  </FormField>
                  <FormField label="TDS (₹)" error={show("tds")}>
                    {(f) => (
                      <TextInput
                        {...f}
                        name="tds"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="0"
                        value={tds}
                        onChange={(e) => {
                          setTds(e.target.value);
                          auto(credited, e.target.value);
                        }}
                        className="text-right tabular-nums"
                      />
                    )}
                  </FormField>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <FormField label="Received on" required error={show("received_on")}>
                    {(f) => <DateField {...f} name="received_on" value={receivedOn} onValueChange={setReceivedOn} max={today} required />}
                  </FormField>
                  <FormField label="Method" required>
                    {(f) => <Select {...f} name="method" value={method} onChange={(e) => setMethod(e.target.value)} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABEL[m] }))} />}
                  </FormField>
                </div>
                <FormField label="UTR / transaction id" required={method !== "cash"} error={show("utr")}>
                  {(f) => <TextInput {...f} name="utr" autoComplete="off" spellCheck={false} value={utr} onChange={(e) => setUtr(e.target.value)} />}
                </FormField>
                <ProofPicker file={file} onFile={setFile} pasteTarget={formRef} label="Proof (remittance mail or statement)" />
                <FormField label="Note" error={show("note")}>
                  {(f) => <Textarea {...f} name="note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
                </FormField>
              </>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="split-h" className="dash-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 id="split-h" className="text-base font-semibold">
              Which cases does it pay?
            </h2>
          </div>
          {insurer && cases.length > 0 && (
            <Button variant="secondary" data-enter-nav-skip disabled={total <= 0} onClick={() => (setManual(false), fill(total))}>
              Fill oldest first
            </Button>
          )}
        </div>
        {!insurer ? (
          <p className="px-4 py-8 text-center text-sm text-text-muted sm:px-5">Choose the insurer to see its unpaid cases.</p>
        ) : cases.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-text-muted sm:px-5">{insurer.name} has no unpaid case. The whole amount stays on account until you split it later.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {cases.map((c) => {
              const l = lineOf(c.case_id);
              const err = lineErr(c.case_id);
              const age = c.ageing_from ? daysBetween(c.ageing_from, today) : null;
              const warn = l.ticked && paiseOr0(l.amount) > 0 && c.bill_paise === null;
              return (
                <li key={c.case_id} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_8rem_9rem] sm:px-5 ${l.ticked ? "bg-primary-soft/40" : ""}`}>
                  <input
                    type="checkbox"
                    aria-label={`Pay ${c.case_ref}`}
                    checked={l.ticked}
                    data-enter-nav-skip
                    onChange={(e) =>
                      setLine(c.case_id, {
                        ticked: e.target.checked,
                        amount: e.target.checked && !l.amount ? (c.outstanding_paise > 0 ? paiseToInput(Math.min(c.outstanding_paise, Math.max(0, result.on_account_paise) || c.outstanding_paise)) : "") : l.amount,
                      })
                    }
                    className="size-5 rounded border-slate-300 accent-[var(--color-primary)] sm:size-4"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium sm:truncate">
                      {c.case_ref}
                      {c.insured_name && (
                        <span className="block truncate font-normal text-text-muted sm:inline">
                          <span className="max-sm:hidden"> · </span>
                          {c.insured_name}
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-text-muted sm:truncate">
                      {[
                        c.invoice_no ? `Invoice ${c.invoice_no}` : c.bill_paise === null ? (warn ? null : <span key="nb" className="text-warning">No bill yet</span>) : "No invoice no.",
                        age !== null ? (
                          <span key="age" className={age > 90 ? "font-medium text-danger" : age > 30 ? "text-warning" : ""}>
                            {age} days
                          </span>
                        ) : null,
                      ]
                        .filter(Boolean)
                        .map((x, i) => (
                          <span key={i}>
                            {i > 0 && " · "}
                            {x}
                          </span>
                        ))}
                      {c.bill_paise !== null && <span className="sm:hidden"> · owes {formatInr(c.outstanding_paise)}</span>}
                    </p>
                  </div>
                  <p className="hidden text-right text-sm tabular-nums sm:block">
                    {c.bill_paise === null ? <span className="text-slate-400">—</span> : formatInr(c.outstanding_paise)}
                    <span className="block text-[11px] text-text-muted">owed</span>
                  </p>
                  <div className="w-28 sm:w-auto">
                    <TextInput
                      aria-label={`Amount for ${c.case_ref}`}
                      aria-invalid={err ? true : undefined}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={l.ticked ? l.amount : ""}
                      onChange={(e) => setLine(c.case_id, { amount: e.target.value, ticked: e.target.value.trim() !== "" })}
                      className="text-right tabular-nums"
                    />
                  </div>
                  {(err || warn) && <p className={`col-span-full text-xs sm:col-start-2 ${err ? "text-danger" : "text-warning"}`}>{err ?? "No bill on this case yet; the amount is kept against it anyway."}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {insurer && (
          <div className="space-y-3 border-t border-slate-100 px-4 py-4 sm:px-5">
            {tried && result.errors.length > 0 && <InlineAlert tone="danger">{result.errors.join(" ")}</InlineAlert>}
            {tried && !fieldsOk && <InlineAlert tone="danger">Check the transfer details on the left.</InlineAlert>}
            {error && <InlineAlert tone="danger">{error}</InlineAlert>}
            <div ref={footer} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {cases.length > 0 ? summary : <span />}
              <Button type="submit" disabled={busy}>
                {submitLabel}
              </Button>
            </div>
          </div>
        )}
      </section>
      {insurer && (
        <StickyActions anchorRef={footer} status={summary}>
          <Button type="submit" disabled={busy}>
            {submitLabel}
          </Button>
        </StickyActions>
      )}
    </form>
  );
}
