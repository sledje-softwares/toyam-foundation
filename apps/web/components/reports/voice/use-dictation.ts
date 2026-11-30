"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui";
import {
  getRecognitionCtor,
  readLang,
  saveLang,
  startDictation,
  type DictationField,
  type DictationLang,
  type SpeechRecognitionCtor,
} from "./dictation-core";

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Sets the value the way a keystroke would: native setter + bubbling `input` event (dirty tracking, live comparison). */
export function setNativeValue(el: Field, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Voice entry for one box (D72). Final text goes in raw at the cursor; it never calls Format or any AI.
 * `supported` is false until mounted and wherever the browser has no speech recognition (the button is then not drawn).
 */
export function useDictation(getField: () => Field | null) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [lang, setLangState] = useState<DictationLang>("en-IN");
  const ctorRef = useRef<SpeechRecognitionCtor | null>(null);
  const session = useRef<ReturnType<typeof startDictation>>(null);

  useEffect(() => {
    ctorRef.current = getRecognitionCtor(window);
    setSupported(!!ctorRef.current);
    setLangState(readLang());
  }, []);

  const toggle = useCallback(() => {
    if (session.current) return session.current.stop();
    const Ctor = ctorRef.current;
    if (!Ctor) return;
    session.current = startDictation(
      {
        Ctor,
        getField: () => getField() as DictationField | null,
        setValue: (f, v) => setNativeValue(f as Field, v),
        lang,
        onListening: setListening,
        onInterim: setInterim,
        onError: (code, message) => toast({ kind: code === "no-speech" ? "info" : "warning", message }),
        onKeydown: (h) => {
          const fn = (e: KeyboardEvent) => h(e.key);
          document.addEventListener("keydown", fn);
          return () => document.removeEventListener("keydown", fn);
        },
      },
      () => {
        session.current = null;
      },
    );
  }, [getField, lang]);

  const setLang = useCallback((l: DictationLang) => {
    saveLang(l);
    setLangState(l);
  }, []);

  useEffect(() => () => session.current?.abort(), []);

  return { supported, listening, interim, lang, setLang, toggle };
}
