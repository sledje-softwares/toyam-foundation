/**
 * D93 server reads (orchestrator / admin session; the views and tables return nothing to anyone else). Each loader
 * returns "error" when a read failed, so the page says so instead of showing zeros.
 */
import type { createClient } from "@/lib/supabase/server";
import type { Database } from "@/lib/database.types";
import { istMonthKey, previousMonthKey } from "./ist";
import { buildAccountsOverview, buildMoneyBand, type AccountsOverview, type MoneyBand } from "./summary";
import type { CaseMoneyView, DisputedPaymentRow, FeMoneyView, InsurerMoneyView, ReceiptView } from "./types";

type Client = Awaited<ReturnType<typeof createClient>>;
type T<N extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][N]["Row"];

export type FePayment = T<"fe_payments">;
export type FePaymentEvent = T<"fe_payment_events">;
export type FeFee = T<"fe_fees">;
export type CaseBill = T<"case_bills">;
export type Allocation = T<"insurer_receipt_allocations">;

const ROW_CAP = 2000;

function monthStart(key: string): string {
  return `${key}-01`;
}
function nextMonthKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** YYYY-MM from a query value, else the current IST month; never later than the current month. */
export function monthParam(v: string | string[] | undefined, now: Date): string {
  const cur = istMonthKey(now);
  const s = Array.isArray(v) ? v[0] : v;
  if (!s || !/^\d{4}-(0[1-9]|1[0-2])$/.test(s) || s > cur || s < "2000-01") return cur;
  return s;
}
export { nextMonthKey };

async function receiptsFor(supabase: Client, month: string) {
  const prev = previousMonthKey(month);
  return supabase
    .from("v_insurer_receipts")
    .select("*")
    .gte("received_on", monthStart(prev))
    .lt("received_on", monthStart(nextMonthKey(month)))
    .limit(ROW_CAP);
}

/** The Money band of the dashboard (current IST month). */
export async function loadMoneyBand(supabase: Client, now: Date): Promise<MoneyBand | "error"> {
  const month = istMonthKey(now);
  const [insurers, fes, receipts] = await Promise.all([
    supabase.from("v_insurer_money").select("insurer_id, insurer_name, outstanding_paise, outstanding_90_plus_paise"),
    supabase.from("v_fe_money").select("fe_user_id, full_name, outstanding_paise, awaiting_paise, disputed_count"),
    receiptsFor(supabase, month),
  ]);
  if (insurers.error || fes.error || receipts.error) return "error";
  return buildMoneyBand({ insurers: insurers.data, fes: fes.data, receipts: receipts.data, now, monthKey: month });
}

export type OverviewData = AccountsOverview & { feNames: { id: string; name: string; owed: number }[] };

export async function loadOverview(supabase: Client, month: string, now: Date): Promise<OverviewData | "error"> {
  const [insurers, fes, receipts, openReceipts, paid, flagged, disputed] = await Promise.all([
    supabase.from("v_insurer_money").select("*").order("insurer_name"),
    supabase.from("v_fe_money").select("*").order("full_name"),
    receiptsFor(supabase, month),
    supabase.from("v_insurer_receipts").select("*").eq("voided", false).gt("unallocated_paise", 0).order("received_on").limit(200),
    supabase.from("fe_payments").select("paid_on, amount_paise, status").gte("paid_on", monthStart(month)).lt("paid_on", monthStart(nextMonthKey(month))).limit(ROW_CAP),
    supabase.from("v_case_money").select("*").or("no_bill.eq.true,fe_without_fee.eq.true,disputed.eq.true").order("received_at").limit(500),
    supabase.from("fe_payments").select("id, case_id, fe_user_id, amount_paise").eq("status", "disputed").order("created_at").limit(200),
  ]);
  if (insurers.error || fes.error || receipts.error || openReceipts.error || paid.error || flagged.error || disputed.error) return "error";
  const refOf = new Map(flagged.data.map((c) => [c.case_id, c.case_ref]));
  const nameOf = new Map(fes.data.map((f) => [f.fe_user_id, f.full_name]));
  const disputedPayments: DisputedPaymentRow[] = disputed.data.map((p) => ({
    id: p.id,
    case_ref: refOf.get(p.case_id) ?? "Case",
    fe_user_id: p.fe_user_id,
    fe_name: nameOf.get(p.fe_user_id) ?? "Field operator",
    amount_paise: p.amount_paise,
  }));
  const overview = buildAccountsOverview({
    insurers: insurers.data,
    fes: fes.data,
    receipts: receipts.data,
    fePayments: paid.data,
    cases: flagged.data,
    disputedPayments,
    now,
    monthKey: month,
  });
  // the "on account" list comes from every open receipt, not only this month's
  const others = overview.attention.filter((a) => a.kind !== "unallocated_receipt");
  const open = buildAccountsOverview({ insurers: [], fes: [], receipts: openReceipts.data, cases: [], now }).attention;
  return {
    ...overview,
    attention: [...others, ...open],
    feNames: fes.data.filter((f) => f.is_active).map((f) => ({ id: f.fe_user_id, name: f.full_name, owed: f.outstanding_paise ?? 0 })),
  };
}

/** Field profiles who hold or held a task on each case (assignee now, or an earlier holder per task_holds). */
async function fesOnCases(supabase: Client, caseIds: string[]): Promise<Map<string, Set<string>> | "error"> {
  const out = new Map<string, Set<string>>();
  if (caseIds.length === 0) return out;
  const [tasks, holds] = await Promise.all([
    supabase.from("tasks").select("case_id, assignee_id").in("case_id", caseIds).limit(ROW_CAP),
    supabase.from("task_holds").select("profile_id, tasks!inner(case_id)").in("tasks.case_id", caseIds).limit(ROW_CAP),
  ]);
  if (tasks.error || holds.error) return "error";
  const add = (c: string, p: string | null) => {
    if (!p) return;
    if (!out.has(c)) out.set(c, new Set());
    out.get(c)!.add(p);
  };
  for (const t of tasks.data) add(t.case_id, t.assignee_id);
  for (const h of holds.data) {
    const t = Array.isArray(h.tasks) ? h.tasks[0] : h.tasks;
    if (t) add(t.case_id, h.profile_id);
  }
  return out;
}

async function eventsFor(supabase: Client, paymentIds: string[]) {
  if (paymentIds.length === 0) return { data: [] as FePaymentEvent[], error: null };
  return supabase.from("fe_payment_events").select("*").in("payment_id", paymentIds).order("at").limit(ROW_CAP);
}

async function namesOf(supabase: Client, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return new Map();
  const { data } = await supabase.from("profiles").select("id, full_name").in("id", uniq);
  return new Map((data ?? []).map((p) => [p.id, p.full_name]));
}

export type PaymentWithEvents = FePayment & { events: (FePaymentEvent & { by_name: string })[] };

function withEvents(payments: FePayment[], events: FePaymentEvent[], names: Map<string, string>, feId: (p: FePayment) => string): PaymentWithEvents[] {
  return payments.map((p) => ({
    ...p,
    events: events.filter((e) => e.payment_id === p.id).map((e) => ({ ...e, by_name: e.by === feId(p) ? "Field operator" : (names.get(e.by) ?? "Office") })),
  }));
}

/** One FE line on a case: the agreed fee and the payments (newest first). */
export type FeLine = {
  fe_user_id: string;
  full_name: string;
  is_active: boolean;
  fee: FeFee | null;
  payments: PaymentWithEvents[];
  /** confirmed + awaiting (what counts as paid). */
  paid_paise: number;
  /** fee − paid, never below 0; 0 without a fee. */
  owed_paise: number;
};

export function feLine(fe: { id: string; full_name: string; is_active: boolean }, fee: FeFee | null, payments: PaymentWithEvents[]): FeLine {
  const paid = payments.filter((p) => p.status === "confirmed" || p.status === "awaiting_fe").reduce((s, p) => s + p.amount_paise, 0);
  return { fe_user_id: fe.id, full_name: fe.full_name, is_active: fe.is_active, fee, payments, paid_paise: paid, owed_paise: Math.max(0, (fee?.amount_paise ?? 0) - paid) };
}

export type CaseMoneyData = {
  money: CaseMoneyView;
  bill: CaseBill | null;
  received: (Allocation & { receipt: ReceiptView | null })[];
  fes: FeLine[];
};

export async function loadCaseMoney(supabase: Client, caseId: string): Promise<CaseMoneyData | "error" | null> {
  const [money, bill, allocs, fees, payments, on] = await Promise.all([
    supabase.from("v_case_money").select("*").eq("case_id", caseId).maybeSingle(),
    supabase.from("case_bills").select("*").eq("case_id", caseId).maybeSingle(),
    supabase.from("insurer_receipt_allocations").select("*").eq("case_id", caseId).is("voided_at", null).order("created_at").limit(200),
    supabase.from("fe_fees").select("*").eq("case_id", caseId),
    supabase.from("fe_payments").select("*").eq("case_id", caseId).order("created_at", { ascending: false }).limit(500),
    fesOnCases(supabase, [caseId]),
  ]);
  if (money.error || bill.error || allocs.error || fees.error || payments.error || on === "error") return "error";
  if (!money.data) return null;
  const receiptIds = [...new Set(allocs.data.map((a) => a.receipt_id))];
  const [receipts, events] = await Promise.all([
    receiptIds.length ? supabase.from("v_insurer_receipts").select("*").in("id", receiptIds) : Promise.resolve({ data: [] as ReceiptView[], error: null }),
    eventsFor(supabase, payments.data.map((p) => p.id)),
  ]);
  if (receipts.error || events.error) return "error";
  const feIds = new Set<string>([...(on.get(caseId) ?? []), ...fees.data.map((f) => f.fe_user_id), ...payments.data.map((p) => p.fe_user_id)]);
  const { data: people, error: pe } = feIds.size
    ? await supabase.from("profiles").select("id, full_name, is_active, role").in("id", [...feIds])
    : { data: [] as { id: string; full_name: string; is_active: boolean; role: string }[], error: null };
  if (pe) return "error";
  const names = await namesOf(supabase, events.data.map((e) => e.by));
  const pays = withEvents(payments.data, events.data, names, (p) => p.fe_user_id);
  const fes = people
    .filter((p) => p.role === "field")
    .map((p) => feLine(p, fees.data.find((f) => f.fe_user_id === p.id) ?? null, pays.filter((x) => x.fe_user_id === p.id)))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const rmap = new Map(receipts.data.map((r) => [r.id, r]));
  return { money: money.data, bill: bill.data, received: allocs.data.map((a) => ({ ...a, receipt: rmap.get(a.receipt_id) ?? null })), fes };
}

export type FeCaseLine = FeLine & { case_id: string; case_ref: string; insured_name: string | null; status: CaseMoneyView["status"] };

export type FeAccountData = {
  fe: FeMoneyView;
  cases: FeCaseLine[];
  payments: (PaymentWithEvents & { case_ref: string })[];
};

export async function loadFeAccount(supabase: Client, feId: string): Promise<FeAccountData | "error" | null> {
  const [fe, fees, payments, tasks, holds] = await Promise.all([
    supabase.from("v_fe_money").select("*").eq("fe_user_id", feId).maybeSingle(),
    supabase.from("fe_fees").select("*").eq("fe_user_id", feId),
    supabase.from("fe_payments").select("*").eq("fe_user_id", feId).order("created_at", { ascending: false }).limit(ROW_CAP),
    supabase.from("tasks").select("case_id").eq("assignee_id", feId).limit(ROW_CAP),
    supabase.from("task_holds").select("tasks!inner(case_id)").eq("profile_id", feId).limit(ROW_CAP),
  ]);
  if (fe.error || fees.error || payments.error || tasks.error || holds.error) return "error";
  if (!fe.data) return null;
  const caseIds = new Set<string>([...fees.data.map((f) => f.case_id), ...payments.data.map((p) => p.case_id), ...tasks.data.map((t) => t.case_id)]);
  for (const h of holds.data) {
    const t = Array.isArray(h.tasks) ? h.tasks[0] : h.tasks;
    if (t) caseIds.add(t.case_id);
  }
  const [cases, events] = await Promise.all([
    caseIds.size ? supabase.from("v_case_money").select("case_id, case_ref, insured_name, status, received_at").in("case_id", [...caseIds]) : Promise.resolve({ data: [], error: null }),
    eventsFor(supabase, payments.data.map((p) => p.id)),
  ]);
  if (cases.error || events.error) return "error";
  const names = await namesOf(supabase, events.data.map((e) => e.by));
  const pays = withEvents(payments.data, events.data, names, () => feId);
  const person = { id: feId, full_name: fe.data.full_name, is_active: fe.data.is_active };
  const refOf = new Map(cases.data.map((c) => [c.case_id, c.case_ref]));
  const lines: FeCaseLine[] = [...cases.data]
    .sort((a, b) => b.received_at.localeCompare(a.received_at))
    .map((c) => ({
      ...feLine(person, fees.data.find((f) => f.case_id === c.case_id) ?? null, pays.filter((p) => p.case_id === c.case_id)),
      case_id: c.case_id,
      case_ref: c.case_ref,
      insured_name: c.insured_name,
      status: c.status,
    }));
  return { fe: fe.data, cases: lines, payments: pays.map((p) => ({ ...p, case_ref: refOf.get(p.case_id) ?? "Case" })) };
}

export type InsurerAccountData = {
  insurer: InsurerMoneyView;
  cases: CaseMoneyView[];
  receipts: (ReceiptView & { allocations: (Allocation & { case_ref: string })[] })[];
};

export async function loadInsurerAccount(supabase: Client, insurerId: string): Promise<InsurerAccountData | "error" | null> {
  const [ins, cases, receipts] = await Promise.all([
    supabase.from("v_insurer_money").select("*").eq("insurer_id", insurerId).maybeSingle(),
    supabase.from("v_case_money").select("*").eq("insurer_id", insurerId).neq("status", "cancelled").order("received_at").limit(ROW_CAP),
    supabase.from("v_insurer_receipts").select("*").eq("insurer_id", insurerId).order("received_on", { ascending: false }).order("created_at", { ascending: false }).limit(500),
  ]);
  if (ins.error || cases.error || receipts.error) return "error";
  if (!ins.data) return null;
  const ids = receipts.data.map((r) => r.id);
  const allocs = ids.length
    ? await supabase.from("insurer_receipt_allocations").select("*").in("receipt_id", ids).order("created_at").limit(ROW_CAP)
    : { data: [] as Allocation[], error: null };
  if (allocs.error) return "error";
  const refOf = new Map(cases.data.map((c) => [c.case_id, c.case_ref]));
  return {
    insurer: ins.data,
    cases: cases.data,
    receipts: receipts.data.map((r) => ({
      ...r,
      allocations: allocs.data.filter((a) => a.receipt_id === r.id).map((a) => ({ ...a, case_ref: refOf.get(a.case_id) ?? "Case" })),
    })),
  };
}

/** Cases of an insurer that still owe something (or have no bill yet), oldest first: the receipt form's list. */
export type OpenCase = {
  case_id: string;
  case_ref: string;
  insured_name: string | null;
  invoice_no: string | null;
  ageing_from: string | null;
  bill_paise: number | null;
  received_paise: number;
  outstanding_paise: number;
  status: CaseMoneyView["status"];
};

export async function loadOpenCases(supabase: Client, insurerId: string): Promise<OpenCase[] | "error"> {
  const { data, error } = await supabase
    .from("v_case_money")
    .select("case_id, case_ref, insured_name, invoice_no, ageing_from, bill_paise, received_paise, insurer_outstanding_paise, status, received_at")
    .eq("insurer_id", insurerId)
    .neq("status", "cancelled")
    .or("insurer_outstanding_paise.gt.0,no_bill.eq.true")
    .limit(ROW_CAP);
  if (error) return "error";
  return data
    .map((c) => ({
      case_id: c.case_id,
      case_ref: c.case_ref,
      insured_name: c.insured_name,
      invoice_no: c.invoice_no,
      ageing_from: c.ageing_from,
      bill_paise: c.bill_paise,
      received_paise: c.received_paise ?? 0,
      outstanding_paise: c.insurer_outstanding_paise ?? 0,
      status: c.status,
      _sort: c.ageing_from ?? c.received_at.slice(0, 10),
    }))
    .sort((a, b) => a._sort.localeCompare(b._sort) || a.case_ref.localeCompare(b.case_ref))
    .map(({ _sort, ...c }) => {
      void _sort;
      return c;
    });
}
