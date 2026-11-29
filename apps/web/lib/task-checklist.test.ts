import { describe, expect, it } from "vitest";
import {
  atItemLimit,
  availableSourceItems,
  originLabel,
  parseAddForm,
  parseUpdateForm,
  removeBlockReason,
} from "./task-checklist";

const G = "11111111-1111-4111-8111-111111111111";
const H = "22222222-2222-4222-8222-222222222222";
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe("originLabel", () => {
  it("labels non-standard items", () => {
    expect(originLabel("field", "Ravi")).toBe("Added by Ravi");
    expect(originLabel("field", null)).toBe("Added by the operator");
    expect(originLabel("extra", null)).toBe("Extra");
    expect(originLabel("office", null)).toBe("Custom");
    expect(originLabel("template", null)).toBeNull();
  });
});

describe("removeBlockReason", () => {
  it("blocks items with files or ticked", () => {
    expect(removeBlockReason({ status: "pending", evidence_count: 0 })).toBeNull();
    expect(removeBlockReason({ status: "pending", evidence_count: null })).toBeNull();
    expect(removeBlockReason({ status: "pending", evidence_count: 2 })).toMatch(/files/);
    expect(removeBlockReason({ status: "done", evidence_count: 0 })).toMatch(/ticked/);
  });
});

describe("parseAddForm", () => {
  it("accepts a custom item", () => {
    const r = parseAddForm(fd({ task_id: G, description: "  Photo of the gate ", category_id: "", is_mandatory: "on" }));
    expect(r.input).toEqual({ p_task_id: G, p_description: "Photo of the gate", p_category_id: undefined, p_is_mandatory: true, p_source_item_id: undefined });
  });
  it("accepts a checklist item and an optional flag", () => {
    const r = parseAddForm(fd({ task_id: G, description: "Chassis plate", source_item_id: H, category_id: G }));
    expect(r.input).toMatchObject({ p_source_item_id: H, p_category_id: G, p_is_mandatory: false });
  });
  it("rejects short text, bad ids", () => {
    expect(parseAddForm(fd({ task_id: G, description: "ab" })).errors.description).toBeTruthy();
    expect(parseAddForm(fd({ task_id: "x", description: "abc" })).errors.task_id).toBeTruthy();
    expect(parseAddForm(fd({ task_id: G, description: "abc", category_id: "nope" })).errors.category_id).toBeTruthy();
    expect(parseAddForm(fd({ task_id: G, description: "a".repeat(201) })).input).toBeNull();
  });
});

describe("parseUpdateForm", () => {
  it("maps to the RPC arguments", () => {
    const r = parseUpdateForm(fd({ item_id: G, description: "New text", category_id: H, is_mandatory: "on" }));
    expect(r.input).toEqual({ p_item_id: G, p_description: "New text", p_category_id: H, p_is_mandatory: true });
  });
  it("needs an item id", () => {
    expect(parseUpdateForm(fd({ description: "New text" })).errors.item_id).toBeTruthy();
  });
});

describe("availableSourceItems", () => {
  const mk = (id: string, position: number, is_extra: boolean) => ({ id, position, is_extra, description: id, category_id: null, is_mandatory: true });
  it("drops used items and lists extras first", () => {
    const out = availableSourceItems([mk("a", 1, false), mk("b", 2, true), mk("c", 3, false), mk("d", 4, true)], ["a", null]);
    expect(out.map((i) => i.id)).toEqual(["b", "d", "c"]);
  });
});

describe("atItemLimit", () => {
  it("is 60", () => {
    expect(atItemLimit(59)).toBe(false);
    expect(atItemLimit(60)).toBe(true);
  });
});
