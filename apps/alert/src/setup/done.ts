// The first-run setup steps are shown once per signed-in user; afterwards the Home card shows what is missing.
import * as SecureStore from 'expo-secure-store';

const KEY = 'toyam_alert_setup_done';

/** the user id the setup was finished for, or null */
export async function setupDoneFor(): Promise<string | null> {
  return SecureStore.getItemAsync(KEY).catch(() => null);
}

export async function markSetupDone(userId: string): Promise<void> {
  await SecureStore.setItemAsync(KEY, userId).catch(() => undefined);
}
