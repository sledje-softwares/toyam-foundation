import { describe, expect, it } from 'vitest';
import type { Msg } from '../cache/caseCache';
import type { OutboxItem } from '../outbox/types';
import { mergeThreadWithHidden, type ServerFile } from '../thread/model';
import { buildRecordings, finalRecordingIds, groupRecordingRows, sendingPartsText, serverStates } from './group';
import { partKey } from './retained';
import type { PendingCrop, RecordingServerState } from './types';

const RID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ME = 'me';
const NOW = new Date('2026-12-10T10:00:00Z');
const SEND = { online: true, paused: false, next_retry_at: null };

const msg = (n: number, over: Partial<Msg> = {}): Msg => ({
  id: `m${n}`, kind: 'media', body: null, sender_id: ME, created_at: `2026-12-10T09:0${n}:00Z`, withdrawn_at: null, client_message_id: `c${n}`, ...over,
});
const part = (n: number, over: Partial<ServerFile> = {}): ServerFile => ({
  id: `e${n}`, message_id: `m${n}`, evidence_type: 'audio', mime_type: 'audio/mp4', size_bytes: 1000, original_filename: `REC_p${n}.m4a`,
  sha256: String(n).padStart(64, 'a'), copies: [], processing: 'done', task_id: 'task-1', capture_source: 'camera', checklist_item_id: null,
  recording_id: RID, recording_part: n, recording_duration_ms: 60_000, cropped_out_at: null, content_erased_at: null, ...over,
});
const pendingPart = (n: number): OutboxItem => ({
  client_message_id: `c${n}`, case_id: 'case-1', task_id: 'task-1', kind: 'media', caption: null, category_code: null, reply_to: null,
  files: [{
    id: `f${n}`, local_path: `file:///outbox/p${n}.m4a`, sha256: String(n).padStart(64, 'a'), size_bytes: 1000, mime_type: 'audio/mp4', ext: 'm4a',
    evidence_type: 'audio', device_captured_at: '', gps: null, capture_source: 'camera', original_filename: `REC_p${n}.m4a`, checklist_item_id: null,
    storage_path: null, bytes_sent: 0, recording: { id: RID, part: n, duration_ms: 30_000 },
  }],
  state: 'queued', created_at: `2026-12-10T09:5${n}:00Z`, attempts: 0, last_attempt_at: null, last_error: null, held_reason: null,
  message_id: null, stored_at: null, split_from: null,
});

function thread(files: ServerFile[], msgs: Msg[], outbox: OutboxItem[] = [], states: RecordingServerState[] = [], saves: PendingCrop[] = [], retained = new Map<string, string>()) {
  const merged = mergeThreadWithHidden({ server: msgs, files, outbox, me: ME, staffLastReadAt: null, send: SEND, now: NOW });
  const views = buildRecordings({ files, outbox, states, saves, retained });
  return { rows: groupRecordingRows(merged.rows, views), views, hidden: merged.hidden };
}

describe('one row per recording', () => {
  it('groups the part rows into one row at the first part, keeping other rows in place', () => {
    const office = msg(2, { id: 'o', kind: 'text', body: 'ok', sender_id: 'office', client_message_id: null, created_at: '2026-12-10T09:02:30Z' });
    const { rows } = thread([part(1), part(2), part(3)], [msg(1), msg(2), office, msg(3)]);
    expect(rows.map((r) => r.key)).toEqual([`rec:${RID}`, 'o']);
    const v = rows[0]!.recording!;
    expect(v.parts.map((p) => [p.part, p.start_ms])).toEqual([[1, 0], [2, 60_000], [3, 120_000]]);
    expect(v.total_ms).toBe(180_000);
    expect(v.complete).toBe(true);
    expect(rows[0]!.others).toHaveLength(3);
    expect(rows[0]!.tick).toBe('processed');
  });

  it('parts still on the phone: "Sending k of n parts", local files to play', () => {
    const { rows } = thread([part(1)], [msg(1)], [pendingPart(2)]);
    expect(rows).toHaveLength(1);
    const v = rows[0]!.recording!;
    expect(v.sending).toEqual({ stored: 1, total: 2 });
    expect(rows[0]!.label).toBe(sendingPartsText({ stored: 1, total: 2 }));
    expect(rows[0]!.label).toBe('Sending 2 of 2 parts');
    expect(v.parts[1]).toMatchObject({ onPhone: true, local: 'file:///outbox/p2.m4a', evidence_id: null });
  });

  it('stored parts play from the retained copy', () => {
    const retained = new Map([[partKey(RID, 1), 'file:///recordings/p1.m4a']]);
    const { views } = thread([part(1)], [msg(1)], [], [], [], retained);
    expect(views.get(RID)!.parts[0]!.local).toBe('file:///recordings/p1.m4a');
  });

  it('parts the server hides after a crop save leave the thread (and their delivery is confirmed); the timeline keeps them', () => {
    const states = serverStates(
      [{ recording_id: RID, crops: [{ start_ms: 0, end_ms: 30_000, name: 'Driver', checklist_item_id: null }], client_crop_id: 'k1', created_at: '2026-12-10T09:30:00Z', seq: 4 }],
      [{ recording_id: RID, status: 'waiting', due_at: '2026-12-12T09:30:00Z' }],
    );
    const { rows, hidden } = thread([part(1), part(2, { cropped_out_at: '2026-12-10T09:30:00Z' })], [msg(1), msg(2)], [], states);
    expect(hidden).toEqual(['c2']);
    expect(rows).toHaveLength(1);
    const v = rows[0]!.recording!;
    expect(v.crops).toEqual([{ start_ms: 0, end_ms: 30_000, name: 'Driver', checklist_item_id: null }]);
    expect(v.cropSource).toBe('server');
    expect(v.due_at).toBe('2026-12-12T09:30:00Z');
    expect(v.total_ms).toBe(120_000);
    expect(v.parts[1]!.hidden).toBe(true);
  });

  it("a save on the phone shows over the server's until it is read back", () => {
    const save: PendingCrop = {
      client_crop_id: 'k2', case_id: 'case-1', task_id: 'task-1', recording_id: RID, crops: [{ start_ms: 1_000, end_ms: 9_000, name: null, checklist_item_id: null }],
      created_at: '2026-12-10T09:40:00Z', state: 'queued', attempts: 0, last_attempt_at: null, last_error: null, held_text: null, crop_id: null, due_at: null, sent_at: null,
    };
    const st: RecordingServerState = { recording_id: RID, crops: [{ start_ms: 0, end_ms: 5_000, name: null, checklist_item_id: null }], client_crop_id: 'k1', saved_at: null, job_status: 'waiting', due_at: 'd' };
    let v = thread([part(1)], [msg(1)], [], [st], [save]).views.get(RID)!;
    expect([v.cropSource, v.crops![0]!.start_ms, v.save?.client_crop_id]).toEqual(['phone', 1_000, 'k2']);
    v = thread([part(1)], [msg(1)], [], [{ ...st, client_crop_id: 'k2' }], [save]).views.get(RID)!;
    expect([v.cropSource, v.save]).toEqual(['server', null]);
    v = thread([part(1)], [msg(1)], [], [st], [{ ...save, state: 'held', held_text: 'Not saved' }]).views.get(RID)!;
    expect([v.cropSource, v.save?.state]).toEqual(['server', 'held']);
  });

  it('cut files replace the recording: its row goes, the crop files stay as normal rows; kept parts can go', () => {
    const cut = part(9, { id: 'cut1', message_id: 'm9', capture_source: 'recording_cut', recording_part: 1, recording_duration_ms: 30_000 });
    const files = [part(1, { cropped_out_at: 'x', content_erased_at: 'x' }), part(2, { cropped_out_at: 'x', content_erased_at: 'x' }), cut];
    const st: RecordingServerState = { recording_id: RID, crops: null, client_crop_id: null, saved_at: null, job_status: 'done', due_at: null };
    const { rows, views } = thread(files, [msg(1), msg(2), msg(9)], [], [st]);
    expect(rows.map((r) => r.key)).toEqual(['c9']);
    expect(rows[0]!.recording).toBeUndefined();
    expect(views.get(RID)).toMatchObject({ final: true, replaced: true, parts: [] });
    expect([...finalRecordingIds(views, [st])]).toEqual([RID]);
  });

  it('while the cut job runs the crops are final but the row stays', () => {
    const st: RecordingServerState = { recording_id: RID, crops: [{ start_ms: 0, end_ms: 5_000, name: null, checklist_item_id: null }], client_crop_id: 'k', saved_at: null, job_status: 'running', due_at: null };
    const { rows } = thread([part(1)], [msg(1)], [], [st]);
    expect(rows[0]!.recording).toMatchObject({ final: true, replaced: false });
  });

  it('a gap in part numbers is incomplete; rows of other files are untouched', () => {
    const { rows, views } = thread([part(1), part(3), { ...part(4), recording_id: null, recording_part: null, id: 'photo', evidence_type: 'photo' }], [msg(1), msg(3), msg(4)]);
    expect(views.get(RID)!.complete).toBe(false);
    expect(rows.map((r) => r.key)).toEqual([`rec:${RID}`, 'c4']);
  });
});
