/** Pure parts of voice entry (D72): text insertion, language memory, error wording. No React, no AI. */

export type DictationLang = "en-IN" | "hi-IN";
export const LANG_KEY = "toyam.dictation.lang";

/** Minimal shape of the browser's SpeechRecognition (not in lib.dom for all targets). */
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechResultEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export interface SpeechResultEventLike {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getRecognitionCtor(w: unknown): SpeechRecognitionCtor | null {
  const o = w as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor } | undefined;
  return o?.SpeechRecognition ?? o?.webkitSpeechRecognition ?? null;
}

export function readLang(): DictationLang {
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    if (v === "hi-IN" || v === "en-IN") return v;
  } catch {
    /* storage blocked */
  }
  return "en-IN";
}
export function saveLang(l: DictationLang) {
  try {
    window.localStorage.setItem(LANG_KEY, l);
  } catch {
    /* storage blocked */
  }
}

/** Inserts `text` raw at [start, end) (replacing a selection); adds one space before when the previous character is not whitespace. */
export function insertAtCursor(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const t = text.trim();
  if (!t) return { value, caret: end };
  const s = Math.min(Math.max(0, start), value.length);
  const e = Math.min(Math.max(s, end), value.length);
  const before = value.slice(0, s);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const ins = lead + t;
  return { value: before + ins + value.slice(e), caret: s + ins.length };
}

export function errorMessage(code: string): string | null {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone is blocked. Allow the microphone for this site in the browser, then try again.";
    case "no-speech":
      return "Nothing was heard. Check the microphone and try again.";
    case "network":
      return "Voice entry needs an internet connection. Try again when you are online.";
    case "audio-capture":
      return "No microphone was found.";
    case "aborted":
      return null;
    default:
      return "Voice entry stopped. Try again.";
  }
}

export const SILENCE_MS = 60_000;

/** What the session needs from a box; an input or textarea satisfies it. */
export interface DictationField {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  readOnly?: boolean;
  setSelectionRange(a: number, b: number): void;
  addEventListener(t: "blur", f: () => void): void;
  removeEventListener(t: "blur", f: () => void): void;
}

export interface DictationDeps {
  Ctor: SpeechRecognitionCtor;
  getField: () => DictationField | null;
  /** Writes the value the way a keystroke would (native setter + `input` event). */
  setValue: (f: DictationField, v: string) => void;
  lang: DictationLang;
  onListening: (on: boolean) => void;
  onInterim: (t: string) => void;
  onError: (code: string, message: string) => void;
  onKeydown: (h: (key: string) => void) => () => void;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

/** Starts one dictation. Returns `stop`. Final text goes in raw at the cursor; nothing else touches the box. */
export function startDictation(d: DictationDeps, onFinished: () => void): { stop: () => void; abort: () => void } | null {
  const el = d.getField();
  if (!el || el.readOnly) return null;
  const rec = new d.Ctor();
  rec.lang = d.lang;
  rec.continuous = true;
  rec.interimResults = true;
  let start = el.selectionStart ?? el.value.length;
  let end = el.selectionEnd ?? start;
  const setT = d.setTimer ?? setTimeout;
  const clrT = d.clearTimer ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer !== undefined) clrT(timer);
    timer = setT(() => rec.stop(), SILENCE_MS);
  };
  const onBlur = () => rec.stop();
  const offKey = d.onKeydown((k) => k === "Escape" && rec.stop());
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (timer !== undefined) clrT(timer);
    el.removeEventListener("blur", onBlur);
    offKey();
    d.onListening(false);
    d.onInterim("");
    onFinished();
  };
  rec.onresult = (e) => {
    arm();
    let live = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const text = r[0]?.transcript ?? "";
      if (r.isFinal) {
        const f = d.getField();
        if (!f) continue;
        const out = insertAtCursor(f.value, start, end, text);
        if (out.value !== f.value) d.setValue(f, out.value);
        f.setSelectionRange(out.caret, out.caret);
        start = end = out.caret;
      } else live += text;
    }
    d.onInterim(live);
  };
  rec.onerror = (e) => {
    const m = errorMessage(e.error);
    if (m) d.onError(e.error, m);
  };
  rec.onend = finish;
  el.addEventListener("blur", onBlur);
  try {
    rec.start();
  } catch {
    finish();
    d.onError("start", errorMessage("other") ?? "");
    return null;
  }
  d.onListening(true);
  arm();
  return { stop: () => rec.stop(), abort: () => { rec.abort(); finish(); } };
}
