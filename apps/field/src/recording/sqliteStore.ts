// expo-sqlite CropStore (thin adapter, untested). Own database file (crops.db), like comments.db / pdfs.db, so the
// outbox's transactions are never blocked by crop writes.
import type { SQLiteDatabase } from 'expo-sqlite';
import type { CropStore } from './store';
import type { PendingCrop } from './types';

export async function openSqliteCropStore(open: () => Promise<SQLiteDatabase>): Promise<CropStore> {
  const db = await open();
  await db.execAsync(`
    pragma journal_mode = wal;
    create table if not exists outbox_crops (
      client_crop_id text primary key not null,
      recording_id text not null,
      state text not null,
      created_at text not null,
      data text not null
    );
  `);
  return {
    async load() {
      const rows = await db.getAllAsync<{ data: string }>('select data from outbox_crops order by created_at');
      return rows.map((r) => JSON.parse(r.data) as PendingCrop);
    },
    async put(c) {
      await db.runAsync(
        'insert or replace into outbox_crops (client_crop_id, recording_id, state, created_at, data) values (?, ?, ?, ?, ?)',
        [c.client_crop_id, c.recording_id, c.state, c.created_at, JSON.stringify(c)],
      );
    },
    async remove(id) {
      await db.runAsync('delete from outbox_crops where client_crop_id = ?', [id]);
    },
    async clear() {
      await db.execAsync('delete from outbox_crops;');
    },
  };
}
