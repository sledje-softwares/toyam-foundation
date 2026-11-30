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

/**
 * The base URL of an OpenAI-compatible host: https only (the bearer key must not travel in clear text), except
 * http://localhost / 127.0.0.1 for local tests. No credentials, query or fragment. Trailing slash removed.
 */
export function cleanBaseUrl(v: string | null): string | null {
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  if (u.protocol !== 'https:' && !local) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.toString().replace(/\/+$/, '');
}

function settings(kind: ProviderKind, model: string, apiKey: string | null, baseUrl: string | null, invalidKind: boolean): ProviderSettings {
  if (invalidKind) return { kind: 'off', model: 'off', apiKey: null, baseUrl: null, disabled: 'unknown provider' };
  if (kind === 'off') return { kind, model: 'off', apiKey: null, baseUrl: null, disabled: 'off' };
  if (kind === 'stub') return { kind, model: 'stub', apiKey: null, baseUrl: null, disabled: null };
  if (!apiKey) return { kind, model, apiKey: null, baseUrl, disabled: 'no API key' };
  if (kind === 'openai_compatible' && !baseUrl) return { kind, model, apiKey, baseUrl: null, disabled: 'no valid base URL' };
  return { kind, model, apiKey, baseUrl: kind === 'openai_compatible' ? baseUrl : null, disabled: null };
}

export function readAssistConfig(get: Get): AssistConfig {
  const anthropicKey = val(get, 'ANTHROPIC_API_KEY');
  const textKey = val(get, 'TEXT_API_KEY');

  // TEXT group: default anthropic when a key is set, else off. The stub is used only when asked for
  // explicitly (TEXT_ASSIST_PROVIDER=stub), so a hosted project without a key never returns stub text.
  const tk = kindOf(val(get, 'TEXT_ASSIST_PROVIDER'));
  const textKind: ProviderKind = tk === null ? (textKey || anthropicKey ? 'anthropic' : 'off') : tk === 'invalid' ? 'off' : tk;
  // An Anthropic key is never sent to another host: the fallback applies to the anthropic provider only.
  const textApiKey = textKind === 'anthropic' ? textKey ?? anthropicKey : textKey;
  const textBase = cleanBaseUrl(val(get, 'TEXT_BASE_URL'));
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
    format: settings(textKind, formatModel, textApiKey, textBase, tk === 'invalid'),
    names: settings(textKind, nameModel, textApiKey, textBase, tk === 'invalid'),
    draft: {
      ...settings(draftKind, val(get, 'DRAFT_MODEL') ?? DEFAULT_DRAFT_MODEL, draftApiKey, cleanBaseUrl(val(get, 'DRAFT_BASE_URL')), dk === 'invalid'),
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
