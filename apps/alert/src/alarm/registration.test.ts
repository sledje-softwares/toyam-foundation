import { describe, expect, it } from 'vitest';
import { parseCredential, registrationDecision, signOutBlock } from './registration';
import { parseRinging } from './ringing';

const cred = { deviceId: 'd1', profileId: 'u1', registeredToken: 't1', refused: false };

describe('registrationDecision', () => {
  it('register when there is no credential', () => {
    expect(registrationDecision({ credential: null, token: 't1', profileId: 'u1' })).toEqual({ kind: 'register' });
  });
  it('keep when user and token match', () => {
    expect(registrationDecision({ credential: cred, token: 't1', profileId: 'u1' })).toEqual({ kind: 'keep' });
  });
  it('replace on a new token, another user, or a refused credential', () => {
    expect(registrationDecision({ credential: cred, token: 't2', profileId: 'u1' })).toEqual({ kind: 'replace', oldDeviceId: 'd1' });
    expect(registrationDecision({ credential: cred, token: 't1', profileId: 'u2' })).toEqual({ kind: 'replace', oldDeviceId: 'd1' });
    expect(registrationDecision({ credential: { ...cred, refused: true }, token: 't1', profileId: 'u1' }).kind).toBe('replace');
  });
});

describe('parsers', () => {
  it('parseCredential', () => {
    expect(parseCredential({ deviceId: 'd1', profileId: 'u1', registeredToken: null, refused: true }))
      .toEqual({ deviceId: 'd1', profileId: 'u1', registeredToken: null, refused: true });
    expect(parseCredential({ deviceId: '' })).toBeNull();
    expect(parseCredential(null)).toBeNull();
  });
  it('parseRinging', () => {
    expect(parseRinging({ ringing: ['a', 3], quiet: ['a'], test: true })).toEqual({ ringing: ['a'], quiet: ['a'], test: true });
    expect(parseRinging(undefined)).toEqual({ ringing: [], quiet: [], test: false });
  });
});

describe('signOutBlock', () => {
  it('no sign-out while an SOS rings on this phone', () => {
    expect(signOutBlock(['a'])).toMatch(/after the SOS is acknowledged/);
    expect(signOutBlock([])).toBeNull();
  });
});
