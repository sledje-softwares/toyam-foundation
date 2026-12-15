import { describe, expect, it } from 'vitest';
import { parseStoredSession, sessionStorageKey } from './storedSession';

describe('storedSession', () => {
  it('reads an expired session, refuses anything incomplete', () => {
    const s = { access_token: 'a', refresh_token: 'r', expires_at: 1, user: { id: 'u1' } };
    expect(parseStoredSession(JSON.stringify(s))?.user.id).toBe('u1');
    expect(parseStoredSession(JSON.stringify({ ...s, refresh_token: undefined }))).toBeNull();
    expect(parseStoredSession(JSON.stringify({ ...s, user: null }))).toBeNull();
    expect(parseStoredSession('null')).toBeNull();
    expect(parseStoredSession('{')).toBeNull();
    expect(parseStoredSession(null)).toBeNull();
  });

  it('is the supabase-js default key (signed-in phones stay signed in)', () => {
    expect(sessionStorageKey('https://abcdef.supabase.co')).toBe('sb-abcdef-auth-token');
    expect(sessionStorageKey('http://10.0.2.2:54321')).toBe('sb-10-auth-token');
  });
});
