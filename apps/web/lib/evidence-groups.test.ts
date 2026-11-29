import { describe, expect, it } from "vitest";
import type { EvidenceItem, EvidenceLabel } from "./evidence-item";
import {
  caseEvidenceGroups,
  fileStem,
  FLOW_GRID,
  flowSpan,
  filterEvidence,
  fromOptions,
  lowMatchPercent,
  missingCategories,
  needsLabelCheck,
  orderedCategories,
  panelEvidenceGroups,
  parseFrom,
  parseShow,
  parseView,
  stackNearDuplicates,
  visibleFiles,
} from "./evidence-groups";

const L = (categoryId: string, over: Partial<EvidenceLabel> = {}): EvidenceLabel => ({ categoryId, name: `Cat ${categoryId}`, confidence: 0.9, source: "llm", ...over });

let n = 0;
const item = (over: Partial<EvidenceItem> = {}): EvidenceItem => ({
  id: `e${++n}`,
  type: "photo",
  name: "IMG_1.jpg",
  mime: "image/jpeg",
  source: "camera",
  server_received_at: "2026-11-18T10:00:00Z",
  relevance: "unreviewed",
  file: null,
  labels: [],
  description: null,
  comments: [],
  ocr: null,
  processing: "done",
  matchScore: null,
  matchFrom: null,
  ...over,
});

describe("fileStem", () => {
  it.each([
    ["Chassis(3).png", "chassis"],
    ["chassis (1).PNG", "chassis"],
    ["Chassis.png", "chassis"],
    ["Chassis - Copy.png", "chassis"],
    ["Chassis - Copy (2).png", "chassis"],
    ["chassis_copy.jpg", "chassis"],
    ["chassis copy 2.jpg", "chassis"],
    ["Right Side(2).png", "right side"],
    ["right_side.jpeg", "right side"],
    ["Damage close up(1).png", "damage close up"],
  ])("%s → %s", (name, stem) => expect(fileStem(name)).toBe(stem));

  it("keeps camera serials and words ending in copy apart", () => {
    expect(fileStem("IMG_9912.jpg")).toBe("img 9912");
    expect(fileStem("IMG_9913.jpg")).not.toBe(fileStem("IMG_9912.jpg"));
    expect(fileStem("rc_photocopy.pdf")).toBe("rc photocopy");
    expect(fileStem("Spot(3).png")).not.toBe(fileStem("Spot photo.png"));
  });

  it("is empty for no name", () => {
    expect(fileStem(null)).toBe("");
    expect(fileStem("  ")).toBe("");
    expect(fileStem("(1).png")).toBe("");
  });
});

describe("stackNearDuplicates", () => {
  it("stacks the same stem behind the first file, keeps order of first appearance", () => {
    const a3 = item({ name: "Chassis(3).png" });
    const s = item({ name: "Spot(1).png" });
    const a2 = item({ name: "Chassis(2).png" });
    const a1 = item({ name: "chassis.jpg", source: "email_attachment" });
    const stacks = stackNearDuplicates([a3, s, a2, a1]);
    expect(stacks.map((x) => x.lead.id)).toEqual([a3.id, s.id]);
    expect(stacks[0].rest.map((x) => x.id)).toEqual([a2.id, a1.id]);
    expect(stacks[1].rest).toEqual([]);
  });

  it("never stacks notes or files without a usable name", () => {
    const stacks = stackNearDuplicates([item({ type: "note", name: "note" }), item({ type: "note", name: "note" }), item({ name: "(1).png" }), item({ name: "(2).png" })]);
    expect(stacks).toHaveLength(4);
    expect(new Set(stacks.map((s) => s.key)).size).toBe(4);
  });

  it("visibleFiles expands only the chosen stacks", () => {
    const [a, b, c] = [item({ name: "x(1).png" }), item({ name: "x(2).png" }), item({ name: "y.png" })];
    const stacks = stackNearDuplicates([a, b, c]);
    expect(visibleFiles(stacks).map((f) => f.id)).toEqual([a.id, c.id]);
    expect(visibleFiles(stacks, new Set([stacks[0].key])).map((f) => f.id)).toEqual([a.id, b.id, c.id]);
  });
});

describe("exceptions", () => {
  it("needsLabelCheck only for AI / rule labels below 70 %", () => {
    expect(needsLabelCheck(item({ labels: [L("a", { confidence: 0.69 })] }))).toBe(true);
    expect(needsLabelCheck(item({ labels: [L("a", { confidence: 0.7 })] }))).toBe(false);
    expect(needsLabelCheck(item({ labels: [L("a", { confidence: 0.2, source: "human" })] }))).toBe(false);
    expect(needsLabelCheck(item({ labels: [L("a", { confidence: null, source: "filename_rule" })] }))).toBe(false);
    expect(needsLabelCheck(item({ labels: [] }))).toBe(false);
    // The primary label decides: a person's label wins over a low AI one.
    expect(needsLabelCheck(item({ labels: [L("a", { confidence: 0.3 }), L("b", { source: "operator", confidence: null })] }))).toBe(false);
  });

  it("lowMatchPercent only below 70 %", () => {
    expect(lowMatchPercent(0.62)).toBe(62);
    expect(lowMatchPercent(0.7)).toBeNull();
    expect(lowMatchPercent(null)).toBeNull();
    expect(lowMatchPercent(undefined)).toBeNull();
  });
});

describe("filters", () => {
  const files = [
    item({ source: "camera" }),
    item({ source: "gallery" }),
    item({ source: "share" }),
    item({ source: "email_attachment", relevance: "not_relevant" }),
    item({ source: "camera", withdrawn: true }),
  ];

  it("parses URL values with safe defaults", () => {
    expect(parseFrom("email")).toBe("email");
    expect(parseFrom("x")).toBe("all");
    expect(parseShow("not_relevant")).toBe("not_relevant");
    expect(parseShow(null)).toBe("all");
    expect(parseView("list")).toBe("list");
    expect(parseView("tiles")).toBe("grid");
  });

  it("offers only the sources present", () => {
    expect(fromOptions(files)).toEqual(["all", "field", "shared", "email"]);
    expect(fromOptions([item({ source: "web_upload" })])).toEqual(["all", "office"]);
  });

  it("From and Show combine", () => {
    expect(filterEvidence(files, "field", "all")).toHaveLength(3);
    expect(filterEvidence(files, "all", "relevant")).toHaveLength(3);
    expect(filterEvidence(files, "all", "not_relevant")).toHaveLength(2);
    expect(filterEvidence(files, "email", "relevant")).toHaveLength(0);
    expect(filterEvidence(files, "shared", "relevant")).toHaveLength(1);
  });
});

describe("caseEvidenceGroups", () => {
  const order = [
    { id: "odo", name: "Odometer photo" },
    { id: "veh", name: "Vehicle photo" },
  ];

  it("groups by primary label in template order, others by name, then notes, unlabelled and folded set-aside groups", () => {
    const v1 = item({ labels: [L("veh")], server_received_at: "2026-11-18T10:00:00Z" });
    const v2 = item({ labels: [L("veh")], server_received_at: "2026-11-19T10:00:00Z" });
    const o = item({ labels: [L("odo")] });
    const z = item({ labels: [L("zzz", { name: "Zebra" })] });
    const y = item({ labels: [L("yyy", { name: "Apple" })] });
    const u = item();
    const note = item({ type: "note", name: "note" });
    const nr = item({ labels: [L("veh")], relevance: "not_relevant" });
    const w = item({ labels: [L("veh")], withdrawn: true });
    const groups = caseEvidenceGroups([v1, z, o, u, v2, note, nr, w, y], order);
    expect(groups.map((g) => g.title)).toEqual(["Odometer photo", "Vehicle photo", "Apple", "Zebra", "Notes", "Not labelled", "Not relevant", "Withdrawn"]);
    expect(groups[1].items.map((f) => f.id)).toEqual([v2.id, v1.id]); // newest first
    expect(groups.filter((g) => g.folded).map((g) => g.kind)).toEqual(["not_relevant", "withdrawn"]);
    expect(groups.find((g) => g.kind === "not_relevant")?.showLabels).toBe(true);
    expect(groups[0].showLabels).toBe(false);
  });

  it("the primary label decides the group (a person's label over a higher AI one)", () => {
    const f = item({ labels: [L("odo", { confidence: 0.99 }), L("veh", { source: "human", confidence: null })] });
    expect(caseEvidenceGroups([f], order).map((g) => g.title)).toEqual(["Vehicle photo"]);
  });

  it("without folding, set-aside files group by category", () => {
    const nr = item({ labels: [L("veh")], relevance: "not_relevant" });
    const groups = caseEvidenceGroups([nr], order, { foldSetAside: false });
    expect(groups.map((g) => [g.title, g.folded])).toEqual([["Vehicle photo", false]]);
  });

  it("is empty for no files", () => {
    expect(caseEvidenceGroups([], order)).toEqual([]);
  });
});

describe("missingCategories and orderedCategories", () => {
  it("orders without duplicates, first list first", () => {
    expect(orderedCategories([{ id: "a", name: "A" }], [{ id: "b", name: "B" }, { id: "a", name: "A again" }]).map((c) => c.name)).toEqual(["A", "B"]);
  });

  it("required categories with no relevant file, any active label counts", () => {
    const req = [
      { id: "odo", name: "Odometer photo" },
      { id: "veh", name: "Vehicle photo" },
      { id: "rc", name: "RC" },
    ];
    const files = [item({ labels: [L("spot"), L("veh")] }), item({ labels: [L("odo")], relevance: "not_relevant" }), item({ labels: [L("rc")], withdrawn: true })];
    expect(missingCategories(files, req).map((c) => c.id)).toEqual(["odo", "rc"]);
    expect(missingCategories([], [])).toEqual([]);
  });
});

describe("panelEvidenceGroups", () => {
  const cats = [
    { id: "rc", name: "RC extract" },
    { id: "ch", name: "Chassis photo" },
    { id: "none", name: "Form 29" },
  ];

  it("groups matched files by the first section category they carry, keeps the panel order", () => {
    const a = item({ labels: [L("ch")] });
    const b = item({ labels: [L("rc"), L("ch")] });
    const c = item({ labels: [L("veh")] }); // placed by a field match only
    const u = item();
    const nr = item({ labels: [L("ch")], relevance: "not_relevant" });
    const { groups, empty } = panelEvidenceGroups({ matched: [a, b, c], unlabelled: [u], notRelevant: [nr] }, cats);
    expect(groups.map((g) => [g.title, g.items.map((f) => f.id)])).toEqual([
      ["RC extract", [b.id]],
      ["Chassis photo", [a.id]],
      ["Not labelled", [u.id]],
      ["Other matches", [c.id]],
      ["Not relevant", [nr.id]],
    ]);
    expect(groups.filter((g) => g.folded).map((g) => g.kind)).toEqual(["other_match", "not_relevant"]);
    expect(empty.map((e) => e.id)).toEqual(["none"]);
  });

  it("no files: every category is empty", () => {
    const { groups, empty } = panelEvidenceGroups({ matched: [], unlabelled: [], notRelevant: [] }, cats);
    expect(groups).toEqual([]);
    expect(empty).toHaveLength(3);
  });
});

describe("flowSpan", () => {
  it("spans as many columns as tiles, full row on phones and from a row's worth of tiles", () => {
    expect(flowSpan(1)).toBe("col-span-full @lg:col-span-1");
    expect(flowSpan(3)).toBe("col-span-full @lg:col-span-3");
    // 4 tiles: a 3-column container is too narrow, so the group keeps the full row there.
    expect(flowSpan(4)).toBe("col-span-full @2xl:col-span-4");
    expect(flowSpan(6)).toBe("col-span-full @5xl:col-span-6");
    expect(flowSpan(7)).toBe("col-span-full");
    expect(flowSpan(16)).toBe("col-span-full");
    expect(flowSpan(0)).toBe("col-span-full");
  });

  it("never spans more columns than the container has at that width", () => {
    // Container breakpoints in FLOW_GRID, narrow to wide, with their column counts.
    const bps: [string, number][] = [["lg", 3], ["2xl", 4], ["4xl", 5], ["5xl", 6], ["7xl", 7]];
    for (const [bp, c] of bps) expect(FLOW_GRID).toContain(`@${bp}:grid-cols-${c}`);
    for (let n = 1; n <= 12; n++) {
      const spans = new Map([...flowSpan(n).matchAll(/@(\w+):col-span-(\d+)/g)].map((m) => [m[1], Number(m[2])]));
      let span = Infinity; // col-span-full
      for (const [bp, c] of bps) {
        span = spans.get(bp) ?? span;
        expect(Math.min(span, c)).toBe(Math.min(n, c));
      }
    }
  });

});

