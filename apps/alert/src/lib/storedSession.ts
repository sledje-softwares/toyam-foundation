// The session as supabase-js stored it, also when its access token has expired. Offline, getSession() answers "no
// session" once the token is over an hour old (it cannot refresh), and the app would show Sign in instead of the alert:
// exactly when an SOS arrives by SMS. The refresh token is still good; supabase-js refreshes when online again.
// Pure: tested in storedSession.test.ts.
import type { Session } from '@supabase/supabase-js';

export function parseStoredSession(raw: string | null): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session> | null;
    const ok = !!s && typeof s.access_token === 'string' && typeof s.refresh_token === 'string' && typeof s.user?.id === 'string';
    return ok ? (s as Session) : null;
  } catch {
    return null;
  }
}

/** supabase-js default storage key, set explicitly so that this app can read the same entry */
export function sessionStorageKey(url: string): string {
  const host = /^https?:\/\/([^/:]+)/.exec(url)?.[1] ?? 'local';
  return `sb-${host.split('.')[0]}-auth-token`;
}
