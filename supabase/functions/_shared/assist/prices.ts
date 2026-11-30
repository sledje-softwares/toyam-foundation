// Text model prices (USD per million tokens) for `model_calls.cost_usd` and the monthly budget (D65). Same figures as
// services/labeller/src/prices.ts (Claude API model table of 2026-11-03; confirm before go-live). A model not in the
// table is priced high (Sonnet tier) so the budget errs on the safe side; the stub costs nothing.
import type { Usage } from './provider.ts';

export interface Price {
  input: number;
  cache_write: number;
  cache_read: number;
  output: number;
}

export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.10, cache_write: 0.125, cache_read: 0.01, output: 0.50 },
  'claude-sonnet-5-5': { input: 2.0, cache_write: 2.5, cache_read: 0.10, output: 10.0 },
  'claude-opus-5-5': { input: 4.0, cache_write: 5.0, cache_read: 0.20, output: 20.0 },
};
export const UNKNOWN_MODEL_PRICE: Price = PRICES['claude-sonnet-5-5'];
/** Haiku 5.5 prompts above this many input tokens are billed at the long-context rate. */
const HAIKU_LONG_CONTEXT = 100_000;
const HAIKU_LONG: Price = { input: 0.50, cache_write: 0.625, cache_read: 0.05, output: 2.50 };

export function priceFor(provider: string, model: string, usage: Usage): Price | null {
  if (provider === 'stub' || provider === 'off') return null;
  const base = PRICES[model] ?? UNKNOWN_MODEL_PRICE;
  if (model === 'claude-haiku-5-5' && usage.input_tokens + usage.cached_tokens + usage.cache_write_tokens > HAIKU_LONG_CONTEXT) return HAIKU_LONG;
  return base;
}

/** Cost of one or more calls in USD (rounded to 1e-6). */
export function costUsd(provider: string, model: string, usages: Usage[]): number {
  let total = 0;
  for (const u of usages) {
    const p = priceFor(provider, model, u);
    if (!p) continue;
    total += (u.input_tokens * p.input + u.cache_write_tokens * p.cache_write + u.cached_tokens * p.cache_read + u.output_tokens * p.output) / 1e6;
  }
  return Math.round(total * 1e6) / 1e6;
}

export function sumUsage(usages: Usage[]): Usage {
  return usages.reduce((a, u) => ({
    input_tokens: a.input_tokens + u.input_tokens,
    cached_tokens: a.cached_tokens + u.cached_tokens,
    cache_write_tokens: a.cache_write_tokens + u.cache_write_tokens,
    output_tokens: a.output_tokens + u.output_tokens,
  }), { input_tokens: 0, cached_tokens: 0, cache_write_tokens: 0, output_tokens: 0 });
}
