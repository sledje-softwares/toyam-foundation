// Generic OpenAI-compatible chat-completions adapter (D69): POST {base_url}/chat/completions, Authorization: Bearer.
// Built so a later switch of the draft to e.g. DeepSeek served by an Indian host is configuration only; nothing is
// configured for it. JSON via response_format json_object (or json_schema where the host supports it). Reasoning
// text a host returns (`reasoning_content`, `reasoning`) is discarded, never stored or logged. Usage maps
// prompt_tokens / completion_tokens and the cached-prompt counters of OpenAI (`prompt_tokens_details.cached_tokens`)
// and DeepSeek (`prompt_cache_hit_tokens`).
import { codeForStatus, type ErrorCode, type Fetch, nowMs, NO_USAGE, retryAfterSeconds, type TextAdapter, type TextRequest, type TextResult, timedFetch, type Usage } from './provider.ts';
import { isRecord } from './text.ts';

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function openaiUsage(u: unknown): Usage {
  if (!isRecord(u)) return NO_USAGE;
  const details = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : {};
  const cached = n(details.cached_tokens) || n(u.prompt_cache_hit_tokens);
  const prompt = n(u.prompt_tokens);
  return {
    // input_tokens = uncached input, as on Anthropic (cost is computed per bucket)
    input_tokens: Math.max(0, prompt - cached),
    cached_tokens: cached,
    cache_write_tokens: 0,
    output_tokens: n(u.completion_tokens),
  };
}

/** The request body (exported for tests). */
export function openaiBody(model: string, req: TextRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    max_tokens: req.maxTokens,
    messages: [{ role: 'system', content: req.system }, ...req.turns.map((t) => ({ role: t.role, content: t.text }))],
  };
  if (req.json) {
    body.response_format = req.jsonMode === 'json_schema'
      ? { type: 'json_schema', json_schema: { name: req.json.name, schema: req.json.schema, strict: false } }
      : { type: 'json_object' };
  }
  // The field name hosts use for a reasoning budget differs; `thinking_budget` is sent only when configured
  // (DRAFT_THINKING_BUDGET) and must be checked against the chosen host before go-live.
  if (req.thinkingBudget) body.thinking_budget = req.thinkingBudget;
  return body;
}

export function openaiCompatibleAdapter(opts: { apiKey: string; model: string; baseUrl: string }, fetchFn: Fetch): TextAdapter {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  return {
    provider: 'openai_compatible',
    model: opts.model,
    async complete(req): Promise<TextResult> {
      const t0 = nowMs();
      const res = await timedFetch(fetchFn, url, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(openaiBody(opts.model, req)),
      }, req.timeoutMs);
      const latencyMs = Math.round(nowMs() - t0);
      const fail = (code: ErrorCode, status: number | null, retryAfter: number | null = null, usage: Usage = NO_USAGE): TextResult =>
        ({ ok: false, code, status, retryAfter, usage, latencyMs });
      if (res === 'timeout' || res === 'network') return fail(res, null);
      if (res.status < 200 || res.status >= 300) return fail(codeForStatus(res.status), res.status, retryAfterSeconds(res.headers.get('retry-after')));
      let j: unknown;
      try {
        j = JSON.parse(res.body);
      } catch {
        return fail('bad_response', res.status);
      }
      if (!isRecord(j)) return fail('bad_response', res.status);
      const usage = openaiUsage(j.usage);
      if (isRecord(j.error)) return fail('server_error', res.status, null, usage);
      const choice = Array.isArray(j.choices) && isRecord(j.choices[0]) ? j.choices[0] : null;
      if (!choice) return fail('bad_response', res.status, null, usage);
      if (choice.finish_reason === 'length') return fail('truncated', res.status, null, usage);
      if (choice.finish_reason === 'content_filter') return fail('refused', res.status, null, usage);
      const msg = isRecord(choice.message) ? choice.message : {};
      if (typeof msg.refusal === 'string' && msg.refusal) return fail('refused', res.status, null, usage);
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (!content.trim()) return fail('empty', res.status, null, usage);
      return { ok: true, text: content, usage, model: typeof j.model === 'string' ? j.model : opts.model, latencyMs };
    },
  };
}
