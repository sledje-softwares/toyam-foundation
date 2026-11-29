import { describe, expect, it } from 'vitest';
import { shareSummary, shareTitle } from './shareChoice';

describe('share summary', () => {
  it('counts by kind', () => {
    expect(shareSummary([{ mime: 'image/jpeg' }, { mime: 'image/png' }, { mime: 'application/pdf' }])).toBe('2 photos · 1 PDF');
  });
  it('singular hint', () => {
    expect(shareTitle(1)).toBe('Send 1 file to…');
    expect(shareTitle(3)).toBe('Send 3 files to…');
  });
});
