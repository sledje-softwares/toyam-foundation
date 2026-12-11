// D86: recorded parts carry their recording through the outbox to post_thread_message, and stay on the phone after
// upload when the retained store takes them (else they are deleted like any file).
import { describe, expect, it } from 'vitest';
import { item, newFile, setup } from './fakes.test-helpers';
import { recordingKeys, toPostMessage } from './outbox';
import type { OutboxFile, OutboxItem } from './types';

const RID = '3f2b8c1e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const part = (n: number, over: Partial<OutboxFile> = {}) => newFile({
  evidence_type: 'audio', mime_type: 'audio/mp4', ext: 'm4a', gps: null, capture_time_source: 'shutter',
  local_path: `file:///data/outbox/part-${n}.m4a`, recording: { id: RID, part: n, duration_ms: 60_000 }, ...over,
});

describe('recordingKeys', () => {
  it('sends recording_id, recording_part and duration_ms for a well-formed part', () => {
    expect(recordingKeys(part(2) as OutboxFile)).toEqual({ recording_id: RID, recording_part: 2, duration_ms: 60_000 });
  });

  it('rounds the duration and lower-cases the id', () => {
    const f = part(1, { recording: { id: RID.toUpperCase(), part: 1, duration_ms: 59_999.6 } }) as OutboxFile;
    expect(recordingKeys(f)).toEqual({ recording_id: RID, recording_part: 1, duration_ms: 60_000 });
  });

  it('leaves the keys out for other files and for parts the server would refuse (the file still goes, plainly)', () => {
    expect(recordingKeys(newFile() as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { recording: { id: 'sess-1', part: 1, duration_ms: 1 } }) as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { recording: { id: RID, part: 0, duration_ms: 1 } }) as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { recording: { id: RID, part: 1, duration_ms: 0 } }) as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { recording: { id: RID, part: 1, duration_ms: 3_600_001 } }) as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { capture_source: 'gallery' }) as OutboxFile)).toEqual({});
    expect(recordingKeys(part(1, { evidence_type: 'photo' }) as OutboxFile)).toEqual({});
  });

  it('toPostMessage carries them in the item; old items without `recording` post as before', () => {
    const it = { client_message_id: 'c', case_id: 'case-1', task_id: 't', kind: 'media', caption: null, category_code: null, reply_to: null,
      files: [{ ...part(3), id: 'f', storage_path: 'cases/x/a.m4a', bytes_sent: 0 }, { ...newFile(), id: 'g', storage_path: 'cases/x/b.jpg', bytes_sent: 0 }],
      state: 'uploading', created_at: '', attempts: 0, last_attempt_at: null, last_error: null, held_reason: null, message_id: null, stored_at: null, split_from: null,
    } as OutboxItem;
    const m = toPostMessage(it);
    expect(m.items[0]).toMatchObject({ recording_id: RID, recording_part: 3, duration_ms: 60_000, capture_source: 'camera' });
    expect(m.items[1]).not.toHaveProperty('recording_id');
    expect(m.items[1]).not.toHaveProperty('duration_ms');
  });
});

describe('outbox: parts kept after upload', () => {
  it('hands a stored part to retainFile and does not delete it when taken', async () => {
    const offered: string[] = [];
    const { outbox, server, removed } = setup({ retainFile: async (_it, f) => { offered.push(f.local_path); return true; } });
    await outbox.init();
    outbox.setOnline(true);
    await outbox.enqueue(item([part(1)]));
    await outbox.run();
    expect(server.postCalls[0]!.items[0]).toMatchObject({ recording_id: RID, recording_part: 1, duration_ms: 60_000 });
    expect(offered).toEqual(['file:///data/outbox/part-1.m4a']);
    expect(removed).not.toContain('file:///data/outbox/part-1.m4a');
  });

  it('deletes the part when the store says no or throws, and never offers other files', async () => {
    const offered: string[] = [];
    let n = 0;
    const { outbox, removed } = setup({
      retainFile: async (_it, f) => { offered.push(f.local_path); if (++n === 1) return false; throw new Error('disk'); },
    });
    await outbox.init();
    outbox.setOnline(true);
    const photo = newFile();
    await outbox.enqueue(item([part(1)]));
    await outbox.enqueue(item([part(2)]));
    await outbox.enqueue(item([photo]));
    await outbox.run();
    expect(offered).toEqual(['file:///data/outbox/part-1.m4a', 'file:///data/outbox/part-2.m4a']);
    expect(removed).toEqual(expect.arrayContaining(['file:///data/outbox/part-1.m4a', 'file:///data/outbox/part-2.m4a', photo.local_path]));
  });
});
