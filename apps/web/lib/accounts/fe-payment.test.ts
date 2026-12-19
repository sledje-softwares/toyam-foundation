import { describe, expect, it } from "vitest";
import { methodLabel, statusLabel, statusTone, validateFePayment, type FePaymentForm } from "./fe-payment";

const now = new Date("2026-12-19T05:00:00Z"); // 10:30 IST
const base: FePaymentForm = { amount: "2,500", paid_on: "2026-12-19", method: "upi", transaction_ref: "UPI123456", has_proof: true };
const ctx = { now, agreed_fee_paise: 500_000, already_paid_paise: 0 };

describe("labels", () => {
  it("maps statuses and methods", () => {
    expect(statusLabel("awaiting_fe")).toBe("Awaiting FE");
    expect(statusTone("disputed")).toBe("red");
    expect(statusTone("confirmed")).toBe("green");
    expect(statusTone("unknown")).toBe("neutral");
    expect(methodLabel("neft")).toBe("NEFT");
    expect(methodLabel("zzz")).toBe("zzz");
  });
});

describe("validateFePayment", () => {
  it("accepts a complete form", () => {
    const r = validateFePayment(base, ctx);
    expect(r.errors).toEqual({});
    expect(r.value).toMatchObject({ amount_paise: 250_000, method: "upi", transaction_ref: "UPI123456" });
    expect(r.warnings).toEqual([]);
  });
  it("needs transaction id and proof unless cash", () => {
    const r = validateFePayment({ ...base, transaction_ref: " ", has_proof: false }, ctx);
    expect(r.errors.transaction_ref).toBeTruthy();
    expect(r.errors.proof).toBeTruthy();
    expect(r.value).toBeNull();
    const cash = validateFePayment({ ...base, method: "cash", transaction_ref: "", has_proof: false }, ctx);
    expect(cash.errors).toEqual({});
    expect(cash.value?.transaction_ref).toBeNull();
  });
  it("checks id length", () => {
    expect(validateFePayment({ ...base, transaction_ref: "ab" }, ctx).errors.transaction_ref).toBeTruthy();
    expect(validateFePayment({ ...base, transaction_ref: "x".repeat(65) }, ctx).errors.transaction_ref).toBeTruthy();
    expect(validateFePayment({ ...base, transaction_ref: "x".repeat(64) }, ctx).errors.transaction_ref).toBeUndefined();
  });
  it("uses the IST day for the future check", () => {
    const late = new Date("2026-12-19T19:00:00Z"); // 20 Dec 00:30 IST
    expect(validateFePayment({ ...base, paid_on: "2026-12-20" }, { ...ctx, now: late }).errors.paid_on).toBeUndefined();
    expect(validateFePayment({ ...base, paid_on: "2026-12-20" }, ctx).errors.paid_on).toBeTruthy();
    expect(validateFePayment({ ...base, paid_on: "" }, ctx).errors.paid_on).toBeTruthy();
  });
  it("rejects bad amount and method", () => {
    expect(validateFePayment({ ...base, amount: "0" }, ctx).errors.amount).toBeTruthy();
    expect(validateFePayment({ ...base, amount: "x" }, ctx).errors.amount).toBeTruthy();
    expect(validateFePayment({ ...base, method: "paypal" }, ctx).errors.method).toBeTruthy();
  });
  it("warns, but does not block, when paid would exceed the fee", () => {
    const r = validateFePayment({ ...base, amount: "3000" }, { ...ctx, already_paid_paise: 300_000 });
    expect(r.errors).toEqual({});
    expect(r.value).not.toBeNull();
    expect(r.warnings[0]).toContain("₹6,000.00");
    expect(validateFePayment(base, { ...ctx, agreed_fee_paise: null }).warnings).toHaveLength(1);
  });
});
