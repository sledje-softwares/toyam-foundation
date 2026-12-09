// App-wide delete queue (thin wiring, untested). delete_own_evidence runs with the signed-in operator's JWT (rule 4);
// deletes are not sent in drain mode (field-drain has no delete call) and are wiped at sign-out (the files then
// simply stay in the case).
import 'react-native-get-random-values';
import { openDatabaseAsync } from 'expo-sqlite';
import { supabase } from '../lib/supabase';
import { currentlyOnline, watchConnectivity } from '../outbox/netinfo';
import { newUuid } from '../outbox/runtime';
import { DeleteQueue } from './queue';
import { deleteServer } from './server';
import { openSqliteDeleteStore } from './sqliteStore';

let instance: Promise<DeleteQueue> | null = null;

export function getDeleteQueue(): Promise<DeleteQueue> {
  if (!instance) {
    instance = (async () => {
      const store = await openSqliteDeleteStore(() => openDatabaseAsync('deletes.db'));
      const q = new DeleteQueue({ store, server: deleteServer(supabase), uuid: newUuid, log: (m) => console.log(m) });
      await q.init();
      q.setOnline(await currentlyOnline());
      watchConnectivity((online) => q.setOnline(online));
      return q;
    })();
  }
  return instance;
}
