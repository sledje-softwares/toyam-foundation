// Supabase Edge Function `intake` (M3). Called by the Gmail relay Worker with one raw message.
//
//   POST /functions/v1/intake                 body: raw RFC 822 message (message/rfc822)
//     headers: x-intake-secret (required), x-gmail-thread-id, x-gmail-msgid (optional, from IMAP)
//     senders: the Worker's email() handler (push, D33) and its hourly IMAP safety net
//   POST /functions/v1/intake?retry=<email id>   reprocess a queued retry (D39): re-reads the stored raw
//                                                message into the same email row; on any failure the row
//                                                goes back to `failed` with retry_attempts + 1
//   POST /functions/v1/intake?op=claim-retries&limit=N   claim_intake_retries() for the Worker's 10-min cron
//   POST /functions/v1/intake?op=escalate-retries        escalate_stuck_intake_retries() (in-app alerts; returns
//                                                        the emails the Worker mails one alert about)
//   POST /functions/v1/intake?op=record-failure          body: raw message, header x-intake-error. Stores the raw
//                                                        message and records a `failed` email WITHOUT parsing it: the
//                                                        relay's way past a mail that keeps failing (SEC-IN-2)
//   POST /functions/v1/intake?op=retry-failed&id=<email id>&error=…   intake_retry_failed() for a retry that
//                                                        crashed the function (the Worker saw no answer from it)
//   Header x-intake-via: push | imap (set by the Worker) picks the trusted Authentication-Results servers.
//   The Worker reaches the database only through these, so it holds no service-role key.
//
// Steps: store raw + attachments in `email-raw` → decode → rule-based parser
// (../_shared/intake) against intake_config() → intake_ingest(decision) in one transaction.
// Idempotent: the same message can be posted any number of times.
// Secrets: INTAKE_SECRET (shared with the Worker). SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// Optional env (SEC-IN-1): INTAKE_TRUSTED_AUTHSERV_PUSH (default mx.cloudflare.net), INTAKE_TRUSTED_AUTHSERV_IMAP
// (default mx.google.com): comma-separated authserv-ids whose Authentication-Results decide the D26 auto-create.
// A message without x-intake-via (queued retry, manual post) trusts both lists.
import PostalMime from 'npm:postal-mime@4.2.1';
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import { mapLimit } from '../_shared/concurrency.ts';
import { safeText } from '../_shared/text-safe.ts';
import { attachmentLocation } from '../_shared/location/exif.ts';
import { failureMessageId, isPermanentDbError, quickHeaders } from '../_shared/intake/failure.ts';
import { processEmail } from '../_shared/intake/index.ts';
import { bytesOf, fromPostalMime, gmailNumber, sha256Hex } from '../_shared/intake/mime.ts';
import type { IntakeConfig } from '../_shared/intake/types.ts';

const BUCKET = 'email-raw';
const MAX_BYTES = 45 * 1024 * 1024;
const ATTACHMENT_UPLOADS = 4;
const CONFIG_TTL_MS = 5 * 60 * 1000;

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const SECRET = Deno.env.get('INTAKE_SECRET') ?? '';

const idList = (v: string | undefined, fallback: string): string[] =>
  (v ?? fallback).split(',').map((s) => s.trim().toLowerCase()).filter((s) => s !== '');
const TRUSTED_PUSH = idList(Deno.env.get('INTAKE_TRUSTED_AUTHSERV_PUSH'), 'mx.cloudflare.net');
const TRUSTED_IMAP = idList(Deno.env.get('INTAKE_TRUSTED_AUTHSERV_IMAP'), 'mx.google.com');
/** push: only Cloudflare's own header counts; imap: only Gmail's; unknown (retry, manual): either. */
function trustedFor(via: string | null): string[] {
  if (via === 'push') return TRUSTED_PUSH;
  if (via === 'imap') return TRUSTED_IMAP;
  return [...TRUSTED_PUSH, ...TRUSTED_IMAP];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cache: { at: number; cfg: IntakeConfig } | null = null;
async function intakeConfig(): Promise<IntakeConfig> {
  if (cache && Date.now() - cache.at < CONFIG_TTL_MS) return cache.cfg;
  const { data, error } = await db.rpc('intake_config');
  if (error) throw new Error(`intake_config: ${error.message}`);
  cache = { at: Date.now(), cfg: data as IntakeConfig };
  return cache.cfg;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function extension(filename: string, mime: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(filename);
  if (m) return '.' + m[1].toLowerCase();
  const sub = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  return sub ? '.' + sub.toLowerCase() : '';
}

async function put(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType, upsert: false });
  // Already stored by an earlier (retried) delivery: content-addressed, so it is the same file.
  if (error && !/exists|duplicate|409/i.test(`${error.message} ${(error as { statusCode?: string }).statusCode ?? ''}`)) {
    throw new Error(`upload ${path}: ${error.message}`);
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * SEC-EF-10: Postgres / Storage messages go to the function log only; callers get a stable code.
 * (The Worker only needs the status: 500 = try again later.)
 */
function serverError(code: string, detail: unknown, context: Record<string, unknown> = {}): Response {
  const message = detail instanceof Error ? detail.message : typeof detail === 'string' ? detail : JSON.stringify(detail);
  console.error(JSON.stringify({ fn: 'intake', error: code, detail: message, ...context }));
  return json(500, { error: code });
}

/** A recorded failure (the row and its error text are visible to staff in /intake/failed). */
function recordedFailure(extra: Record<string, unknown> = {}): Response {
  return json(200, { result: 'failed', ...extra });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  if (!safeEqual(req.headers.get('x-intake-secret') ?? '', SECRET)) return json(401, { error: 'unauthorised' });

  const url = new URL(req.url);
  const op = url.searchParams.get('op');
  if (op === 'claim-retries') {
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '10', 10) || 10, 1), 100);
    const { data, error } = await db.rpc('claim_intake_retries', { p_limit: limit });
    if (error) return serverError('claim_failed', error.message);
    return json(200, { items: data ?? [] });
  }
  if (op === 'escalate-retries') {
    const { data, error } = await db.rpc('escalate_stuck_intake_retries');
    if (error) return serverError('escalate_failed', error.message);
    return json(200, { alerts: data ?? [] });
  }
  if (op === 'retry-failed') {
    const id = url.searchParams.get('id') ?? '';
    if (!UUID.test(id)) return json(400, { error: 'id must be a UUID' });
    const reason = safeText(url.searchParams.get('error') ?? 'intake function gave no answer', 500);
    const { data, error } = await db.rpc('intake_retry_failed', { p_email_id: id, p_error: reason });
    if (error) return serverError('retry_failed_not_recorded', error.message, { email_id: id });
    return json(200, { result: data ? 'failed' : 'not_queued', email_id: id });
  }
  if (op && op !== 'record-failure') return json(400, { error: 'unknown op' });
  const recordOnly = op === 'record-failure';

  const retryId = url.searchParams.get('retry');
  const reprocess = retryId !== null;
  let raw: Uint8Array;
  let rawPath: string | null = null;
  let retryGmailId: string | null = null;
  // A queued retry never stays half-done: any failure puts the row back to `failed` (attempts + 1).
  const failRetry = async (reason: string): Promise<Response> => {
    const message = safeText(reason, 2000);
    const { error } = await db.rpc('intake_retry_failed', { p_email_id: retryId, p_error: message });
    // lease expires; claimed again
    if (error) return serverError('retry_failed_not_recorded', error.message, { email_id: retryId, reason: message });
    console.error(JSON.stringify({ fn: 'intake', retry_failed: retryId, reason: message }));
    return recordedFailure({ email_id: retryId });
  };
  if (reprocess) {
    const { data: row, error: rowError } = await db.from('emails').select('id, status, raw_storage_path, gmail_message_id')
      .eq('id', retryId).maybeSingle();
    if (rowError) return serverError('database_error', rowError.message);
    if (!row || row.status !== 'retry_requested') return json(409, { error: 'email is not queued for retry' });
    if (!row.raw_storage_path) return failRetry('raw message was not stored');
    const { data, error } = await db.storage.from(BUCKET).download(row.raw_storage_path);
    if (error || !data) return failRetry(`raw message not found: ${row.raw_storage_path}`);
    raw = new Uint8Array(await data.arrayBuffer());
    rawPath = row.raw_storage_path;
    // a message without a Message-ID header was first recorded under gmail-<X-GM-MSGID>
    retryGmailId = /^gmail-(.+)$/.exec(row.gmail_message_id ?? '')?.[1] ?? null;
  } else {
    raw = new Uint8Array(await req.arrayBuffer());
  }
  if (raw.byteLength === 0) return reprocess ? failRetry('empty message') : json(400, { error: 'empty message' });

  const rawSha = await sha256Hex(raw);
  const now = new Date();
  const prefix = `emails/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${rawSha}`;
  rawPath ??= `${prefix}/message.eml`;
  const gmailMsgId = gmailNumber(req.headers.get('x-gmail-msgid'));
  let messageId = gmailMsgId ? `gmail-${gmailMsgId}` : `sha-${rawSha}`;

  // Record a failed row from the raw headers alone (no MIME parse). The mail then sits in the D39
  // failed-mail queue and the mailbox moves on. `store` = keep the raw message for a later retry.
  const recordWithoutParsing = async (reason: string, store: boolean): Promise<Response> => {
    const h = quickHeaders(raw);
    const id = await failureMessageId(h, gmailMsgId, rawSha, sha256Hex);
    if (store) {
      try {
        await put(rawPath!, raw, 'message/rfc822');
      } catch (se) {
        return serverError('storage_error', se);
      }
    }
    const { error } = await db.rpc('intake_record_failure', {
      p_message_id: id, p_raw_storage_path: store ? rawPath : null, p_error: safeText(reason, 2000),
      p_subject: h.subject, p_from: h.from,
    });
    if (error) return serverError('failure_not_recorded', error.message, { reason });
    console.error(JSON.stringify({ fn: 'intake', recorded_failure: id, reason }));
    return recordedFailure({ permanent: true });
  };

  if (raw.byteLength > MAX_BYTES) {
    return reprocess ? failRetry('message too large') : recordWithoutParsing(`message too large (${raw.byteLength} bytes)`, false);
  }
  if (recordOnly) {
    if (reprocess) return json(400, { error: 'record-failure takes a raw message, not a retry' });
    // the same Message-ID may already be processed (e.g. the push copy went through): nothing to record
    const id = await failureMessageId(quickHeaders(raw), gmailMsgId, rawSha, sha256Hex);
    const { data: known, error: knownError } = await db.from('emails').select('id, case_id').eq('gmail_message_id', id).maybeSingle();
    if (knownError) return serverError('database_error', knownError.message);
    if (known) return json(200, { result: 'duplicate', email_id: known.id, case_id: known.case_id });
    const reason = safeText(req.headers.get('x-intake-error') ?? 'relay gave up on this message', 500);
    return recordWithoutParsing(`relay: ${reason}`, true);
  }

  // Infrastructure errors (storage, database) → 500 so the sender retries; the message is not lost.
  // Bad input (undecodable MIME, no Message-ID) → a visible failed record and 200, so one poison
  // message cannot block the mailbox.
  const storeRaw = async () => {
    if (!reprocess) await put(rawPath!, raw, 'message/rfc822');
  };

  let email;
  let parts;
  try {
    const pm = await PostalMime.parse(raw);
    parts = pm.attachments ?? [];
    email = await fromPostalMime(pm, {
      threadId: req.headers.get('x-gmail-thread-id'),
      gmailMessageId: gmailMsgId ?? retryGmailId,
    });
    messageId = email.messageId;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('intake: undecodable message', messageId, message);
    if (reprocess) return failRetry(message);
    try {
      await storeRaw();
    } catch (se) {
      return serverError('storage_error', se);
    }
    const { error } = await db.rpc('intake_record_failure', {
      p_message_id: messageId, p_raw_storage_path: rawPath, p_error: safeText(message, 2000), p_subject: null, p_from: null,
    });
    if (error) return serverError('failure_not_recorded', error.message, { reason: message });
    return recordedFailure();
  }

  // Push (Gmail forwarding) and the hourly IMAP safety net deliver the same mail twice with
  // different bytes: stop here, before storing anything, when the Message-ID is already known.
  if (!reprocess) {
    const { data: known, error: knownError } = await db.from('emails').select('id, case_id')
      .eq('gmail_message_id', messageId).maybeSingle();
    if (knownError) return serverError('database_error', knownError.message);
    if (known) return json(200, { result: 'duplicate', email_id: known.id, case_id: known.case_id });
  }

  try {
    await storeRaw();
    // attachments are content-addressed and shared across copies of the same mail
    // (up to 4 uploads in flight: a 20-photo mail no longer pays 20 sequential round trips)
    await mapLimit(parts, ATTACHMENT_UPLOADS, async (part, i) => {
      const a = email.attachments[i];
      const path = `emails/att/${a.sha256}${extension(a.filename, a.mimeType)}`;
      const bytes = bytesOf(part.content);
      await put(path, bytes, a.mimeType);
      a.storagePath = path;
      // D79: an insurer photo's own EXIF GPS, recorded before intake_ingest links it as evidence. Best effort:
      // a failure only means the office sees no location line for this file.
      const loc = attachmentLocation(a.sha256, a.mimeType, bytes, Date.now());
      if (loc) {
        const { error } = await db.rpc('record_attachment_location', {
          p_sha256: loc.sha256, p_latitude: loc.latitude, p_longitude: loc.longitude, p_taken_at: loc.takenAt,
        });
        if (error) console.error(JSON.stringify({ fn: 'intake', attachment_location: a.sha256, error: error.message }));
      }
    });
    const cfg = { ...(await intakeConfig()), trusted_authserv_ids: trustedFor(reprocess ? null : req.headers.get('x-intake-via')) };
    let decision;
    try {
      decision = processEmail(email, cfg, { path: rawPath, sha256: rawSha });
    } catch (e) {
      // parser bug: deterministic, so record instead of retrying forever
      const message = safeText(`parser: ${e instanceof Error ? e.message : String(e)}`, 2000);
      if (reprocess) return failRetry(message);
      const { error } = await db.rpc('intake_record_failure', {
        p_message_id: messageId, p_raw_storage_path: rawPath, p_error: message,
        p_subject: email.subject, p_from: email.from.address,
      });
      if (error) throw new Error(`intake_record_failure: ${error.message}`);
      console.error(JSON.stringify({ fn: 'intake', recorded_failure: messageId, reason: message }));
      return recordedFailure();
    }
    if (reprocess) decision.retry_email_id = retryId;
    const { data, error } = await db.rpc('intake_ingest', { p: decision });
    if (error && isPermanentDbError(error.code)) {
      // SEC-IN-2: the database refuses this payload for a data reason and will refuse it every time:
      // record a failed row (staff can retry, D39) and answer 200 so the relay moves past it.
      const message = safeText(`intake_ingest [${error.code}]: ${error.message}`, 2000);
      console.error('intake: permanent failure', messageId, message);
      if (reprocess) return failRetry(message);
      const { error: rf } = await db.rpc('intake_record_failure', {
        p_message_id: messageId, p_raw_storage_path: rawPath, p_error: message,
        p_subject: email.subject, p_from: email.from.address,
      });
      if (rf) throw new Error(`intake_record_failure: ${rf.message}`);
      return recordedFailure({ permanent: true });
    }
    if (error) throw new Error(`intake_ingest: ${error.message}`);
    return json(200, { ...(data as Record<string, unknown>), action: decision.action, notes: decision.notes, sender_auth: decision.sender_auth?.result ?? null });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (reprocess) return failRetry(message);
    return serverError('temporary_failure', message, { message_id: messageId });
  }
});
