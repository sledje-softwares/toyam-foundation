import { describe, expect, it } from 'vitest';
import { canAcknowledge, roleLabel, signInRefusal } from './roles';

describe('signInRefusal', () => {
  it('lets office, orchestrator and admin in', () => {
    for (const role of ['office', 'orchestrator', 'admin']) expect(signInRefusal({ role, is_active: true })).toBeNull();
  });
  it('refuses field operators with a clear message', () => {
    expect(signInRefusal({ role: 'field', is_active: true })).toMatch(/Toyam Field/);
  });
  it('refuses unknown roles, missing profiles and switched-off accounts', () => {
    expect(signInRefusal({ role: 'guest' })).toMatch(/cannot use/);
    expect(signInRefusal(null)).toMatch(/no profile/);
    expect(signInRefusal({ role: 'office', is_active: false })).toMatch(/switched off/);
  });
});

describe('canAcknowledge (Q38 default: orchestrator and admin)', () => {
  it('orchestrator and admin only', () => {
    expect(canAcknowledge('orchestrator')).toBe(true);
    expect(canAcknowledge('admin')).toBe(true);
    expect(canAcknowledge('office')).toBe(false);
    expect(canAcknowledge('field')).toBe(false);
    expect(canAcknowledge(null)).toBe(false);
  });
  it('labels', () => {
    expect(roleLabel('orchestrator')).toBe('Orchestrator');
    expect(roleLabel(null)).toBe('');
  });
});
