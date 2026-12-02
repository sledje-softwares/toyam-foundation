// Text assistant: provider settings and the adapters (anthropic, openai_compatible, stub, off) with a fake fetch.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAdapter, type TextRequest } from '../../../supabase/functions/_shared/assist/adapter.ts';
import { ANTHROPIC_URL } from '../../../supabase/functions/_shared/assist/anthropic.ts';
import { cleanBaseUrl, describeConfig, readAssistConfig } from '../../../supabase/functions/_shared/assist/config.ts';
import { costUsd } from '../../../supabase/functions/_shared/assist/prices.ts';
import { anthropicOk, fakeFetch } from './assist-helpers.ts';

const env = (o: Record<string, string>) => (k: string) => o[k];
const KEY = 'sk-ant-test-SECRET';

const req = (over: Partial<TextRequest> = {}): TextRequest => ({
  feature: 'draft',
  system: 'SYSTEM RULES',
  turns: [{ role: 'user', text: '<case_data>…</case_data>' }],
  json: { name: 'report_draft', schema: { type: 'object', additionalProperties: false, properties: {}, required: [] } },
  maxTokens: 16000,
  effort: 'medium',
  thinking: true,
  timeoutMs: 1000,
  ...over,
});

describe('readAssistConfig', () => {
  it('defaults: anthropic with a key (Haiku 5.5 everywhere), off without one (stub only when asked for)', () => {
    const c = readAssistConfig(env({ ANTHROPIC_API_KEY: KEY }));
    assert.equal(c.format.kind, 'anthropic');
    assert.equal(c.format.model, 'claude-haiku-5-5');
    assert.equal(c.names.model, 'claude-haiku-5-5');
    assert.equal(c.draft.kind, 'anthropic');
    assert.equal(c.draft.model, 'claude-haiku-5-5');
    assert.equal(c.draft.apiKey, KEY);
    assert.equal(c.draft.effort, 'medium');
    assert.equal(c.draft.maxOutput, 40000);
    assert.equal(c.draft.timeoutMs, 140000);
    assert.equal(c.draft.thinkingBudget, null);
    const none = readAssistConfig(env({}));
    assert.equal(none.format.kind, 'off');
    assert.equal(none.draft.kind, 'off');
    assert.ok(none.format.disabled);
    const stub = readAssistConfig(env({ TEXT_ASSIST_PROVIDER: 'stub', SUPABASE_URL: 'http://kong:8000' }));
    assert.equal(stub.format.kind, 'stub');
    assert.equal(stub.draft.kind, 'stub');
    assert.equal(stub.format.disabled, null);
  });
  it('off per group, and an unknown provider is off', () => {
    const c = readAssistConfig(env({ ANTHROPIC_API_KEY: KEY, DRAFT_PROVIDER: 'off' }));
    assert.equal(c.format.disabled, null);
    assert.equal(c.draft.disabled, 'off');
    const t = readAssistConfig(env({ TEXT_ASSIST_PROVIDER: 'off' }));
    assert.equal(t.format.disabled, 'off');
    assert.equal(t.draft.disabled, 'off'); // the draft follows the text group by default
    assert.equal(readAssistConfig(env({ TEXT_ASSIST_PROVIDER: 'gpt' })).format.disabled, 'unknown provider');
    assert.equal(readAssistConfig(env({ TEXT_ASSIST_PROVIDER: 'anthropic' })).format.disabled, 'no API key');
  });
  it('never sends the Anthropic key to an OpenAI-compatible host', () => {
    const c = readAssistConfig(env({ ANTHROPIC_API_KEY: KEY, DRAFT_PROVIDER: 'openai_compatible', DRAFT_BASE_URL: 'https://llm.example.in/v1' }));
    assert.equal(c.draft.apiKey, null);
    assert.equal(c.draft.disabled, 'no API key');
    const d = readAssistConfig(env({ DRAFT_PROVIDER: 'openai_compatible', DRAFT_BASE_URL: 'https://llm.example.in/v1/', DRAFT_API_KEY: 'k', DRAFT_MODEL: 'deepseek-x' }));
    assert.equal(d.draft.disabled, null);
    assert.equal(d.draft.baseUrl, 'https://llm.example.in/v1');
    assert.equal(d.draft.model, 'deepseek-x');
  });
  it('base URL must be https (localhost http allowed on the local stack only), without credentials or query', () => {
    assert.equal(cleanBaseUrl('http://llm.example.in/v1'), null);
    assert.equal(cleanBaseUrl('https://user:pw@llm.example.in/v1'), null);
    assert.equal(cleanBaseUrl('https://llm.example.in/v1?x=1'), null);
    assert.equal(cleanBaseUrl('http://localhost:8080/v1', true), 'http://localhost:8080/v1');
    assert.equal(cleanBaseUrl('http://localhost:8080/v1'), null);
    assert.equal(readAssistConfig(env({ DRAFT_PROVIDER: 'openai_compatible', DRAFT_API_KEY: 'k', DRAFT_BASE_URL: 'http://evil.example/v1' })).draft.disabled, 'no valid base URL');
  });
  it('clamps numbers and effort, reads origins; the summary never holds a key', () => {
    const c = readAssistConfig(env({ ANTHROPIC_API_KEY: KEY, DRAFT_EFFORT: 'max', DRAFT_MAX_OUTPUT: '999999', DRAFT_TIMEOUT_MS: '5', DRAFT_THINKING_BUDGET: '8000', ASSIST_ALLOWED_ORIGINS: 'https://toyam-web.example.dev/, not a url' }));
    assert.equal(c.draft.effort, 'medium');
    assert.equal(c.draft.maxOutput, 64000);
    assert.equal(c.draft.timeoutMs, 10000);
    assert.equal(c.draft.thinkingBudget, 8000);
    assert.deepEqual(c.allowedOrigins, ['https://toyam-web.example.dev']);
    assert.ok(!describeConfig(c).includes(KEY));
  });
});

describe('anthropic adapter', () => {
  const settings = readAssistConfig(env({ ANTHROPIC_API_KEY: KEY })).draft;
  it('sends the Messages API request: headers, cached system block, effort + JSON format, adaptive thinking, no budget_tokens', async () => {
    const f = fakeFetch(() => anthropicOk('{"fields":[]}'));
    const r = await createAdapter(settings, f.fetch).complete(req());
    assert.equal(r.ok, true);
    const s = f.sent[0];
    assert.equal(s.url, ANTHROPIC_URL);
    assert.equal(s.headers['x-api-key'], KEY);
    assert.equal(s.headers['anthropic-version'], '2023-06-01');
    assert.equal(s.body.model, 'claude-haiku-5-5');
    assert.equal(s.body.max_tokens, 16000);
    assert.deepEqual(s.body.system, [{ type: 'text', text: 'SYSTEM RULES', cache_control: { type: 'ephemeral' } }]);
    assert.deepEqual(s.body.thinking, { type: 'adaptive' });
    const oc = s.body.output_config as Record<string, unknown>;
    assert.equal(oc.effort, 'medium');
    assert.deepEqual(oc.format, { type: 'json_schema', schema: req().json!.schema });
    const raw = JSON.stringify(s.body);
    for (const banned of ['budget_tokens', 'temperature', 'top_p', 'top_k', 'tools']) assert.ok(!raw.includes(banned), banned);
    assert.deepEqual(s.body.messages, [{ role: 'user', content: [{ type: 'text', text: '<case_data>…</case_data>' }] }]);
  });
  it('format requests send no thinking or effort; text blocks only are read; usage incl. cache tokens', async () => {
    const f = fakeFetch(() => anthropicOk('{"text":"Done."}', { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 700, cache_creation_input_tokens: 10 }));
    const r = await createAdapter(settings, f.fetch).complete(req({ feature: 'format', effort: null, thinking: false }));
    assert.equal(f.sent[0].body.thinking, undefined);
    assert.equal((f.sent[0].body.output_config as Record<string, unknown>).effort, undefined);
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.text, '{"text":"Done."}');
      assert.deepEqual(r.usage, { input_tokens: 50, cached_tokens: 700, cache_write_tokens: 10, output_tokens: 20 });
    }
  });
  it('maps stop reasons and HTTP errors without leaking the provider message', async () => {
    const cases: [ReturnType<Parameters<typeof fakeFetch>[0]>, string, number | null][] = [
      [{ status: 200, body: { type: 'message', stop_reason: 'refusal', content: [], usage: {} } }, 'refused', null],
      [{ status: 200, body: { type: 'message', stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"fie' }], usage: {} } }, 'truncated', null],
      [{ status: 429, body: { type: 'error', error: { type: 'rate_limit_error', message: 'secret detail' } }, headers: { 'retry-after': '17' } }, 'rate_limited', 17],
      [{ status: 529, body: { type: 'error', error: { type: 'overloaded_error' } } }, 'overloaded', null],
      [{ status: 500, body: 'oops' }, 'server_error', null],
      [{ status: 401, body: {} }, 'auth', null],
      [{ status: 400, body: {} }, 'bad_request', null],
      [{ status: 200, body: 'not json' }, 'bad_response', null],
      [{ status: 200, body: { type: 'message', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }], usage: {} } }, 'empty', null],
      ['throw', 'network', null],
    ];
    for (const [resp, code, retry] of cases) {
      const f = fakeFetch(() => resp);
      const r = await createAdapter(settings, f.fetch).complete(req());
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.equal(r.code, code);
        if (retry !== null) assert.equal(r.retryAfter, retry);
        assert.ok(!JSON.stringify(r).includes('secret detail'));
      }
    }
  });
  it('times out a hanging provider', async () => {
    const f = fakeFetch(() => 'hang');
    const r = await createAdapter(settings, f.fetch).complete(req({ timeoutMs: 30 }));
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, 'timeout');
  });
  it('prices Haiku 5.5 usage incl. cache tokens', () => {
    const c = costUsd('anthropic', 'claude-haiku-5-5', [{ input_tokens: 40_000, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 6_000 }]);
    assert.equal(c, 0.007);
    assert.equal(costUsd('stub', 'stub', [{ input_tokens: 1e6, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 1e6 }]), 0);
    assert.ok(costUsd('anthropic', 'claude-unknown', [{ input_tokens: 1e6, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 0 }]) >= 2);
  });
});

describe('openai_compatible adapter', () => {
  const settings = readAssistConfig(env({ DRAFT_PROVIDER: 'openai_compatible', DRAFT_BASE_URL: 'https://llm.example.in/v1', DRAFT_API_KEY: 'bearer-SECRET', DRAFT_MODEL: 'deepseek-x', DRAFT_THINKING_BUDGET: '4096' })).draft;
  it('posts chat completions with a bearer key, system message, json_object and the reasoning budget', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { model: 'deepseek-x', choices: [{ finish_reason: 'stop', message: { content: '{"fields":[]}', reasoning_content: 'PRIVATE THOUGHTS' } }], usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 600 } } } }));
    const r = await createAdapter(settings, f.fetch).complete(req({ effort: null, thinking: false, thinkingBudget: settings.thinkingBudget, jsonMode: 'json_object' }));
    const s = f.sent[0];
    assert.equal(s.url, 'https://llm.example.in/v1/chat/completions');
    assert.equal(s.headers.authorization, 'Bearer bearer-SECRET');
    assert.deepEqual(s.body.response_format, { type: 'json_object' });
    assert.equal(s.body.thinking_budget, 4096);
    assert.deepEqual((s.body.messages as unknown[])[0], { role: 'system', content: 'SYSTEM RULES' });
    assert.ok(!JSON.stringify(s.body).includes('cache_control'));
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.text, '{"fields":[]}');
      assert.ok(!JSON.stringify(r).includes('PRIVATE THOUGHTS'));
      assert.deepEqual(r.usage, { input_tokens: 400, cached_tokens: 600, cache_write_tokens: 0, output_tokens: 200 });
    }
  });
  it('json_schema mode, DeepSeek cache counters, length / content_filter / errors', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { choices: [{ finish_reason: 'stop', message: { content: '{}' } }], usage: { prompt_tokens: 10, completion_tokens: 1, prompt_cache_hit_tokens: 4 } } }));
    const r = await createAdapter(settings, f.fetch).complete(req({ jsonMode: 'json_schema' }));
    assert.equal((f.sent[0].body.response_format as Record<string, unknown>).type, 'json_schema');
    assert.ok(r.ok && r.usage.cached_tokens === 4);
    for (const [body, code] of [
      [{ choices: [{ finish_reason: 'length', message: { content: '{' } }] }, 'truncated'],
      [{ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }, 'refused'],
      [{ choices: [] }, 'bad_response'],
    ] as const) {
      const g = fakeFetch(() => ({ status: 200, body }));
      const x = await createAdapter(settings, g.fetch).complete(req());
      assert.ok(!x.ok && x.code === code, code);
    }
    const h = fakeFetch(() => ({ status: 503, body: {} }));
    const y = await createAdapter(settings, h.fetch).complete(req());
    assert.ok(!y.ok && y.code === 'overloaded');
  });
});

describe('stub and off', () => {
  it('stub answers deterministically from the caller, without fetch', async () => {
    const f = fakeFetch(() => 'throw');
    const a = createAdapter(readAssistConfig(env({ TEXT_ASSIST_PROVIDER: 'stub', SUPABASE_URL: 'http://127.0.0.1:54321' })).draft, f.fetch);
    const r = await a.complete(req({ stub: () => '{"fields":[]}' }));
    assert.ok(r.ok && r.text === '{"fields":[]}' && r.model === 'stub');
    assert.equal(f.sent.length, 0);
  });
  it('off never calls out', async () => {
    const f = fakeFetch(() => anthropicOk('x'));
    const a = createAdapter(readAssistConfig(env({ ANTHROPIC_API_KEY: KEY, DRAFT_PROVIDER: 'off' })).draft, f.fetch);
    const r = await a.complete(req());
    assert.ok(!r.ok && r.code === 'disabled');
    assert.equal(f.sent.length, 0);
  });
});
