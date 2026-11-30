// Text-assist limits (config/assist-limits.yaml, D65): the shape, the validator and the input caps the edge function
// applies. Pure, no npm imports (Deno + Node). The per-user / per-case counts and the monthly budget are enforced
// by the database (`report_assist_begin`, loaded with `load_assist_limits` by `npm run assist-limits:load`); the
// function only applies `max_input_chars`, read from the generated module ./limits-config.ts (same YAML).

export const ASSIST_ACTIONS = ['format', 'draft', 'name_match', 'crosscheck'] as const;
export type AssistAction = typeof ASSIST_ACTIONS[number];
export const ASSIST_ROLES = ['office', 'orchestrator', 'admin'] as const;
export type AssistRole = typeof ASSIST_ROLES[number];

/**
 * Contract ceilings (docs/17 "Edge function report-assist contract"): `max_input_chars` may lower them, never raise.
 * format: the text sent (1–8 000); draft: the bundle (360 000); name_match: all names of one call (20 pairs × 2 ×
 * 200). Cross-check rules send nothing themselves.
 */
export const INPUT_CEILINGS: Record<AssistAction, number | null> = { format: 8_000, draft: 360_000, name_match: 8_000, crosscheck: null };

export interface ActionLimits {
  per_user_per_minute: number;
  per_user_per_day: number;
  per_case_per_day?: number;
  max_input_chars?: number;
  role_overrides?: Partial<Record<AssistRole, { per_user_per_day: number }>>;
}

export interface AssistLimits {
  version: 1;
  monthly_budget_usd: number;
  alert_at_percent: number;
  hard_stop?: boolean;
  actions: Record<AssistAction, ActionLimits>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Validates a parsed YAML / JSON value; returns the errors (empty = valid). Unknown keys are refused (typos). */
export function validateAssistLimits(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return ['the file must be a map'];
  const top = ['version', 'monthly_budget_usd', 'alert_at_percent', 'hard_stop', 'actions'];
  for (const k of Object.keys(raw)) if (!top.includes(k)) errors.push(`unknown key ${k}`);
  if (raw.version !== 1) errors.push('version must be 1');
  if (typeof raw.monthly_budget_usd !== 'number' || !Number.isFinite(raw.monthly_budget_usd) || raw.monthly_budget_usd <= 0 || raw.monthly_budget_usd > 10_000) {
    errors.push('monthly_budget_usd must be a number above 0 and at most 10000');
  }
  if (!isInt(raw.alert_at_percent, 1, 100)) errors.push('alert_at_percent must be a whole number from 1 to 100');
  if (raw.hard_stop !== undefined && typeof raw.hard_stop !== 'boolean') errors.push('hard_stop must be true or false');
  if (!isObj(raw.actions)) {
    errors.push('actions must be a map of format, draft, name_match, crosscheck');
    return errors;
  }
  for (const k of Object.keys(raw.actions)) if (!(ASSIST_ACTIONS as readonly string[]).includes(k)) errors.push(`actions: unknown action ${k}`);
  for (const a of ASSIST_ACTIONS) {
    const v = raw.actions[a];
    const at = `actions.${a}`;
    if (!isObj(v)) { errors.push(`${at} is required`); continue; }
    const keys = ['per_user_per_minute', 'per_user_per_day', 'per_case_per_day', 'max_input_chars', 'role_overrides'];
    for (const k of Object.keys(v)) if (!keys.includes(k)) errors.push(`${at}: unknown key ${k}`);
    if (!isInt(v.per_user_per_minute, 1, 1_000)) errors.push(`${at}.per_user_per_minute must be a whole number from 1 to 1000`);
    if (!isInt(v.per_user_per_day, 1, 100_000)) errors.push(`${at}.per_user_per_day must be a whole number from 1 to 100000`);
    if (isInt(v.per_user_per_minute, 1, 1_000) && isInt(v.per_user_per_day, 1, 100_000) && v.per_user_per_minute > v.per_user_per_day) {
      errors.push(`${at}.per_user_per_minute must not be above per_user_per_day`);
    }
    if (v.per_case_per_day !== undefined && !isInt(v.per_case_per_day, 1, 10_000)) errors.push(`${at}.per_case_per_day must be a whole number from 1 to 10000`);
    if (v.max_input_chars !== undefined) {
      const ceil = INPUT_CEILINGS[a];
      if (ceil === null) errors.push(`${at}.max_input_chars is not used for ${a} (it sends no text of its own)`);
      else if (!isInt(v.max_input_chars, 100, ceil)) errors.push(`${at}.max_input_chars must be a whole number from 100 to ${ceil}`);
    }
    if (v.role_overrides !== undefined) {
      if (!isObj(v.role_overrides)) { errors.push(`${at}.role_overrides must be a map of role → {per_user_per_day}`); continue; }
      for (const [role, o] of Object.entries(v.role_overrides)) {
        if (!(ASSIST_ROLES as readonly string[]).includes(role)) { errors.push(`${at}.role_overrides: unknown role ${role} (office, orchestrator, admin)`); continue; }
        if (!isObj(o) || Object.keys(o).some((k) => k !== 'per_user_per_day') || !isInt(o.per_user_per_day, 1, 100_000)) {
          errors.push(`${at}.role_overrides.${role} must be {per_user_per_day: 1 to 100000}`);
        }
      }
    }
  }
  return errors;
}

/** Input caps for the function: the configured `max_input_chars`, else the contract ceiling. */
export function inputCaps(l: Pick<AssistLimits, 'actions'> | null): { format: number; draft: number; name_match: number } {
  const pick = (a: 'format' | 'draft' | 'name_match') => Math.min(INPUT_CEILINGS[a]!, l?.actions[a]?.max_input_chars ?? INPUT_CEILINGS[a]!);
  return { format: pick('format'), draft: pick('draft'), name_match: pick('name_match') };
}
