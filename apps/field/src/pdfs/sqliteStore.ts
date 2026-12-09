// expo-sqlite PdfStore (thin adapter, untested): own database file pdfs.db.
import type { SQLiteDatabase } from 'expo-sqlite';
import type { PdfStore } from './store';
import type { PendingPdf } from './types';

export async function openSqlitePdfStore(open: () => Promise<SQLiteDatabase>): Promise<PdfStore> {
  const db = await open();
  await db.execAsync(`
    pragma journal_mode = wal;
    create table if not exists pdf_requests (
      client_request_id text primary key not null,
      case_id text not null,
      created_at text not null,
      data text not null
    );
  `);
  return {
    async load() {
      const rows = await db.getAllAsync<{ data: string }>('select data from pdf_requests order by created_at');
      return rows.map((r) => JSON.parse(r.data) as PendingPdf);
    },
    async put(p) {
      await db.runAsync('insert or replace into pdf_requests (client_request_id, case_id, created_at, data) values (?, ?, ?, ?)',
        [p.client_request_id, p.case_id, p.created_at, JSON.stringify(p)]);
    },
    async remove(id) {
      await db.runAsync('delete from pdf_requests where client_request_id = ?', [id]);
    },
    async clear() {
      await db.execAsync('delete from pdf_requests;');
    },
  };
}
