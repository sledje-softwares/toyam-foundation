import { describe, expect, it } from 'vitest';
import { cameraGate, cameraGateText, locationStep, shouldAutoAskCamera } from './cameraAccess';

const p = (granted: boolean, canAskAgain = true) => ({ granted, canAskAgain });

describe('cameraGate', () => {
  it('loading until the permission is read', () => {
    expect(cameraGate(null)).toBe('loading');
    expect(cameraGate(undefined)).toBe('loading');
  });
  it('preview when granted (also a one-time grant)', () => {
    expect(cameraGate(p(true))).toBe('preview');
    expect(cameraGate(p(true, false))).toBe('preview');
  });
  it('ask while the system prompt can still be shown (first open, denied once, one-time grant expired)', () => {
    expect(cameraGate(p(false, true))).toBe('ask');
  });
  it('settings when permanently denied', () => {
    expect(cameraGate(p(false, false))).toBe('settings');
  });
});

describe('shouldAutoAskCamera', () => {
  it('asks once per open, only in the ask state', () => {
    expect(shouldAutoAskCamera('ask', false)).toBe(true);
    expect(shouldAutoAskCamera('ask', true)).toBe(false);
    expect(shouldAutoAskCamera('settings', false)).toBe(false);
    expect(shouldAutoAskCamera('preview', false)).toBe(false);
    expect(shouldAutoAskCamera('loading', false)).toBe(false);
  });
});

describe('cameraGateText', () => {
  it('ask: one line and Allow camera', () => {
    expect(cameraGateText('ask')).toEqual({
      title: 'Camera access needed', body: 'To photograph evidence for this case.', action: 'ask', actionLabel: 'Allow camera', dismissLabel: 'Not now',
    });
  });
  it('settings: the path in the phone settings and Open settings', () => {
    const t = cameraGateText('settings');
    expect(t?.title).toBe('Camera is turned off for Toyam Field');
    expect(t?.body).toBe('Turn it on in Settings → Permissions → Camera.');
    expect(t?.action).toBe('settings');
    expect(t?.actionLabel).toBe('Open settings');
    expect(t?.dismissLabel).toBe('Not now');
  });
  it('nothing for preview / loading', () => {
    expect(cameraGateText('preview')).toBeNull();
    expect(cameraGateText('loading')).toBeNull();
  });
});

describe('locationStep', () => {
  it('waits until the preview is showing, whatever the permission', () => {
    expect(locationStep({ previewReady: false, perm: p(false), askedThisOpen: false })).toBe('wait');
    expect(locationStep({ previewReady: false, perm: p(true), askedThisOpen: false })).toBe('wait');
    expect(locationStep({ previewReady: true, perm: null, askedThisOpen: false })).toBe('wait');
  });
  it('uses the position when granted', () => {
    expect(locationStep({ previewReady: true, perm: p(true), askedThisOpen: false })).toBe('use');
    expect(locationStep({ previewReady: true, perm: p(true), askedThisOpen: true })).toBe('use');
  });
  it('asks once per open', () => {
    expect(locationStep({ previewReady: true, perm: p(false), askedThisOpen: false })).toBe('ask');
    expect(locationStep({ previewReady: true, perm: p(false), askedThisOpen: true })).toBe('none');
  });
  it('never asks when permanently denied: photos go without location', () => {
    expect(locationStep({ previewReady: true, perm: p(false, false), askedThisOpen: false })).toBe('none');
  });
});
