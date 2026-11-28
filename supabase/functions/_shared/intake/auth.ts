// Sender authentication for the D26 auto-create path (SEC-IN-1, SEC-EF-2). Pure, no dependencies.
//
// The From header alone proves nothing. A case is created without review only when the receiving
// mail server WE rely on recorded that the insurer's domain authenticated the message:
//   - IMAP safety net: Gmail (`Authentication-Results: mx.google.com; …`)
//   - push: Cloudflare Email Routing (`Authentication-Results: mx.cloudflare.net; …`, prepended
//     before the Worker is called)
// Only the FIRST (topmost) Authentication-Results header is read: the receiving server prepends
// its own, so anything a sender wrote is below it. Its authserv-id must be in the trusted list.
// If that server's own check failed only because the mail was forwarded (SPF of the forwarder,
// DKIM broken) and it reports `arc=pass`, the newest sealed ARC-Authentication-Results from a
// different trusted server (Gmail's record of the original delivery) is used instead.
// Pass = dmarc=pass for the From domain, or dkim=pass / spf=pass for a domain of the same insurer.
// Anything else (fail, none, missing, untrusted server) → review, never dropped.

export interface AuthHeader { name: string; value: string }   // name lower-case, top first

export type AuthResult = 'pass' | 'fail' | 'none' | 'untrusted';

export interface SenderAuth {
  result: AuthResult;
  authserv_id: string | null;
  via_arc: boolean;
  detail: string;
}

export const DEFAULT_TRUSTED_AUTHSERV_IDS = ['mx.google.com', 'mx.cloudflare.net'];

const MAX_HEADER = 8_000;

interface Parsed {
  instance: number | null;            // ARC i=
  authservId: string;
  results: { method: string; result: string; props: Record<string, string> }[];
}

/** Drops (comments), also nested, in linear time. */
function stripComments(s: string): string {
  let depth = 0;
  let out = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (depth === 0) out += c;
      if (c === '\\') { if (depth === 0 && i + 1 < s.length) out += s[i + 1]; i++; continue; }
      if (c === '"') quoted = false;
      continue;
    }
    if (c === '"' && depth === 0) { quoted = true; out += c; continue; }
    if (c === '(') { depth++; continue; }
    if (c === ')' && depth > 0) { depth--; continue; }
    if (depth === 0) out += c;
  }
  return out;
}

export function parseAuthResults(value: string, arc: boolean): Parsed | null {
  const parts = stripComments(value.slice(0, MAX_HEADER)).split(';').map((p) => p.trim());
  let instance: number | null = null;
  if (arc) {
    const m = /^i\s*=\s*(\d{1,3})$/i.exec(parts.shift() ?? '');
    if (!m) return null;
    instance = parseInt(m[1], 10);
  }
  const id = (parts.shift() ?? '').split(/\s+/)[0]?.toLowerCase().replace(/\.$/, '') ?? '';
  if (!/^[a-z0-9.-]{1,253}$/.test(id)) return null;
  const results: Parsed['results'] = [];
  for (const p of parts) {
    const tokens = p.split(/\s+/).filter((t) => t !== '');
    const head = /^([a-z0-9-]+)(?:\/\d+)?\s*=\s*([a-z]+)$/i.exec(tokens[0] ?? '');
    if (!head) continue;
    const props: Record<string, string> = {};
    for (const t of tokens.slice(1)) {
      const kv = /^([a-z0-9-]+\.[a-z0-9-]+)=(.+)$/i.exec(t);
      if (kv) props[kv[1].toLowerCase()] ??= kv[2].replace(/^"|"$/g, '').toLowerCase();
    }
    results.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return { instance, authservId: id, results };
}

function domainPart(v: string | undefined): string {
  if (!v) return '';
  const at = v.lastIndexOf('@');
  return (at >= 0 ? v.slice(at + 1) : v).trim().toLowerCase().replace(/\.$/, '');
}

function matchesAny(domain: string, candidates: string[]): boolean {
  return domain !== '' && candidates.some((c) => {
    const d = c.toLowerCase().trim();
    return d !== '' && (domain === d || domain.endsWith('.' + d));
  });
}

/** pass when one aligned method passed; fail when a method was checked; none when nothing was. */
function verdict(p: Parsed, fromDomain: string, insurerDomains: string[]): { result: 'pass' | 'fail' | 'none'; detail: string } {
  const aligned = (d: string) => d === fromDomain || matchesAny(d, insurerDomains);
  const seen: string[] = [];
  for (const r of p.results) {
    if (r.method !== 'dmarc' && r.method !== 'dkim' && r.method !== 'spf') continue;
    seen.push(`${r.method}=${r.result}`);
    if (r.result !== 'pass') continue;
    if (r.method === 'dmarc' && aligned(domainPart(r.props['header.from']))) return { result: 'pass', detail: 'dmarc=pass' };
    if (r.method === 'dkim' && (aligned(domainPart(r.props['header.d'])) || aligned(domainPart(r.props['header.i'])))) {
      return { result: 'pass', detail: 'dkim=pass' };
    }
    if (r.method === 'spf' && aligned(domainPart(r.props['smtp.mailfrom']))) return { result: 'pass', detail: 'spf=pass' };
  }
  return seen.length ? { result: 'fail', detail: seen.join(' ') + ' (none aligned with the sender domain)' } : { result: 'none', detail: 'no dkim/spf/dmarc result' };
}

/**
 * Verdict for one message. `headers` top first (as in the raw message). `fromDomain` is the From
 * header's domain, `insurerDomains` the matched insurer's domains (alignment), `trusted` the
 * authserv-ids of receiving servers we rely on.
 */
export function senderAuthentication(
  headers: AuthHeader[] | undefined,
  fromDomain: string,
  insurerDomains: string[],
  trusted: string[] = DEFAULT_TRUSTED_AUTHSERV_IDS,
): SenderAuth {
  const trust = new Set(trusted.map((t) => t.trim().toLowerCase()).filter((t) => t !== ''));
  const first = (headers ?? []).find((h) => h.name === 'authentication-results');
  if (!first) return { result: 'none', authserv_id: null, via_arc: false, detail: 'no Authentication-Results header' };
  const top = parseAuthResults(first.value, false);
  if (!top) return { result: 'untrusted', authserv_id: null, via_arc: false, detail: 'unreadable Authentication-Results header' };
  if (!trust.has(top.authservId)) {
    return { result: 'untrusted', authserv_id: top.authservId, via_arc: false, detail: `Authentication-Results from untrusted server ${top.authservId}` };
  }
  const own = verdict(top, fromDomain.toLowerCase(), insurerDomains);
  if (own.result === 'pass') return { result: 'pass', authserv_id: top.authservId, via_arc: false, detail: `${top.authservId}: ${own.detail}` };

  // Forwarded mail: the trusted server verified the ARC chain; use the newest sealed result of the hop before it.
  if (top.results.some((r) => r.method === 'arc' && r.result === 'pass')) {
    const sets = (headers ?? [])
      .filter((h) => h.name === 'arc-authentication-results')
      .map((h) => parseAuthResults(h.value, true))
      .filter((p): p is Parsed => p !== null && p.authservId !== top.authservId)
      .sort((a, b) => (b.instance ?? 0) - (a.instance ?? 0));
    const prev = sets[0];
    if (prev && trust.has(prev.authservId)) {
      const v = verdict(prev, fromDomain.toLowerCase(), insurerDomains);
      if (v.result === 'pass') {
        return { result: 'pass', authserv_id: prev.authservId, via_arc: true, detail: `${top.authservId}: arc=pass; ${prev.authservId} i=${prev.instance}: ${v.detail}` };
      }
    }
  }
  return { result: own.result, authserv_id: top.authservId, via_arc: false, detail: `${top.authservId}: ${own.detail}` };
}
