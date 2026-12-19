// App-wide D86 instances (thin wiring, untested): the retained recordings, the crop queue and the player.
// set_recording_crops runs with the signed-in operator's JWT (rule 4); crop saves are not sent in drain mode (no
// field-drain call) and, like the kept parts, are wiped at sign-out.
import 'react-native-get-random-values';
import { openDatabaseAsync } from 'expo-sqlite';
import { fetchFileLink } from '../cache/fetch';
import { supabase } from '../lib/supabase';
import { currentlyOnline, watchConnectivity } from '../outbox/netinfo';
import { getOutbox, newUuid } from '../outbox/runtime';
import { isPending } from '../outbox/types';
import { grabStill, removeStill } from '../media/native';
import { SequencePlayer } from './player';
import { playerEngine } from './playerNative';
import { CropQueue } from './queue';
import { cropServer } from './server';
import { openSqliteCropStore } from './sqliteStore';
import { StillFrames } from './stills';

export { getRetained } from './retainedRuntime';

let crops: Promise<CropQueue> | null = null;
let player: SequencePlayer | null = null;
let stills: StillFrames | null = null;

export function getCropQueue(): Promise<CropQueue> {
  if (!crops) {
    crops = (async () => {
      const store = await openSqliteCropStore(() => openDatabaseAsync('crops.db'));
      const outbox = await getOutbox();
      // parts of the recording still on the phone (queued, uploading, held): the save waits for them
      const partsPending = (rid: string) =>
        outbox.snapshot().items.some((i) => isPending(i) && i.files.some((f) => f.recording?.id === rid));
      const q = new CropQueue({ store, server: cropServer(supabase), uuid: newUuid, partsPending, log: (m) => console.log(m) });
      await q.init();
      q.setOnline(await currentlyOnline());
      watchConnectivity((online) => q.setOnline(online));
      // a stored part may be the last one a waiting save needs
      outbox.subscribe(() => { void q.partsChanged(); });
      return q;
    })();
  }
  return crops;
}

/** Null when this app build has no player (module missing). */
export function getPlayer(): SequencePlayer | null {
  if (!playerEngine) return null;
  if (!player) player = new SequencePlayer({ engine: playerEngine, link: fetchFileLink });
  return player;
}

/** Still frames of videos (player picture, crop edges); null when this build cannot make frames. */
export function getStills(): StillFrames | null {
  if (!grabStill) return null;
  if (!stills) stills = new StillFrames({ grab: grabStill, link: fetchFileLink, remove: removeStill });
  return stills;
}
