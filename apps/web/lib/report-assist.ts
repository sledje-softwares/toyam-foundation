/**
 * Phase 2 text assist in the report workspace (docs/17 §A, §B; brief docs/19): the reply of the `report-assist`
 * edge function as the page uses it, plain-language error text, and the text edits Replace / Insert make.
 * Pure: no React, no Next, no Supabase (tested in lib/report-assist.test.ts). The call itself is a server action
 * (app/(app)/reports/[caseRef]/actions.ts) that forwards the signed-in user's session; no key reaches the browser.
 */

/** Hidden form input carrying the assist id of a field (`a:<field key>` = model_calls.id or report_drafts.id). */
export const ASSIST_PREFIX = "a:";

export const FORMAT_MAX_INPUT = 8000;
export const JUDGEMENT_NOTES_MAX = 4000;

export type TextShape = "paragraphs" | "ordered_list" | "bullet_list" | "lines" | "sections" | "merged_cell";

export type FormatOk = {
  ok: true;
  assistId: string;
  text: string;
  textShape: TextShape;
  markup: boolean;
  translated: boolean;
  redactions: number;
};

export type AssistFailure = {
  ok: false;
  code: string;
  message: string;
  /** Seconds until the limit resets (rate_limited), when the function said so. */
  retryAfter: number | null;
  /** ISO time the limit resets, when known. */
  resetAt: string | null;
  /** draft_running: the draft already queued / running for the case. */
  draftId: string | null;
};

export type FormatOutcome = FormatOk | AssistFailure;

export type DraftStartOk = {
  ok: true;
  draftId: string;
  files: number;
  truncated: boolean;
  redactions: number;
};
export type DraftStartOutcome = DraftStartOk | AssistFailure;

const SHAPES: ReadonlySet<string> = new Set(["paragraphs", "ordered_list", "bullet_list", "lines", "sections", "merged_cell"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Status codes that map to a contract code when the body is missing or not JSON. */
const STATUS_CODES: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "too_large",
  429: "rate_limited",
  502: "upstream_error",
  503: "assist_disabled",
  504: "upstream_timeout",
};

/** A failure from an error body `{ok: false, error: {code, message, retry_after?, reset_at?, draft_id?}}`. */
export function parseFailure(status: number | null, body: unknown): AssistFailure {
  const err = obj(obj(body)?.error);
  const code = typeof err?.code === "string" && /^[a-z_]{2,40}$/.test(err.code) ? err.code : (status && STATUS_CODES[status]) || "unavailable";
  const ra = Number(err?.retry_after);
  const reset = typeof err?.reset_at === "string" && !Number.isNaN(Date.parse(err.reset_at)) ? err.reset_at : null;
  const draftId = typeof err?.draft_id === "string" && UUID.test(err.draft_id) ? err.draft_id : null;
  return {
    ok: false,
    code,
    message: assistErrorText(code),
    retryAfter: Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : null,
    resetAt: reset,
    draftId,
  };
}

/** The format reply (200) or the failure. Anything malformed is a failure, never a half result. */
export function parseFormatReply(status: number | null, body: unknown): FormatOutcome {
  const b = obj(body);
  if (status !== 200 || b?.ok !== true) return parseFailure(status, body);
  const shape = typeof b.text_shape === "string" && SHAPES.has(b.text_shape) ? (b.text_shape as TextShape) : "paragraphs";
  if (typeof b.assist_id !== "string" || !UUID.test(b.assist_id) || typeof b.text !== "string") return parseFailure(502, null);
  return {
    ok: true,
    assistId: b.assist_id,
    text: b.text,
    textShape: shape,
    markup: b.markup === true,
    translated: b.translated === true,
    redactions: Number.isInteger(b.redactions) && (b.redactions as number) > 0 ? (b.redactions as number) : 0,
  };
}

/** The draft reply (202 `{draft_id, status, context}`) or the failure (409 draft_running carries the running id). */
export function parseDraftReply(status: number | null, body: unknown): DraftStartOutcome {
  const b = obj(body);
  if ((status !== 202 && status !== 200) || b?.ok !== true) return parseFailure(status, body);
  if (typeof b.draft_id !== "string" || !UUID.test(b.draft_id)) return parseFailure(502, null);
  const ctx = obj(b.context);
  return {
    ok: true,
    draftId: b.draft_id,
    files: Number.isInteger(ctx?.files) ? (ctx!.files as number) : 0,
    truncated: ctx?.truncated === true,
    redactions: Number.isInteger(ctx?.redactions) ? (ctx!.redactions as number) : 0,
  };
}

const ERROR_TEXT: Record<string, string> = {
  bad_request: "The request was not accepted. Reload the page and try again.",
  unauthorized: "Your session has ended. Sign in again.",
  forbidden: "You cannot use the writing assistant on this case.",
  not_formattable: "This field has no Format action.",
  report_locked: "The report is locked in this status.",
  not_found: "The case or field was not found. Reload the page.",
  judgement_required: "Record your judgement first.",
  judgement_changed: "The judgement changed meanwhile. Reload the page and draft again.",
  draft_running: "A draft is already being written for this case.",
  draft_unavailable: "This case type has no AI draft.",
  too_large: "The text is too long for the assistant (8 000 characters at most).",
  rate_limited: "Too many requests for now.",
  budget_exhausted: "The monthly AI budget is used up. Ask an admin.",
  upstream_error: "The assistant did not answer properly. Try again.",
  upstream_timeout: "The assistant took too long. Try again.",
  assist_disabled: "The writing assistant is switched off.",
  internal: "Something went wrong. Try again later.",
  unavailable: "The writing assistant could not be reached. Check your connection and try again.",
};

export function assistErrorText(code: string): string {
  return ERROR_TEXT[code] ?? ERROR_TEXT.internal;
}

function hhmm(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  }).format(new Date(iso));
}

/**
 * When a rate limit lifts, in words: "Try again at 14:05" (from reset_at; India time), "Try again in 40 s"
 * (retry_after), else a generic line.
 */
export function rateLimitText(f: Pick<AssistFailure, "retryAfter" | "resetAt">, now = Date.now()): string {
  if (f.resetAt) {
    const ms = Date.parse(f.resetAt) - now;
    if (ms > 0 && ms < 90_000) return `Try again in ${Math.max(1, Math.ceil(ms / 1000))} s.`;
    if (ms > 0) return `Try again at ${hhmm(f.resetAt)}.`;
  }
  if (f.retryAfter) return f.retryAfter < 90 ? `Try again in ${f.retryAfter} s.` : `Try again in ${Math.ceil(f.retryAfter / 60)} min.`;
  return "Wait a moment and try again.";
}

/** The full sentence for a failure toast. */
export function failureText(f: AssistFailure, now = Date.now()): string {
  if (f.code === "rate_limited") return `${f.message} ${rateLimitText(f, now)}`;
  return f.message;
}

// ---------------------------------------------------------------------
// Replace / Insert
// ---------------------------------------------------------------------
export type Selection = { start: number; end: number };

/**
 * The text a Replace / Insert gives. `sent` is the field text when Format was pressed and `selection` the part sent
 * (null = the whole text). When the field changed while waiting, the selection no longer points at the same words:
 * Replace then replaces the whole field and Insert appends.
 */
export function applyFormatted(
  current: string,
  formatted: string,
  mode: "replace" | "insert",
  sent: { text: string; selection: Selection | null },
): { value: string; caret: number } {
  const same = current === sent.text;
  const sel = same ? sent.selection : null;
  if (mode === "replace") {
    if (sel && sel.end > sel.start) {
      const value = current.slice(0, sel.start) + formatted + current.slice(sel.end);
      return { value, caret: sel.start + formatted.length };
    }
    return { value: formatted, caret: formatted.length };
  }
  if (sel) {
    const at = sel.end;
    const before = current.slice(0, at);
    const after = current.slice(at);
    const pre = before && !before.endsWith("\n") ? "\n\n" : "";
    const post = after && !after.startsWith("\n") ? "\n\n" : "";
    const value = before + pre + formatted + post + after;
    return { value, caret: (before + pre + formatted).length };
  }
  const base = current.replace(/\s+$/, "");
  const value = base ? `${base}\n\n${formatted}` : formatted;
  return { value, caret: value.length };
}

/** The part of a textarea Format sends: the selection when there is one, else the whole text. */
export function formatInput(value: string, selection: Selection | null): { text: string; selection: Selection | null } {
  if (selection && selection.end > selection.start) {
    const part = value.slice(selection.start, selection.end);
    if (part.trim()) return { text: part, selection };
  }
  return { text: value, selection: null };
}

/** Plain segments for the preview: `**bold**` shown bold when the layout prints markup, else as typed. */
export function markupSegments(text: string, markup: boolean): { text: string; bold: boolean }[] {
  if (!markup || !text.includes("**")) return [{ text, bold: false }];
  const out: { text: string; bold: boolean }[] = [];
  const parts = text.split("**");
  // An odd number of markers leaves the last one literal.
  const closed = parts.length % 2 === 1;
  parts.forEach((p, i) => {
    const bold = i % 2 === 1 && (closed || i < parts.length - 1);
    if (!bold && i % 2 === 1) out.push({ text: `**${p}`, bold: false });
    else if (p) out.push({ text: p, bold });
  });
  return out;
}

/** "[to be confirmed: …]" placeholders in a text, as segments (highlighted in previews and suggestions). */
export function placeholderSegments(text: string): { text: string; placeholder: boolean }[] {
  const out: { text: string; placeholder: boolean }[] = [];
  const re = /\[to be confirmed[^\]]*\]/gi;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), placeholder: false });
    out.push({ text: m[0], placeholder: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), placeholder: false });
  return out.length ? out : [{ text, placeholder: false }];
}

/** Notes under a Format result. */
export function formatNotes(r: Pick<FormatOk, "translated" | "redactions">, fieldChanged: boolean): string[] {
  const notes: string[] = [];
  if (r.translated) notes.push("Translated into English");
  if (r.redactions) notes.push(`${r.redactions} ID ${r.redactions === 1 ? "number was" : "numbers were"} removed before sending`);
  if (fieldChanged) notes.push("The field changed while you waited");
  return notes;
}

/** Assist ids posted with a section save: only for the keys being written, only well-formed ids. */
export function assistRefsFor(keys: Iterable<string>, entries: Iterable<[string, unknown]>): Record<string, string> {
  const want = new Set(keys);
  const out: Record<string, string> = {};
  for (const [name, raw] of entries) {
    if (!name.startsWith(ASSIST_PREFIX) || typeof raw !== "string") continue;
    const key = name.slice(ASSIST_PREFIX.length);
    if (want.has(key) && UUID.test(raw)) out[key] = raw;
  }
  return out;
}

/** The save failed only because an assist id is no longer usable (draft out of date, format id expired). */
export function isStaleAssistError(e: { code?: string | null; message?: string | null } | null): boolean {
  return !!e && e.code === "22023" && /Unknown assist reference|Draft is out of date/.test(e.message ?? "");
}

/** A section save's result may carry a notice (e.g. saved without AI provenance because the draft went stale). */
export function saveNotice(r: object): string | null {
  const n = (r as { notice?: unknown }).notice;
  return typeof n === "string" && n ? n : null;
}
