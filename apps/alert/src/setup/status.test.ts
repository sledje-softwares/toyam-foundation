import { describe, expect, it } from 'vitest';
import { nextStep, parseNativeSetup, setupSteps, statusCard, type NativeSetup, type StepKey } from './status';

const good: NativeSetup = {
  notifications: true, channel: true, fullScreen: true, battery: true, online: true, firebase: true, sdk: 34, sms: true, telephony: true,
};

describe('statusCard', () => {
  it('all good: "Alerts are on"', () => {
    const c = statusCard({ native: true, setup: good, registration: 'registered' });
    expect(c).toMatchObject({ state: 'on', title: 'Alerts are on', problems: [], warnings: [] });
    expect(c.line).toBe('This phone rings for SOS from field staff.');
  });
  it('no native module: cannot ring', () => {
    expect(statusCard({ native: false, setup: null, registration: 'unknown' }).problems.map((p) => p.key)).toEqual(['no_native']);
  });
  it('loading until the native setup is read', () => {
    expect(statusCard({ native: true, setup: null, registration: 'unknown' }).state).toBe('loading');
  });
  it('each blocker comes with its fix, most decisive first', () => {
    const c = statusCard({ native: true, setup: { ...good, notifications: false, online: false }, registration: 'failed' });
    expect(c.state).toBe('off');
    expect(c.line).toBe('Fix the 3 items below.');
    expect(c.problems.map((p) => [p.key, p.fix?.action])).toEqual([
      ['notifications', 'notifications'], ['not_registered', 'register'], ['offline', 'recheck'],
    ]);
  });
  it('channel turned down only when notifications are on', () => {
    expect(statusCard({ native: true, setup: { ...good, channel: false }, registration: 'registered' }).problems[0]?.key).toBe('channel');
    expect(statusCard({ native: true, setup: { ...good, channel: false, notifications: false }, registration: 'registered' })
      .problems.map((p) => p.key)).toEqual(['notifications']);
  });
  it('no Firebase: one problem, no registration noise', () => {
    const c = statusCard({ native: true, setup: { ...good, firebase: false }, registration: 'no_push' });
    expect(c.problems.map((p) => p.key)).toEqual(['no_firebase']);
  });
  it('full-screen off and battery are warnings: the phone still rings', () => {
    const c = statusCard({ native: true, setup: { ...good, fullScreen: false, battery: false }, registration: 'registered' });
    expect(c.state).toBe('on');
    expect(c.warnings.map((p) => p.key)).toEqual(['full_screen', 'battery']);
  });
  it('SMS permission refused: a warning with its fix (the phone still rings over the internet)', () => {
    const c = statusCard({ native: true, setup: { ...good, sms: false }, registration: 'registered' });
    expect(c.state).toBe('on');
    expect(c.warnings.map((p) => [p.key, p.title, p.fix?.action])).toEqual([['sms', 'Cannot read SOS SMS', 'sms']]);
    // no SIM / a build before decision 11: nothing to say
    expect(statusCard({ native: true, setup: { ...good, sms: false, telephony: false }, registration: 'registered' }).warnings).toEqual([]);
  });
  it('registering shows as a warning, a refused credential as a problem', () => {
    expect(statusCard({ native: true, setup: good, registration: 'registering' }).warnings[0]?.key).toBe('registering');
    expect(statusCard({ native: true, setup: good, registration: 'refused' }).problems[0]?.key).toBe('not_registered');
  });
});

describe('setup steps', () => {
  it('only the steps this Android version has', () => {
    expect(setupSteps({ ...good, sdk: 34 }).map((s) => s.key)).toEqual(['notifications', 'full_screen', 'battery', 'sms']);
    expect(setupSteps({ ...good, sdk: 33 }).map((s) => s.key)).toEqual(['notifications', 'battery', 'sms']);
    expect(setupSteps({ ...good, sdk: 30 }).map((s) => s.key)).toEqual(['battery', 'sms']);
  });
  it('"Read SOS SMS" only on a phone that can receive SMS (decision 11)', () => {
    expect(setupSteps({ ...good, telephony: false }).map((s) => s.key)).not.toContain('sms');
    // Android 15+: how to lift the block on an app installed from a file, in the step and in the Home warning
    expect(setupSteps({ ...good, sdk: 35, sms: false }).find((s) => s.key === 'sms')?.body).toContain('Allow restricted settings');
    expect(statusCard({ native: true, setup: { ...good, sdk: 35, sms: false }, registration: 'registered' }).warnings[0]?.text)
      .toContain('Allow restricted settings');
    const step = setupSteps({ ...good, sms: false }).find((s) => s.key === 'sms');
    expect(step?.body).not.toContain('restricted');
    expect(step).toMatchObject({ title: 'Read SOS SMS', action: 'Allow', done: false });
    expect(step?.body).toMatch(/^Lets this phone ring for an SOS sent by SMS when there is no internet\./);
  });
  it('next step skips done and skipped ones', () => {
    const steps = setupSteps({ ...good, notifications: false, battery: false });
    expect(nextStep(steps, new Set())).toMatchObject({ index: 0, count: 4, step: { key: 'notifications' } });
    expect(nextStep(steps, new Set<StepKey>(['notifications']))).toMatchObject({ index: 2, step: { key: 'battery' } });
    expect(nextStep(setupSteps(good), new Set())).toBeNull();
  });
  it('parseNativeSetup', () => {
    expect(parseNativeSetup({ notifications: true, sdk: 34 })).toMatchObject({ notifications: true, channel: false, sdk: 34, sms: false, telephony: false });
    expect(parseNativeSetup({ sms: true, telephony: true })).toMatchObject({ sms: true, telephony: true });
    expect(parseNativeSetup(null)).toBeNull();
  });
});
