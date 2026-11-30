// Format (docs/17 §A, §B, D60): request building and answer reading for one text → report prose. Pure. The text is
// redacted before it is sent; the answer is reshaped to the field's text shape, markup stripped when not allowed,
// ID numbers removed again, capped. Nothing is stored except the usage row (counts + output SHA-256).
import { sha256Hex } from '../crosscheck/index.ts';
import type { TextRequest } from './provider.ts';
import { FORMAT_SCHEMA, FORMAT_SYSTEM, formatUser, retryNote } from './prompts.ts';
import { redactIds } from './redact.ts';
import { reshapeText, type TextShape } from './shapes.ts';
import { clip, hashForm } from './text.ts';
import { parseJsonObject } from './draft-validate.ts';
import { MAX_LONG_TEXT } from './values.ts';

export const FORMAT_MAX_TOKENS = 2_000;

export interface FormatTarget {
  key: string | null;
  label: string | null;
  shape: TextShape;
  markup: boolean;
}

export interface PreparedFormat {
  request: TextRequest;
  redactions: number;
  sent: string;
}

export function prepareFormat(text: string, target: FormatTarget, timeoutMs: number): PreparedFormat {
  const r = redactIds(text);
  const user = formatUser(r.text, { label: target.label, shape: target.shape, markup: target.markup });
  return {
    redactions: r.count,
    sent: r.text,
    request: {
      feature: 'format',
      system: FORMAT_SYSTEM,
      turns: [{ role: 'user', text: user }],
      json: { name: 'formatted_text', schema: FORMAT_SCHEMA },
      maxTokens: FORMAT_MAX_TOKENS,
      timeoutMs,
      stub: () => stubFormat(r.text),
    },
  };
}

/** The same request with the rejected answer and the reason appended (one retry). */
export function retryFormat(p: PreparedFormat, previous: string, error: string): TextRequest {
  return {
    ...p.request,
    turns: [...p.request.turns, { role: 'assistant', text: clip(previous, 4_000) || '(empty)' }, { role: 'user', text: retryNote([error]) }],
  };
}

export type FormatAnswer =
  | { ok: true; text: string; translated: boolean; redactions: number; sha256: string }
  | { ok: false; error: string };

export function readFormatAnswer(raw: string, target: FormatTarget): FormatAnswer {
  const j = parseJsonObject(raw);
  if (!j || typeof j.text !== 'string') return { ok: false, error: 'Answer with the JSON object {"text": …, "translated": …}.' };
  const shaped = reshapeText(j.text, target.shape, target.markup, { handles: false });
  const r = redactIds(shaped);
  const text = clip(r.text, MAX_LONG_TEXT).trim();
  if (!text) return { ok: false, error: 'The text was empty.' };
  return { ok: true, text, translated: j.translated === true, redactions: r.count, sha256: sha256Hex(hashForm(text)) };
}

/** Deterministic stub answer: the input tidied into sentences (local dev and tests; no model). */
export function stubFormat(text: string): string {
  const t = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)
    .map((p) => {
      const cap = p.charAt(0).toUpperCase() + p.slice(1);
      return /[.!?:)\]"”]$/.test(cap) ? cap : `${cap}.`;
    });
  return JSON.stringify({ text: t.join('\n\n'), translated: /[ऀ-ॿ]/.test(text) });
}

