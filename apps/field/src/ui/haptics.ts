// Haptic feedback. One switch (HAPTICS_ENABLED); every call is fire-and-forget and never throws, so a phone without
// a vibrator, an older APK without the native module, or a failed call just does nothing.
// Android uses the system haptic constants (respect the phone's own touch-feedback setting, no VIBRATE needed);
// if those are unavailable (older Android) the notification / impact fallback is tried.
import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/** Turn every haptic in the app off here. */
export const HAPTICS_ENABLED = true;

export type HapticKind = 'light' | 'selection' | 'success' | 'warning' | 'error';

function run(primary: () => Promise<void>, fallback?: () => Promise<void>) {
  if (!HAPTICS_ENABLED) return;
  try {
    primary().catch(() => {
      if (fallback) fallback().catch(() => {});
    });
  } catch {
    // module missing: no-op
  }
}

const android = (t: Haptics.AndroidHaptics) => () => Haptics.performAndroidHapticsAsync(t);
const isAndroid = Platform.OS === 'android';

export const haptic = {
  /** a tap that changes something small (toggle, chip, press on a primary button) */
  light: () => run(isAndroid ? android(Haptics.AndroidHaptics.Virtual_Key) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
    () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** picking one of several options */
  selection: () => run(isAndroid ? android(Haptics.AndroidHaptics.Segment_Tick) : () => Haptics.selectionAsync(),
    () => Haptics.selectionAsync()),
  /** something finished well: sent, saved, task done */
  success: () => run(isAndroid ? android(Haptics.AndroidHaptics.Confirm) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
    () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** about to do something that needs care (confirm sheet opens with tone warning / danger) */
  warning: () => run(isAndroid ? android(Haptics.AndroidHaptics.Long_Press) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
    () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  /** refused / failed */
  error: () => run(isAndroid ? android(Haptics.AndroidHaptics.Reject) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
    () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
} as const;

/** Play a haptic by name; `false` / undefined does nothing. */
export function playHaptic(kind: HapticKind | false | undefined): void {
  if (kind) haptic[kind]();
}
