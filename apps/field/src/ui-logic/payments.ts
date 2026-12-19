// D93 accounting, field side (docs/27 "Field app"). Pure: money text, order, labels, validation, error texts.
// The operator's question: "Did this money reach me?". Their answer: Received / Not received or wrong amount.
// Money is whole paise (integer); never float arithmetic on rupees. Indian grouping (₹1,23,456).
// Copied from apps/web/lib/accounts/money.ts (apps do not import each other), trimmed for the phone: whole rupees
// drop the ".00" (₹2,500), anything else keeps two digits (₹2,500.50).
import { formatDmy } from './dates';

export type PaymentStatus = 'awaiting_fe' | 'confirmed' | 'disputed' | 'void';
export type PaymentResponse = 'received' | 'not_received' | 'wrong_amount';

/** One row of `v_field_payments` (plus `void_reason`, read from the operator's own `fe_payments` row). */
export interface FieldPayment {
  payment_id: string;
  case_id: string;
  case_ref: string;
  insured_name: string | null;
  amount_paise: number;
  /** yyyy-mm-dd */
  paid_on: string;
  method: string;
  transaction_ref: string | null;
  status: PaymentStatus | string;
  has_proof: boolean;
  proof_path: string | null;
  /** the office's note on the payment */
  note: string | null;
  created_at: string;
  /** agreed fee for this operator on the case; null when none is set */
  fee_paise: number | null;
  /** confirmed + awaiting on this case for this operator */
  case_paid_paise: number;
  void_reason?: string | null;
}

/** One own `fe_fees` row. */
export interface FieldFee {
  case_id: string;
  amount_paise: number;
}

// ------------------------------------------------------------------ money

/** Indian grouping of a non-negative integer string: 1234567 -> 12,34,567. */
function group(digits: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${head},${digits.slice(-3)}`;
}

/** ₹2,500 · ₹2,500.50 · ₹1,23,456 · -₹50 ; '' when not a whole number of paise. */
export function formatInr(paise: number | null | undefined): string {
  if (typeof paise !== 'number' || !Number.isSafeInteger(paise)) return '';
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${neg ? '-' : ''}₹${group(String(rupees))}${rem ? `.${String(rem).padStart(2, '0')}` : ''}`;
}

/** Screen-reader form: "2,500 rupees", "2,500 rupees 50 paise". */
export function inrSpoken(paise: number): string {
  if (!Number.isSafeInteger(paise)) return '';
  const abs = Math.abs(paise);
  const r = `${group(String(Math.floor(abs / 100)))} rupees`;
  const p = abs % 100;
  return `${paise < 0 ? 'minus ' : ''}${r}${p ? ` ${p} paise` : ''}`;
}

/** PostgREST returns bigint as a JSON number; tolerate a numeric string. Anything else → null. */
export function toPaise(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

// ------------------------------------------------------------------ labels

const METHOD: Record<string, string> = {
  upi: 'UPI', neft: 'NEFT', imps: 'IMPS', rtgs: 'RTGS', bank_transfer: 'Bank transfer', cheque: 'Cheque', cash: 'Cash', other: 'Other',
};
export function methodLabel(m: string | null | undefined): string {
  if (!m) return '';
  return METHOD[m] ?? m;
}

/** Chip tones of docs/16 (a subset of the kit's ChipTone). */
export type PaymentTone = 'done' | 'needs' | 'late' | 'info';

export interface StatusView {
  label: string;
  /** amber = needs you, green = done, red = problem, grey = information (docs/16) */
  tone: PaymentTone;
}

const STATUS: Record<PaymentStatus, StatusView> = {
  awaiting_fe: { label: 'Please check', tone: 'needs' },
  confirmed: { label: 'Received', tone: 'done' },
  disputed: { label: 'Problem reported', tone: 'late' },
  void: { label: 'Cancelled', tone: 'info' },
};
export function statusView(s: string): StatusView {
  return STATUS[s as PaymentStatus] ?? { label: s, tone: 'info' };
}

export const isAwaiting = (p: Pick<FieldPayment, 'status'>) => p.status === 'awaiting_fe';

// ------------------------------------------------------------------ order and counts

/** Awaiting ones on top, then newest first (paid date, then recorded time). Stable for equal keys. */
export function sortPayments<T extends Pick<FieldPayment, 'status' | 'paid_on' | 'created_at'>>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => {
    const aw = Number(isAwaiting(b)) - Number(isAwaiting(a));
    if (aw !== 0) return aw;
    if (a.paid_on !== b.paid_on) return a.paid_on < b.paid_on ? 1 : -1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return 0;
  });
}

export function awaitingCount(list: readonly Pick<FieldPayment, 'status'>[] | null | undefined): number {
  return (list ?? []).filter(isAwaiting).length;
}

/** ⋮ on the case list. */
export function paymentsMenuLabel(awaiting: number): string {
  return awaiting > 0 ? `Payments (${awaiting} to check)` : 'Payments';
}

export interface CaseChip {
  text: string;
  /** the payment to open; null when several wait on the case (opens the Payments list) */
  paymentId: string | null;
  a11y: string;
}

/** Case-card chip per case with an awaiting payment: "Payment ₹2,500 — check" (one) / "2 payments — check". */
export function awaitingChips(list: readonly FieldPayment[] | null | undefined): Record<string, CaseChip> {
  const by: Record<string, FieldPayment[]> = {};
  for (const p of list ?? []) if (isAwaiting(p)) (by[p.case_id] ??= []).push(p);
  const out: Record<string, CaseChip> = {};
  for (const [caseId, ps] of Object.entries(by)) {
    if (ps.length === 1) {
      const p = ps[0]!;
      out[caseId] = {
        text: `Payment ${formatInr(p.amount_paise)} — check`, paymentId: p.payment_id,
        a11y: `Payment of ${inrSpoken(p.amount_paise)} to check. Opens the payment.`,
      };
    } else {
      out[caseId] = { text: `${ps.length} payments — check`, paymentId: null, a11y: `${ps.length} payments to check. Opens your payments.` };
    }
  }
  return out;
}

// ------------------------------------------------------------------ list rows

export interface PaymentRowView {
  key: string;
  caseRef: string;
  amount: string;
  /** "12/12/2026 · UPI" */
  line: string;
  /** "Txn 412345678901"; null for cash without a reference */
  txn: string | null;
  status: StatusView;
  a11y: string;
}

export function paymentRow(p: FieldPayment): PaymentRowView {
  const st = statusView(p.status);
  const date = formatDmy(p.paid_on);
  const method = methodLabel(p.method);
  const txn = p.transaction_ref?.trim() ? `Txn ${p.transaction_ref.trim()}` : null;
  return {
    key: p.payment_id,
    caseRef: p.case_ref,
    amount: formatInr(p.amount_paise),
    line: [date, method].filter(Boolean).join(' · '),
    txn,
    status: st,
    a11y: [p.case_ref, inrSpoken(p.amount_paise), date && `paid on ${date}`, method, txn, st.label].filter(Boolean).join(', '),
  };
}

// ------------------------------------------------------------------ detail

export interface Fact { label: string; value: string }

export interface PaymentDetailView {
  amount: string;
  amountA11y: string;
  status: StatusView;
  /** "INV-2026-000004 · Ramesh Kumar" */
  caseLine: string;
  facts: Fact[];
  /** "Agreed fee", "Sent so far", "Still to come" (only what is known) */
  caseMoney: Fact[];
  /** what the state means for the operator (null while it waits for them: the buttons say it) */
  outcome: { tone: 'done' | 'late' | 'info'; title: string; body: string | null } | null;
  canAnswer: boolean;
  proof: 'image' | 'pdf' | null;
}

export const DISPUTED_TITLE = 'You said not received / wrong amount';
export const DISPUTED_BODY = 'The office will contact you.';
export const VOID_TITLE = 'Cancelled by the office';
export const CONFIRMED_TITLE = 'Received';

/** Proof file type from its storage path (bucket accepts JPEG / PNG / WebP / PDF). */
export function proofKind(path: string | null | undefined): 'image' | 'pdf' | null {
  if (!path) return null;
  const ext = path.split('/').pop()?.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'pdf';
  return 'image';
}

export function caseMoneyFacts(feePaise: number | null, paidPaise: number | null): Fact[] {
  const out: Fact[] = [];
  if (feePaise !== null) out.push({ label: 'Agreed fee', value: formatInr(feePaise) });
  if (paidPaise !== null) out.push({ label: 'Sent so far', value: formatInr(paidPaise) });
  if (feePaise !== null && paidPaise !== null && feePaise > paidPaise) out.push({ label: 'Still to come', value: formatInr(feePaise - paidPaise) });
  return out;
}

export function paymentDetail(p: FieldPayment): PaymentDetailView {
  const facts: Fact[] = [
    { label: 'Paid on', value: formatDmy(p.paid_on) },
    { label: 'Method', value: methodLabel(p.method) },
    { label: 'Transaction ID', value: p.transaction_ref?.trim() ?? '' },
    { label: 'Note from the office', value: p.note?.trim() ?? '' },
  ].filter((f) => f.value !== '');
  let outcome: PaymentDetailView['outcome'] = null;
  if (p.status === 'confirmed') outcome = { tone: 'done', title: CONFIRMED_TITLE, body: null };
  else if (p.status === 'disputed') outcome = { tone: 'late', title: DISPUTED_TITLE, body: DISPUTED_BODY };
  else if (p.status === 'void') outcome = { tone: 'info', title: VOID_TITLE, body: p.void_reason?.trim() || null };
  return {
    amount: formatInr(p.amount_paise),
    amountA11y: inrSpoken(p.amount_paise),
    status: statusView(p.status),
    caseLine: [p.case_ref, p.insured_name?.trim()].filter(Boolean).join(' · '),
    facts,
    caseMoney: caseMoneyFacts(p.fee_paise, p.case_paid_paise),
    outcome,
    canAnswer: isAwaiting(p),
    proof: p.has_proof ? proofKind(p.proof_path) : null,
  };
}

// ------------------------------------------------------------------ case screen row

export interface CasePaymentView {
  /** "Agreed fee ₹5,000 · sent ₹2,500" */
  text: string;
  chip: StatusView | null;
  /** the payment the row opens: an awaiting one first, else the newest; null when only a fee is set */
  paymentId: string | null;
}

/** "Payment" row in the case info, or null when the operator has neither a payment nor a fee on the case. */
export function casePayment(caseId: string, payments: readonly FieldPayment[] | null, fees: readonly FieldFee[] | null): CasePaymentView | null {
  const own = sortPayments((payments ?? []).filter((p) => p.case_id === caseId));
  const fee = fees?.find((f) => f.case_id === caseId)?.amount_paise ?? own.find((p) => p.fee_paise !== null)?.fee_paise ?? null;
  if (own.length === 0 && fee === null) return null;
  const sent = own.length > 0 ? own[0]!.case_paid_paise : 0;
  const parts = [fee !== null ? `Agreed fee ${formatInr(fee)}` : null, own.length > 0 ? `sent ${formatInr(sent)}` : 'not paid yet'];
  const text = parts.filter(Boolean).join(' · ');
  const top = own[0] ?? null;
  return { text: text.charAt(0).toUpperCase() + text.slice(1), chip: top ? statusView(top.status) : null, paymentId: top?.payment_id ?? null };
}

// ------------------------------------------------------------------ answering

export const NOTE_MIN = 3;
export const NOTE_MAX = 500;

/** Problem with the note for "Not received / wrong amount", or null when it can be sent. */
export function noteProblem(text: string): string | null {
  const t = text.trim();
  if (t.length < NOTE_MIN) return 'Write a few words for the office (at least 3 letters).';
  if (t.length > NOTE_MAX) return `Keep it under ${NOTE_MAX} letters.`;
  return null;
}

export const PROBLEM_CHOICES: readonly { key: Exclude<PaymentResponse, 'received'>; label: string; placeholder: string }[] = [
  { key: 'not_received', label: 'Not received', placeholder: 'e.g. nothing in my account since 12/12' },
  { key: 'wrong_amount', label: 'Wrong amount', placeholder: 'e.g. I got ₹2,000, not ₹2,500' },
];

export const NEEDS_SIGNAL = 'Answering needs signal. Try again when you are online.';
export const NO_SIGNAL_ERROR = 'No signal. Your answer was not sent. Try again when you have signal.';

export interface AnswerError {
  message: string;
  /** reload the payment (its state changed under the operator) */
  reload: boolean;
}

/** HINT codes of respond_fe_payment (migration 20261219100000_accounting.sql) → what the operator reads. */
const HINT_TEXT: Record<string, AnswerError> = {
  not_field: { message: 'Only the field operator who was paid can answer.', reload: false },
  not_found: { message: 'This payment is no longer there. Go back to Payments.', reload: true },
  bad_status: { message: 'This payment was already answered. Showing its latest status.', reload: true },
  note_required: { message: 'Write a few words for the office (at least 3 letters).', reload: false },
  bad_note: { message: `Keep the note between ${NOTE_MIN} and ${NOTE_MAX} letters.`, reload: false },
  bad_response: { message: 'Something went wrong. Please try again.', reload: false },
};

/** An error from supabase-js `rpc` (`{ code, hint, message }`), or a thrown network error (no code). */
export function answerError(e: { code?: string | null; hint?: string | null } | null | undefined): AnswerError {
  const hint = (e?.hint ?? '').trim();
  const code = (e?.code ?? '').trim();
  if (hint && HINT_TEXT[hint]) return HINT_TEXT[hint]!;
  if (code === 'PGRST301' || code === 'PGRST303') return { message: 'Your session has ended. Sign out and sign in again.', reload: false };
  if (!code) return { message: NO_SIGNAL_ERROR, reload: false };
  if (code === '57014' || code === '53300' || code === '57P01' || code.startsWith('08')) {
    return { message: 'The server did not answer. Try again in a moment.', reload: false };
  }
  if (code === '42501') return HINT_TEXT.not_field!;
  if (code === 'P0002') return HINT_TEXT.not_found!;
  return { message: 'Your answer could not be sent. Try again in a moment.', reload: false };
}

/** Snackbar after a successful answer. */
export function answeredText(r: PaymentResponse): string {
  return r === 'received' ? 'Thank you. Marked as received.' : 'Sent to the office. They will contact you.';
}

/** "Did ₹2,500 reach you?" confirm before the final Received. */
export function receivedConfirm(p: Pick<FieldPayment, 'amount_paise' | 'method'>): { title: string; body: string; confirm: string } {
  return {
    title: `Did ${formatInr(p.amount_paise)} reach you?`,
    body: p.method === 'cash'
      ? 'Say received only if you have the cash in hand. This cannot be changed later.'
      : 'Check your bank or UPI app first. Once you say received, it cannot be changed.',
    confirm: 'Yes, received',
  };
}
