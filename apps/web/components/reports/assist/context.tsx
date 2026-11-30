"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { FormatOk } from "@/lib/report-assist";

/**
 * Workspace-level state of the text assist (docs/17 §B): whether Format is available, the formatter box (text and
 * last result live here, in memory only: they survive section switches and are lost on reload — never
 * localStorage, rule 7), the long-text field that last had focus, and a bridge to the open section's editor so the
 * box and the draft review can put text into a field (unsaved, dirty, with its assist id for D62).
 */

/** Puts a value into a field of the open section (unsaved). `assistId` = model_calls / report_drafts id, or null. */
export type ApplyFn = (key: string, value: string, assistId: string | null, opts?: { focus?: boolean; label?: string }) => boolean;

export type EditorBridge = {
  sectionKey: string;
  /** Long-text fields of the section (box target choices). */
  longTextFields: { key: string; label: string; format: boolean }[];
  getValue: (key: string) => string | null;
  apply: ApplyFn;
};

export type BoxState = {
  open: boolean;
  text: string;
  result: (FormatOk & { targetKey: string | null; sentText: string }) | null;
  /** The field the box writes into; reset when the section changes. */
  targetKey: string | null;
};

type Ctx = {
  caseId: string;
  caseRef: string;
  editable: boolean;
  formatKeys: ReadonlySet<string>;
  markupKeys: ReadonlySet<string>;
  /** Why Format is unavailable (switched off on the server), else null. */
  formatOff: string | null;
  setFormatOff: (reason: string | null) => void;
  bridge: EditorBridge | null;
  registerBridge: (b: EditorBridge | null) => void;
  lastField: string | null;
  setLastField: (key: string | null) => void;
  box: BoxState;
  setBox: (fn: (b: BoxState) => BoxState) => void;
};

const AssistCtx = createContext<Ctx | null>(null);

export function AssistProvider({
  caseId,
  caseRef,
  editable,
  formatKeys,
  markupKeys,
  sectionKey,
  children,
}: {
  caseId: string;
  caseRef: string;
  editable: boolean;
  formatKeys: string[];
  markupKeys: string[];
  /** The open section: the box target and the last field reset when it changes. */
  sectionKey: string | null;
  children: React.ReactNode;
}) {
  const keys = useMemo(() => new Set(formatKeys), [formatKeys]);
  const mkeys = useMemo(() => new Set(markupKeys), [markupKeys]);
  const [formatOff, setFormatOff] = useState<string | null>(null);
  const [bridge, setBridge] = useState<EditorBridge | null>(null);
  const [lastField, setLastField] = useState<string | null>(null);
  const [box, setBoxState] = useState<BoxState>({
    open: false,
    text: "",
    result: null,
    targetKey: null,
  });
  const [seenSection, setSeenSection] = useState(sectionKey);
  if (seenSection !== sectionKey) {
    setSeenSection(sectionKey);
    setLastField(null);
    setBoxState((b) => ({ ...b, targetKey: null }));
  }
  const setBox = useCallback((fn: (b: BoxState) => BoxState) => setBoxState(fn), []);
  const registerBridge = useCallback((b: EditorBridge | null) => setBridge(b), []);
  const value = useMemo<Ctx>(
    () => ({
      caseId,
      caseRef,
      editable,
      formatKeys: keys,
      markupKeys: mkeys,
      formatOff,
      setFormatOff,
      bridge,
      registerBridge,
      lastField,
      setLastField,
      box,
      setBox,
    }),
    [caseId, caseRef, editable, keys, mkeys, formatOff, bridge, registerBridge, lastField, box, setBox],
  );
  return <AssistCtx.Provider value={value}>{children}</AssistCtx.Provider>;
}

/** null outside the provider (the editor then works without assist). */
export function useAssist(): Ctx | null {
  return useContext(AssistCtx);
}

/** Registers the open editor's bridge while it is mounted (latest closure via a ref, stable registration). */
export function useRegisterBridge(b: EditorBridge) {
  const ctx = useContext(AssistCtx);
  const ref = useRef(b);
  useEffect(() => {
    ref.current = b;
  });
  const register = ctx?.registerBridge;
  const sectionKey = b.sectionKey;
  const fieldSig = b.longTextFields.map((f) => f.key).join(",");
  useEffect(() => {
    if (!register) return;
    const fields = ref.current.longTextFields;
    register({
      sectionKey,
      longTextFields: fields,
      getValue: (k) => ref.current.getValue(k),
      apply: (k, v, id, o) => ref.current.apply(k, v, id, o),
    });
    return () => register(null);
    // fieldSig stands for longTextFields (a new array each render).
  }, [register, sectionKey, fieldSig]);
}

// ---------------------------------------------------------------------
// Fill a field from outside the editor (WP6 "Use this value", tap-to-fill)
// ---------------------------------------------------------------------
export const FILL_EVENT = "report:fill-field";
export type FillDetail = { key: string; value: string };

/**
 * Puts `value` into field `key` of the open section, unsaved (the form becomes dirty; Save writes it as typed by
 * the person). Ignored when the field is not in the open section.
 */
export function fillReportField(key: string, value: string) {
  window.dispatchEvent(new CustomEvent<FillDetail>(FILL_EVENT, { detail: { key, value } }));
}
