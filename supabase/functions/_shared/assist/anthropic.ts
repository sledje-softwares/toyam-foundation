// Anthropic Messages API adapter (POST https://api.anthropic.com/v1/messages) via fetch; no SDK inside _shared.
//   - system: one text block with cache_control (the stable prefix: instructions + template draft prompt + schema)
//   - JSON output: output_config.format {type: 'json_schema', schema}
//   - depth: output_config.effort; thinking {type: 'adaptive'} for the draft. Never budget_tokens (Haiku 5.5 rejects
//     it with a 400) and never temperature / top_p / top_k.
//   - stop_reason refusal → 'refused', max_tokens → 'truncated'; thinking blocks are ignored (only text is read).
import { codeForStatus, type ErrorCode, type Fetch, nowMs, NO_USAGE, retryAfterSeconds, type TextAdapter, type TextRequest, type TextResult, timedFetch, type Usage } from './provider.ts';
import { isRecord } from './text.ts';

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function anthropicUsage(u: unknown): Usage {
  if (!isRecord(u)) return NO_USAGE;
  return {
    input_tokens: n(u.input_tokens),
    cached_tokens: n(u.cache_read_input_tokens),
    cache_write_tokens: n(u.cache_creation_input_tokens),
    output_tokens: n(u.output_tokens),
  };
}

/** The request body (exported for tests). */
export function anthropicBody(model: string, req: TextRequest): Record<string, unknown> {
  const outputConfig: Record<string, unknown> = {};
  if (req.effort) outputConfig.effort = req.effort;
  if (req.json) outputConfig.format = { type: 'json_schema', schema: req.json.schema };
  return {
    model,
    max_tokens: req.maxTokens,
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    messages: req.turns.map((t) => ({ role: t.role, content: [{ type: 'text', text: t.text }] })),
    ...(req.thinking ? { thinking: { type: 'adaptive' } } : {}),
    ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
  };
}

export function anthropicAdapter(opts: { apiKey: string; model: string }, fetchFn: Fetch): TextAdapter {
  return {
    provider: 'anthropic',
    model: opts.model,
    async complete(req): Promise<TextResult> {
      const t0 = nowMs();
      const res = await timedFetch(fetchFn, ANTHROPIC_URL, {
        method: 'POST',
        headers: { 'x-api-key': opts.apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' },
        body: JSON.stringify(anthropicBody(opts.model, req)),
      }, req.timeoutMs);
      const latencyMs = Math.round(nowMs() - t0);
      const fail = (code: ErrorCode, status: number | null, retryAfter: number | null = null, usage: Usage = NO_USAGE): TextResult =>
        ({ ok: false, code, status, retryAfter, usage, latencyMs });
      if (res === 'timeout' || res === 'network') return fail(res, null);
      if (res.status < 200 || res.status >= 300) {
        // the body may hold the provider's message; it is not returned or logged
        return fail(codeForStatus(res.status), res.status, retryAfterSeconds(res.headers.get('retry-after')));
      }
      let j: unknown;
      try {
        j = JSON.parse(res.body);
      } catch {
        return fail('bad_response', res.status);
      }
      if (!isRecord(j)) return fail('bad_response', res.status);
      const usage = anthropicUsage(j.usage);
      if (j.type === 'error') return fail('server_error', res.status, null, usage);
      if (j.stop_reason === 'refusal') return fail('refused', res.status, null, usage);
      if (j.stop_reason === 'max_tokens') return fail('truncated', res.status, null, usage);
      const blocks = Array.isArray(j.content) ? j.content : [];
      const text = blocks
        .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('');
      if (!text.trim()) return fail('empty', res.status, null, usage);
      return { ok: true, text, usage, model: typeof j.model === 'string' ? j.model : opts.model, latencyMs };
    },
  };
}
