import { describe, expect, it } from "vitest";
import {
  checkNumberRows,
  formatPhone,
  formRows,
  normalisePhone,
  parseSmsNumbers,
  rowsFromForm,
  savedMessage,
  SOS_NUMBERS_EXPLAIN,
  toRpcNumbers,
} from "./sos-numbers";

describe("normalisePhone (same rule as private.phone_e164)", () => {
  it("Indian numbers to +91, international kept, anything else null", () => {
    const cases: [string | null, string | null][] = [
      ["+91 99999 00011", "+919999900011"],
      ["09999900011", "+919999900011"],
      ["9999900011", "+919999900011"],
      ["919999900011", "+919999900011"],
      ["0091 9999900011", "+919999900011"],
      ["(999) 990-0011", "+919999900011"],
      ["+44 20 7946 0958", "+442079460958"],
      ["TOYAM", null],
      ["12345", null],
      ["", null],
      [null, null],
    ];
    for (const [input, out] of cases) expect(normalisePhone(input), String(input)).toBe(out);
  });
});

describe("formatPhone", () => {
  it("groups Indian mobiles, leaves others", () => {
    expect(formatPhone("+919999900011")).toBe("+91 99999 00011");
    expect(formatPhone("+442079460958")).toBe("+442079460958");
  });
});

describe("parseSmsNumbers / formRows", () => {
  it("reads rows in slot order, drops unreadable ones and repeated slots", () => {
    const rows = parseSmsNumbers([
      { slot: 2, e164: "+919999900012", label: " Desk " },
      { slot: 1, e164: "+919999900011", label: null },
      { slot: 3, e164: "+919999900013", label: "x" },
      { slot: 1, e164: "+919999900014", label: "again" },
      { slot: 2, e164: "" },
      null,
    ]);
    expect(rows).toEqual([
      { slot: 1, e164: "+919999900011", label: null },
      { slot: 2, e164: "+919999900012", label: "Desk" },
    ]);
    expect(parseSmsNumbers(null)).toEqual([]);
  });
  it("fills two form rows, empty for a missing slot", () => {
    expect(formRows([{ slot: 2, e164: "+919999900012", label: "Desk" }])).toEqual([
      { number: "", label: "" },
      { number: "+91 99999 00012", label: "Desk" },
    ]);
  });
});

describe("checkNumberRows", () => {
  it("two numbers: normalised, slot by position, labels trimmed, blank label none", () => {
    const r = checkNumberRows([
      { number: "99999 00011", label: "  Rahul  " },
      { number: "+91 99999-00012", label: "   " },
    ]);
    expect(r).toEqual({
      ok: true,
      items: [
        { slot: 1, e164: "+919999900011", label: "Rahul" },
        { slot: 2, e164: "+919999900012", label: null },
      ],
    });
  });
  it("an empty row is left out; both empty clears", () => {
    expect(checkNumberRows([{ number: "", label: "" }, { number: "9999900012", label: "Desk" }])).toEqual({
      ok: true,
      items: [{ slot: 2, e164: "+919999900012", label: "Desk" }],
    });
    expect(checkNumberRows([{ number: " ", label: "" }, { number: "", label: "" }])).toEqual({ ok: true, items: [] });
  });
  it("refuses a bad number, the same number twice, a label without a number, a long label", () => {
    const bad = checkNumberRows([{ number: "12345", label: "" }, { number: "", label: "Desk" }]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors).sort()).toEqual(["number_1", "number_2"]);
    const dup = checkNumberRows([{ number: "9999900011", label: "" }, { number: "+91 99999 00011", label: "" }]);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.fieldErrors.number_2).toMatch(/same number/);
    const long = checkNumberRows([{ number: "9999900011", label: "x".repeat(61) }, { number: "", label: "" }]);
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.fieldErrors.label_1).toMatch(/60/);
  });
  it("ignores rows beyond two", () => {
    const r = checkNumberRows([
      { number: "9999900011", label: "" },
      { number: "9999900012", label: "" },
      { number: "9999900013", label: "" },
    ]);
    expect(r.ok && r.items.length).toBe(2);
  });
});

describe("form plumbing", () => {
  it("reads the four fields and builds the rpc argument", () => {
    const fd = new Map<string, unknown>([["number_1", "9999900011"], ["label_1", "Rahul"], ["number_2", "9999900012"]]);
    const rows = rowsFromForm((k) => fd.get(k));
    expect(rows).toEqual([{ number: "9999900011", label: "Rahul" }, { number: "9999900012", label: "" }]);
    const r = checkNumberRows(rows);
    expect(r.ok && toRpcNumbers(r.items)).toEqual([
      { slot: 1, e164: "+919999900011", label: "Rahul" },
      { slot: 2, e164: "+919999900012", label: null },
    ]);
  });
  it("messages", () => {
    expect(savedMessage([])).toBe("SOS numbers cleared.");
    expect(savedMessage([{ slot: 1, e164: "+919999900011", label: null }])).toBe("SOS number saved.");
    expect(SOS_NUMBERS_EXPLAIN).toBe("An SOS that cannot reach the server is sent by SMS to these numbers. Phones with Toyam Alert ring at once.");
  });
});
