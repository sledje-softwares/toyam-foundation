import { describe, expect, it } from "vitest";
import { nextEnterTarget, pickSubmitter, type EnterNavItem } from "./enter-nav";

const f = (group?: string): EnterNavItem => ({ kind: "field", group });
const skip: EnterNavItem = { kind: "skip" };
const submit: EnterNavItem = { kind: "submit" };

describe("nextEnterTarget", () => {
  it("moves to the next field, skipping hidden / disabled / buttons", () => {
    expect(nextEnterTarget([f(), skip, f(), submit], 0)).toEqual({ action: "focus", index: 2 });
  });
  it("submits from the last field", () => {
    expect(nextEnterTarget([f(), f(), submit], 1)).toEqual({ action: "submit" });
    expect(nextEnterTarget([f(), skip], 0)).toEqual({ action: "submit" });
  });
  it("does not stop at the submit button in the middle", () => {
    expect(nextEnterTarget([f(), submit, f()], 0)).toEqual({ action: "focus", index: 2 });
  });
  it("treats a radio group as one stop", () => {
    expect(nextEnterTarget([f("r:a"), f("r:a"), f("r:a"), f()], 0)).toEqual({ action: "focus", index: 3 });
    expect(nextEnterTarget([f(), f("r:a"), f("r:a")], 0)).toEqual({ action: "focus", index: 1 });
  });
  it("ignores non-fields", () => {
    expect(nextEnterTarget([submit, f()], 0)).toEqual({ action: "none" });
    expect(nextEnterTarget([f()], 5)).toEqual({ action: "none" });
  });
});

describe("pickSubmitter", () => {
  const b = (preferred = false, disabled = false) => ({ preferred, disabled });
  it("takes the first submit button by default", () => {
    expect(pickSubmitter([b(), b()])).toBe(0);
  });
  it("takes the data-enter-submit button when marked", () => {
    expect(pickSubmitter([b(), b(true)])).toBe(1);
  });
  it("does nothing when the chosen button is disabled or there is none", () => {
    expect(pickSubmitter([b(), b(true, true)])).toBe(-1);
    expect(pickSubmitter([])).toBe(-1);
  });
});
