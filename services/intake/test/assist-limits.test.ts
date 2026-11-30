// config/assist-limits.yaml: validator, input caps, the generated module and the seed block stay in step.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ASSIST_LIMITS_FILE, LIMITS_MODULE, readAssistLimits, renderLimitsModule } from '../src/assist-limits.ts';
import { ASSIST_LIMITS } from '../../../supabase/functions/_shared/assist/limits-config.ts';
import { inputCaps, validateAssistLimits } from '../../../supabase/functions/_shared/assist/limits.ts';

const base = () => structuredClone(readAssistLimits().config!) as unknown as Record<string, any>;

describe('assist limits file', () => {
  it('the repo file is valid and carries the docs/17 numbers', () => {
    const { config, errors } = readAssistLimits(ASSIST_LIMITS_FILE);
    assert.deepEqual(errors, []);
    assert.ok(config);
    assert.equal(config.version, 1);
    assert.equal(config.monthly_budget_usd, 20);
    assert.equal(config.alert_at_percent, 80);
    assert.deepEqual([config.actions.format.per_user_per_minute, config.actions.format.per_user_per_day], [20, 400]);
    assert.deepEqual([config.actions.draft.per_user_per_minute, config.actions.draft.per_user_per_day, config.actions.draft.per_case_per_day], [2, 30, 10]);
    assert.equal(config.actions.crosscheck.per_user_per_minute, 10);
  });
  it('refuses typos, bad numbers and impossible combinations', () => {
    const bad: [(c: Record<string, any>) => void, RegExp][] = [
      [(c) => { c.versoin = 1; }, /unknown key versoin/],
      [(c) => { c.version = 2; }, /version must be 1/],
      [(c) => { c.monthly_budget_usd = 0; }, /monthly_budget_usd/],
      [(c) => { c.alert_at_percent = 120; }, /alert_at_percent/],
      [(c) => { c.hard_stop = 'yes'; }, /hard_stop/],
      [(c) => { delete c.actions.draft; }, /actions.draft is required/],
      [(c) => { c.actions.drafts = c.actions.draft; }, /unknown action drafts/],
      [(c) => { c.actions.format.per_user_per_day = 2.5; }, /per_user_per_day must be a whole number/],
      [(c) => { c.actions.format.per_user_per_minute = 500; c.actions.format.per_user_per_day = 100; }, /must not be above per_user_per_day/],
      [(c) => { c.actions.format.per_case_day = 3; }, /unknown key per_case_day/],
      [(c) => { c.actions.format.max_input_chars = 9000; }, /from 100 to 8000/],
      [(c) => { c.actions.draft.max_input_chars = 400000; }, /from 100 to 360000/],
      [(c) => { c.actions.crosscheck.max_input_chars = 1000; }, /not used for crosscheck/],
      [(c) => { c.actions.format.role_overrides = { field: { per_user_per_day: 1 } }; }, /unknown role field/],
      [(c) => { c.actions.format.role_overrides = { admin: { per_user_per_minute: 1 } }; }, /role_overrides.admin/],
    ];
    for (const [mutate, re] of bad) {
      const c = base();
      mutate(c);
      const errors = validateAssistLimits(c);
      assert.ok(errors.some((e) => re.test(e)), `${re}: ${errors.join('; ')}`);
    }
    assert.deepEqual(validateAssistLimits('x'), ['the file must be a map']);
  });
  it('input caps: the configured value, never above the contract ceiling', () => {
    assert.deepEqual(inputCaps(null), { format: 8000, draft: 360000, name_match: 8000 });
    const c = base();
    c.actions.format.max_input_chars = 4000;
    delete c.actions.draft.max_input_chars;
    assert.deepEqual(inputCaps(c as never), { format: 4000, draft: 360000, name_match: 8000 });
  });
  it('the generated module and the seed block match the YAML (run `npm run seed:templates` after a change)', () => {
    const cfg = readAssistLimits().config!;
    assert.equal(readFileSync(LIMITS_MODULE, 'utf8'), renderLimitsModule(cfg));
    assert.deepEqual(ASSIST_LIMITS.actions, cfg.actions);
    const seed = readFileSync(new URL('../../../supabase/seed.sql', import.meta.url), 'utf8');
    assert.ok(seed.includes(`select public.load_assist_limits($tpl$${JSON.stringify(cfg)}$tpl$::jsonb);`));
  });
});
