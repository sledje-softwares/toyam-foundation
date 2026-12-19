import Link from "next/link";
import { notFound } from "next/navigation";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import { loadCaseMoney, type CaseMoneyData, type FeLine } from "@/lib/accounts/load";
import { methodLabel } from "@/lib/accounts/fe-payment";
import { AGE_BUCKET_LABEL, isAgeBucket } from "@/lib/accounts/ageing";
import { ErrorState } from "@/components/ui";
import { Money, ToneBadge } from "@/components/accounts/money-ui";
import { PaymentItem, ProofLink } from "@/components/accounts/payments";
import { RecordFePaymentButton } from "@/components/accounts/record-fe-payment";
import { SetBillButton, SetFeeButton } from "@/components/accounts/set-amount";
import { loadCase, refParam } from "../load";

export const metadata = { title: "Money" };

/**
 * D93 case "Money" tab (orchestrator / admin only; the tab is not even in an office user's markup, and this page sends
 * them to /forbidden). Question: "is the money on this case settled both ways?" Two blocks: what the insurer owes us,
 * and, per field operator who holds or held a task, the fee and what we sent (Record payment is the main action).
 */
export default async function CaseMoneyPage({ params }: { params: Promise<{ ref: string }> }) {
  await requireRole(ACCOUNTS_ROLES);
  const ref = refParam((await params).ref);
  const c = ref ? await loadCase(ref) : null;
  if (!c || c === "error") notFound();
  const supabase = await createClient();
  const data = await loadCaseMoney(supabase, c.id);
  if (data === "error") return <ErrorState what="Money on this case" />;
  if (!data) notFound();
  const cancelled = c.status === "cancelled";
  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-6">
      <InsurerBlock data={data} caseRef={c.case_ref} />
      <FeBlock lines={data.fes} caseId={c.id} caseRef={c.case_ref} cancelled={cancelled} />
    </div>
  );
}

function BlockHead({ title, state, action }: { title: string; state: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="mt-0.5 text-sm">{state}</div>
      </div>
      {action}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function InsurerBlock({ data, caseRef }: { data: CaseMoneyData; caseRef: string }) {
  const m = data.money;
  const received = m.received_paise ?? 0;
  const out = m.insurer_outstanding_paise;
  const bucket = isAgeBucket(m.ageing_bucket) ? m.ageing_bucket : null;
  const state =
    m.bill_paise === null ? (
      m.no_bill ? (
        <ToneBadge tone="amber">Submitted without a bill</ToneBadge>
      ) : (
        <span className="text-text-muted">No bill yet</span>
      )
    ) : out === 0 ? (
      <ToneBadge tone="green">Settled</ToneBadge>
    ) : (
      <span className="flex flex-wrap items-center gap-2">
        <Money paise={out} className="font-semibold" /> <span className="text-text-muted">outstanding</span>
        {bucket && <ToneBadge tone={bucket === "90_plus" ? "red" : bucket === "0_30" ? "neutral" : "amber"}>{m.age_days} days</ToneBadge>}
      </span>
    );
  return (
    <section aria-label={`Insurer: ${m.insurer_name}`} className="dash-card p-4 sm:p-5">
      <BlockHead
        title={m.insurer_name}
        state={state}
        action={<SetBillButton caseId={m.case_id} caseRef={caseRef} insurerName={m.insurer_name} bill={data.bill} receivedPaise={received} variant={m.bill_paise === null ? "primary" : "secondary"} />}
      />
      {m.bill_paise !== null && (
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <Fact label="Bill">
            <Money paise={m.bill_paise} />
          </Fact>
          <Fact label="Received">
            <Money paise={received} />
          </Fact>
          <Fact label="Invoice">
            {m.invoice_no || m.invoice_date ? (
              <>
                {m.invoice_no && <span className="block truncate">{m.invoice_no}</span>}
                {m.invoice_date && <span className="block text-text-muted">{formatDate(m.invoice_date)}</span>}
              </>
            ) : (
              <span className="text-text-muted">—</span>
            )}
          </Fact>
        </dl>
      )}
      {bucket && m.invoice_date === null && <p className="mt-2 text-xs text-text-muted">Age counted from the submission date ({AGE_BUCKET_LABEL[bucket]}).</p>}
      {data.received.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <h3 className="text-[13px] font-semibold text-text">Received from the insurer</h3>
          <ul className="divide-y divide-slate-100">
            {data.received.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
                <span className="min-w-0">
                  {a.receipt ? formatDate(a.receipt.received_on) : "—"}
                  <span className="text-slate-300"> · </span>
                  <span className="text-text-muted">
                    {a.receipt ? methodLabel(a.receipt.method) : ""}
                    {a.receipt?.transaction_ref && <span className="font-mono text-[13px]"> {a.receipt.transaction_ref}</span>}
                  </span>
                  {a.receipt?.proof_path && (
                    <>
                      <span className="text-slate-300"> · </span>
                      <ProofLink kind="receipt" id={a.receipt_id} />
                    </>
                  )}
                </span>
                <Money paise={a.amount_paise} className="font-medium" />
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-sm">
        <Link href={`/accounts/insurers/${m.insurer_id}`} className="font-medium text-blue-700 hover:underline">
          {m.insurer_name} account
        </Link>
      </p>
    </section>
  );
}

function feState(l: FeLine) {
  if (!l.fee) return <span className="text-text-muted">No fee agreed</span>;
  const disputed = l.payments.some((p) => p.status === "disputed");
  const awaiting = l.payments.some((p) => p.status === "awaiting_fe");
  if (disputed) return <ToneBadge tone="red">Disputed</ToneBadge>;
  if (l.owed_paise === 0) return awaiting ? <ToneBadge tone="amber">Paid, waiting for the FE to confirm</ToneBadge> : <ToneBadge tone="green">Settled</ToneBadge>;
  // the payment rows below carry their own "Awaiting FE" badges
  return (
    <span>
      <Money paise={l.owed_paise} className="font-semibold" /> <span className="text-text-muted">owed</span>
    </span>
  );
}

function FeBlock({ lines, caseId, caseRef, cancelled }: { lines: FeLine[]; caseId: string; caseRef: string; cancelled: boolean }) {
  return (
    <section aria-labelledby="fe-money-h" className="dash-card p-4 sm:p-5">
      <h2 id="fe-money-h" className="text-base font-semibold">
        Field operators
      </h2>
      {lines.length === 0 ? (
        <p className="mt-1 text-sm text-text-muted">No field operator has held a task on this case yet.</p>
      ) : (
        <ul className="mt-1 divide-y divide-slate-100">
          {lines.map((l) => {
            const nonVoid = l.payments.filter((p) => p.status !== "void").reduce((s, p) => s + p.amount_paise, 0);
            return (
              <li key={l.fe_user_id} className="py-4 first:pt-3 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">
                      <Link href={`/accounts/fe/${l.fe_user_id}`} className="hover:text-primary hover:underline">
                        {l.full_name}
                      </Link>
                      {!l.is_active && <span className="ml-2 text-xs font-normal text-text-muted">inactive</span>}
                    </p>
                    <div className="mt-0.5 text-sm">{feState(l)}</div>
                  </div>
                  {!cancelled && (
                    <RecordFePaymentButton
                      caseId={caseId}
                      caseRef={caseRef}
                      fe={{ id: l.fe_user_id, name: l.full_name }}
                      feePaise={l.fee?.amount_paise ?? null}
                      alreadyPaidPaise={nonVoid}
                      owedPaise={l.owed_paise}
                      variant={(l.owed_paise > 0 || !l.fee) && !l.payments.some((p) => p.status === "disputed") ? "primary" : "secondary"}
                    />
                  )}
                </div>
                <dl className="mt-3 flex flex-wrap items-start gap-x-8 gap-y-2">
                  <Fact label="Fee">
                    <span className="inline-flex items-center gap-1">
                      <Money paise={l.fee?.amount_paise} />
                      <SetFeeButton caseId={caseId} caseRef={caseRef} fe={{ id: l.fe_user_id, name: l.full_name }} fee={l.fee} paidPaise={nonVoid} />
                    </span>
                  </Fact>
                  <Fact label="Paid">
                    <Money paise={l.paid_paise} />
                  </Fact>
                </dl>
                {l.payments.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 border-t border-slate-100">
                    {l.payments.map((p) => (
                      <PaymentItem key={p.id} p={p} feName={l.full_name} />
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
