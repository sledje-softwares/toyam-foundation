// System prompts a recording needs (thin, untested); the camera permission is asked by the screens (expo-camera).
import { PermissionsAndroid, Platform } from 'react-native';

export async function ensureMicrophone(): Promise<boolean> {
  try {
    const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/**
 * Android 13+: the ongoing recording notification needs POST_NOTIFICATIONS. The service runs either way; this only
 * makes the notification visible. Best effort, never blocks recording.
 */
export async function ensureRecordingNotification(): Promise<void> {
  if (Platform.OS === 'android' && typeof Platform.Version === 'number' && Platform.Version >= 33) {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
  }
}
