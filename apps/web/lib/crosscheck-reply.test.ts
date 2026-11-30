// WP7c (SEC-P2W-1): the crosscheck reply is reduced to the documented shape before it reaches the browser.
import { describe, expect, it } from "vitest";
import { MAX_FINDINGS, parseFindings, replyCheckedAt, replyCode } from "./crosscheck-reply";

const FP = "a".repeat(64);
const good = {
  id: FP,
  group: "vehicle",
  kind: "reg_no",
  field_keys: ["registration_no"],
  status: "mismatch",
  values: [
    { source: "report", field_key: "registration_no", value: "MH12AB1234", normalised: "MH12AB1234" },
    { source: "ocr", field_key: "registration_no", value: "MH12AB1284", normalised: "MH12AB1284", evidence_id: "11111111-1111-4111-8111-111111111111" },
  ],
  reason: "The RC photo reads a different number.",
  decided_by: "rule",
};

describe("SEC-P2W-1 parseFindings", () => {
  it("keeps a well-formed finding as is", () => {
    expect(parseFindings([good])).toEqual([good]);
  });
  it("drops findings with a bad id, status or no field keys; non-arrays give []", () => {
    expect(parseFindings([{ ...good, id: "x" }, { ...good, status: "<b>" }, { ...good, field_keys: [] }, null, 3, "s"])).toEqual([]);
    expect(parseFindings({ 0: good })).toEqual([]);
    expect(parseFindings(undefined)).toEqual([]);
  });
  it("never lets an object or array through where text is rendered", () => {
    const [f] = parseFindings([
      {
        ...good,
        reason: { __html: "<img src=x onerror=alert(1)>" },
        values: [
          { source: "report", field_key: "registration_no", value: { $$typeof: "react.element" }, normalised: ["x"] },
          { source: "evil", field_key: "registration_no", value: "x", normalised: "x" },
          { source: "intake", field_key: "Bad Key", value: "x", normalised: "x" },
          { source: "ocr", field_key: "registration_no", value: "v", normalised: "v", evidence_id: "javascript:alert(1)" },
        ],
        decided_by: "anything",
      },
    ]);
    expect(f.reason).toBe("");
    expect(f.values).toEqual([
      { source: "report", field_key: "registration_no", value: "", normalised: "" },
      { source: "ocr", field_key: "registration_no", value: "v", normalised: "v" },
    ]);
    expect(f.decided_by).toBe("rule");
  });
  it("caps counts and lengths", () => {
    expect(parseFindings(Array.from({ length: MAX_FINDINGS + 50 }, () => good))).toHaveLength(MAX_FINDINGS);
    const [f] = parseFindings([{ ...good, reason: "r".repeat(10_000), values: Array.from({ length: 100 }, () => good.values[0]) }]);
    expect(f.reason).toHaveLength(500);
    expect(f.values).toHaveLength(20);
  });
  it("codes are identifiers only; dates are dates", () => {
    expect(replyCode("rate_limited", "internal")).toBe("rate_limited");
    expect(replyCode("Case INV-1 of Mr X not found", "internal")).toBe("internal");
    expect(replyCode({ code: "x" }, "internal")).toBe("internal");
    const now = new Date("2026-11-30T10:00:00Z");
    expect(replyCheckedAt("2026-11-30T09:00:00Z", now)).toBe("2026-11-30T09:00:00Z");
    expect(replyCheckedAt("<script>", now)).toBe(now.toISOString());
  });
});
