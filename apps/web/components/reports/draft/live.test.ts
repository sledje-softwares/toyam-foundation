import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { liveView, pickEmptyInLive } from "./live";
import { reviewSuggestions } from "@/lib/report-draft";

const s = { type: "text", value: "Maruti Swift", current: "" };

describe("liveView", () => {
  it("is a fill while the field is empty (saved and live)", () => {
    expect(liveView(s, null)).toMatchObject({ kind: "fill", current: "", unsaved: false });
    expect(liveView(s, "")).toMatchObject({ kind: "fill", current: "", unsaved: false });
  });
  it("turns into a change, flagged unsaved, once the user typed something else", () => {
    expect(liveView(s, "Maruti")).toMatchObject({ kind: "change", current: "Maruti", unsaved: true });
  });
  it("is the same when the form already holds the suggestion", () => {
    expect(liveView(s, " Maruti Swift ").kind).toBe("same");
  });
  it("a saved value that differs is a change but not unsaved", () => {
    expect(liveView({ ...s, current: "Alto" }, null)).toMatchObject({ kind: "change", current: "Alto", unsaved: false });
    expect(liveView({ ...s, current: "Alto" }, "Alto")).toMatchObject({ unsaved: false });
  });
  it("clearing a saved value shows a fill and is not an unsaved overwrite", () => {
    expect(liveView({ ...s, current: "Alto" }, "")).toMatchObject({ kind: "fill", current: "", unsaved: false });
  });
});

describe("Accept asks first when the box has text (rule: AI never replaces text unasked)", () => {
  it("needs a confirm for typed, unsaved text and for saved text that differs", () => {
    expect(liveView(s, "Maruti").needsConfirm).toBe(true);
    expect(liveView({ ...s, current: "Alto" }, null).needsConfirm).toBe(true);
  });
  it("needs none for an empty box", () => {
    expect(liveView(s, "").needsConfirm).toBe(false);
    expect(liveView(s, null).needsConfirm).toBe(false);
  });
});

describe("Accept all empty", () => {
  const xs = [
    { key: "a", type: "text", current: "" },
    { key: "b", type: "text", current: "" },
    { key: "c", type: "text", current: "" },
  ];
  it("skips boxes the user typed into since the draft arrived", () => {
    const live: Record<string, string | null> = { a: "", b: "my text", c: null };
    expect(pickEmptyInLive(xs, (x) => live[x.key]).map((x) => x.key)).toEqual(["a", "c"]);
  });
  it("skips a box whose saved text was kept and emptied nowhere", () => {
    expect(pickEmptyInLive([{ key: "d", type: "text", current: "saved" }], () => null)).toEqual([]);
  });
});

describe("draft ready changes no field", () => {
  const output = { fields: [{ key: "a", value: "AI text", kind: "fill", supported: true, refs: [], note: null }] } as never;
  const fields = [{ key: "a", label: "A", type: "text", sectionKey: "s" }] as never;
  it("computing suggestions leaves the values untouched", () => {
    const values = { a: "typed" };
    const out = reviewSuggestions(output, fields, values);
    expect(values).toEqual({ a: "typed" });
    expect(out[0].kind).toBe("change");
    expect(out[0].current).toBe("typed");
  });
  it("the draft provider never writes into the form", () => {
    const src = readFileSync(new URL("./context.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/\bapply\b|fillReportField|dispatchEvent|\.value\s*=|useAssist/);
  });
  it("no effect in the report components fills a field on its own", () => {
    const src = readFileSync(new URL("../section-editor.tsx", import.meta.url), "utf8");
    // no outside fill event remains (D70); nothing subscribes to the draft
    expect(src).not.toMatch(/FILL_EVENT|fillReportField|addEventListener\(\s*"report:/);
    expect(src).not.toMatch(/useEffect\([^)]*draft\??\.row/s);
  });
});
