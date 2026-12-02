// Mail analysis (D77): the Anthropic Messages request of one call (mail text + up to 20 attachment blocks) and the
// model behind an interface, so the source is tested with a fake. fetch only (no SDK: Deno and Node, no npm import).
//   - system prompt: one text block with cache_control (per template version);
//   - the mail text: first user block with cache_control (same in every call of the job);
//   - each file: a short text line, then an `image` or `document` (PDF) block, base64;
//   - the instruction last. Not the Message Batches API: a mail must not wait up to 24 h (D37).
import { costUsd } from '../../../../supabase/functions/_shared/assist/prices.ts';

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const DEFAULT_MAIL_MODEL = 'claude-haiku-5-5';
export const DEFAULT_MAX_OUTPUT = 16_000;     // Haiku 5.5 thinks by default; the answer itself is a few thousand tokens

export type ContentBlock =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } };

export interface MailRequest {
  system: string;
  content: ContentBlock[];
  /** for logs only */
  meta: { job_id: number; case_id: string; files: number; part: number; parts: number };
}

export interface MailUsage { input_tokens: number; cached_tokens: number; cache_write_tokens: number; output_tokens: number }

export interface MailReply {
  text: string;
  usage: MailUsage;
  stopReason: string | null;
  latencyMs: number;
}

export interface MailModel {
  provider: string;
  model: string;
  call(req: MailRequest, signal: AbortSignal): Promise<MailReply>;
}

export class ModelHttpError extends Error {
  status: number;
  retryable: boolean;
  constructor(status: number) {
    super(`model HTTP ${status}`);           // the provider's body is not kept (it may echo input)
    this.name = 'ModelHttpError';
    this.status = status;
    this.retryable = status === 429 || status === 529 || status >= 500;
  }
}

export function anthropicMailBody(model: string, req: MailRequest, maxTokens: number, effort?: 'low' | 'medium' | 'high'): Record<string, unknown> {
  return {
    model,
    max_tokens: maxTokens,
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    ...(effort ? { output_config: { effort } } : {}),
    messages: [{ role: 'user', content: req.content }],
  };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function readAnthropic(json: unknown): { text: string; usage: MailUsage; stopReason: string | null } {
  const r = (json ?? {}) as Record<string, any>;
  const text = (Array.isArray(r.content) ? r.content : []).filter((b: any) => b?.type === 'text').map((b: any) => String(b.text)).join('');
  const u = r.usage ?? {};
  return {
    text,
    usage: { input_tokens: n(u.input_tokens), cached_tokens: n(u.cache_read_input_tokens), cache_write_tokens: n(u.cache_creation_input_tokens), output_tokens: n(u.output_tokens) },
    stopReason: typeof r.stop_reason === 'string' ? r.stop_reason : null,
  };
}

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export function createAnthropicMailModel(opts: { apiKey: string; model?: string; maxTokens?: number; effort?: 'low' | 'medium' | 'high';
                                                 fetch?: FetchFn; now?: () => number }): MailModel {
  const model = opts.model ?? DEFAULT_MAIL_MODEL;
  const fetchFn: FetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? (() => Date.now());
  return {
    provider: 'anthropic',
    model,
    async call(req, signal) {
      const t0 = now();
      const res = await fetchFn(ANTHROPIC_URL, {
        method: 'POST',
        headers: { 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(anthropicMailBody(model, req, opts.maxTokens ?? DEFAULT_MAX_OUTPUT, opts.effort)),
        signal,
      });
      if (!res.ok) {
        await res.text().catch(() => '');
        throw new ModelHttpError(res.status);
      }
      const r = readAnthropic(await res.json());
      return { ...r, latencyMs: now() - t0 };
    },
  };
}

/** Cost in USD (list prices shared with report-assist; Haiku's long-context rate above 100k input tokens). */
export function mailCost(provider: string, model: string, usage: MailUsage): number {
  return costUsd(provider, model, [usage]);
}
