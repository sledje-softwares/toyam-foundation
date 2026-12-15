import { describe, expect, it } from 'vitest';
import { AutoOpen } from './autoOpen';

describe('AutoOpen', () => {
  it('opens the newest ringing SOS once, again after the app was in the background', () => {
    const a = new AutoOpen();
    expect(a.next([])).toBeNull();
    expect(a.next(['b', 'a'])).toBe('b');
    a.markSeen('B');
    a.markSeen('a');
    expect(a.next(['b', 'a'])).toBeNull();
    a.reset();
    expect(a.next(['b', 'a'])).toBe('b');
  });

  it('a new SOS (or an SMS ring) opens while a seen one still rings', () => {
    const a = new AutoOpen();
    a.markSeen('a');
    expect(a.next(['sms:7f3a9c2e', 'a'])).toBe('sms:7f3a9c2e');
  });
});
