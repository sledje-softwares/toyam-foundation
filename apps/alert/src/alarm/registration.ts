// When to (re-)register this phone with register_alert_device() (docs/26 "Native": onNewToken → stored and
// re-registered at next app open). Pure: tested in registration.test.ts.

export interface StoredCredential {
  deviceId: string;
  profileId: string | null;
  registeredToken: string | null;
  /** alert-device answered 401 / 403 */
  refused: boolean;
}

export type RegistrationDecision =
  /** credential matches this user and token */
  | { kind: 'keep' }
  /** no credential yet */
  | { kind: 'register' }
  /** credential of another user, an old token or refused: finish the old device row (best effort), register again */
  | { kind: 'replace'; oldDeviceId: string };

export function registrationDecision(input: {
  credential: StoredCredential | null;
  token: string;
  profileId: string;
}): RegistrationDecision {
  const c = input.credential;
  if (!c) return { kind: 'register' };
  if (c.refused || c.profileId !== input.profileId || c.registeredToken !== input.token) {
    return { kind: 'replace', oldDeviceId: c.deviceId };
  }
  return { kind: 'keep' };
}

export function parseCredential(v: unknown): StoredCredential | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.deviceId !== 'string' || !r.deviceId) return null;
  return {
    deviceId: r.deviceId,
    profileId: typeof r.profileId === 'string' ? r.profileId : null,
    registeredToken: typeof r.registeredToken === 'string' ? r.registeredToken : null,
    refused: r.refused === true,
  };
}

/** Sign-out is refused while this phone rings: an office user must not silence an SOS by signing out (decision 4). */
export function signOutBlock(ringing: readonly string[]): string | null {
  return ringing.length > 0 ? 'You can sign out after the SOS is acknowledged.' : null;
}
