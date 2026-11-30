// config/assist-limits.yaml → JSON for public.load_assist_limits(p_config jsonb), the seed block and the edge
// function's generated input caps (supabase/functions/_shared/assist/limits-config.ts). Validation is shared with
// the function (_shared/assist/limits.ts).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { type AssistLimits, inputCaps, validateAssistLimits } from '../../../supabase/functions/_shared/assist/limits.ts';

export const ASSIST_LIMITS_FILE = new URL('../../../config/assist-limits.yaml', import.meta.url).pathname;
export const LIMITS_MODULE = new URL('../../../supabase/functions/_shared/assist/limits-config.ts', import.meta.url).pathname;

export function readAssistLimits(path = ASSIST_LIMITS_FILE): { config: AssistLimits | null; errors: string[] } {
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return { config: null, errors: [`cannot read ${path}: ${(e as Error).message}`] };
  }
  const errors = validateAssistLimits(raw);
  return { config: errors.length ? null : (raw as AssistLimits), errors };
}

/** The generated module the edge function imports (input caps only; counts are enforced by the database). */
export function renderLimitsModule(config: AssistLimits): string {
  return [
    '// GENERATED from config/assist-limits.yaml by `npm run seed:templates -w services/intake`; do not edit.',
    '// `npm run seed:check -w services/intake` fails when it is out of date. Redeploy report-assist after a change.',
    "import type { AssistLimits } from './limits.ts';",
    '',
    `export const ASSIST_LIMITS: Pick<AssistLimits, 'actions'> = ${JSON.stringify({ actions: config.actions }, null, 2).replace(/"([a-z_]+)":/g, '$1:')};`,
    '',
    `/** Effective caps: ${JSON.stringify(inputCaps(config))} */`,
    '',
  ].join('\n');
}
