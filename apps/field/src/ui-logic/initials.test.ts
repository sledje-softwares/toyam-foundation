import { describe, expect, it } from 'vitest';
import { firstName, initials } from './initials';

describe('initials', () => {
  it('first and last word', () => {
    expect(initials('Feroz Khan')).toBe('FK');
    expect(initials('  rahul kumar sharma ')).toBe('RS');
    expect(initials('feroz')).toBe('F');
  });
  it('email local part', () => {
    expect(initials('rahul.sharma@toyam.in')).toBe('RS');
    expect(initials('field2@toyam.in')).toBe('F');
  });
  it('empty or symbols only', () => {
    expect(initials('')).toBe('?');
    expect(initials(null)).toBe('?');
    expect(initials(' - . ')).toBe('?');
  });
  it('non-Latin letters', () => {
    expect(initials('राहुल शर्मा')).toBe('रश');
  });
  it('first name for a greeting', () => {
    expect(firstName('Feroz Khan')).toBe('Feroz');
    expect(firstName('a@b.in')).toBeNull();
    expect(firstName('  ')).toBeNull();
  });
});
