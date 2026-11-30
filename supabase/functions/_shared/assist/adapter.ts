// Adapter factory (docs/17 "Provider", D59, D69): settings group → anthropic | openai_compatible | stub | off.
import type { ProviderSettings } from './config.ts';
import { anthropicAdapter } from './anthropic.ts';
import { openaiCompatibleAdapter } from './openai-compatible.ts';
import { type Fetch, offAdapter, stubAdapter, type TextAdapter } from './provider.ts';

export * from './provider.ts';

/** The adapter for one settings group; a disabled group gets the `off` adapter. */
export function createAdapter(s: ProviderSettings, fetchFn: Fetch): TextAdapter {
  if (s.disabled) return offAdapter();
  switch (s.kind) {
    case 'anthropic': return anthropicAdapter({ apiKey: s.apiKey!, model: s.model }, fetchFn);
    case 'openai_compatible': return openaiCompatibleAdapter({ apiKey: s.apiKey!, model: s.model, baseUrl: s.baseUrl! }, fetchFn);
    case 'stub': return stubAdapter();
    default: return offAdapter();
  }
}
