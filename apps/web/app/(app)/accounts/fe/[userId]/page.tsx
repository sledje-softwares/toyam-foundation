import Link from "next/link";
import { notFound } from "next/navigation";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatPhone } from "@/lib/format";
import { loadFeAccount, type FeCaseLine } from "@/lib/accounts/load";
import { caseMoneyHref } from "@/lib/accounts/summary";
import { ErrorState, PageHeader } from "@/components/ui";
import { Money, ToneBadge } from "@/components/accounts/money-ui";
import { Card, Table, Td, type Col } from "@/components/accounts/table";
import { PaymentItem } from "@/components/accounts/payments";
import { RecordFePaymentButton } from "@/components/accounts/record-fe-payment";
import { SetFeeButton } from "@/components/accounts/set-amount";

export const metadata = { title: "Field operator account" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * D93 one field operator: "what do we owe this person, and did they get what we sent?". Disputes first (what the FE
 * said, Ask again / Void), then each case with fee / paid / owed and Record payment, then the payment history.
 */
export default async function FeAccountPage({ params }: { params: Promise<{ userId: string }> }) {
  await requireRole(ACCOUNTS_ROLES);
  const { userId } = await params;
  if (!UUID.test(userId)) notFound();
  const supabase = await createClient();
  const data = await loadFeAccount(supabase, userId.toLowerCase());
  if (data === "error") {
    return (
      <>
        <PageHeader title="Field operator" breadcrumbs={[{ label: "Accounts", href: "/accounts" }, { label: "Field operator" }]} />
        <ErrorState what="This field operator's account" />
      </>
    );
  }
  if (!data) notFound();
  const { fe } = data;
  const disputed = data.payments.filter((p) => p.status === "disputed");
  const others = data.payments.filter((p) => p.status !== "disputed");
  const facts = [fe.phone ? formatPhone(fe.phone) : null, fe.region, fe.is_active ? null : "Inactive"].filter(Boolean);

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title={fe.full_name}
        breadcrumbs={[{ label: "Accounts", href: "/accounts#fes" }, { label: fe.full_name }]}
        description={facts.length ? facts.join(" · ") : undefined}
      />
      <dl className="dash-card -mt-2 grid grid-cols-2 gap-px overflow-hidden bg-slate-100 sm:grid-cols-4">
        <Figure label="We owe" value={<Money paise={fe.outstanding_paise} />} strong />
        <Figure label="Sent, not yet confirmed" value={(fe.awaiting_paise ?? 0) > 0 ? <Money paise={fe.awaiting_paise} tone="amber" /> : <Money paise={0} className="text-slate-300" />} />
        <Figure label="Disputed" value={(fe.disputed_paise ?? 0) > 0 ? <Money paise={fe.disputed_paise} tone="red" /> : <Money paise={0} className="text-slate-300" />} />
        <Figure label="Confirmed by them" value={<Money paise={fe.confirmed_paise} />} />
      </dl>

      {disputed.length > 0 && (
        <section aria-labelledby="disp-h" className="dash-card border-red-200 p-4 sm:p-5">
          <h2 id="disp-h" className="text-base font-semibold text-danger">
            {fe.full_name} says {disputed.length === 1 ? "this payment did" : "these payments did"} not arrive as recorded
          </h2>
          <ul className="mt-1 divide-y divide-slate-100">
            {disputed.map((p) => (
              <PaymentItem key={p.id} p={p} feName={fe.full_name} caseRef={p.case_ref} />
            ))}
          </ul>
        </section>
      )}

      <CasesCard lines={data.cases} fe={{ id: fe.fe_user_id, name: fe.full_name }} />

      <Card id="payments" title="Payments" aside={others.length > 0 ? <span>{others.length}</span> : undefined}>
        {others.length === 0 ? (
          <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">{disputed.length ? "No other payments." : "Nothing paid yet."}</p>
        ) : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100 px-4 sm:px-5">
            {others.map((p) => (
              <PaymentItem key={p.id} p={p} feName={fe.full_name} caseRef={p.case_ref} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Figure({ label, value, strong = false }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="bg-surface px-4 py-3 sm:px-5">
      <dt className="text-[13px] font-medium text-text-muted">{label}</dt>
      <dd className={`mt-1 font-semibold tabular-nums ${strong ? "text-2xl" : "text-lg"}`}>{value}</dd>
    </div>
  );
}

function lineState(l: FeCaseLine) {
  if (l.status === "cancelled") return <span className="text-text-muted">Case cancelled</span>;
  if (!l.fee) return <ToneBadge tone="amber">No fee</ToneBadge>;
  if (l.payments.some((p) => p.status === "disputed")) return <ToneBadge tone="red">Disputed</ToneBadge>;
  if (l.payments.some((p) => p.status === "awaiting_fe")) return <ToneBadge tone="amber">Awaiting FE</ToneBadge>;
  if (l.owed_paise === 0) return <ToneBadge tone="green">Settled</ToneBadge>;
  return <span className="text-text-muted">Owed</span>;
}

function CasesCard({ lines, fe }: { lines: FeCaseLine[]; fe: { id: string; name: string } }) {
  const cols: Col[] = [{ label: "Case" }, { label: "Fee", right: true, hideSm: true }, { label: "Paid", right: true, hideSm: true }, { label: "Owed", right: true }, { label: "Status", hideSm: true }, { label: "", right: true }];
  // what is owed first, then the newest
  const sorted = [...lines].sort((a, b) => Number(b.owed_paise > 0 || !b.fee) - Number(a.owed_paise > 0 || !a.fee));
  return (
    <Card id="cases" title="Cases">
      {sorted.length === 0 ? (
        <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">No task on any case yet.</p>
      ) : (
        <Table cols={cols} caption={`Cases of ${fe.name} with fee, paid and owed`}>
          {sorted.map((l) => {
            const nonVoid = l.payments.filter((p) => p.status !== "void").reduce((s, p) => s + p.amount_paise, 0);
            return (
              <tr key={l.case_id}>
                <Td first>
                  <Link href={caseMoneyHref(l.case_ref)} className="font-medium hover:text-primary hover:underline">
                    {l.case_ref}
                  </Link>
                  {l.insured_name && <span className="block max-w-[11rem] truncate text-xs sm:max-w-[16rem] text-text-muted">{l.insured_name}</span>}
                </Td>
                <Td col={cols[1]}>
                  <span className="inline-flex items-center justify-end gap-0.5">
                    <Money paise={l.fee?.amount_paise} />
                    {l.status !== "cancelled" && <SetFeeButton caseId={l.case_id} caseRef={l.case_ref} fe={fe} fee={l.fee} paidPaise={nonVoid} />}
                  </span>
                </Td>
                <Td col={cols[2]}>
                  <Money paise={l.paid_paise} className="text-text-muted" />
                </Td>
                <Td col={cols[3]}>{l.owed_paise > 0 ? <Money paise={l.owed_paise} className="font-semibold" /> : <span className="text-slate-300">—</span>}</Td>
                <Td col={cols[4]}>{lineState(l)}</Td>
                <Td col={cols[5]} last>
                  {l.status !== "cancelled" && (
                    <RecordFePaymentButton
                      caseId={l.case_id}
                      caseRef={l.case_ref}
                      fe={fe}
                      feePaise={l.fee?.amount_paise ?? null}
                      alreadyPaidPaise={nonVoid}
                      owedPaise={l.owed_paise}
                      variant={l.owed_paise > 0 && !l.payments.some((p) => p.status === "disputed") ? "primary" : "secondary"}
                      label="Pay"
                    />
                  )}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
    </Card>
  );
}
