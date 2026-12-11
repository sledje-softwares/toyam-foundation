// expo-file-system IO for the retained recordings (thin adapter, untested). Own folder next to the outbox sandbox;
// the index is one small JSON file in it.
import * as FS from 'expo-file-system/legacy';
import type { RetainedIo, RetainedPart } from './retained';

export const RECORDINGS_DIR = `${FS.documentDirectory ?? ''}recordings/`;
const INDEX = `${RECORDINGS_DIR}index.json`;

export const retainedIo: RetainedIo = {
  async move(from, name) {
    await FS.makeDirectoryAsync(RECORDINGS_DIR, { intermediates: true }).catch(() => {});
    const to = `${RECORDINGS_DIR}${name}`;
    await FS.moveAsync({ from, to });
    return to;
  },
  async remove(uri) {
    if (!uri.startsWith(RECORDINGS_DIR)) return; // never touch files outside the recordings folder
    await FS.deleteAsync(uri, { idempotent: true });
  },
  freeBytes: () => FS.getFreeDiskStorageAsync(),
  async load() {
    const info = await FS.getInfoAsync(INDEX);
    if (!info.exists) return [];
    const parsed = JSON.parse(await FS.readAsStringAsync(INDEX)) as unknown;
    return Array.isArray(parsed) ? (parsed as RetainedPart[]).filter((p) => p && typeof p.local_path === 'string' && typeof p.recording_id === 'string') : [];
  },
  async save(parts) {
    await FS.makeDirectoryAsync(RECORDINGS_DIR, { intermediates: true }).catch(() => {});
    await FS.writeAsStringAsync(INDEX, JSON.stringify(parts));
  },
};
