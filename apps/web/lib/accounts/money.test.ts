import { describe, expect, it } from "vitest";
import { formatInr, formatInrCompact, formatInrWhole, paiseToInput, parseInrInput, sumPaise } from "./money";

describe("formatInr", () => {
  it("groups the Indian way", () => {
    expect(formatInr(0)).toBe("₹0.00");
    expect(formatInr(5)).toBe("₹0.05");
    expect(formatInr(99_900)).toBe("₹999.00");
    expect(formatInr(123_456_00)).toBe("₹1,23,456.00");
    expect(formatInr(12_34_56_789_05)).toBe("₹12,34,56,789.05");
    expect(formatInr(100_000_00)).toBe("₹1,00,000.00");
    expect(formatInr(-250_050)).toBe("-₹2,500.50");
  });
  it("refuses unsafe numbers", () => {
    expect(() => formatInr(1.5)).toThrow();
    expect(() => formatInr(Number.MAX_SAFE_INTEGER + 2)).toThrow();
  });
});

describe("formatInrCompact", () => {
  it("uses L and Cr", () => {
    expect(formatInrCompact(123_456_00)).toBe("₹1.23 L");
    expect(formatInrCompact(240_000_000_0)).toBe("₹2.4 Cr");
    expect(formatInrCompact(100_000_00)).toBe("₹1 L");
    expect(formatInrCompact(12_345_00)).toBe("₹12,345");
    expect(formatInrCompact(0)).toBe("₹0");
    expect(formatInrCompact(-50_000_000_0)).toBe("-₹50 L");
  });
  it("rolls 99.999 L over to 1 Cr", () => {
    expect(formatInrCompact(999_999_999)).toBe("₹1 Cr");
  });
});

describe("parseInrInput", () => {
  const ok = (t: string) => {
    const r = parseInrInput(t);
    return r.ok ? r.paise : r.error;
  };
  it("accepts the usual shapes", () => {
    expect(ok("2500")).toBe(250_000);
    expect(ok("2,500")).toBe(250_000);
    expect(ok("₹ 2,500.50")).toBe(250_050);
    expect(ok("2500.5")).toBe(250_050);
    expect(ok("2500.")).toBe(250_000);
    expect(ok(".5")).toBe(50);
    expect(ok("0.07")).toBe(7);
    expect(ok("1,23,456")).toBe(12_345_600);
    expect(ok("007")).toBe(700);
  });
  it("reports typed errors", () => {
    expect(ok("")).toBe("empty");
    expect(ok("  ₹ ")).toBe("empty");
    expect(ok("-5")).toBe("negative");
    expect(ok("abc")).toBe("not_a_number");
    expect(ok("12.3.4")).toBe("not_a_number");
    expect(ok(".")).toBe("not_a_number");
    expect(ok("1.234")).toBe("too_many_decimals");
    expect(ok("99999999999999")).toBe("too_large");
    expect(ok("100000000001")).toBe("too_large");
  });
  it("can refuse zero", () => {
    expect(parseInrInput("0")).toEqual({ ok: true, paise: 0 });
    expect(parseInrInput("0.00", { allowZero: false })).toEqual({ ok: false, error: "zero" });
  });
  it("is exact where floats are not", () => {
    expect(ok("0.29")).toBe(29);
    expect(ok("1.15")).toBe(115);
    expect(ok("4.35")).toBe(435);
  });
});

describe("helpers", () => {
  it("paiseToInput", () => {
    expect(paiseToInput(250_000)).toBe("2500");
    expect(paiseToInput(250_005)).toBe("2500.05");
    expect(paiseToInput(250_010)).toBe("2500.1");
  });
  it("sumPaise", () => {
    expect(sumPaise([1, 2, 3])).toBe(6);
    expect(() => sumPaise([0.5])).toThrow();
  });
});

describe("formatInrWhole", () => {
  it("rounds to whole rupees with Indian grouping", () => {
    expect(formatInrWhole(0)).toBe("₹0");
    expect(formatInrWhole(123_456_49)).toBe("₹1,23,456");
    expect(formatInrWhole(123_456_50)).toBe("₹1,23,457");
    expect(formatInrWhole(-250_050)).toBe("-₹2,501");
    expect(formatInrWhole(-49)).toBe("₹0");
  });
});
