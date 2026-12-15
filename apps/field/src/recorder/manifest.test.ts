import { describe, expect, it } from 'vitest';

import appJson from '../../app.json';

// A blocked permission wins over an added one, so one plugin option can silently take the microphone away from the
// recorder (found in the APK of 2026-12-16: nothing could record).
describe('microphone permission', () => {
  const { expo } = appJson as unknown as {
    expo: { android: { blockedPermissions: string[] }; plugins: (string | [string, Record<string, unknown>])[] };
  };

  it('is not blocked in app.json', () => {
    expect(expo.android.blockedPermissions.filter((p) => /RECORD_AUDIO|CAMERA/.test(p))).toEqual([]);
  });

  it('is not blocked by a plugin option', () => {
    const blocking = expo.plugins.filter((p) => Array.isArray(p) && p[1].microphonePermission === false);
    expect(blocking).toEqual([]);
  });
});
