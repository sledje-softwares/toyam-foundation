import { describe, expect, it } from "vitest";
import { buildAccountsOverview, buildAttention, buildMoneyBand, disputedNotificationHref, paidInMonth, receivedInMonth } from "./summary";
import type { CaseMoneyRow, FeMoneyRow, InsurerMoneyRow, ReceiptRow } from "./types";

const now = new Date("2026-12-19T05:00:00Z");
const cm = (o: Partial<CaseMoneyRow> & { case_id: string }): CaseMoneyRow => ({
  case_ref: `INV-${o.case_id}`, insurer_id: "i1", insurer_name: "ICICI", status: "submitted", bill_paise: 1000, no_bill: false, fe_without_fee: false, disputed: false, ...o,
});
const rc = (o: Partial<ReceiptRow> & { id: string; received_on: string }): ReceiptRow => ({ insurer_id: "i1", amount_paise: 1000, tds_paise: 0, voided: false, unallocated_paise: 0, ...o });
const insurers: InsurerMoneyRow[] = [
  { insurer_id: "i1", insurer_name: "ICICI", billed_paise: 5000, outstanding_paise: 4000, outstanding_90_plus_paise: 0 },
  { insurer_id: "i2", insurer_name: "IndusInd", billed_paise: 9000, outstanding_paise: 9000, outstanding_90_plus_paise: 3000 },
  { insurer_id: "i3", insurer_name: "Quiet", billed_paise: 0, outstanding_paise: 0, outstanding_90_plus_paise: 0 },
];
const fes: FeMoneyRow[] = [
  { fe_user_id: "f1", full_name: "Ravi", fee_paise: 3000, paid_paise: 1000, awaiting_paise: 500, outstanding_paise: 2000, disputed_count: 0 },
  { fe_user_id: "f2", full_name: "Anil", fee_paise: 1000, paid_paise: 0, disputed_paise: 1000, outstanding_paise: 0, disputed_count: 1 },
  { fe_user_id: "f3", full_name: "New", fee_paise: 0, paid_paise: 0, outstanding_paise: 0, disputed_count: 0 },
];
const receipts = [
  rc({ id: "r1", received_on: "2026-12-01", amount_paise: 5000, tds_paise: 500 }),
  rc({ id: "r2", received_on: "2026-12-18", amount_paise: 2000 }),
  rc({ id: "r3", received_on: "2026-11-30", amount_paise: 7000 }),
  rc({ id: "r4", received_on: "2026-12-05", amount_paise: 99_999, voided: true }),
  rc({ id: "r5", received_on: "2026-10-31", amount_paise: 1 }),
];

describe("receivedInMonth / paidInMonth", () => {
  it("ignores void rows and other months", () => {
    expect(receivedInMonth(receipts, "2026-12")).toEqual({ amount_paise: 7000, tds_paise: 500, count: 2 });
    expect(receivedInMonth(receipts, "2026-11").amount_paise).toBe(7000);
    const pays = [
      { paid_on: "2026-12-02", amount_paise: 100, status: "confirmed" },
      { paid_on: "2026-12-03", amount_paise: 50, status: "void" },
      { paid_on: "2026-11-30", amount_paise: 70, status: "awaiting_fe" },
    ];
    expect(paidInMonth(pays, "2026-12")).toBe(100);
  });
});

describe("buildMoneyBand", () => {
  it("computes the figures", () => {
    const b = buildMoneyBand({ insurers, fes, receipts, now });
    expect(b.month_key).toBe("2026-12");
    expect(b.received_this_month_paise).toBe(7000);
    expect(b.received_last_month_paise).toBe(7000);
    expect(b.tds_this_month_paise).toBe(500);
    expect(b.insurers_owe_paise).toBe(13_000);
    expect(b.insurers_owe_90_plus_paise).toBe(3000);
    expect(b.we_owe_fes_paise).toBe(2000);
    expect(b.fe_awaiting_paise).toBe(500);
    expect(b.fe_paid_this_month_paise).toBeNull();
    expect(b.disputed_count).toBe(1);
  });
  it("uses the IST month at a boundary", () => {
    const edge = new Date("2026-11-30T19:00:00Z"); // 1 Dec IST
    expect(buildMoneyBand({ insurers, fes, receipts, now: edge }).received_this_month_paise).toBe(7000);
    const nov = new Date("2026-11-30T17:00:00Z");
    expect(buildMoneyBand({ insurers, fes, receipts, now: nov }).month_key).toBe("2026-11");
  });
  it("reports a chosen month", () => {
    const b = buildMoneyBand({ insurers, fes, receipts, now, monthKey: "2026-11", fePayments: [{ paid_on: "2026-11-02", amount_paise: 9, status: "disputed" }] });
    expect(b.received_this_month_paise).toBe(7000);
    expect(b.received_last_month_paise).toBe(1);
    expect(b.fe_paid_this_month_paise).toBe(9);
  });
});

describe("buildAttention", () => {
  it("lists and orders the four kinds", () => {
    const list = buildAttention({
      cases: [cm({ case_id: "1", no_bill: true, bill_paise: null }), cm({ case_id: "2", fe_without_fee: true }), cm({ case_id: "3", status: "closed", bill_paise: null, no_bill: true }), cm({ case_id: "4", status: "cancelled", fe_without_fee: true })],
      receipts: [rc({ id: "r1", received_on: "2026-12-01", unallocated_paise: 500 }), rc({ id: "r2", received_on: "2026-12-01" }), rc({ id: "r3", received_on: "2026-12-01", voided: true, unallocated_paise: 0 })],
      disputedPayments: [{ id: "p", case_ref: "INV-9", fe_user_id: "f2", fe_name: "Anil", amount_paise: 1000 }],
    });
    expect(list.map((i) => i.kind)).toEqual(["disputed_payment", "no_bill", "no_bill", "fe_no_fee", "unallocated_receipt"]);
    expect(list[0].href).toBe("/accounts/fe/f2");
    expect(list[1].href).toBe("/cases/INV-1/money");
    expect(list[4]).toMatchObject({ amount_paise: 500, href: "/accounts/insurers/i1#receipts" });
  });
});

describe("buildAccountsOverview", () => {
  it("sorts by what is owed and leaves out the inactive", () => {
    const o = buildAccountsOverview({ cases: [], insurers, fes, receipts: [], now });
    expect(o.insurers.map((i) => i.insurer_id)).toEqual(["i2", "i1"]);
    expect(o.fes.map((f) => f.fe_user_id)).toEqual(["f2", "f1"]); // disputed first
    expect(o.band.insurers_owe_paise).toBe(13_000);
  });
});

describe("disputedNotificationHref", () => {
  it("reads the FE id from the dedupe key", () => {
    const fe = "0b6f2c1e-1111-4a4a-8b8b-1234567890ab";
    expect(disputedNotificationHref(`fe_payment_disputed:${fe}:7c1d2e3f-2222-4b4b-9c9c-abcdefabcdef`)).toBe(`/accounts/fe/${fe}`);
    expect(disputedNotificationHref("fe_payment_disputed:not-a-uuid:x")).toBeNull();
    expect(disputedNotificationHref(null)).toBeNull();
  });
});
