// D72: voice entry logic with a fake SpeechRecognition (no browser). Raw insertion at the cursor, interim vs final,
// stop rules, error wording, hidden when unsupported, and no AI call.
import { describe, expect, it, vi } from "vitest";
import {
  errorMessage,
  getRecognitionCtor,
  insertAtCursor,
  SILENCE_MS,
  startDictation,
  type DictationDeps,
  type DictationField,
  type SpeechRecognitionLike,
} from "./dictation-core";

class FakeRec implements SpeechRecognitionLike {
  static last: FakeRec;
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() {
    FakeRec.last = this;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  say(transcript: string, isFinal: boolean) {
    this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] });
  }
}

function makeField(value: string, pos = value.length): DictationField & { blur: () => void } {
  const blurs = new Set<() => void>();
  const f = {
    value,
    selectionStart: pos as number | null,
    selectionEnd: pos as number | null,
    setSelectionRange(a: number, b: number) {
      f.selectionStart = a;
      f.selectionEnd = b;
    },
    addEventListener: (_t: "blur", fn: () => void) => void blurs.add(fn),
    removeEventListener: (_t: "blur", fn: () => void) => void blurs.delete(fn),
    blur: () => [...blurs].forEach((fn) => fn()),
  };
  return f;
}

function setup(field: DictationField, over: Partial<DictationDeps> = {}) {
  const events: string[] = [];
  let keyHandler: (k: string) => void = () => {};
  const deps: DictationDeps = {
    Ctor: FakeRec,
    getField: () => field,
    setValue: (f, v) => {
      f.value = v;
      events.push("input");
    },
    lang: "hi-IN",
    onListening: (on) => events.push(on ? "on" : "off"),
    onInterim: (t) => t && events.push(`interim:${t}`),
    onError: (c) => events.push(`error:${c}`),
    onKeydown: (h) => {
      keyHandler = h;
      return () => {};
    },
    ...over,
  };
  const finished = vi.fn();
  const s = startDictation(deps, finished);
  return { s, events, finished, key: (k: string) => keyHandler(k) };
}

describe("insertAtCursor", () => {
  it("inserts raw at the cursor, with one space after a word", () => {
    expect(insertAtCursor("abc def", 3, 3, "x y")).toEqual({ value: "abc x y def", caret: 7 });
    expect(insertAtCursor("", 0, 0, " hello ")).toEqual({ value: "hello", caret: 5 });
    expect(insertAtCursor("abc ", 4, 4, "z").value).toBe("abc z");
  });
  it("replaces a selection and ignores empty text", () => {
    expect(insertAtCursor("one two", 4, 7, "three").value).toBe("one three");
    expect(insertAtCursor("one", 1, 1, "  ").value).toBe("one");
  });
});

describe("startDictation", () => {
  it("uses the chosen language, continuous and interim results", () => {
    setup(makeField(""));
    expect(FakeRec.last).toMatchObject({ lang: "hi-IN", continuous: true, interimResults: true, started: true });
  });
  it("interim text is shown but not inserted; final text is inserted at the cursor with an input event", () => {
    const f = makeField("abc def", 3);
    const { events } = setup(f);
    FakeRec.last.say("hel", false);
    expect(f.value).toBe("abc def");
    FakeRec.last.say("hello", true);
    expect(f.value).toBe("abc hello def");
    expect(f.selectionStart).toBe(9);
    FakeRec.last.say("again", true);
    expect(f.value).toBe("abc hello again def");
    expect(events).toContain("interim:hel");
    expect(events.filter((e) => e === "input")).toHaveLength(2);
  });
  it("stops on a second click, Esc, blur and 60 s of silence, and reports finished once", () => {
    vi.useFakeTimers();
    for (const how of ["click", "esc", "blur", "silence"] as const) {
      const f = makeField("");
      const { s, events, finished, key } = setup(f, { setTimer: setTimeout, clearTimer: clearTimeout });
      if (how === "click") s!.stop();
      if (how === "esc") key("Escape");
      if (how === "blur") f.blur();
      if (how === "silence") vi.advanceTimersByTime(SILENCE_MS + 1);
      expect(events).toContain("off");
      expect(finished).toHaveBeenCalledTimes(1);
    }
    vi.useRealTimers();
  });
  it("speech keeps the silence timer going", () => {
    vi.useFakeTimers();
    const { finished } = setup(makeField(""), { setTimer: setTimeout, clearTimer: clearTimeout });
    vi.advanceTimersByTime(SILENCE_MS - 1000);
    FakeRec.last.say("x", false);
    vi.advanceTimersByTime(SILENCE_MS - 1000);
    expect(finished).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it("does not start on a read-only box", () => {
    const f = makeField("");
    f.readOnly = true;
    expect(setup(f).s).toBeNull();
  });
  it("only ever writes the value (no format / AI hook exists to call)", () => {
    const f = makeField("");
    const setValue = vi.fn((x: DictationField, v: string) => void (x.value = v));
    setup(f, { setValue });
    FakeRec.last.say("namaste", true);
    expect(setValue).toHaveBeenCalledTimes(1);
    expect(f.value).toBe("namaste");
  });
  it("maps errors to plain messages", () => {
    const { events } = setup(makeField(""));
    FakeRec.last.onerror?.({ error: "not-allowed" });
    FakeRec.last.onerror?.({ error: "aborted" });
    expect(events).toContain("error:not-allowed");
    expect(events).not.toContain("error:aborted");
    expect(errorMessage("not-allowed")).toMatch(/blocked/);
    expect(errorMessage("no-speech")).toMatch(/Nothing was heard/);
    expect(errorMessage("network")).toMatch(/internet/);
  });
});

describe("feature detection", () => {
  it("is null (button hidden) without the API and finds the prefixed one", () => {
    expect(getRecognitionCtor({})).toBeNull();
    expect(getRecognitionCtor(undefined)).toBeNull();
    expect(getRecognitionCtor({ webkitSpeechRecognition: FakeRec })).toBe(FakeRec);
    expect(getRecognitionCtor({ SpeechRecognition: FakeRec })).toBe(FakeRec);
  });
});
