import Link from "next/link";
import { formatDate, formatDateTime } from "@/lib/format";
import { methodLabel } from "@/lib/accounts/fe-payment";
import { proofHref } from "@/lib/accounts/proof";
import type { PaymentWithEvents } from "@/lib/accounts/load";
import { Money, PaymentStatusBadge } from "./money-ui";
import { PaymentActions } from "./payment-actions";

const EVENT: Record<string, string> = {
  recorded: "Recorded",
  received: "Field operator: received",
  not_received: "Field operator: not received",
  wrong_amount: "Field operator: wrong amount",
  reopened: "Asked to check again",
  voided: "Voided",
  office_note: "Note",
};

/** The FE's latest answer when it disputes the payment (what they said is the first thing to read). */
function disputeNote(p: PaymentWithEvents) {
  const e = [...p.events].reverse().find((x) => x.kind === "not_received" || x.kind === "wrong_amount");
  return e ? { label: e.kind === "wrong_amount" ? "Wrong amount" : "Not received", note: e.note, at: e.at } : null;
}

export function ProofLink({ kind, id }: { kind: "fe" | "receipt"; id: string }) {
  return (
    <a href={proofHref(kind, id)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 font-medium text-blue-700 hover:underline sm:min-h-0">
      Proof
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M6 3.5h6.5V10M12.5 3.5L4 12" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** One payment: when, how, how much and its state; the FE's dispute note; history on demand; the allowed actions. */
export function PaymentItem({ p, feName, caseRef }: { p: PaymentWithEvents; feName: string; caseRef?: string }) {
  const voided = p.status === "void";
  const dispute = p.status === "disputed" ? disputeNote(p) : null;
  const voidEvent = voided ? [...p.events].reverse().find((e) => e.kind === "voided") : null;
  return (
    <li className={`py-3 ${voided ? "text-text-muted" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm">
            {caseRef && (
              <Link href={`/cases/${encodeURIComponent(caseRef)}/money`} className="font-medium text-text hover:text-primary hover:underline">
                {caseRef}
              </Link>
            )}
            {caseRef && <span className="text-slate-300"> · </span>}
            <span className={caseRef ? "text-text-muted" : "font-medium"}>{formatDate(p.paid_on)}</span>
            <span className="text-slate-300"> · </span>
            <span className="text-text-muted">
              {methodLabel(p.method)}
              {p.transaction_ref && <span className="font-mono text-[13px]"> {p.transaction_ref}</span>}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <Money paise={p.amount_paise} className={`text-sm font-semibold ${voided ? "line-through decoration-slate-400" : ""}`} />
          <PaymentStatusBadge status={p.status} />
        </div>
      </div>
      {dispute && (
        <p className="mt-1.5 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          <span className="font-medium">{dispute.label}:</span> {dispute.note ?? "no note"} <span className="text-xs text-red-700/80">· {formatDateTime(dispute.at)}</span>
        </p>
      )}
      {voidEvent?.note && <p className="mt-1 text-sm">Voided: {voidEvent.note}</p>}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
        <span className="flex flex-wrap items-center gap-x-3">
          {p.proof_path ? <ProofLink kind="fe" id={p.id} /> : <span className="text-text-muted">No proof (cash)</span>}
          {p.events.length > 1 && (
            <details className="group">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-text-muted hover:text-text sm:min-h-0 [&::-webkit-details-marker]:hidden">
                History ({p.events.length})
                <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <ol className="mt-1 space-y-1 border-l-2 border-slate-100 pl-3 text-[13px]">
                {p.events.map((e) => (
                  <li key={e.id}>
                    <span className="font-medium text-text">{EVENT[e.kind] ?? e.kind}</span>
                    {e.kind !== "received" && e.kind !== "not_received" && e.kind !== "wrong_amount" && <span className="text-text-muted"> by {e.by_name}</span>}
                    <span className="text-text-muted"> · {formatDateTime(e.at)}</span>
                    {e.note && <span className="block text-text-muted">{e.note}</span>}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </span>
        <PaymentActions payment={p} feName={feName} />
      </div>
    </li>
  );
}
