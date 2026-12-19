import Link from "next/link";
import { Badge, type Tone as BadgeTone } from "@/components/ui";
import { formatInr, formatInrWhole } from "@/lib/accounts/money";
import { statusLabel, statusTone, type Tone } from "@/lib/accounts/fe-payment";
import { previousMonthKey, istMonthKey } from "@/lib/accounts/ist";
import type { MoneyBand as MoneyBandData } from "@/lib/accounts/summary";

/**
 * D93 money display. Amounts are right-aligned tabular numerals with ₹ and Indian grouping. Colour carries meaning
 * only: green = settled, amber = awaiting / ageing, red = disputed / over 90 days; always with words beside it.
 */
const TEXT: Record<Tone, string> = { neutral: "", green: "text-success", amber: "text-warning", red: "text-danger" };

export function Money({ paise, whole = false, tone = "neutral", className = "" }: { paise: number | null | undefined; whole?: boolean; tone?: Tone; className?: string }) {
  if (paise === null || paise === undefined) return <span className={`text-slate-400 ${className}`}>—</span>;
  return <span className={`whitespace-nowrap tabular-nums ${TEXT[tone]} ${className}`}>{whole ? formatInrWhole(paise) : formatInr(paise)}</span>;
}

const BADGE: Record<Tone, BadgeTone> = { neutral: "neutral", green: "success", amber: "warning", red: "danger" };

export function PaymentStatusBadge({ status }: { status: string }) {
  return <Badge tone={BADGE[statusTone(status)]}>{statusLabel(status)}</Badge>;
}

export function ToneBadge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <Badge tone={BADGE[tone]}>{children}</Badge>;
}

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
/** "Dec 2026" for 2026-12. */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return MONTH.format(new Date(Date.UTC(y, m - 1, 15)));
}

/** One labelled figure: label above, value, at most two quiet lines under it. */
function Cell({
  label,
  value,
  lines,
  href,
  big = false,
  className = "",
}: {
  label: string;
  value: React.ReactNode;
  lines?: React.ReactNode[];
  href?: string;
  big?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <span className="block text-[13px] font-medium text-text-muted">{label}</span>
      <span className={`mt-1 block font-semibold leading-none tracking-tight tabular-nums ${big ? "text-[1.75rem] sm:text-[2rem]" : "text-xl sm:text-2xl"}`}>{value}</span>
      {lines?.filter(Boolean).map((l, i) => (
        <span key={i} className="mt-1.5 block text-xs text-text-muted">
          {l}
        </span>
      ))}
    </>
  );
  const pad = "block h-full px-4 py-3.5 sm:px-5 sm:py-4";
  return (
    <li className={className}>
      {href ? (
        <Link href={href} className={`${pad} transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary`}>
          {body}
        </Link>
      ) : (
        <div className={pad}>{body}</div>
      )}
    </li>
  );
}

/**
 * The four money figures (dashboard: each opens its part of /accounts; /accounts: plain). Received this month is the
 * largest figure; the others are what is still open.
 */
export function MoneyBand({ band, linked, now }: { band: MoneyBandData; linked: boolean; now: Date }) {
  const current = band.month_key === istMonthKey(now);
  const month = monthLabel(band.month_key);
  const prev = monthLabel(previousMonthKey(band.month_key));
  const href = (h: string) => (linked ? h : undefined);
  return (
    <ul
      aria-label="Money"
      className="dash-card grid grid-cols-2 divide-slate-100 overflow-hidden max-lg:[&>li:nth-child(n+2)]:border-t max-lg:[&>li:nth-child(n+2)]:border-slate-100 max-lg:[&>li:nth-child(3)]:border-l lg:grid-cols-[1.35fr_1fr_1fr_0.8fr] lg:divide-x"
    >
      <Cell
        className="col-span-2 lg:col-span-1"
        big
        label={current ? "Received this month" : `Received in ${month}`}
        href={href("/accounts")}
        value={<Money paise={band.received_this_month_paise} whole />}
        lines={[
          <>
            {current ? "Last month" : prev} <Money paise={band.received_last_month_paise} whole />
            {band.tds_this_month_paise > 0 && (
              <>
                {" · TDS "}
                <Money paise={band.tds_this_month_paise} whole />
              </>
            )}
          </>,
        ]}
      />
      <Cell
        label="Insurers owe us"
        href={href("/accounts#insurers")}
        value={<Money paise={band.insurers_owe_paise} whole />}
        lines={[
          band.insurers_owe_90_plus_paise > 0 ? (
            <span className="font-medium text-danger">
              <Money paise={band.insurers_owe_90_plus_paise} whole /> over 90 days
            </span>
          ) : (
            "None over 90 days"
          ),
        ]}
      />
      <Cell
        label="We owe field operators"
        href={href("/accounts#fes")}
        value={<Money paise={band.we_owe_fes_paise} whole />}
        lines={[
          band.fe_awaiting_paise > 0 ? (
            <span className="text-warning">
              <Money paise={band.fe_awaiting_paise} whole /> sent, not yet confirmed
            </span>
          ) : null,
          band.fe_paid_this_month_paise !== null ? (
            <>
              Paid <Money paise={band.fe_paid_this_month_paise} whole /> {current ? "this month" : `in ${month}`}
            </>
          ) : null,
        ]}
      />
      <Cell
        className="max-lg:col-span-2 max-lg:border-l-0!"
        label="Disputed payments"
        href={linked || band.disputed_count > 0 ? "/accounts#attention" : undefined}
        value={<span className={band.disputed_count > 0 ? "text-danger" : "text-slate-300"}>{band.disputed_count}</span>}
        lines={[band.disputed_count > 0 ? <span className="font-medium text-danger">FE says not received</span> : "None"]}
      />
    </ul>
  );
}
