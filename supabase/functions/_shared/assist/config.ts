// Provider settings of `report-assist` from edge-function secrets / vars (docs/17 "Provider", D59, D69). Two
// independent groups: TEXT_* (Format, formatter box, name check) and DRAFT_* (whole-report draft). Pure: the caller
// passes `get` (Deno.env.get). API keys stay inside the returned object; never log it.
import { inputCaps } from './limits.ts';
import { ASSIST_LIMITS } from './limits-config.ts';

export type ProviderKind = 'anthropic' | 'openai_compatible' | 'stub' | 'off';
const KINDS: readonly ProviderKind[] = ['anthropic', 'openai_compatible', 'stub', 'off'];
export type Effort = 'low' | 'medium' | 'high';
export type JsonMode = 'json_object' | 'json_schema';

export interface ProviderSettings {
  kind: ProviderKind;
  /** Model id sent to the provider ('stub' / 'off' for those kinds). */
  model: string;
  apiKey: string | null;
  /** openai_compatible only: the host's API root (…/v1); `/chat/completions` is appended. */
  baseUrl: string | null;
  /** Why the provider cannot be used ('off', missing key / base URL); null = usable. */
  disabled: string | null;
}

export interface AssistConfig {
  /** Format + box (TEXT_MODEL_FORMAT). */
  format: ProviderSettings;
  /** Name check (TEXT_MODEL_NAME_MATCH), same provider as Format. */
  names: ProviderSettings;
  draft: ProviderSettings & {
    effort: Effort;
    thinkingBudget: number | null;
    maxOutput: number;
    timeoutMs: number;
  };
  /** openai_compatible response format (both groups). */
  jsonMode: { text: JsonMode; draft: JsonMode };
  /** Format / name-check provider timeout (504 upstream_timeout after it). */
  textTimeoutMs: number;
  /** Browser origins allowed by CORS (ASSIST_ALLOWED_ORIGINS, comma-separated); empty = no browser calls. */
  allowedOrigins: string[];
  /** Input caps from config/assist-limits.yaml (generated limits-config.ts), never above the contract ceilings. */
  caps: { format: number; draft: number; name_match: number };
}

export const DEFAULT_TEXT_MODEL = 'claude-haiku-5-5';
export const DEFAULT_DRAFT_MODEL = 'claude-haiku-5-5';
export const TEXT_TIMEOUT_MS = 45_000;
export const DEFAULT_DRAFT_MAX_OUTPUT = 16_000;
export const DEFAULT_DRAFT_TIMEOUT_MS = 140_000;

type Get = (k: string) => string | undefined;
const val = (get: Get, k: string): string | null => {
  const v = get(k);
  return v === undefined || v.trim() === '' ? null : v.trim();
};

function kindOf(v: string | null): ProviderKind | 'invalid' | null {
  if (v === null) return null;
  const k = v.toLowerCase();
  return (KINDS as readonly string[]).includes(k) ? (k as ProviderKind) : 'invalid';
}

function intIn(v: string | null, min: number, max: number, dflt: number): number {
  if (v === null || !/^\d+$/.test(v)) return dflt;
  return Math.min(max, Math.max(min, Number(v)));
}

// Host names of the local stack (`supabase start` / `supabase functions serve`: SUPABASE_URL is http://kong:8000 inside
// the edge runtime, http://127.0.0.1:54321 outside).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'kong', 'host.docker.internal']);

/**
 * SEC-AS-5: true only on the local stack: SUPABASE_URL over plain http on a loopback / docker-internal host. A hosted
 * project's SUPABASE_URL is always https://<ref>.supabase.co, and a missing value is not local (fail closed).
 */
export function isLocalStack(supabaseUrl: string | null | undefined): boolean {
  if (!supabaseUrl) return false;
  try {
    const u = new URL(supabaseUrl);
    return u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** IPv4 literal in a range that is not the public internet (loopback, private, link-local / metadata, CGNAT, 0/8). */
function privateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** A host name that must never receive a provider key (SEC-AS-4): internal names and non-public IP literals. */
export function internalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[')) return true; // IPv6 literal: providers are reached by name
  if (privateIpv4(h)) return true;
  if (!h.includes('.')) return true; // single-label names (kong, db, metadata) resolve inside the platform
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') ||
    h.endsWith('.home.arpa') || h.endsWith('.supabase.internal');
}

/**
 * The base URL of an OpenAI-compatible host: https only (the bearer key must not travel in clear text) to a public
 * host name (SEC-AS-4: no IP literals of private / loopback / link-local ranges, no single-label or internal names).
 * On the local stack only, http://localhost / 127.0.0.1 is accepted for tests. No credentials, query or fragment.
 * Trailing slash removed. (A public name that resolves to a private address is not caught here; the provider fetch
 * never follows redirects.)
 */
export function cleanBaseUrl(v: string | null, local = false): string | null {
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (local && loopback && (u.protocol === 'http:' || u.protocol === 'https:')) {
    // local tests only
  } else if (u.protocol !== 'https:' || internalHost(u.hostname)) {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  return u.toString().replace(/\/+$/, '');
}

function settings(kind: ProviderKind, model: string, apiKey: string | null, baseUrl: string | null, invalidKind: boolean, local: boolean): ProviderSettings {
  if (invalidKind) return { kind: 'off', model: 'off', apiKey: null, baseUrl: null, disabled: 'unknown provider' };
  if (kind === 'off') return { kind, model: 'off', apiKey: null, baseUrl: null, disabled: 'off' };
  // SEC-AS-5: the stub echoes input as "AI text" (D62 provenance `llm`) and honours test markers; local stack only.
  if (kind === 'stub') return local ? { kind, model: 'stub', apiKey: null, baseUrl: null, disabled: null } : { kind: 'off', model: 'off', apiKey: null, baseUrl: null, disabled: 'stub is for the local stack only' };
  if (!apiKey) return { kind, model, apiKey: null, baseUrl, disabled: 'no API key' };
  if (kind === 'openai_compatible' && !baseUrl) return { kind, model, apiKey, baseUrl: null, disabled: 'no valid base URL' };
  return { kind, model, apiKey, baseUrl: kind === 'openai_compatible' ? baseUrl : null, disabled: null };
}

export function readAssistConfig(get: Get): AssistConfig {
  const local = isLocalStack(val(get, 'SUPABASE_URL'));
  const anthropicKey = val(get, 'ANTHROPIC_API_KEY');
  const textKey = val(get, 'TEXT_API_KEY');

  // TEXT group: default anthropic when a key is set, else off. The stub is used only when asked for
  // explicitly (TEXT_ASSIST_PROVIDER=stub) and only on the local stack (SEC-AS-5): hosted, it reads as `off`.
  const tk = kindOf(val(get, 'TEXT_ASSIST_PROVIDER'));
  const textKind: ProviderKind = tk === null ? (textKey || anthropicKey ? 'anthropic' : 'off') : tk === 'invalid' ? 'off' : tk;
  // An Anthropic key is never sent to another host: the fallback applies to the anthropic provider only.
  const textApiKey = textKind === 'anthropic' ? textKey ?? anthropicKey : textKey;
  const textBase = cleanBaseUrl(val(get, 'TEXT_BASE_URL'), local);
  const formatModel = val(get, 'TEXT_MODEL_FORMAT') ?? DEFAULT_TEXT_MODEL;
  const nameModel = val(get, 'TEXT_MODEL_NAME_MATCH') ?? DEFAULT_TEXT_MODEL;

  // DRAFT group: provider defaults to the TEXT group's.
  const dk = kindOf(val(get, 'DRAFT_PROVIDER'));
  const draftKind: ProviderKind = dk === null ? textKind : dk === 'invalid' ? 'off' : dk;
  const draftKey = val(get, 'DRAFT_API_KEY');
  const draftApiKey = draftKind === 'anthropic' ? draftKey ?? anthropicKey : draftKey;
  const effortRaw = (val(get, 'DRAFT_EFFORT') ?? 'medium').toLowerCase();
  const effort: Effort = effortRaw === 'low' || effortRaw === 'high' ? effortRaw : 'medium';
  const budgetRaw = val(get, 'DRAFT_THINKING_BUDGET');
  const jsonMode = (k: string): JsonMode => (val(get, k) === 'json_schema' ? 'json_schema' : 'json_object');

  const origins = (val(get, 'ASSIST_ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\/[^/\s]+$/.test(o));

  return {
    format: settings(textKind, formatModel, textApiKey, textBase, tk === 'invalid', local),
    names: settings(textKind, nameModel, textApiKey, textBase, tk === 'invalid', local),
    draft: {
      ...settings(draftKind, val(get, 'DRAFT_MODEL') ?? DEFAULT_DRAFT_MODEL, draftApiKey, cleanBaseUrl(val(get, 'DRAFT_BASE_URL'), local), dk === 'invalid', local),
      effort,
      thinkingBudget: budgetRaw !== null && /^\d+$/.test(budgetRaw) ? Math.min(64_000, Math.max(1_024, Number(budgetRaw))) : null,
      maxOutput: intIn(val(get, 'DRAFT_MAX_OUTPUT'), 2_000, 64_000, DEFAULT_DRAFT_MAX_OUTPUT),
      timeoutMs: intIn(val(get, 'DRAFT_TIMEOUT_MS'), 10_000, 380_000, DEFAULT_DRAFT_TIMEOUT_MS),
    },
    jsonMode: { text: jsonMode('TEXT_JSON_MODE'), draft: jsonMode('DRAFT_JSON_MODE') },
    textTimeoutMs: TEXT_TIMEOUT_MS,
    allowedOrigins: origins,
    caps: inputCaps(ASSIST_LIMITS),
  };
}

/** Safe summary for logs: kinds, models and whether a key is present (never the key). */
export function describeConfig(c: AssistConfig): string {
  const one = (name: string, s: ProviderSettings) => `${name}=${s.kind}:${s.model}${s.disabled ? `(disabled: ${s.disabled})` : ''}`;
  return [one('format', c.format), one('names', c.names), one('draft', c.draft), `effort=${c.draft.effort}`].join(' ');
}
