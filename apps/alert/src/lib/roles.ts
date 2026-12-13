// Who may use Toyam Alert and who may stop the ring (docs/26 decisions 3 and 5). Pure: tested in roles.test.ts.

export type Role = 'admin' | 'orchestrator' | 'office' | 'field';

/** users of the app (everyone the SOS rings for) */
export const ALERT_ROLES: readonly Role[] = ['office', 'orchestrator', 'admin'];

/**
 * Roles that may acknowledge an SOS. The ONE place for Q38 (default: orchestrator and admin). The server's
 * acknowledge_sos() enforces its own list; this only decides what the screen offers.
 */
export const ACK_ROLES: readonly Role[] = ['orchestrator', 'admin'];

export function asRole(v: unknown): Role | null {
  return v === 'admin' || v === 'orchestrator' || v === 'office' || v === 'field' ? v : null;
}

export function canAcknowledge(role: Role | null | undefined): boolean {
  return !!role && ACK_ROLES.includes(role);
}

/** null = may sign in; otherwise the message for the sign-in screen */
export function signInRefusal(profile: { role?: unknown; is_active?: unknown } | null | undefined): string | null {
  if (!profile) return 'This account has no profile yet. Ask the admin.';
  const role = asRole(profile.role);
  if (role === 'field') return 'Toyam Alert is for office staff. Field operators use the Toyam Field app.';
  if (!role || !ALERT_ROLES.includes(role)) return 'This account cannot use Toyam Alert. Ask the admin.';
  if (profile.is_active === false) return 'This account is switched off. Ask the admin.';
  return null;
}

export function roleLabel(role: Role | null | undefined): string {
  switch (role) {
    case 'admin': return 'Admin';
    case 'orchestrator': return 'Orchestrator';
    case 'office': return 'Office';
    case 'field': return 'Field operator';
    default: return '';
  }
}
