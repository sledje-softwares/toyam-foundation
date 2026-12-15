// D91 wiring (thin, untested): the notification's case, the parts it left on disk, and the upload run the native
// RecorderUploadService asks for (src/recorder/uploadTask.ts). Everything is a no-op without the native module.
import { createURL } from 'expo-linking';
import { File } from 'expo-file-system';
import { currentlyOnline } from '../outbox/netinfo';
import { getOutbox, newUuid } from '../outbox/runtime';
import { adoptIntoSandbox } from '../outbox/transport';
import { getRetained } from '../recording/retainedRuntime';
import { recorderEngine, recorderIo, shortcutNative } from './native';
import { getRecorder } from './runtime';
import { drainParts, pickTarget, type ShortcutTarget } from './shortcut';

export const shortcutTarget = (): ShortcutTarget | null => shortcutNative?.target() ?? null;

/** Name the case Video / Audio on the "On duty" notification record for; also redraws the buttons. */
export async function setShortcutTarget(t: ShortcutTarget | null): Promise<void> {
  await shortcutNative?.setTarget(t, createURL('record-shortcut')).catch(() => undefined);
}

/** A permission was just given: the buttons may start by themselves now. */
export const refreshShortcut = (): Promise<void> => setShortcutTarget(shortcutTarget());

/** The operator's open tasks were read: keep, move or drop the case. */
export const noteOpenTasksForShortcut = (
  open: readonly { task_id: string; case_id: string; created_at?: string }[], label: (caseId: string) => string,
): Promise<void> => setShortcutTarget(pickTarget(open, shortcutTarget(), label));

let chain: Promise<unknown> = Promise.resolve();

/** Parts recorded from the notification → outbox. One run at a time. */
export function drainShortcut(): Promise<void> {
  const native = shortcutNative;
  if (!native) return Promise.resolve();
  const run = chain.then(async () => {
    const outbox = await getOutbox();
    const retained = await getRetained();
    const n = await drainParts({
      list: () => native.parts(),
      ack: (name) => native.ack(name),
      exists: (uri) => new File(uri).exists,
      copy: (uri, name) => adoptIntoSandbox(uri, name),
      fileSize: recorderIo.fileSize,
      sha256: recorderIo.sha256,
      remove: recorderIo.remove,
      known: (id, part) => outbox.snapshot().items.some((i) => i.files.some((f) => f.recording?.id === id && f.recording.part === part))
        || retained.list().some((p) => p.recording_id === id && p.part === part),
      enqueue: (item) => outbox.enqueue(item),
      uuid: newUuid,
      log: (m) => console.log(m),
    });
    if (n > 0) (await getRecorder()).noteQueued(n);
  });
  chain = run.catch((e: unknown) => console.log(`shortcut drain: ${e instanceof Error ? e.message : String(e)}`));
  return chain as Promise<void>;
}

/** One upload run: parts → outbox → server. Offline it only queues; the duty service asks again when the network is back. */
export async function runRecorderUpload(): Promise<void> {
  await drainShortcut();
  const outbox = await getOutbox();
  outbox.setOnline(await currentlyOnline());
  await outbox.run();
  if (!outbox.snapshot().items.some((i) => i.state === 'queued' || i.state === 'uploading')) shortcutNative?.uploadsDone();
}

/** Before signing out: stop a running recording and bring its parts onto the outbox, so nothing is left uncounted. */
export async function settleRecorder(): Promise<void> {
  if (!recorderEngine) return;
  if (recorderEngine.isRecording()) {
    await recorderEngine.stop().catch(() => undefined);
    for (let i = 0; i < 50 && recorderEngine.isRecording(); i++) await new Promise((r) => setTimeout(r, 100));
    await (await getRecorder()).idle();
  }
  await drainShortcut();
}

export async function clearShortcut(): Promise<void> {
  await shortcutNative?.clear().catch(() => undefined);
}
