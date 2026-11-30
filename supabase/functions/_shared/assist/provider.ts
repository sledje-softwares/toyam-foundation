// Provider-neutral text adapter: shared types and helpers (docs/17 "Provider", D59, D69). One request shape, one result shape; adapters for
// Anthropic (Messages API), any OpenAI-compatible host (chat completions), a deterministic stub and `off`.
// `fetch` is injected (tests pass a fake). Output is text only: no tools, no URLs fetched. Errors never carry the
// provider's error text or the API key — only a code, the HTTP status and a retry hint.
import type { Effort, JsonMode } from './config.ts';

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal; redirect?: 'error' }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface TextRequest {
  feature: 'format' | 'draft' | 'name_match';
  /** Stable instructions (+ schema text): one block, cached by Anthropic (`cache_control`). Never volatile data. */
  system: string;
  /** The conversation; the first turn is the user's data. A retry appends the rejected answer and the errors. */
  turns: Turn[];
  /** JSON output: the schema (Anthropic `output_config.format`, openai_compatible `response_format`). */
  json?: { name: string; schema: Record<string, unknown> } | null;
  maxTokens: number;
  /** Anthropic `output_config.effort` (adaptive thinking); omitted = the model's default. */
  effort?: Effort | null;
  /** Adaptive thinking explicitly on (draft). Never a budget on Anthropic (Haiku 5.5 rejects budget_tokens). */
  thinking?: boolean;
  /** openai_compatible hosts that take a reasoning-token budget. */
  thinkingBudget?: number | null;
  jsonMode?: JsonMode;
  timeoutMs: number;
  /** The deterministic answer of the stub provider (computed by the caller from structured data). */
  stub?: () => string;
}

export interface Usage {
  input_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
}
export const NO_USAGE: Usage = { input_tokens: 0, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 0 };

export type ErrorCode =
  | 'disabled' // provider off / not configured
  | 'timeout' // our timeout fired
  | 'rate_limited' // provider 429
  | 'overloaded' // provider 529 / 503
  | 'server_error' // provider 5xx
  | 'auth' // provider 401 / 403 (bad key): configuration problem
  | 'bad_request' // provider 400 / 404 / 413 / 422
  | 'network' // fetch failed
  | 'refused' // stop_reason refusal / content_filter
  | 'truncated' // max_tokens / length
  | 'empty' // no text in the answer
  | 'bad_response'; // unreadable provider JSON

export type TextResult =
  | { ok: true; text: string; usage: Usage; model: string; latencyMs: number }
  | { ok: false; code: ErrorCode; status: number | null; retryAfter: number | null; usage: Usage; latencyMs: number };

export interface TextAdapter {
  provider: string;
  model: string;
  complete(req: TextRequest): Promise<TextResult>;
}

/** Retry-After header in seconds (number or HTTP date); null when absent or unreadable. */
export function retryAfterSeconds(h: string | null, now = Date.now()): number | null {
  if (!h) return null;
  if (/^\d+$/.test(h.trim())) return Math.min(3600, Number(h.trim()));
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, Math.min(3600, Math.ceil((t - now) / 1000))) : null;
}

/** HTTP status of a provider error → code. */
export function codeForStatus(status: number): ErrorCode {
  if (status === 429) return 'rate_limited';
  if (status === 529 || status === 503) return 'overloaded';
  if (status === 401 || status === 403) return 'auth';
  if (status >= 500) return 'server_error';
  return 'bad_request';
}

/**
 * fetch with a timeout. Resolves to the response, or to 'timeout' / 'network'. The abort also cancels the body read.
 */
export async function timedFetch(
  fetchFn: Fetch,
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
  timeoutMs: number,
): Promise<{ status: number; headers: { get(n: string): string | null }; body: string } | 'timeout' | 'network'> {
  const ctl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    const work = (async () => {
      // SEC-AS-4: never follow a redirect (the key header would go along; a redirect could point inside the platform)
      const res = await fetchFn(url, { ...init, signal: ctl.signal, redirect: 'error' });
      const body = await res.text();
      return { status: res.status, headers: res.headers, body };
    })();
    const r = await Promise.race([work, deadline]);
    if (r === 'timeout') {
      work.catch(() => undefined);
      return 'timeout';
    }
    return r;
  } catch {
    return timedOut ? 'timeout' : 'network';
  } finally {
    clearTimeout(timer);
  }
}

export const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function stubAdapter(): TextAdapter {
  return {
    provider: 'stub',
    model: 'stub',
    complete(req) {
      const text = req.stub ? req.stub() : '';
      if (!text) return Promise.resolve({ ok: false, code: 'empty', status: null, retryAfter: null, usage: NO_USAGE, latencyMs: 0 });
      return Promise.resolve({ ok: true, text, usage: NO_USAGE, model: 'stub', latencyMs: 0 });
    },
  };
}

export function offAdapter(): TextAdapter {
  return {
    provider: 'off',
    model: 'off',
    complete: () => Promise.resolve({ ok: false, code: 'disabled', status: null, retryAfter: null, usage: NO_USAGE, latencyMs: 0 }),
  };
}
