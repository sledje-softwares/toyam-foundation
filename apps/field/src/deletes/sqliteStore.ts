// expo-sqlite DeleteStore (thin adapter, untested). Own database file (deletes.db) and connection, so the outbox's
// and the comment queue's transactions are never shared with or blocked by delete writes.
import type { SQLiteDatabase } from 'expo-sqlite';
import type { DeleteStore } from './store';
import type { PendingDelete } from './types';

export async function openSqliteDeleteStore(open: () => Promise<SQLiteDatabase>): Promise<DeleteStore> {
  const db = await open();
  await db.execAsync(`
    pragma journal_mode = wal;
    create table if not exists outbox_deletes (
      client_request_id text primary key not null,
      case_id text not null,
      evidence_id text not null,
      state text not null,
      created_at text not null,
      data text not null
    );
  `);
  return {
    async load() {
      const rows = await db.getAllAsync<{ data: string }>('select data from outbox_deletes order by created_at');
      return rows.map((r) => JSON.parse(r.data) as PendingDelete);
    },
    async put(d) {
      await db.runAsync(
        'insert or replace into outbox_deletes (client_request_id, case_id, evidence_id, state, created_at, data) values (?, ?, ?, ?, ?, ?)',
        [d.client_request_id, d.case_id, d.evidence_id, d.state, d.created_at, JSON.stringify(d)],
      );
    },
    async remove(id) {
      await db.runAsync('delete from outbox_deletes where client_request_id = ?', [id]);
    },
    async clear() {
      await db.execAsync('delete from outbox_deletes;');
    },
  };
}
