// Adapter from postal-mime output to ParsedEmail (structural types: no import of the library,
// so this file runs in Deno and Node alike). Also SHA-256 helpers on WebCrypto.
import { clip, safeText, safeTextOrNull, utf8Length } from '../text-safe.ts';
import type { AuthHeader } from './auth.ts';
import type { Address, EmailAttachment, ParsedEmail } from './types.ts';

// SEC-IN-2: every value leaves here well-formed, NUL-free and bounded, so intake_ingest cannot
// refuse it (22P05 NUL, 22P02 lone surrogate, 22009 date out of range, 54000 btree row too big).
/** Message-ID / In-Reply-To / References are indexed: keep well under the 2 704-byte btree row limit. */
export const MAX_ID_BYTES = 600;
export const MAX_SUBJECT = 1_000;
export const MAX_NAME = 300;
export const MAX_ADDRESS = 320;
export const MAX_FILENAME = 255;
export const MAX_BODY = 1_000_000;
const MAX_REFERENCES = 100;
const MAX_AUTH_HEADERS = 50;
/** Accepted Date header range: before 1990 or more than a day ahead → the receive time is used. */
export const MIN_DATE_MS = Date.UTC(1990, 0, 1);
export const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

interface PmAddress { address?: string; name?: string; group?: PmAddress[] }
interface PmHeader { key: string; value: string }
interface PmAttachment {
  filename?: string | null;
  mimeType?: string;
  disposition?: string | null;
  contentId?: string;
  content: ArrayBuffer | Uint8Array | string;
}
export interface PostalMimeEmail {
  headers?: PmHeader[];
  from?: PmAddress;
  to?: PmAddress[];
  cc?: PmAddress[];
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  date?: string;
  html?: string;
  text?: string;
  attachments?: PmAttachment[];
}

function flat(list: PmAddress[] | undefined): Address[] {
  const out: Address[] = [];
  for (const a of list ?? []) {
    if (a.group) out.push(...flat(a.group));
    else if (a.address) {
      out.push({ address: safeText(a.address.toLowerCase(), MAX_ADDRESS), name: a.name ? safeText(a.name, MAX_NAME) || undefined : undefined });
    }
  }
  return out;
}

function stripId(id: string | undefined | null): string | null {
  if (!id) return null;
  const t = safeText(id).trim().replace(/^<|>$/g, '');
  return t === '' ? null : t;
}

/** An id short enough for its index, or null. */
function boundedId(id: string | null): string | null {
  return id !== null && utf8Length(id) <= MAX_ID_BYTES ? id : null;
}

/** Gmail X-GM-THRID / X-GM-MSGID are decimal numbers; anything else is ignored. */
export function gmailNumber(v: string | null | undefined): string | null {
  const t = (v ?? '').trim();
  return /^\d{1,30}$/.test(t) ? t : null;
}

/** ISO receive time from the Date header, or now when it is missing / out of range (TAT starts here). */
export function boundedDate(header: string | undefined, now: number = Date.now()): { iso: string; note: string | null } {
  const ms = header ? Date.parse(header) : NaN;
  if (Number.isNaN(ms)) return { iso: new Date(now).toISOString(), note: header ? 'Unreadable Date header: receive time used' : null };
  if (ms < MIN_DATE_MS || ms > now + MAX_FUTURE_MS) {
    return { iso: new Date(now).toISOString(), note: `Date header out of range (${clip(safeText(header ?? ''), 60)}): receive time used` };
  }
  return { iso: new Date(ms).toISOString(), note: null };
}

export function bytesOf(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof content === 'string') return new TextEncoder().encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

export async function sha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const buf = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface MimeExtras {
  threadId?: string | null;     // X-GM-THRID from the IMAP relay
  gmailMessageId?: string | null;
}

/** Converts a postal-mime result; attachment hashes are computed here (storage paths are not). */
export async function fromPostalMime(pm: PostalMimeEmail, extras: MimeExtras = {}): Promise<ParsedEmail> {
  // [^<>] keeps the scan linear on "<<<<…" (no restart at every "<")
  const refs = (safeText(pm.references ?? '', 100_000).match(/<[^<>]{1,998}>/g) ?? [])
    .map((r) => r.slice(1, -1)).filter((r) => utf8Length(r) <= MAX_ID_BYTES).slice(0, MAX_REFERENCES);
  const gmailMsgId = gmailNumber(extras.gmailMessageId);
  let messageId = stripId(pm.messageId);
  if (messageId !== null && utf8Length(messageId) > MAX_ID_BYTES) {
    // still a stable idempotency key for the same header, but short enough for the unique index
    messageId = `long-${await sha256Hex(new TextEncoder().encode(messageId))}`;
  }
  messageId ??= gmailMsgId ? `gmail-${gmailMsgId}` : null;
  if (!messageId) throw new Error('Message has no Message-ID and no Gmail message id');
  const { iso: date, note: dateNote } = boundedDate(pm.date);
  const authHeaders: AuthHeader[] = (pm.headers ?? [])
    .filter((h) => h.key === 'authentication-results' || h.key === 'arc-authentication-results')
    .slice(0, MAX_AUTH_HEADERS)
    .map((h) => ({ name: h.key, value: safeText(h.value ?? '', 8_000) }));
  const attachments: EmailAttachment[] = [];
  for (const a of pm.attachments ?? []) {
    const bytes = bytesOf(a.content);
    const cid = a.contentId ? safeText(a.contentId) : '';
    attachments.push({
      filename: safeText(a.filename ?? '', MAX_FILENAME),
      mimeType: safeText((a.mimeType ?? 'application/octet-stream').toLowerCase(), 200),
      size: bytes.byteLength,
      contentId: cid !== '' && utf8Length(cid) <= MAX_ID_BYTES ? cid : undefined,
      disposition: a.disposition === 'inline' || a.disposition === 'attachment' ? a.disposition : null,
      sha256: await sha256Hex(bytes),
    });
  }
  const from = flat(pm.from ? [pm.from] : [])[0] ?? { address: '' };
  return {
    messageId,
    threadId: gmailNumber(extras.threadId),
    inReplyTo: boundedId(stripId(pm.inReplyTo)),
    references: refs,
    from,
    to: flat(pm.to),
    cc: flat(pm.cc),
    subject: clip(safeText(pm.subject ?? '', MAX_SUBJECT * 4).replace(/\s+/g, ' ').trim(), MAX_SUBJECT),
    date,
    dateNote,
    text: safeTextOrNull(pm.text, MAX_BODY),
    html: safeTextOrNull(pm.html, MAX_BODY),
    attachments,
    authHeaders,
  };
}
