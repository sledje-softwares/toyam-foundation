import { daysBetween, istDayKey, toDayKey } from "./ist";

/** Same keys as `v_case_money.ageing_bucket` (docs/27 "Database contract"). */
export type AgeBucket = "0_30" | "31_60" | "61_90" | "90_plus";
export const AGE_BUCKETS: readonly AgeBucket[] = ["0_30", "31_60", "61_90", "90_plus"];
export const AGE_BUCKET_LABEL: Record<AgeBucket, string> = { "0_30": "0–30 days", "31_60": "31–60 days", "61_90": "61–90 days", "90_plus": "Over 90 days" };

export function isAgeBucket(v: unknown): v is AgeBucket {
  return typeof v === "string" && (AGE_BUCKETS as readonly string[]).includes(v);
}

/** Whole IST days since `invoiceDate` (a date or timestamp), falling back to `fallbackDate`; null when neither is usable. Never negative. */
export function ageInDays(invoiceDate: string | null | undefined, fallbackDate: string | null | undefined, now: Date): number | null {
  const base = (invoiceDate && toDayKey(invoiceDate)) || (fallbackDate && toDayKey(fallbackDate)) || null;
  if (!base) return null;
  const d = daysBetween(base, istDayKey(now));
  return d === null ? null : Math.max(0, d);
}

export function bucketForDays(days: number): AgeBucket {
  if (days <= 30) return "0_30";
  if (days <= 60) return "31_60";
  if (days <= 90) return "61_90";
  return "90_plus";
}

export type AgeingItem = { outstanding_paise: number; invoice_date?: string | null; fallback_date?: string | null };
export type AgeingTotals = Record<AgeBucket, { paise: number; count: number }>;

/** Outstanding amounts by age bucket. Items with no usable date count in "0_30" (like v_insurer_money; `undated` counts them). */
export function bucketOutstanding(items: readonly AgeingItem[], now: Date): { buckets: AgeingTotals; total_paise: number; undated: number } {
  const buckets: AgeingTotals = { "0_30": { paise: 0, count: 0 }, "31_60": { paise: 0, count: 0 }, "61_90": { paise: 0, count: 0 }, "90_plus": { paise: 0, count: 0 } };
  let total = 0;
  let undated = 0;
  for (const it of items) {
    if (it.outstanding_paise <= 0) continue;
    const days = ageInDays(it.invoice_date, it.fallback_date, now);
    if (days === null) undated += 1;
    const b = buckets[days === null ? "0_30" : bucketForDays(days)];
    b.paise += it.outstanding_paise;
    b.count += 1;
    total += it.outstanding_paise;
  }
  return { buckets, total_paise: total, undated };
}
