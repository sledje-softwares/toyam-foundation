import Link from "next/link";
import { notFound } from "next/navigation";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import { loadInsurerAccount, type InsurerAccountData } from "@/lib/accounts/load";
import { AGE_BUCKETS, AGE_BUCKET_LABEL, isAgeBucket, type AgeBucket } from "@/lib/accounts/ageing";
import { methodLabel } from "@/lib/accounts/fe-payment";
import { caseMoneyHref } from "@/lib/accounts/summary";
import { ButtonLink, ErrorState, PageHeader } from "@/components/ui";
import { Money } from "@/components/accounts/money-ui";
import { Card, ROW, RowLink, Table, Td, type Col } from "@/components/accounts/table";
import { ProofLink } from "@/components/accounts/payments";
import { VoidReceiptButton } from "@/components/accounts/payment-actions";

export const metadata = { title: "Insurer account" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BUCKET_COL: Record<AgeBucket, keyof InsurerAccountData["insurer"]> = {
  "0_30": "outstanding_0_30_paise",
  "31_60": "outstanding_31_60_paise",
  "61_90": "outstanding_61_90_paise",
  "90_plus": "outstanding_90_plus_paise",
};
const BAR: Record<AgeBucket, string> = { "0_30": "bg-slate-300", "31_60": "bg-amber-300", "61_90": "bg-amber-500", "90_plus": "bg-red-500" };

/**
 * D93 one insurer's ledger: "what does this insurer owe us, and since when?". Outstanding by age, the cases (owed only
 * by default), then the transfers with their split, proof and Void. Main action: Record payment from this insurer.
 */
export default async function InsurerAccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole(ACCOUNTS_ROLES);
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const all = (await searchParams).show === "all";
  const supabase = await createClient();
  const data = await loadInsurerAccount(supabase, id.toLowerCase());
  if (data === "error") {
    return (
      <>
        <PageHeader title="Insurer" breadcrumbs={[{ label: "Accounts", href: "/accounts" }, { label: "Insurer" }]} />
        <ErrorState what="This insurer's account" />
      </>
    );
  }
  if (!data) notFound();
  const ins = data.insurer;
  const outstanding = ins.outstanding_paise ?? 0;
  const max = Math.max(1, ...AGE_BUCKETS.map((b) => Number(ins[BUCKET_COL[b]] ?? 0)));

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title={ins.insurer_name}
        breadcrumbs={[{ label: "Accounts", href: "/accounts#insurers" }, { label: ins.insurer_name }]}
        actions={<ButtonLink href={`/accounts/receipts/new?insurer=${ins.insurer_id}`}>Record payment from {shortName(ins.insurer_name)}</ButtonLink>}
      />
      <section aria-label="Outstanding" className="dash-card -mt-2 grid grid-cols-1 overflow-hidden md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:divide-x md:divide-slate-100">
        <div className="px-4 py-4 sm:px-5">
          <p className="text-[13px] font-medium text-text-muted">Owes us</p>
          <p className="mt-1 text-[1.75rem] font-semibold leading-none tracking-tight tabular-nums">
            <Money paise={outstanding} />
          </p>
          <p className="mt-2 text-xs text-text-muted">
            {ins.cases_outstanding ?? 0} {ins.cases_outstanding === 1 ? "case" : "cases"} · received <Money paise={ins.received_paise} /> of <Money paise={ins.billed_paise} /> billed
          </p>
          {(ins.unallocated_paise ?? 0) > 0 && (
            <p className="mt-2 text-sm text-warning">
              <Money paise={ins.unallocated_paise} /> received but not split to cases
            </p>
          )}
        </div>
        <ul aria-label="Outstanding by age" className="space-y-2 border-t border-slate-100 px-4 py-4 sm:px-5 md:border-t-0">
          {AGE_BUCKETS.map((b) => {
            const v = Number(ins[BUCKET_COL[b]] ?? 0);
            return (
              <li key={b} className="grid grid-cols-[6.5rem_minmax(0,1fr)_7.5rem] items-center gap-3 text-sm">
                <span className={b === "90_plus" && v > 0 ? "font-medium text-danger" : "text-text-muted"}>{AGE_BUCKET_LABEL[b]}</span>
                <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <span className={`block h-full rounded-full ${BAR[b]}`} style={{ width: `${v > 0 ? Math.max(2, (v / max) * 100) : 0}%` }} />
                </span>
                <Money paise={v} tone={b === "90_plus" && v > 0 ? "red" : "neutral"} className={`block text-right ${v > 0 ? "font-medium" : "text-slate-300"}`} />
              </li>
            );
          })}
        </ul>
      </section>
      <CasesCard data={data} all={all} />
      <ReceiptsCard data={data} />
    </div>
  );
}

/** "ICICI Lombard General Insurance" → "ICICI Lombard" for the button. */
function shortName(n: string) {
  const w = n.split(/\s+/);
  return w.length > 2 ? w.slice(0, 2).join(" ") : n;
}

function age(days: number | null, bucket: string | null) {
  if (days === null || !isAgeBucket(bucket)) return <span className="text-slate-300">—</span>;
  const cls = bucket === "90_plus" ? "font-medium text-danger" : bucket === "0_30" ? "text-text-muted" : "text-warning";
  return <span className={`whitespace-nowrap tabular-nums ${cls}`}>{days} d</span>;
}

function CasesCard({ data, all }: { data: InsurerAccountData; all: boolean }) {
  const owed = data.cases.filter((c) => (c.insurer_outstanding_paise ?? 0) > 0 || c.no_bill);
  const rows = (all ? data.cases.filter((c) => c.bill_paise !== null || c.no_bill || (c.received_paise ?? 0) > 0) : owed).sort(
    (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1) || a.case_ref.localeCompare(b.case_ref),
  );
  const cols: Col[] = [
    { label: "Case" },
    { label: "Invoice", hideSm: true },
    { label: "Bill", right: true, hideSm: true },
    { label: "Received", right: true, hideSm: true },
    { label: "Outstanding", right: true },
    { label: "Age", right: true },
  ];
  const base = `/accounts/insurers/${data.insurer.insurer_id}`;
  const tab = (on: boolean) => `inline-flex min-h-11 items-center rounded-full px-3 sm:min-h-8 ${on ? "bg-slate-900 text-white" : "text-text-muted hover:bg-slate-100 hover:text-text"}`;
  return (
    <Card
      id="cases"
      title="Cases"
      aside={
        <nav aria-label="Which cases" className="flex gap-1 text-[13px] font-medium">
          <Link href={`${base}#cases`} aria-current={!all ? "true" : undefined} className={tab(!all)} scroll={false}>
            Owed ({owed.length})
          </Link>
          <Link href={`${base}?show=all#cases`} aria-current={all ? "true" : undefined} className={tab(all)} scroll={false}>
            All billed
          </Link>
        </nav>
      }
    >
      {rows.length === 0 ? (
        <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">{all ? "No case billed yet." : "Nothing owed. Every billed case is settled."}</p>
      ) : (
        <Table cols={cols} caption={`Cases of ${data.insurer.insurer_name}`}>
          {rows.map((c) => (
            <tr key={c.case_id} className={ROW}>
              <Td first>
                <RowLink href={caseMoneyHref(c.case_ref)}>{c.case_ref}</RowLink>
                {c.insured_name && <span className="block max-w-[16rem] truncate text-xs text-text-muted">{c.insured_name}</span>}
              </Td>
              <Td col={cols[1]}>
                {c.invoice_no || c.invoice_date ? (
                  <>
                    <span className="block max-w-[10rem] truncate">{c.invoice_no ?? "—"}</span>
                    {c.invoice_date && <span className="block text-xs text-text-muted">{formatDate(c.invoice_date)}</span>}
                  </>
                ) : (
                  <span className="text-slate-300">—</span>
                )}
              </Td>
              <Td col={cols[2]}>{c.bill_paise === null ? <span className="text-warning">No bill</span> : <Money paise={c.bill_paise} />}</Td>
              <Td col={cols[3]}>
                <Money paise={c.received_paise} className="text-text-muted" />
              </Td>
              <Td col={cols[4]}>
                {c.bill_paise === null ? (
                  <span className="text-warning max-sm:inline sm:hidden">No bill</span>
                ) : (c.insurer_outstanding_paise ?? 0) > 0 ? (
                  <Money paise={c.insurer_outstanding_paise} className="font-semibold" />
                ) : (
                  <span className="text-success">Settled</span>
                )}
              </Td>
              <Td col={cols[5]} last>
                {age(c.age_days, c.ageing_bucket)}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function ReceiptsCard({ data }: { data: InsurerAccountData }) {
  return (
    <Card id="receipts" title="Payments received">
      {data.receipts.length === 0 ? (
        <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">No transfer recorded yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {data.receipts.map((r) => {
            const left = r.unallocated_paise ?? 0;
            return (
              <li key={r.id} className={`px-4 py-3 sm:px-5 ${r.voided ? "text-text-muted" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <p className="min-w-0 text-sm">
                    <span className="font-medium">{formatDate(r.received_on)}</span>
                    <span className="text-slate-300"> · </span>
                    <span className="text-text-muted">
                      {methodLabel(r.method)}
                      {r.transaction_ref && <span className="font-mono text-[13px]"> {r.transaction_ref}</span>}
                    </span>
                  </p>
                  <p className="text-right text-sm">
                    <Money paise={r.amount_paise} className={`font-semibold ${r.voided ? "line-through decoration-slate-400" : ""}`} />
                    {r.tds_paise > 0 && (
                      <span className="block text-xs text-text-muted">
                        + TDS <Money paise={r.tds_paise} />
                      </span>
                    )}
                  </p>
                </div>
                {r.voided ? (
                  <p className="mt-1 text-sm">Voided{r.void_reason ? `: ${r.void_reason}` : ""}</p>
                ) : (
                  <>
                    {r.allocations.filter((a) => !a.voided_at).length > 0 && (
                      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
                        {r.allocations
                          .filter((a) => !a.voided_at)
                          .map((a) => (
                            <li key={a.id}>
                              <Link href={caseMoneyHref(a.case_ref)} className="text-text hover:text-primary hover:underline">
                                {a.case_ref}
                              </Link>{" "}
                              <Money paise={a.amount_paise} className="text-text-muted" />
                            </li>
                          ))}
                      </ul>
                    )}
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
                      <span className="flex flex-wrap items-center gap-x-3">
                        {left > 0 && (
                          <span className="text-warning">
                            <Money paise={left} /> on account
                          </span>
                        )}
                        {left > 0 && (
                          <Link href={`/accounts/receipts/new?receipt=${r.id}`} className="inline-flex min-h-11 items-center font-medium text-blue-700 hover:underline sm:min-h-0">
                            Split to cases
                          </Link>
                        )}
                        {r.proof_path && <ProofLink kind="receipt" id={r.id} />}
                      </span>
                      <VoidReceiptButton receipt={r} />
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
