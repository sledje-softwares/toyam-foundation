import Link from "next/link";
import { ACCOUNTS_ROLES, requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadOverview, monthParam, nextMonthKey, type OverviewData } from "@/lib/accounts/load";
import { istMonthKey, previousMonthKey } from "@/lib/accounts/ist";
import { ATTENTION_HEADING, ATTENTION_ORDER, type AttentionItem } from "@/lib/accounts/summary";
import { ButtonLink, ErrorState, PageHeader } from "@/components/ui";
import { Money, MoneyBand, monthLabel } from "@/components/accounts/money-ui";
import { Card, ROW, RowLink, Table, Td, type Col } from "@/components/accounts/table";
import { PickFeButton } from "@/components/accounts/pick-fe-button";

export const metadata = { title: "Accounts" };
export const dynamic = "force-dynamic";

/**
 * D93 /accounts, for the orchestrator / admin at the start of the day or month: "where is money stuck?". The four
 * figures, then what needs them (disputes first), then who owes us and whom we owe. Office employees get /forbidden.
 */
export default async function AccountsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole(ACCOUNTS_ROLES);
  const now = new Date();
  const month = monthParam((await searchParams).month, now);
  const supabase = await createClient();
  const data = await loadOverview(supabase, month, now);
  if (data === "error") {
    return (
      <>
        <PageHeader title="Accounts" />
        <ErrorState what="Accounts" />
      </>
    );
  }
  const current = istMonthKey(now);
  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title="Accounts"
        description={<MonthNav month={month} current={current} />}
        actions={
          <>
            <PickFeButton fes={data.feNames} />
            <ButtonLink href="/accounts/receipts/new">Record insurer payment</ButtonLink>
          </>
        }
      />
      <div className="-mt-2">
        <MoneyBand band={data.band} linked={false} now={now} />
      </div>
      {data.attention.length > 0 && <Attention items={data.attention} />}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-6">
        <InsurersCard rows={data.insurers} />
        <FesCard rows={data.fes} />
      </div>
    </div>
  );
}

function MonthNav({ month, current }: { month: string; current: string }) {
  const prev = previousMonthKey(month);
  const next = nextMonthKey(month);
  const link = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-text-muted hover:bg-slate-100 hover:text-text sm:min-h-8 sm:min-w-8";
  const chev = (d: string) => (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
      <path d={d} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <span className="-ml-2 inline-flex items-center gap-0.5">
      <Link href={`/accounts?month=${prev}`} aria-label={`Show ${monthLabel(prev)}`} className={link}>
        {chev("M10 3.5L5.5 8 10 12.5")}
      </Link>
      <span className="min-w-[6.5rem] text-center text-sm font-medium text-text">{monthLabel(month)}</span>
      {month < current ? (
        <Link href={next === current ? "/accounts" : `/accounts?month=${next}`} aria-label={`Show ${monthLabel(next)}`} className={link}>
          {chev("M6 3.5L10.5 8 6 12.5")}
        </Link>
      ) : (
        <span aria-hidden="true" className={`${link} pointer-events-none opacity-30`}>
          {chev("M6 3.5L10.5 8 6 12.5")}
        </span>
      )}
    </span>
  );
}

const SHOW = 5;

function Attention({ items }: { items: AttentionItem[] }) {
  const groups = ATTENTION_ORDER.map((k) => ({ kind: k, rows: items.filter((i) => i.kind === k) })).filter((g) => g.rows.length > 0);
  const row = (a: AttentionItem) => (
    <li key={a.key}>
      <Link
        href={a.href}
        className="flex min-h-11 items-center gap-3 px-4 py-2 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-5"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{a.title}</span>
          {a.detail && <span className="block truncate text-xs text-text-muted">{a.detail}</span>}
        </span>
        {a.amount_paise !== null && <Money paise={a.amount_paise} tone={a.kind === "disputed_payment" ? "red" : "neutral"} className="text-sm" />}
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-slate-300" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M6 3.5L10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Link>
    </li>
  );
  return (
    <Card id="attention" title="Needs attention">
      <div className="grid grid-cols-1 border-t border-slate-100 md:grid-cols-2 md:[&>section:nth-child(even)]:border-l md:[&>section]:border-slate-100">
        {groups.map((g) => (
          <section key={g.kind} aria-labelledby={`att-${g.kind}`} className="border-b border-slate-100 pb-1.5 last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
            <h3 id={`att-${g.kind}`} className={`flex items-baseline gap-2 px-4 pb-1 pt-3 text-[13px] font-semibold sm:px-5 ${g.kind === "disputed_payment" ? "text-danger" : "text-text"}`}>
              {ATTENTION_HEADING[g.kind]}
              <span className="font-normal tabular-nums text-text-muted">{g.rows.length}</span>
            </h3>
            <ul>{g.rows.slice(0, SHOW).map(row)}</ul>
            {g.rows.length > SHOW && (
              <details className="details-animated">
                <summary className="cursor-pointer list-none px-4 py-2 text-sm font-medium text-blue-700 hover:underline sm:px-5 [&::-webkit-details-marker]:hidden">
                  Show {g.rows.length - SHOW} more
                </summary>
                <ul>{g.rows.slice(SHOW).map(row)}</ul>
              </details>
            )}
          </section>
        ))}
      </div>
    </Card>
  );
}

function ageTone(days: number | null | undefined) {
  if (days === null || days === undefined) return "";
  return days > 90 ? "font-medium text-danger" : days > 30 ? "text-warning" : "text-text-muted";
}

function InsurersCard({ rows }: { rows: OverviewData["insurers"] }) {
  const cols: Col[] = [
    { label: "Insurer", className: "min-w-[9rem]" },
    { label: "Billed", right: true, hideSm: true, className: "max-xl:hidden" },
    { label: "Received", right: true, hideSm: true },
    { label: "Outstanding", right: true },
    { label: "Over 90 days", right: true },
    { label: "Oldest", right: true, hideSm: true },
  ];
  return (
    <Card id="insurers" title="Insurers">
      {rows.length === 0 ? (
        <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">No bills or payments yet. Set a bill on a case&rsquo;s Money tab.</p>
      ) : (
        <Table cols={cols} caption="What each insurer owes us">
          {rows.map((r) => (
            <tr key={r.insurer_id} className={ROW}>
              <Td first>
                <RowLink href={`/accounts/insurers/${r.insurer_id}`}>{r.insurer_name}</RowLink>
              </Td>
              <Td col={cols[1]} className="max-xl:hidden">
                <Money paise={r.billed_paise} whole className="text-text-muted" />
              </Td>
              <Td col={cols[2]}>
                <Money paise={r.received_paise} whole className="text-text-muted" />
              </Td>
              <Td col={cols[3]}>
                <Money paise={r.outstanding_paise} whole className="font-semibold" />
              </Td>
              <Td col={cols[4]}>{(r.outstanding_90_plus_paise ?? 0) > 0 ? <Money paise={r.outstanding_90_plus_paise} whole tone="red" className="font-medium" /> : <span className="text-slate-300">—</span>}</Td>
              <Td col={cols[5]} last>
                {r.oldest_unpaid_days !== null && r.oldest_unpaid_days !== undefined ? (
                  <span className={`whitespace-nowrap tabular-nums ${ageTone(r.oldest_unpaid_days)}`}>{r.oldest_unpaid_days} days</span>
                ) : (
                  <span className="text-slate-300">—</span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function FesCard({ rows }: { rows: OverviewData["fes"] }) {
  const cols: Col[] = [{ label: "Field operator" }, { label: "We owe", right: true }, { label: "Not yet confirmed", right: true, hideSm: true }, { label: "Disputed", right: true }];
  return (
    <Card id="fes" title="Field operators">
      {rows.length === 0 ? (
        <p className="px-4 pb-5 pt-1 text-sm text-text-muted sm:px-5">No fees or payments yet. Set a fee on a case&rsquo;s Money tab.</p>
      ) : (
        <Table cols={cols} caption="What we owe each field operator">
          {rows.map((r) => (
            <tr key={r.fe_user_id} className={ROW}>
              <Td first>
                <RowLink href={`/accounts/fe/${r.fe_user_id}`}>{r.full_name}</RowLink>
                {!r.is_active && <span className="ml-2 text-xs text-text-muted">inactive</span>}
              </Td>
              <Td col={cols[1]}>
                <Money paise={r.outstanding_paise} whole className="font-semibold" />
              </Td>
              <Td col={cols[2]}>{(r.awaiting_paise ?? 0) > 0 ? <Money paise={r.awaiting_paise} whole tone="amber" /> : <span className="text-slate-300">—</span>}</Td>
              <Td col={cols[3]} last>
                {(r.disputed_count ?? 0) > 0 ? (
                  <Money paise={r.disputed_paise} whole tone="red" className="font-medium" />
                ) : (
                  <span className="text-slate-300">—</span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
