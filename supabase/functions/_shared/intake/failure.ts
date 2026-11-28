// Permanent vs transient intake failures (SEC-IN-2). Pure, no dependencies.
//
// A mail the database refuses for a DATA reason will be refused every time: it is recorded as a
// failed email (D39 failed-mail queue; staff can retry after a fix) and the mailbox moves on.
// Anything else (network, gateway 5xx, serialization 40001, lock timeouts, stale config) is retried.
import { safeText, utf8Length } from '../text-safe.ts';

/** SQLSTATEs that do not change on a retry of the same payload. */
export function isPermanentDbError(code: string | null | undefined): boolean {
  if (!code) return false;
  const c = code.toUpperCase();
  return c.startsWith('22')          // data exception: 22P05 NUL, 22P02 bad json/text, 22009/22007/22008 dates, 22001 too long, 22023 …
    || c === '23502'                 // not_null_violation
    || c === '23514'                 // check_violation
    || c === '54000'                 // program_limit_exceeded (index row size)
    || c === '54001';                // statement_too_complex
}

export interface QuickHeaders {
  messageId: string | null;
  subject: string | null;
  from: string | null;
}

/**
 * Message-ID / Subject / From from the raw header block without a MIME parser (used to record a
 * failure for mail that cannot be parsed or stored). Reads at most the first 64 KB; values are raw
 * (encoded words are not decoded) and made safe for the database.
 */
export function quickHeaders(raw: Uint8Array): QuickHeaders {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(raw.subarray(0, 65_536));
  const end = head.search(/\r?\n\r?\n/);
  const block = (end >= 0 ? head.slice(0, end) : head).replace(/\r?\n[ \t]+/g, ' ');
  const get = (name: string): string | null => {
    for (const line of block.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0 && line.slice(0, i).trim().toLowerCase() === name) return line.slice(i + 1).trim();
    }
    return null;
  };
  const mid = get('message-id');
  const idMatch = mid ? /<([^<>]{1,998})>/.exec(mid)?.[1] ?? mid : null;
  const fromRaw = get('from');
  const fromAddr = fromRaw ? (/<([^<>@\s]{1,200}@[^<>\s]{1,200})>/.exec(fromRaw)?.[1] ?? /[^\s<>"]{1,200}@[^\s<>"]{1,200}/.exec(fromRaw)?.[0] ?? null) : null;
  const subject = get('subject');
  return {
    messageId: idMatch ? safeText(idMatch).trim() || null : null,
    subject: subject !== null ? safeText(subject, 1_000) : null,
    from: fromAddr ? safeText(fromAddr.toLowerCase(), 320) : null,
  };
}

/**
 * The idempotency key the full path would use (fromPostalMime): Message-ID, `long-<sha>` when it is
 * too long for the index, else gmail-<X-GM-MSGID>, else sha-<raw sha256>.
 */
export async function failureMessageId(
  h: QuickHeaders,
  gmailMsgId: string | null,
  rawSha: string,
  sha256Hex: (b: Uint8Array) => Promise<string>,
): Promise<string> {
  if (h.messageId) {
    return utf8Length(h.messageId) <= 600 ? h.messageId : `long-${await sha256Hex(new TextEncoder().encode(h.messageId))}`;
  }
  return gmailMsgId ? `gmail-${gmailMsgId}` : `sha-${rawSha}`;
}
