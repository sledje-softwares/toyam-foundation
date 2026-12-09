import { describe, expect, it } from 'vitest';
import type { CommentSnapshot } from '../comments/queue';
import type { Msg } from '../cache/caseCache';
import type { PendingDelete } from '../deletes/types';
import type { OutboxItem } from '../outbox/types';
import { mergeThread, mergeThreadWithHidden, type MergeInput, type ServerFile, type ThreadFile } from '../thread/model';
import {
  canDeleteFile, DELETED_VIEWER_NOTE, deleteConfirm, deletedList, deletedRowLabel, deletedSnack, deleteRefusedText, fileTypeWord,
  newlyDoneDeletes, serverDeletedIds, shortDateTime,
} from './fileDelete';
import { fileInfoView } from './fileInfo';

const ME = 'u-me';
const NOW = new Date('2026-12-08T10:00:00Z');
const tf = (over: Partial<ThreadFile> = {}): ThreadFile => ({
  key: 'k', sha256: 'k', evidenceId: 'e1', kind: 'image', name: 'a.jpg', sizeBytes: 1, mime: 'image/jpeg', local: null, copies: [],
  state: null, progress: null, labels: [], comments: [], processing: 'done', frame: false, durationMs: null, compressing: null, location: null, capturedBy: ME, ...over,
});
const sfile = (id: string, messageId: string, over: Partial<ServerFile> = {}): ServerFile => ({
  id, message_id: messageId, evidence_type: 'photo', mime_type: 'image/jpeg', size_bytes: 1, original_filename: id + '.jpg', sha256: 'sha-' + id,
  copies: [512], processing: 'done', captured_by: ME, created_at: '2026-12-05T08:32:00Z', deleted_at: null, ...over,
});
const msg = (id: string, over: Partial<Msg> = {}): Msg => ({
  id, kind: 'media', body: null, sender_id: ME, created_at: '2026-12-05T08:32:00Z', withdrawn_at: null, client_message_id: null, ...over,
});
const pend = (evidence_id: string, over: Partial<PendingDelete> = {}): PendingDelete => ({
  client_request_id: 'r-' + evidence_id, case_id: 'c1', evidence_id, created_at: '2026-12-08T03:45:00Z', state: 'queued', attempts: 0,
  last_attempt_at: null, last_error: null, refused_code: null, deleted_at: null, done_at: null, ...over,
});
const base = (over: Partial<MergeInput> = {}): MergeInput => ({
  server: [], files: [], outbox: [], me: ME, staffLastReadAt: null, send: { online: true, paused: false, next_retry_at: null }, now: NOW, ...over,
});
const snap: CommentSnapshot = { comments: [], online: true, paused: false, next_retry_at: null };

describe('who may delete, and the words', () => {
  it('own sent files only: not outbox items, not office files, not without a session', () => {
    expect(canDeleteFile(tf(), ME)).toBe(true);
    expect(canDeleteFile(tf({ capturedBy: 'office' }), ME)).toBe(false);
    expect(canDeleteFile(tf({ capturedBy: undefined }), ME)).toBe(false); // old cache: not known
    expect(canDeleteFile(tf({ evidenceId: null }), ME)).toBe(false);
    expect(canDeleteFile(tf({ state: 'sent' }), ME)).toBe(false);
    expect(canDeleteFile(tf(), null)).toBe(false);
  });
  it('type word, confirm, snackbars, refusals', () => {
    expect(fileTypeWord(tf())).toBe('photo');
    expect(fileTypeWord(tf({ kind: 'video' }))).toBe('video');
    expect(fileTypeWord(tf({ kind: 'audio' }))).toBe('voice note');
    expect(fileTypeWord(tf({ kind: 'document', mime: 'application/pdf' }))).toBe('document');
    expect(fileTypeWord(tf({ kind: 'document', mime: null }))).toBe('file');
    expect(deleteConfirm(tf())).toEqual({
      title: 'Delete this photo?',
      body: 'It will be removed from the case for you and the office. The office keeps a copy and can put it back if needed.',
      confirm: 'Delete', cancel: 'Cancel',
    });
    expect(deleteConfirm(tf({ kind: 'audio' })).title).toBe('Delete this voice note?');
    expect(deletedSnack(tf(), true)).toBe('Photo deleted · the office can restore it');
    expect(deletedSnack(tf({ kind: 'video' }), false)).toBe('Video deleted · will sync when online');
    expect(deleteRefusedText('55000')).toContain('withdrawn');
    expect(deleteRefusedText('P0002')).toContain('back in the case');
    expect(deleteRefusedText(null)).toBe('The file could not be deleted. It is back in the case.');
    expect(shortDateTime('2026-12-05T08:32:00Z')).toBe('5 Dec, 14:02');
    expect(shortDateTime(null)).toBe('');
    expect(deletedRowLabel(0)).toBeNull();
    expect(deletedRowLabel(2)).toBe('Deleted by me · 2');
  });
  it('info panel: Delete as the last row on own files; read-only for a deleted file', () => {
    expect(fileInfoView(tf(), snap, ME, NOW).canDelete).toBe(true);
    expect(fileInfoView(tf({ capturedBy: 'office' }), snap, ME, NOW).canDelete).toBe(false);
    const ro = fileInfoView(tf(), snap, ME, NOW, 'deleted');
    expect([ro.canDelete, ro.canComment, ro.cannotCommentText]).toEqual([false, false, DELETED_VIEWER_NOTE]);
  });
});

describe('thread without deleted files (mergeThread)', () => {
  it('a file read with deleted_at or deleted on the phone leaves its message; the others stay', () => {
    const files = [sfile('e1', 'm1'), sfile('e2', 'm1', { deleted_at: '2026-12-08T03:45:00Z' }), sfile('e3', 'm1')];
    const rows = mergeThread(base({ server: [msg('m1')], files, deleted: new Set(['e3']) }));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.images.map((f) => f.evidenceId)).toEqual(['e1']);
    expect(rows[0]!.fileCount).toBe(1);
  });
  it('a message left with no file and no text is hidden (its client id reported); one with text stays', () => {
    const r = mergeThreadWithHidden(base({
      server: [msg('m1', { client_message_id: 'cm1' }), msg('m2', { body: 'Front of the car', created_at: '2026-12-05T08:33:00Z' })],
      files: [sfile('e1', 'm1', { deleted_at: '2026-12-08T03:45:00Z' }), sfile('e2', 'm2')],
      deleted: new Set(['e2']),
    }));
    expect(r.rows.map((x) => [x.messageId, x.text, x.fileCount])).toEqual([['m2', 'Front of the car', 0]]);
    expect(r.hidden).toEqual(['cm1']);
  });
  it('a message the phone still knows does not bring the deleted file back from its outbox copy', () => {
    const it0 = {
      client_message_id: 'cm1', case_id: 'c1', task_id: 't1', kind: 'media', caption: null, category_code: null, reply_to: null,
      files: [{ id: 'f1', local_path: 'file:///a.jpg', sha256: 'sha-e1', size_bytes: 1, mime_type: 'image/jpeg', ext: 'jpg', evidence_type: 'photo',
        device_captured_at: null, gps: null, capture_source: 'gallery', original_filename: 'a.jpg', checklist_item_id: null, storage_path: 'p', bytes_sent: 1 }],
      state: 'stored', created_at: '2026-12-05T08:31:00Z', attempts: 1, last_attempt_at: null, last_error: null, held_reason: null,
      message_id: 'm1', stored_at: '2026-12-05T08:32:00Z', split_from: null,
    } as unknown as OutboxItem;
    const r = mergeThreadWithHidden(base({
      server: [msg('m1', { client_message_id: 'cm1' })], files: [sfile('e1', 'm1')], outbox: [it0], deleted: new Set(['e1']),
    }));
    expect(r.rows).toEqual([]);
    expect(r.hidden).toEqual(['cm1']);
  });
  it('nothing deleted: unchanged, nothing hidden; a media message whose files were all duplicates still shows', () => {
    const r = mergeThreadWithHidden(base({ server: [msg('m1')], files: [sfile('e1', 'm1')] }));
    expect(r.rows[0]!.fileCount).toBe(1);
    expect(r.hidden).toEqual([]);
    expect(mergeThread(base({ server: [msg('m9')] }))).toHaveLength(1);
  });
});

describe('Deleted by me', () => {
  it('server-deleted and phone-deleted own files, newest delete first, waiting while only on the phone', () => {
    const files = [
      sfile('e1', 'm1', { deleted_at: '2026-12-07T03:45:00Z' }),
      sfile('e2', 'm1'),
      sfile('e3', 'm1', { evidence_type: 'audio', mime_type: 'audio/m4a' }),
      sfile('e4', 'm1', { deleted_at: '2026-12-07T03:45:00Z', captured_by: 'someone-else' }),
    ];
    const rows = deletedList(files, ME, [pend('e3'), pend('e2', { state: 'refused' }), pend('e1', { case_id: 'c2' })], 'c1');
    expect(rows.map((r) => [r.evidenceId, r.title, r.deleted, r.waiting])).toEqual([
      ['e3', 'Voice note · sent 5 Dec, 14:02', 'Deleted 8 Dec, 09:15', true],
      ['e1', 'Photo · sent 5 Dec, 14:02', 'Deleted 7 Dec, 09:15', false],
    ]);
    expect(deletedList(files, null, [], 'c1')).toEqual([]);
  });
  it('server ids for the queue, and a done delete triggers one refetch', () => {
    expect(serverDeletedIds([sfile('a', 'm', { deleted_at: 't' }), sfile('b', 'm')])).toEqual(new Set(['a']));
    const done = [pend('e1', { state: 'done' })];
    const first = newlyDoneDeletes(new Set(), done, 'c1');
    expect(first).toEqual(['r-e1']);
    expect(newlyDoneDeletes(new Set(first), done, 'c1')).toBeNull();
    expect(newlyDoneDeletes(new Set(), done, 'c2')).toBeNull();
  });
});
