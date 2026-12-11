// App-wide outbox instance (thin wiring, untested). The UI uses getOutbox() / useOutbox().
import 'react-native-get-random-values';
import { openDatabaseAsync } from 'expo-sqlite';
import { supabase } from '../lib/supabase';
import { currentlyOnline, watchConnectivity } from './netinfo';
import { Outbox } from './outbox';
import { uuidV4 } from './sha256';
import { signedInServer } from './signedInServer';
import { openSqliteStore } from './sqliteStore';
import { fileTransport, freeDiskBytes, removeSandboxFile } from './transport';
import { makeCopies } from '../capture/copies';
import { copyEngine } from '../capture/copiesNative';
import { lookupPlace } from '../capture/placeNative';
import { LOW_STORAGE_BLOCK_BYTES, lowStorage } from './selectors';
import { prepareVideo } from '../capture/video';
import { videoEngine } from '../media/native';
import { cachedCategoryName } from '../capture/useCaptureContext';
import { readPhoto } from '../ocr/read';
import { ocrEngine } from '../ocr/native';
import { seedFile } from '../thread/fileStore';
import { cacheKey, copyVariant } from '../thread/sources';
import { getRetained } from '../recording/retainedRuntime';

export const randomBytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
export const newUuid = (): string => uuidV4(randomBytes(16));

let instance: Promise<Outbox> | null = null;

/** Opens the store, restores the queue and starts watching connectivity (once per process). */
export function getOutbox(): Promise<Outbox> {
  if (!instance) {
    instance = (async () => {
      const store = await openSqliteStore(() => openDatabaseAsync('outbox.db'));
      const outbox = new Outbox({
        store,
        server: signedInServer(supabase),
        transport: fileTransport,
        deviceId: null, // outbox.setDeviceId() after ensureRegisteredDevice()
        uuid: newUuid,
        removeFile: removeSandboxFile,
        // D51: shrunk copies are a nicety, never at the cost of the low-storage guard
        makeCopies: async (f) => {
          try {
            if (lowStorage(await freeDiskBytes(), 0, 0).level !== 'ok') return [];
          } catch {
            return [];
          }
          const copies = await makeCopies(copyEngine, f, f.id);
          // the thread shows the photo from these copies, before and after the outbox deletes them (gap 6/7)
          for (const c of copies) {
            const variant = copyVariant(c.width);
            if (variant) await seedFile(cacheKey(f.sha256, variant), c.local_path);
          }
          return copies;
        },
        // gap 35: text of the original photo (D73) + a short description, read on the phone (best effort)
        readOcr: async (f, it) => {
          if (!ocrEngine) return null;
          return readPhoto(ocrEngine, f, await cachedCategoryName(it.case_id, it.category_code));
        },
        // D74: compress picked / shared videos and make their poster frame (module toyam-media; none = sent as picked)
        prepareVideo: videoEngine
          ? async (f, attempt, onProgress) => {
              const res = await prepareVideo(videoEngine!, f, f.id, { attempt, reserveBytes: LOW_STORAGE_BLOCK_BYTES, nowMs: Date.now(), onProgress });
              // the thread shows the video's frame as a tile from this cache slot (same as a photo's 512 px copy)
              if (res.kind === 'ready' && res.frame) await seedFile(cacheKey(res.upload.sha256, 'w512'), res.frame.local_path);
              return res;
            }
          : undefined,
        // D79: place name of a file's GPS when the lookup at capture missed (offline); Android Geocoder
        lookupPlace,
        // D86: recorded parts stay on the phone while their task is open (src/recording/retained)
        retainFile: async (it, f) => (await getRetained()).retain(it, f),
        log: (m) => console.log(m),
      });
      await outbox.init();
      outbox.setOnline(await currentlyOnline());
      watchConnectivity((online) => outbox.setOnline(online));
      return outbox;
    })();
  }
  return instance;
}
