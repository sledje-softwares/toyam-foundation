// Intake decision for one email: pure function, used by supabase/functions/intake.
import { clip, safeDeep, safeText, utf8Length } from '../text-safe.ts';
import { DEFAULT_TRUSTED_AUTHSERV_IDS, senderAuthentication } from './auth.ts';
import { classify, domainOf, findInsurer, isInternalSender, isReplyOrForward, matchTemplate, subjectVariant } from './detect.ts';
import { bodyText, extractFields, knownLabels } from './extract.ts';
import type { AttachmentDecision, EmailAttachment, ExtractedValue, IntakeConfig, IntakeDecision, ParsedEmail } from './types.ts';

export type * from './types.ts';
export type { AuthHeader, AuthResult, SenderAuth } from './auth.ts';
export { DEFAULT_TRUSTED_AUTHSERV_IDS, senderAuthentication } from './auth.ts';
export { htmlRows, htmlToText, textRows } from './html.ts';

/** body_text stored with the email (the database also cuts at 100 000). */
export const MAX_BODY_TEXT = 100_000;
/** Identifier fields (claim / policy / vehicle numbers: `*_no`) longer than this are not trusted as values. */
export const MAX_ID_FIELD = 100;
/** Any other extracted value is cut here. */
export const MAX_FIELD_VALUE = 4_000;
/** HTML converted for mail that will not be parsed further (unmatched senders). */
const MAX_UNMATCHED_HTML = 200_000;

export const PARSER_VERSION = 'rules-v1';

const SKIP_FILES = /\.(ics|vcf|p7s|p7m)$|^winmail\.dat$/i;

/** Signature logos and tracking pixels are not evidence. */
export function isEvidenceAttachment(a: EmailAttachment, html: string | null | undefined): boolean {
  if (SKIP_FILES.test(a.filename)) return false;
  const cid = a.contentId?.replace(/[<>]/g, '');
  const referencedInline = !!cid && !!html && html.includes(`cid:${cid}`);
  if ((a.disposition === 'inline' || referencedInline) && a.mimeType.startsWith('image/') && a.size < 60_000) return false;
  return a.size > 0;
}

function attachmentDecisions(email: ParsedEmail, allowEvidence: boolean): AttachmentDecision[] {
  return email.attachments.map((a) => {
    const evidence = allowEvidence && isEvidenceAttachment(a, email.html);
    const cid = a.contentId?.replace(/[<>]/g, '') ?? null;
    return {
      filename: safeText(a.filename, 255) || 'attachment',
      mime_type: a.mimeType || 'application/octet-stream',
      size_bytes: a.size,
      sha256: a.sha256 ?? null,
      storage_path: a.storagePath ?? null,
      content_id: cid !== null && cid !== '' && utf8Length(cid) <= 600 ? cid : null,
      is_inline: a.disposition === 'inline',
      evidence,
    };
  });
}

/**
 * Caps extracted values (SEC-IN-2): an over-long identifier is dropped (the mail then goes to review
 * as "missing"), other values are cut. Returns the notes for what was dropped.
 */
function boundFields(fields: Record<string, ExtractedValue>): string[] {
  const notes: string[] = [];
  for (const [key, f] of Object.entries(fields)) {
    const value = safeText(f.value);
    if (/_no$/.test(key) && value.length > MAX_ID_FIELD) {
      delete fields[key];
      notes.push(`Value of ${key} longer than ${MAX_ID_FIELD} characters ignored`);
    } else {
      fields[key] = { ...f, value: clip(value, MAX_FIELD_VALUE) };
    }
  }
  return notes;
}

export function processEmail(email: ParsedEmail, cfg: IntakeConfig, raw?: { path?: string; sha256?: string }): IntakeDecision {
  return safeDeep(decide(email, cfg, raw));
}

function decide(email: ParsedEmail, cfg: IntakeConfig, raw?: { path?: string; sha256?: string }): IntakeDecision {
  const notes: string[] = [];
  if (email.dateNote) notes.push(email.dateNote);
  // SEC-IN-3: the sender is checked before the (bounded, linear) HTML conversion of a full body
  const internal = isInternalSender(email, cfg);
  const insurer = internal ? null : findInsurer(email, cfg);
  const text = internal || insurer
    ? bodyText(email)
    : bodyText({ ...email, html: email.html ? email.html.slice(0, MAX_UNMATCHED_HTML) : email.html });
  const base = {
    parser_version: PARSER_VERSION,
    message_id: email.messageId,
    thread_id: email.threadId ?? null,
    in_reply_to: email.inReplyTo ?? null,
    references: email.references,
    from_address: email.from.address.toLowerCase(),
    from_name: email.from.name ?? null,
    to: email.to.map((a) => a.address.toLowerCase()),
    cc: email.cc.map((a) => a.address.toLowerCase()),
    subject: email.subject,
    received_at: email.date,
    body_text: clip(safeText(text), MAX_BODY_TEXT),
    raw_storage_path: raw?.path ?? null,
    raw_sha256: raw?.sha256 ?? null,
  };

  if (internal) {
    return {
      ...base, is_internal: true, insurer_id: null, template_id: null, classification: 'other',
      action: 'internal', claim_no: null, fields: {}, missing_required: [],
      attachments: attachmentDecisions(email, false), notes: ['Sent by the firm', ...notes],
    };
  }

  if (!insurer) {
    return {
      ...base, is_internal: false, insurer_id: null, template_id: null, classification: 'other',
      action: 'unmatched', claim_no: null, fields: {}, missing_required: [],
      attachments: attachmentDecisions(email, false), notes: ['Sender domain does not belong to a known insurer', ...notes],
    };
  }

  // SEC-IN-1: the From domain is only a claim; the receiving server's verdict decides auto-create (D26)
  const auth = senderAuthentication(email.authHeaders, domainOf(email.from.address), insurer.domains,
    cfg.trusted_authserv_ids ?? DEFAULT_TRUSTED_AUTHSERV_IDS);

  const reply = isReplyOrForward(email.subject) || !!email.inReplyTo;
  const match = matchTemplate(email, insurer, cfg);
  const allowEvidence = match?.template.intake_rules.attachments_as_evidence !== false;
  const attachments = attachmentDecisions(email, allowEvidence);
  const evidenceCount = attachments.filter((a) => a.evidence).length;

  if (!match) {
    const v = subjectVariant(email, insurer, cfg);
    notes.push(v ? `No active template for ${insurer.code} variant "${v}"` : `No template of ${insurer.code} matches the subject`);
    return {
      ...base, is_internal: false, insurer_id: insurer.id, template_id: null,
      classification: classify(email, !reply, evidenceCount, text),
      action: reply ? 'attach_to_case' : 'review', claim_no: null, fields: {}, missing_required: [],
      attachments, notes: auth.result === 'pass' ? notes : [...notes, `Sender not authenticated: ${auth.detail}`],
      sender_auth: auth,
    };
  }

  const { fields, missing, rowsSource } = extractFields(email, match.template, match.subjectValues, knownLabels(cfg, insurer.id));
  notes.push(...boundFields(fields));
  for (const f of match.template.fields) {
    if (f.required && !fields[f.key] && !missing.includes(f.key)) missing.push(f.key);
  }
  if (!match.viaPattern) notes.push('Template chosen without a subject pattern');
  if (rowsSource === 'text') notes.push('No HTML table: values read from plain text');
  const subjectClaim = match.subjectValues.insurer_claim_no;
  const claimNo = fields.insurer_claim_no?.value
    ?? (subjectClaim && subjectClaim.length <= MAX_ID_FIELD ? safeText(subjectClaim) : null);
  if (!claimNo) missing.includes('insurer_claim_no') || missing.push('insurer_claim_no');

  let action: IntakeDecision['action'];
  if (reply) action = 'attach_to_case';
  else if (missing.length === 0 && match.viaPattern) action = 'create_case';
  else action = 'review';
  if (action === 'review' && missing.length > 0) notes.push(`Missing required: ${missing.join(', ')}`);
  if (auth.result !== 'pass') {
    // rule 5: never auto-create from an unauthenticated sender; a person decides (never dropped)
    if (action === 'create_case') {
      action = 'review';
      notes.push(`Sender not authenticated (${auth.detail}): review before a case is created`);
    } else {
      notes.push(`Sender not authenticated: ${auth.detail}`);
    }
  }

  return {
    ...base, is_internal: false, insurer_id: insurer.id, template_id: match.template.id,
    classification: classify(email, !reply, evidenceCount, text),
    action, claim_no: claimNo, fields, missing_required: missing, attachments, notes, sender_auth: auth,
  };
}
