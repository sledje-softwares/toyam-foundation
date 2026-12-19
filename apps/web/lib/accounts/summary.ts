import { formatDate } from "@/lib/format";
import { istMonthKey, previousMonthKey } from "./ist";
import { sumPaise } from "./money";
import type { CaseMoneyRow, DisputedPaymentRow, FeMoneyRow, InsurerMoneyRow, ReceiptRow } from "./types";

/** The four figures of the Money band (dashboard and /accounts). */
export type MoneyBand = {
  /** YYYY-MM the "received / paid" figures are for (IST). */
  month_key: string;
  received_this_month_paise: number;
  received_last_month_paise: number;
  tds_this_month_paise: number;
  insurers_owe_paise: number;
  insurers_owe_90_plus_paise: number;
  we_owe_fes_paise: number;
  /** Paid and waiting for the FE to say "Received". */
  fe_awaiting_paise: number;
  /** Paid to FEs in the month (not void); null when the payments were not read. */
  fe_paid_this_month_paise: number | null;
  disputed_count: number;
};

export type MonthlyReceived = { amount_paise: number; tds_paise: number; count: number };

const n = (v: number | null | undefined) => v ?? 0;

/** Non-void receipts whose received_on falls in the IST month `monthKey` (YYYY-MM). */
export function receivedInMonth(receipts: readonly ReceiptRow[], monthKey: string): MonthlyReceived {
  const rows = receipts.filter((r) => !r.voided && r.received_on.slice(0, 7) === monthKey);
  return { amount_paise: sumPaise(rows.map((r) => r.amount_paise)), tds_paise: sumPaise(rows.map((r) => r.tds_paise)), count: rows.length };
}

export type PaidRow = { paid_on: string; amount_paise: number; status: string };

/** FE payments (not void) dated in the IST month `monthKey`. */
export function paidInMonth(payments: readonly PaidRow[], monthKey: string): number {
  return sumPaise(payments.filter((p) => p.status !== "void" && p.paid_on.slice(0, 7) === monthKey).map((p) => p.amount_paise));
}

export function buildMoneyBand(input: {
  insurers: readonly InsurerMoneyRow[];
  fes: readonly FeMoneyRow[];
  receipts: readonly ReceiptRow[];
  /** FE payments of the month (or more); omit when not read. */
  fePayments?: readonly PaidRow[];
  now: Date;
  /** YYYY-MM to report as "this month"; defaults to the current IST month. */
  monthKey?: string;
}): MoneyBand {
  const month = input.monthKey ?? istMonthKey(input.now);
  const thisM = receivedInMonth(input.receipts, month);
  return {
    month_key: month,
    received_this_month_paise: thisM.amount_paise,
    received_last_month_paise: receivedInMonth(input.receipts, previousMonthKey(month)).amount_paise,
    tds_this_month_paise: thisM.tds_paise,
    insurers_owe_paise: sumPaise(input.insurers.map((i) => Math.max(0, n(i.outstanding_paise)))),
    insurers_owe_90_plus_paise: sumPaise(input.insurers.map((i) => Math.max(0, n(i.outstanding_90_plus_paise)))),
    we_owe_fes_paise: sumPaise(input.fes.map((f) => Math.max(0, n(f.outstanding_paise)))),
    fe_awaiting_paise: sumPaise(input.fes.map((f) => Math.max(0, n(f.awaiting_paise)))),
    fe_paid_this_month_paise: input.fePayments ? paidInMonth(input.fePayments, month) : null,
    disputed_count: input.fes.reduce((s, f) => s + n(f.disputed_count), 0),
  };
}

export type AttentionKind = "disputed_payment" | "no_bill" | "fe_no_fee" | "unallocated_receipt";
export type AttentionItem = { kind: AttentionKind; key: string; title: string; detail: string; amount_paise: number | null; href: string };

export const ATTENTION_ORDER: readonly AttentionKind[] = ["disputed_payment", "no_bill", "fe_no_fee", "unallocated_receipt"];
export const ATTENTION_HEADING: Record<AttentionKind, string> = {
  disputed_payment: "Disputed by the field operator",
  no_bill: "Submitted without a bill",
  fe_no_fee: "Field work with no fee set",
  unallocated_receipt: "Money not split to cases",
};

/** The case's Money tab. */
export function caseMoneyHref(caseRef: string): string {
  return `/cases/${encodeURIComponent(caseRef)}/money`;
}

/**
 * What needs the accounts user, most urgent kind first: disputed FE payments, submitted / closed cases without a bill,
 * cases with field work but no fee, receipts with an "on account" remainder.
 */
export function buildAttention(input: {
  cases: readonly CaseMoneyRow[];
  receipts: readonly ReceiptRow[];
  disputedPayments?: readonly DisputedPaymentRow[];
}): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const p of input.disputedPayments ?? []) {
    out.push({ kind: "disputed_payment", key: `p:${p.id}`, title: p.fe_name, detail: p.case_ref, amount_paise: p.amount_paise, href: `/accounts/fe/${p.fe_user_id}` });
  }
  for (const c of input.cases) {
    if (c.no_bill) {
      out.push({ kind: "no_bill", key: `b:${c.case_id}`, title: c.case_ref, detail: [c.insurer_name, c.insured_name].filter(Boolean).join(" · "), amount_paise: null, href: caseMoneyHref(c.case_ref) });
    }
  }
  for (const c of input.cases) {
    if (c.fe_without_fee && c.status !== "cancelled") {
      out.push({ kind: "fe_no_fee", key: `f:${c.case_id}`, title: c.case_ref, detail: [c.insurer_name, c.insured_name].filter(Boolean).join(" · "), amount_paise: null, href: caseMoneyHref(c.case_ref) });
    }
  }
  for (const r of input.receipts) {
    const rest = n(r.unallocated_paise);
    if (r.voided || rest <= 0) continue;
    out.push({
      kind: "unallocated_receipt",
      key: `r:${r.id}`,
      title: r.insurer_name ?? "Insurer",
      detail: [`Received ${formatDate(r.received_on)}`, r.transaction_ref].filter(Boolean).join(" · "),
      amount_paise: rest,
      href: `/accounts/insurers/${r.insurer_id}#receipts`,
    });
  }
  return out.sort((a, b) => ATTENTION_ORDER.indexOf(a.kind) - ATTENTION_ORDER.indexOf(b.kind));
}

export type AccountsOverview = {
  band: MoneyBand;
  insurers: InsurerMoneyRow[]; // most outstanding first; insurers with no money activity left out
  fes: FeMoneyRow[]; // most owed first; FEs with no fee or payment left out
  attention: AttentionItem[];
};

export function buildAccountsOverview(
  input: Parameters<typeof buildMoneyBand>[0] & { cases: readonly CaseMoneyRow[]; disputedPayments?: readonly DisputedPaymentRow[] },
): AccountsOverview {
  const activeInsurer = (i: InsurerMoneyRow) => n(i.billed_paise) > 0 || n(i.outstanding_paise) > 0 || n(i.credited_paise) > 0 || n(i.unallocated_paise) > 0 || n(i.no_bill_cases) > 0;
  const activeFe = (f: FeMoneyRow) => n(f.fee_paise) > 0 || n(f.paid_paise) > 0 || n(f.disputed_paise) > 0 || n(f.outstanding_paise) > 0 || n(f.disputed_count) > 0;
  return {
    band: buildMoneyBand(input),
    insurers: input.insurers.filter(activeInsurer).sort((a, b) => n(b.outstanding_paise) - n(a.outstanding_paise) || a.insurer_name.localeCompare(b.insurer_name)),
    fes: input.fes
      .filter(activeFe)
      .sort((a, b) => n(b.disputed_count) - n(a.disputed_count) || n(b.outstanding_paise) - n(a.outstanding_paise) || a.full_name.localeCompare(b.full_name)),
    attention: buildAttention(input),
  };
}

/** FE id from a `fe_payment_disputed` notification's dedupe_key (`fe_payment_disputed:{fe}:{payment}`). */
export function disputedNotificationHref(dedupeKey: string | null | undefined): string | null {
  const m = /^fe_payment_disputed:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i.exec(dedupeKey ?? "");
  return m ? `/accounts/fe/${m[1].toLowerCase()}` : null;
}
