// Android background sending (thin, untested). Imported at module scope by the entry file (index.js):
// TaskManager tasks must be defined before React mounts. expo-background-task schedules a
// WorkManager job; each run drains what it can and returns.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { getCommentQueue } from '../comments/runtime';
import { getDeleteQueue } from '../deletes/runtime';
import { getPdfQueue } from '../pdfs/runtime';
import { getCropQueue } from '../recording/runtime';
import { drainShortcut } from '../recorder/shortcutRuntime';
import { getOutbox } from './runtime';

export const OUTBOX_TASK = 'toyam-outbox-send';

TaskManager.defineTask(OUTBOX_TASK, async () => {
  try {
    await drainShortcut(); // D91: parts recorded from the notification while the app was closed
    const outbox = await getOutbox();
    await outbox.run();
    // file comments (D54) wait in their own queue; best effort, the outbox result decides
    await getCommentQueue().then((q) => q.run()).catch(() => {});
    // file deletes (D80) likewise
    await getDeleteQueue().then((q) => q.run()).catch(() => {});
    await getPdfQueue().then((q) => q.run()).catch(() => {});
    await getCropQueue().then(async (q) => { await q.partsChanged(); await q.run(); }).catch(() => {}); // D86 crop saves
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Call after sign-in. 15 min is the Android minimum interval. */
export async function registerOutboxBackgroundTask(): Promise<void> {
  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
  if (await TaskManager.isTaskRegisteredAsync(OUTBOX_TASK)) return;
  await BackgroundTask.registerTaskAsync(OUTBOX_TASK, { minimumInterval: 15 });
}

export async function unregisterOutboxBackgroundTask(): Promise<void> {
  if (await TaskManager.isTaskRegisteredAsync(OUTBOX_TASK)) await BackgroundTask.unregisterTaskAsync(OUTBOX_TASK);
}
