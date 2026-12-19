/** Money is whole paise (integer). No float arithmetic: text is split into rupee and paise parts. */

export const MAX_PAISE = 10_000_000_000_000; // ₹1,000 crore

export function assertPaise(p: number): number {
  if (!Number.isSafeInteger(p)) throw new RangeError(`not a safe integer amount of paise: ${p}`);
  return p;
}

/** Indian grouping of a non-negative integer string: 1234567 -> 12,34,567. */
function group(digits: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${head},${digits.slice(-3)}`;
}

/** ₹1,23,456.00 (negative: -₹1,234.50). */
export function formatInr(paise: number): string {
  assertPaise(paise);
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${neg ? "-" : ""}₹${group(String(rupees))}.${String(rem).padStart(2, "0")}`;
}

/** Whole rupees for summary figures: ₹1,23,457 (rounded half up; negative: -₹1,235). */
export function formatInrWhole(paise: number): string {
  assertPaise(paise);
  const neg = paise < 0;
  const rupees = Math.floor((Math.abs(paise) + 50) / 100);
  return `${neg && rupees > 0 ? "-" : ""}₹${group(String(rupees))}`;
}

function trimmed(hundredths: number): string {
  const whole = Math.floor(hundredths / 100);
  const frac = hundredths % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/** Dashboard figure: ₹1.23 L, ₹2.4 Cr; below one lakh whole rupees (₹12,345). */
export function formatInrCompact(paise: number): string {
  assertPaise(paise);
  const neg = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const lakhHundredths = Math.round(abs / 100_000); // 1 L = 1e7 paise, so 1e5 paise = 0.01 L
  if (lakhHundredths >= 10_000) return `${neg}₹${trimmed(Math.round(abs / 10_000_000))} Cr`;
  if (abs >= 10_000_000 - 50_000) return `${neg}₹${trimmed(lakhHundredths)} L`;
  return `${neg}₹${group(String(Math.round(abs / 100)))}`;
}

export type MoneyParseError = "empty" | "negative" | "not_a_number" | "too_many_decimals" | "too_large" | "zero";
export type MoneyParse = { ok: true; paise: number } | { ok: false; error: MoneyParseError };

export const MONEY_ERROR_TEXT: Record<MoneyParseError, string> = {
  empty: "Enter an amount.",
  negative: "The amount cannot be negative.",
  not_a_number: "Enter the amount in numbers, like 2500 or 2,500.50.",
  too_many_decimals: "Use at most two digits after the point.",
  too_large: "That amount is too large.",
  zero: "The amount must be more than zero.",
};

/** "2500", "2,500", "₹ 2,500.50", "2500.5" -> paise. Zero is accepted unless `allowZero: false`. */
export function parseInrInput(text: string, opts: { allowZero?: boolean } = {}): MoneyParse {
  const s = text.replace(/[₹\s,]/g, "").replace(/^rs\.?/i, "");
  if (s === "") return { ok: false, error: "empty" };
  if (s.startsWith("-")) return /^-\d*\.?\d*$/.test(s) && /\d/.test(s) ? { ok: false, error: "negative" } : { ok: false, error: "not_a_number" };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === "" && !m[2])) return { ok: false, error: "not_a_number" };
  const frac = m[2] ?? "";
  if (frac.length > 2) return { ok: false, error: "too_many_decimals" };
  const rupees = (m[1] || "0").replace(/^0+(?=\d)/, "");
  if (rupees.length > 12) return { ok: false, error: "too_large" };
  const paise = Number(rupees) * 100 + Number(frac.padEnd(2, "0"));
  if (paise > MAX_PAISE) return { ok: false, error: "too_large" };
  if (paise === 0 && opts.allowZero === false) return { ok: false, error: "zero" };
  return { ok: true, paise };
}

/** Plain value for an input box: 250050 -> "2500.50", 250000 -> "2500". */
export function paiseToInput(paise: number): string {
  assertPaise(paise);
  const abs = Math.abs(paise);
  const r = Math.floor(abs / 100);
  const p = abs % 100;
  return `${paise < 0 ? "-" : ""}${r}${p ? `.${String(p).padStart(2, "0").replace(/0$/, "")}` : ""}`;
}

export function sumPaise(values: readonly number[]): number {
  let t = 0;
  for (const v of values) t = assertPaise(t + assertPaise(v));
  return t;
}
