import { describe, expect, it } from "vitest";
import { nextRovingIndex } from "./roving";

describe("nextRovingIndex", () => {
  it("moves and clamps", () => {
    expect(nextRovingIndex(0, 3, "ArrowDown")).toBe(1);
    expect(nextRovingIndex(2, 3, "ArrowDown")).toBe(2);
    expect(nextRovingIndex(0, 3, "ArrowUp")).toBe(0);
    expect(nextRovingIndex(1, 3, "Home")).toBe(0);
    expect(nextRovingIndex(1, 3, "End")).toBe(2);
  });
  it("loops when asked", () => {
    expect(nextRovingIndex(2, 3, "ArrowDown", "vertical", true)).toBe(0);
    expect(nextRovingIndex(0, 3, "ArrowUp", "vertical", true)).toBe(2);
  });
  it("respects orientation", () => {
    expect(nextRovingIndex(0, 3, "ArrowRight")).toBeNull();
    expect(nextRovingIndex(0, 3, "ArrowRight", "horizontal")).toBe(1);
    expect(nextRovingIndex(0, 3, "ArrowDown", "both")).toBe(1);
    expect(nextRovingIndex(0, 0, "ArrowDown")).toBeNull();
  });
});
