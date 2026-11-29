import { describe, expect, it } from 'vitest';
import { isAwayFromLatest, JUMP_MIN_PX, jumpLabel, unseenCount } from './scroll';

describe('jump to latest', () => {
  it('half a screen, at least the minimum', () => {
    expect(isAwayFromLatest(0, 800)).toBe(false);
    expect(isAwayFromLatest(400, 800)).toBe(false);
    expect(isAwayFromLatest(401, 800)).toBe(true);
    expect(isAwayFromLatest(JUMP_MIN_PX, 200)).toBe(false);
    expect(isAwayFromLatest(JUMP_MIN_PX + 1, 200)).toBe(true);
  });
  it('counts new office messages only', () => {
    const seen = new Set(['a']);
    const rows = [
      { key: 'a', mine: false, kind: 'text' }, { key: 'b', mine: false, kind: 'request' },
      { key: 'c', mine: true, kind: 'media' }, { key: 'd', mine: false, kind: 'system' },
    ];
    expect(unseenCount(seen, rows)).toBe(1);
  });
  it('label', () => {
    expect(jumpLabel(0)).toBe('Jump to latest');
    expect(jumpLabel(1)).toBe('1 new message');
    expect(jumpLabel(4)).toBe('4 new messages');
  });
});
