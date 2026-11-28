import { describe, expect, it } from "vitest";
import {
  caseItems,
  caseRefFromPath,
  highlightParts,
  navItems,
  parseRecents,
  pushRecent,
  rankItems,
  RECENTS_MAX,
  scoreItem,
} from "./palette";

describe("scoreItem / rankItems", () => {
  const items = navItems("admin", null);
  it("ranks label prefix above substring", () => {
    expect(scoreItem("ca", { label: "Cases" })).toBeGreaterThan(scoreItem("se", { label: "Cases" }));
  });
  it("matches keywords and hints", () => {
    expect(scoreItem("1234", { label: "INV-1", hint: "Ravi · CLM-1234" })).toBeGreaterThan(0);
    expect(scoreItem("zzz", { label: "INV-1", hint: "Ravi" })).toBe(0);
  });
  it("finds New case by initials and by word", () => {
    expect(rankItems("nc", items)[0]?.label).toBe("New case");
    expect(rankItems("create", items)[0]?.label).toBe("New case");
  });
  it("empty query keeps order", () => {
    expect(rankItems("", items).map((i) => i.id)).toEqual(items.map((i) => i.id));
  });
});

describe("navItems", () => {
  it("hides admin pages from office and everything from field", () => {
    const office = navItems("office", null).map((i) => i.href);
    expect(office).toContain("/cases");
    expect(office).not.toContain("/admin/users");
    expect(navItems("field", null)).toEqual([]);
  });
  it("adds case actions on a case page", () => {
    const a = navItems("office", "INV-2026-000004").find((i) => i.id === "act:assign");
    expect(a?.href).toBe("/tasks/new?case=INV-2026-000004");
  });
});

describe("caseItems / highlight / path", () => {
  it("builds hint from available parts", () => {
    const [i] = caseItems([{ case_ref: "INV-1", insurer_claim_no: "C9", policy_no: null, insured: "Ravi", status: "assigned" }]);
    expect(i.hint).toBe("Ravi · C9");
    expect(i.href).toBe("/cases/INV-1");
  });
  it("highlights the first match", () => {
    expect(highlightParts("INV-2026-000004", "2026")).toEqual([
      { text: "INV-", match: false },
      { text: "2026", match: true },
      { text: "-000004", match: false },
    ]);
    expect(highlightParts("abc", "")).toEqual([{ text: "abc", match: false }]);
  });
  it("reads the case ref from the path", () => {
    expect(caseRefFromPath("/cases/INV-1/thread")).toBe("INV-1");
    expect(caseRefFromPath("/reports/INV-2")).toBe("INV-2");
    expect(caseRefFromPath("/cases/new")).toBeNull();
    expect(caseRefFromPath("/tasks/x")).toBeNull();
  });
});

describe("recents", () => {
  const mk = (n: number) => ({ id: `i${n}`, group: "Go to" as const, label: `L${n}`, href: `/p${n}` });
  it("moves repeats to the front and caps the list", () => {
    let l = [] as ReturnType<typeof pushRecent>;
    for (let i = 0; i < 10; i++) l = pushRecent(l, mk(i));
    expect(l).toHaveLength(RECENTS_MAX);
    l = pushRecent(l, mk(7));
    expect(l[0].href).toBe("/p7");
    expect(l.filter((r) => r.href === "/p7")).toHaveLength(1);
    expect(l[0].group).toBe("Recent");
  });
  it("rejects bad storage content and offsite links", () => {
    expect(parseRecents("not json")).toEqual([]);
    expect(parseRecents(null)).toEqual([]);
    expect(parseRecents(JSON.stringify([{ id: "a", label: "x", href: "//evil.com" }, { id: "b", label: "y", href: "/ok" }]))).toHaveLength(1);
    expect(parseRecents(JSON.stringify([{ id: "a", label: "x", href: "https://evil.com" }]))).toEqual([]);
  });
});
