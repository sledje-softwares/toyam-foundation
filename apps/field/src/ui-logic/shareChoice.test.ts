import { describe, expect, it } from 'vitest';
import { shareChooseHint, shareSummary } from './shareChoice';

describe('share summary', () => {
  it('counts by kind', () => {
    expect(shareSummary([{ mime: 'image/jpeg' }, { mime: 'image/png' }, { mime: 'application/pdf' }])).toBe('2 photos · 1 PDF');
  });
  it('singular hint', () => {
    expect(shareChooseHint(1)).toMatch(/this file/);
    expect(shareChooseHint(3)).toMatch(/these 3 files/);
  });
});
