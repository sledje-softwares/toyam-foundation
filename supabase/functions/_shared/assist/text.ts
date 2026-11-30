// Text helpers for the text assistant (docs/17, D66): escaping untrusted strings before they go inside a prompt tag,
// control-character removal on model output, clipping. Pure, no npm imports (Deno + Node type stripping).
import { clip, safeText } from '../text-safe.ts';

export { clip, safeText };

/**
 * Escapes a string so it cannot open or close a tag of the prompt (`</case_data>` inside OCR text becomes
 * `&lt;/case_data&gt;`). `&` first, so an existing `&lt;` is not read back as `<`.
 */
export function escapeData(s: string): string {
  return safeText(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** `<name>\n…escaped…\n</name>`; the name is ours (never user text). */
export function tag(name: string, content: string, escaped = false): string {
  return `<${name}>\n${escaped ? content : escapeData(content)}\n</${name}>`;
}

// C0 controls except tab and newline, DEL, C1 controls, bidi overrides / isolates, zero-width and BOM characters.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** Model output made printable: CR LF → LF, controls and invisible formatting removed, well-formed. */
export function stripControls(s: string): string {
  return safeText(s).replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** Collapses runs of spaces / tabs inside lines and trims each line's end. */
export function tidyLines(s: string): string {
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').replace(/\s+$/, ''))
    .join('\n');
}

/** The comparable form a saved value is hashed in (CR LF → LF, trimmed): what `save_case_field_values` hashes. */
export function hashForm(s: string): string {
  return s.replace(/\r\n/g, '\n').trim();
}

/** Plain-object check. */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
