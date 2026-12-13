// Inbound SMS provider adapters for `sos-sms` (D90, docs/26-sos.md; provider choice is Q39). Each adapter maps the
// provider's webhook request to one InboundSms. Only `generic` exists until the provider is chosen: JSON or
// application/x-www-form-urlencoded fields `from`, `text`, optional `id` and `received_at` (ISO 8601). Without `id`
// the message id is a SHA-256 of sender + text + minute (a provider retry within the same minute is a duplicate).
// Selected by the env SOS_SMS_PROVIDER (default generic). No npm imports: Deno and Node type stripping.

export interface InboundSms {
  from: string;
  text: string;
  /** The provider's receive time (ISO), or null. */
  received_at: string | null;
  provider_message_id: string;
}

export interface SmsWebhookRequest {
  contentType: string;
  bodyText: string;
}

export interface SmsAdapter {
  name: string;
  /** null when the request does not carry an SMS. */
  parse(req: SmsWebhookRequest, now: Date): Promise<InboundSms | null>;
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fields(req: SmsWebhookRequest): Record<string, unknown> | null {
  const ct = req.contentType.toLowerCase();
  const tryJson = () => {
    try {
      const o = JSON.parse(req.bodyText);
      return typeof o === 'object' && o !== null && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const form = () => Object.fromEntries(new URLSearchParams(req.bodyText)) as Record<string, unknown>;
  if (ct.includes('application/json')) return tryJson();
  if (ct.includes('application/x-www-form-urlencoded')) return form();
  return tryJson() ?? form();
}

const asText = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

export const genericAdapter: SmsAdapter = {
  name: 'generic',
  async parse(req, now) {
    const f = fields(req);
    if (!f) return null;
    const from = asText(f.from)?.trim();
    const text = asText(f.text);
    if (!from || text === null) return null;
    const at = asText(f.received_at);
    const receivedAt = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
    let id = asText(f.id)?.trim() ?? '';
    if (!id) {
      const minute = new Date(receivedAt ?? now.toISOString());
      minute.setUTCSeconds(0, 0);
      id = `h:${(await sha256Hex(`${from}\n${text}\n${minute.toISOString()}`)).slice(0, 40)}`;
    }
    return { from: from.slice(0, 64), text: text.slice(0, 1000), received_at: receivedAt, provider_message_id: id.slice(0, 200) };
  },
};

const ADAPTERS: Record<string, SmsAdapter> = { generic: genericAdapter };

/** The adapter named by SOS_SMS_PROVIDER (default generic), or null for an unknown name. */
export function getSmsAdapter(name: string | null | undefined): SmsAdapter | null {
  const key = (name ?? '').trim().toLowerCase() || 'generic';
  return Object.prototype.hasOwnProperty.call(ADAPTERS, key) ? ADAPTERS[key] : null;
}
