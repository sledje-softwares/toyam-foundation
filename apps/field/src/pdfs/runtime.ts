// App-wide PDF request queue (thin wiring, untested). request_compiled_pdf runs with the signed-in operator's JWT
// (rule 4); requests are not sent in drain mode and are wiped at sign-out.
import 'react-native-get-random-values';
import { openDatabaseAsync } from 'expo-sqlite';
import { supabase } from '../lib/supabase';
import { currentlyOnline, watchConnectivity } from '../outbox/netinfo';
import { newUuid } from '../outbox/runtime';
import { PdfQueue } from './queue';
import { pdfServer } from './server';
import { openSqlitePdfStore } from './sqliteStore';

let instance: Promise<PdfQueue> | null = null;

export function getPdfQueue(): Promise<PdfQueue> {
  if (!instance) {
    instance = (async () => {
      const store = await openSqlitePdfStore(() => openDatabaseAsync('pdfs.db'));
      const q = new PdfQueue({ store, server: pdfServer(supabase), uuid: newUuid, log: (m) => console.log(m) });
      await q.init();
      q.setOnline(await currentlyOnline());
      watchConnectivity((online) => q.setOnline(online));
      return q;
    })();
  }
  return instance;
}
