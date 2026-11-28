import { describe, expect, it } from "vitest";
import { enterMovesFocus, nextFieldIndex } from "./enter-nav";

describe("enterMovesFocus", () => {
  it("moves on from text inputs and selects only", () => {
    expect(enterMovesFocus({ tag: "INPUT", type: "email" })).toBe(true);
    expect(enterMovesFocus({ tag: "INPUT" })).toBe(true);
    expect(enterMovesFocus({ tag: "SELECT" })).toBe(true);
    expect(enterMovesFocus({ tag: "TEXTAREA" })).toBe(false);
    expect(enterMovesFocus({ tag: "BUTTON" })).toBe(false);
    expect(enterMovesFocus({ tag: "INPUT", type: "checkbox" })).toBe(false);
    expect(enterMovesFocus({ tag: "INPUT", type: "radio" })).toBe(false);
  });
});

describe("nextFieldIndex", () => {
  it("skips disabled and hidden fields; -1 after the last", () => {
    const f = [{ tag: "input" }, { tag: "input", disabled: true }, { tag: "input", type: "hidden" }, { tag: "input" }];
    expect(nextFieldIndex(f, 0)).toBe(3);
    expect(nextFieldIndex(f, 3)).toBe(-1);
    expect(nextFieldIndex(f, 1)).toBe(3);
  });
});
