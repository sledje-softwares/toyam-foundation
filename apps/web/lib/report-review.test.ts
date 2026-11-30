import { describe, expect, it } from "vitest";
import {
  assistRefIds,
  chipRefs,
  clearableKeys,
  draftReadyCounts,
  draftReadyMessage,
  firstUnreviewed,
  markerState,
  nextStop,
  pendingReview,
  reviewCountsBySection,
  type UnreviewedItem,
} from "./report-review";
import type { DraftOutput, FieldMeta } from "./report-draft";

const item = (fieldKey: string, sectionKey: string, refs: string[] = []): UnreviewedItem => ({ fieldKey, sectionKey, draftId: "d1", refs });

describe("marker (AI draft · not reviewed)", () => {
  it("shows unreviewed while the box holds the AI text as saved", () => {
    expect(markerState(true, "long_text", "AI text", null)).toBe("unreviewed");
    expect(markerState(true, "long_text", "AI text", "AI text")).toBe("unreviewed");
    // CR LF and outer spaces do not count as an edit (same rule as the server hash)
    expect(markerState(true, "long_text", "AI text", "  AI text\r\n")).toBe("unreviewed");
  });
  it("switches to edited as soon as the office types", () => {
    expect(markerState(true, "long_text", "AI text", "AI text, checked")).toBe("edited");
    expect(markerState(true, "text", "AI text", "")).toBe("edited");
  });
  it("shows nothing for boxes that are not unreviewed AI text", () => {
    expect(markerState(false, "long_text", "AI text", "other")).toBe("none");
  });
});

describe("review counts", () => {
  const items = [item("a", "claim"), item("b", "claim"), item("c", "concl")];
  it("drops boxes marked reviewed here (optimistic) and counts per section", () => {
    const left = pendingReview(items, new Set(["b"]));
    expect(left.map((i) => i.fieldKey)).toEqual(["a", "c"]);
    expect(reviewCountsBySection(left)).toEqual({ claim: 1, concl: 1 });
    expect(reviewCountsBySection(items)).toEqual({ claim: 2, concl: 1 });
    expect(reviewCountsBySection([])).toEqual({});
  });
  it("finds the first unreviewed box in template order", () => {
    expect(firstUnreviewed([item("c", "concl"), item("b", "claim"), item("a", "claim")], ["claim", "concl"], ["a", "b", "c"])?.fieldKey).toBe("a");
    expect(firstUnreviewed([], [], [])).toBeNull();
  });
});

describe("Clear unreviewed AI text: which boxes", () => {
  const fields = [
    { key: "a", type: "long_text", value: "AI one" },
    { key: "b", type: "long_text", value: "AI two" },
    { key: "c", type: "long_text", value: "Office text" },
    { key: "d", type: "multi_choice", value: '["X"]' },
    { key: "insurer_claim_no", type: "text", value: "CLM1" },
    { key: "e", type: "text", value: "" },
  ];
  const unreviewed = new Set(["a", "b", "d", "insurer_claim_no", "e"]);
  it("takes only unreviewed boxes still holding the AI text as saved", () => {
    const live: Record<string, string | null> = { a: "AI one", b: "AI two, edited", c: "Office text", d: null, insurer_claim_no: "CLM1", e: "" };
    expect(clearableKeys(fields, unreviewed, (k) => live[k])).toEqual(["a", "d"]);
  });
  it("leaves reviewed / office boxes, the claim number and empty boxes alone", () => {
    // reviewed or office boxes are not in the unreviewed set at all
    expect(clearableKeys(fields, new Set(), () => null)).toEqual([]);
    expect(clearableKeys(fields, new Set(["insurer_claim_no", "e"]), () => null)).toEqual([]);
  });
});

describe("Draft ready line", () => {
  const meta: FieldMeta[] = [
    { key: "a", label: "A", type: "long_text", sectionKey: "s", sectionTitle: "S" },
    { key: "b", label: "B", type: "text", sectionKey: "s", sectionTitle: "S" },
    { key: "c", label: "C", type: "text", sectionKey: "s", sectionTitle: "S" },
    { key: "m", label: "M", type: "multi_choice", sectionKey: "s", sectionTitle: "S" },
  ];
  const out = (fields: { key: string; value: string }[]): DraftOutput => ({
    fields: fields.map((f) => ({ ...f, kind: "fill", refs: [], supported: true, note: null })),
    photos: [],
    gaps: [],
    dropped: [],
    context: { files: 0, truncated: false, redactions: 0 },
  });
  it("counts boxes the pre-fill filled and suggestions beside the office's text", () => {
    const o = out([
      { key: "a", value: "AI a" },
      { key: "b", value: "AI b" },
      { key: "c", value: "same" },
      { key: "m", value: '["X"]' },
      { key: "zz", value: "unknown key" },
    ]);
    expect(draftReadyCounts(o, meta, { a: "", b: "mine", c: "same", m: "[]" })).toEqual({ filled: 2, beside: 1 });
    expect(draftReadyCounts(null, meta, {})).toEqual({ filled: 0, beside: 0 });
  });
  it("says what happened, without a conflict", () => {
    expect(draftReadyMessage({ filled: 12, beside: 3 }, false)).toBe("Draft ready — 12 boxes filled, 3 suggestions beside your text.");
    expect(draftReadyMessage({ filled: 1, beside: 0 }, false)).toBe("Draft ready — 1 box filled.");
    expect(draftReadyMessage({ filled: 0, beside: 2 }, false)).toBe("Draft ready — no empty boxes to fill, 2 suggestions beside your text.");
    expect(draftReadyMessage({ filled: 4, beside: 0 }, true)).toMatch(/Save this section to see the filled boxes\.$/);
  });
});

describe("source chips of an AI box", () => {
  const files = new Map([
    ["e1", { name: "rc.jpg", labels: [{ name: "RC photo" }] }],
    ["e2", { name: "spot.jpg", labels: [] }],
  ]);
  it("prefers the draft's own refs (handles) and keeps only loaded files", () => {
    const refs = [
      { handle: "E3", evidenceId: "e1", label: "RC photo" },
      { handle: "E9", evidenceId: "gone", label: "x" },
    ];
    expect(chipRefs(["e1"], refs, files)).toEqual([refs[0]]);
  });
  it("falls back to the stored evidence ids, named by label or file name", () => {
    expect(chipRefs(["e1", "e2", "e1", "missing"], null, files)).toEqual([
      { handle: "", evidenceId: "e1", label: "RC photo" },
      { handle: "", evidenceId: "e2", label: "spot.jpg" },
    ]);
  });
  it("reads source_ref.assist.refs defensively", () => {
    expect(assistRefIds({ assist: { refs: ["e1", 2, "e2"] } })).toEqual(["e1", "e2"]);
    expect(assistRefIds(null)).toEqual([]);
    expect(assistRefIds({ assist: "x" })).toEqual([]);
  });
});

describe("Next to review (boxes and suggestions together)", () => {
  const stops = [
    { sectionKey: "concl", fieldKey: "final" },
    { sectionKey: "claim", fieldKey: "brief" },
    { sectionKey: "claim", fieldKey: "remarks" },
    { sectionKey: "claim", fieldKey: "brief" },
  ];
  const so = ["claim", "spot", "concl"];
  const fo = ["brief", "remarks", "final"];
  it("walks in template order from the focused field and wraps round", () => {
    expect(nextStop(stops, so, fo, { section: "claim", field: "brief" })?.fieldKey).toBe("remarks");
    expect(nextStop(stops, so, fo, { section: "concl", field: "final" })?.fieldKey).toBe("brief");
  });
  it("starts in or after the open section", () => {
    expect(nextStop(stops, so, fo, { section: "spot", field: null })?.fieldKey).toBe("final");
    expect(nextStop(stops, so, fo, { section: null, field: null })?.fieldKey).toBe("brief");
    expect(nextStop([], so, fo, { section: null, field: null })).toBeNull();
  });
});
