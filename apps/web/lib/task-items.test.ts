import { describe, expect, it } from "vitest";
import { isItemDbError, itemSummary, parseItemsField, validateItems, type ItemsContext } from "./task-items";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CAT = "33333333-3333-4333-8333-333333333333";
const ctx: ItemsContext = { checklistId: "44444444-4444-4444-8444-444444444444", sourceIds: new Set([A, B]), categoryIds: new Set([CAT]) };
const item = (o: object = {}) => ({ source_item_id: A, description: "Front of the vehicle", category_id: null, is_mandatory: true, ...o });

describe("parseItemsField", () => {
  it("is null when absent or empty", () => {
    expect(parseItemsField(null)).toBeNull();
    expect(parseItemsField("")).toBeNull();
  });
  it("reads arrays and rejects the rest", () => {
    expect(parseItemsField("[]")).toEqual([]);
    expect(parseItemsField("{}")).toBe("invalid");
    expect(parseItemsField("not json")).toBe("invalid");
  });
});

describe("validateItems", () => {
  it("passes null through (no editor)", () => {
    expect(validateItems(null, ctx).items).toBeNull();
  });
  it("accepts an empty list, standard, extra and custom items in order", () => {
    expect(validateItems([], ctx).items).toEqual([]);
    const r = validateItems([item(), item({ source_item_id: B, is_mandatory: false, category_id: CAT }), item({ source_item_id: null, description: "  Neighbour statement " })], ctx);
    expect(r.items).toEqual([
      { source_item_id: A, description: "Front of the vehicle", category_id: null, is_mandatory: true },
      { source_item_id: B, description: "Front of the vehicle", category_id: CAT, is_mandatory: false },
      { source_item_id: null, description: "Neighbour statement", category_id: null, is_mandatory: true },
    ]);
  });
  it("rejects bad descriptions with the entry index", () => {
    const r = validateItems([item(), item({ source_item_id: B, description: "ab" }), item({ source_item_id: null, description: "x".repeat(201) })], ctx);
    expect(r.items).toBeNull();
    expect(Object.keys(r.errors.rows)).toEqual(["1", "2"]);
    expect(r.errors.list).toBeTruthy();
  });
  it("rejects a source item of another checklist, or any source without a checklist", () => {
    expect(validateItems([item({ source_item_id: "55555555-5555-4555-8555-555555555555" })], ctx).items).toBeNull();
    expect(validateItems([item()], { ...ctx, checklistId: "" }).items).toBeNull();
  });
  it("rejects duplicates, unknown categories and non-boolean required flags", () => {
    expect(validateItems([item(), item()], ctx).errors.rows[1]).toMatch(/twice/);
    expect(validateItems([item({ category_id: "66666666-6666-4666-8666-666666666666" })], ctx).items).toBeNull();
    expect(validateItems([item({ is_mandatory: "yes" })], ctx).items).toBeNull();
  });
  it("allows custom items with no checklist and caps the list at 60", () => {
    const none = { ...ctx, checklistId: "", sourceIds: new Set<string>() };
    expect(validateItems([item({ source_item_id: null })], none).items).toHaveLength(1);
    const many = Array.from({ length: 61 }, () => item({ source_item_id: null }));
    expect(validateItems(many, none).errors.list).toMatch(/at most 60/);
    expect(validateItems("invalid", ctx).errors.list).toBeTruthy();
  });
});

describe("itemSummary", () => {
  it("counts standard, extra and custom", () => {
    expect(itemSummary({ standardTotal: 7, standardTicked: 6, extraTicked: 1, custom: 1 })).toBe("6 of 7 items · 1 extra · 1 custom");
    expect(itemSummary({ standardTotal: 1, standardTicked: 1, extraTicked: 0, custom: 0 })).toBe("1 of 1 item");
    // D77: ticked suggestions from the insurer's mail are counted on their own.
    expect(itemSummary({ standardTotal: 7, standardTicked: 7, extraTicked: 0, custom: 1, fromMail: 2 })).toBe("7 of 7 items · 2 from the mail · 1 custom");
  });
});

describe("isItemDbError", () => {
  it("recognises item messages", () => {
    expect(isItemDbError("A checklist item needs a description of 3 to 200 characters")).toBe(true);
    expect(isItemDbError("Choose an evidence category that is in use")).toBe(true);
    expect(isItemDbError("This case is closed")).toBe(false);
  });
});
