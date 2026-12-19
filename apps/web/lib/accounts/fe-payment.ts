import { daysBetween, istDayKey } from "./ist";
import { formatInr, parseInrInput, MONEY_ERROR_TEXT } from "./money";

export type FePaymentStatus = "awaiting_fe" | "confirmed" | "disputed" | "void";
export type Tone = "neutral" | "amber" | "green" | "red";

export const FE_PAYMENT_STATUS: Record<FePaymentStatus, { label: string; tone: Tone }> = {
  awaiting_fe: { label: "Awaiting FE", tone: "amber" },
  confirmed: { label: "Confirmed by FE", tone: "green" },
  disputed: { label: "Disputed", tone: "red" },
  void: { label: "Voided", tone: "neutral" },
};

export type PaymentMethod = "upi" | "neft" | "imps" | "rtgs" | "bank_transfer" | "cheque" | "cash" | "other";
export const PAYMENT_METHODS: readonly PaymentMethod[] = ["upi", "neft", "imps", "rtgs", "bank_transfer", "cheque", "cash", "other"];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  upi: "UPI", neft: "NEFT", imps: "IMPS", rtgs: "RTGS", bank_transfer: "Bank transfer", cheque: "Cheque", cash: "Cash", other: "Other",
};

export function statusLabel(s: string): string {
  return (FE_PAYMENT_STATUS as Record<string, { label: string }>)[s]?.label ?? s;
}
export function statusTone(s: string): Tone {
  return (FE_PAYMENT_STATUS as Record<string, { tone: Tone }>)[s]?.tone ?? "neutral";
}
export function methodLabel(m: string): string {
  return (PAYMENT_METHOD_LABEL as Record<string, string>)[m] ?? m;
}

export type FePaymentForm = {
  amount: string;
  paid_on: string; // YYYY-MM-DD
  method: string;
  transaction_ref: string;
  has_proof: boolean;
  note?: string;
};
export type FePaymentContext = {
  now: Date;
  /** Agreed fee for this FE on the case, null when none set. */
  agreed_fee_paise: number | null;
  /** Already paid and not voided (confirmed + awaiting + disputed? the caller decides; spec: not void). */
  already_paid_paise: number;
};
export type FePaymentCheck = {
  errors: Partial<Record<"amount" | "paid_on" | "method" | "transaction_ref" | "proof", string>>;
  warnings: string[];
  value: { amount_paise: number; paid_on: string; method: PaymentMethod; transaction_ref: string | null; note: string | null } | null;
};

export function validateFePayment(f: FePaymentForm, ctx: FePaymentContext): FePaymentCheck {
  const errors: FePaymentCheck["errors"] = {};
  const warnings: string[] = [];

  const amt = parseInrInput(f.amount, { allowZero: false });
  if (!amt.ok) errors.amount = MONEY_ERROR_TEXT[amt.error];

  const method = (PAYMENT_METHODS as readonly string[]).includes(f.method) ? (f.method as PaymentMethod) : null;
  if (!method) errors.method = "Choose how the money was sent.";
  const cash = method === "cash";

  const ref = f.transaction_ref.trim();
  if (!cash) {
    if (ref.length === 0) errors.transaction_ref = "Enter the transaction id.";
    else if (ref.length < 3 || ref.length > 64) errors.transaction_ref = "The transaction id must be 3 to 64 characters.";
    if (!f.has_proof) errors.proof = "Add the proof (screenshot or PDF).";
  } else if (ref.length > 64) errors.transaction_ref = "The transaction id must be at most 64 characters.";

  const today = istDayKey(ctx.now);
  const ahead = daysBetween(today, f.paid_on);
  if (ahead === null) errors.paid_on = "Enter the date the money was sent.";
  else if (ahead > 0) errors.paid_on = "The date cannot be in the future.";

  if (amt.ok && ctx.agreed_fee_paise !== null && ctx.already_paid_paise + amt.paise > ctx.agreed_fee_paise) {
    warnings.push(`Total paid would be ${formatInr(ctx.already_paid_paise + amt.paise)}, more than the agreed fee of ${formatInr(ctx.agreed_fee_paise)}.`);
  }
  if (amt.ok && ctx.agreed_fee_paise === null) warnings.push("No fee has been agreed for this field operator on this case.");

  const ok = Object.keys(errors).length === 0 && amt.ok && method !== null;
  return {
    errors,
    warnings,
    value: ok && amt.ok && method ? { amount_paise: amt.paise, paid_on: f.paid_on, method, transaction_ref: ref || null, note: f.note?.trim() || null } : null,
  };
}
