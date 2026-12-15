import { describe, expect, it } from 'vitest';
import { cameraModes, captureLine, shiftMode, swipeStep } from './cameraModes';

describe('cameraModes', () => {
  it('offers video and audio only when the build has the recorder', () => {
    expect(cameraModes(true)).toEqual(['photo', 'video', 'audio']);
    expect(cameraModes(false)).toEqual(['photo']);
  });
});

describe('shiftMode', () => {
  const all = cameraModes(true);
  it('moves one step and stays at the ends', () => {
    expect(shiftMode(all, 'photo', 1)).toBe('video');
    expect(shiftMode(all, 'video', 1)).toBe('audio');
    expect(shiftMode(all, 'audio', 1)).toBe('audio');
    expect(shiftMode(all, 'video', -1)).toBe('photo');
    expect(shiftMode(all, 'photo', -1)).toBe('photo');
  });
});

describe('swipeStep', () => {
  it('left is next, right is previous', () => {
    expect(swipeStep(-80, 5)).toBe(1);
    expect(swipeStep(80, -5)).toBe(-1);
  });
  it('ignores short and mostly vertical moves', () => {
    expect(swipeStep(-30, 0)).toBeNull();
    expect(swipeStep(60, 50)).toBeNull();
  });
});

describe('captureLine', () => {
  const base = { mode: 'photo' as const, photos: 0, saving: false, recording: false, starting: false, recordedHere: false, parts: 0, online: true };
  it('photos', () => {
    expect(captureLine(base)).toBe('No photos yet');
    expect(captureLine({ ...base, photos: 1 })).toBe('1 photo');
    expect(captureLine({ ...base, photos: 2, saving: true })).toBe('2 photos · saving…');
  });
  it('unsent photos stay visible in the other modes until something is recorded', () => {
    expect(captureLine({ ...base, mode: 'video' })).toBe('Not recording');
    expect(captureLine({ ...base, mode: 'video', photos: 2 })).toBe('2 photos');
  });
  it('recording', () => {
    expect(captureLine({ ...base, mode: 'audio', starting: true })).toBe('Starting…');
    expect(captureLine({ ...base, mode: 'audio', recording: true, recordedHere: true })).toBe('Recording');
    expect(captureLine({ ...base, mode: 'video', recording: true, recordedHere: true, parts: 1 })).toBe('1 part queued');
    expect(captureLine({ ...base, mode: 'video', recordedHere: true, parts: 3, online: false })).toBe('3 parts queued · will send when online');
  });
});
