import { describe, expect, it } from "vitest";
import { createSequenceMatcher, eventStep, hasModifier, normaliseStep, parseShortcut, shortcutLabel } from "./shortcuts";

type S = { steps: string[]; name: string };
const s = (spec: string, name = spec): S => ({ steps: parseShortcut(spec), name });

describe("parsing", () => {
  it("normalises steps", () => {
    expect(parseShortcut("g d")).toEqual(["g", "d"]);
    expect(normaliseStep("Ctrl+K")).toBe("mod+k");
    expect(normaliseStep("shift+mod+Enter")).toBe("mod+shift+enter");
    expect(normaliseStep("esc")).toBe("escape");
    expect(hasModifier(parseShortcut("mod+k"))).toBe(true);
    expect(hasModifier(parseShortcut("g d"))).toBe(false);
  });
  it("reads key events", () => {
    expect(eventStep({ key: "g" })).toBe("g");
    expect(eventStep({ key: "G", shiftKey: true })).toBe("g");
    expect(eventStep({ key: "?", shiftKey: true })).toBe("?");
    expect(eventStep({ key: "k", ctrlKey: true })).toBe("mod+k");
    expect(eventStep({ key: "k", metaKey: true })).toBe("mod+k");
    expect(eventStep({ key: "Enter", shiftKey: true })).toBe("shift+enter");
    expect(eventStep({ key: "Shift", shiftKey: true })).toBeNull();
  });
  it("labels", () => {
    expect(shortcutLabel("g d")).toEqual(["G", "D"]);
    expect(shortcutLabel("mod+k")).toEqual(["Ctrl+K"]);
    expect(shortcutLabel("mod+k", true)).toEqual(["⌘K"]);
  });
});

describe("createSequenceMatcher", () => {
  const items = [s("g d"), s("g c"), s("/"), s("?")];
  it("matches single keys and sequences", () => {
    const m = createSequenceMatcher<S>();
    expect(m.feed("/", 0, items)).toMatchObject({ kind: "match", item: { name: "/" } });
    expect(m.feed("g", 10, items)).toEqual({ kind: "partial" });
    expect(m.feed("d", 20, items)).toMatchObject({ kind: "match", item: { name: "g d" } });
  });
  it("forgets a sequence after the timeout", () => {
    const m = createSequenceMatcher<S>(1000);
    m.feed("g", 0, items);
    expect(m.feed("d", 1500, items)).toEqual({ kind: "none" });
  });
  it("restarts on a key that breaks the sequence", () => {
    const m = createSequenceMatcher<S>();
    m.feed("g", 0, items);
    expect(m.feed("x", 10, items)).toEqual({ kind: "none" });
    expect(m.feed("d", 20, items)).toEqual({ kind: "none" });
    m.feed("g", 30, items);
    expect(m.feed("g", 40, items)).toEqual({ kind: "partial" });
    expect(m.feed("c", 50, items)).toMatchObject({ kind: "match", item: { name: "g c" } });
  });
  it("lets the latest registration win", () => {
    const m = createSequenceMatcher<S>();
    expect(m.feed("/", 0, [s("/", "shell"), s("/", "page")])).toMatchObject({ item: { name: "page" } });
  });
});
