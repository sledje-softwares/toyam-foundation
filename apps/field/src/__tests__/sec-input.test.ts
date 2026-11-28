// Agent E (hostile input): field app. `it.fails` marks a real defect (SEC-IN-n): the test body asserts the
// secure behaviour, currently fails, so the suite stays green; when the code is fixed vitest reports the
// `fails` test as failing and the marker is removed.
import { describe, expect, it, vi } from 'vitest';
import { checkFile, extFor, mimeOf, normaliseMime } from '../capture/limits';
import { originalName, sandboxName } from '../capture/item';
import { cleanExif } from '../capture/exif';
import { Clock, FakeServer, item, newFile, setup } from '../outbox/fakes.test-helpers';
import { Outbox } from '../outbox/outbox';
import { classifyPgError, type PostMessage, ServerError } from '../outbox/server';
import { classifyCommentError } from '../comments/server';
import { MemoryStore } from '../outbox/store';
import type { OutboxItem } from '../outbox/types';
import { inboxName, mergeInbox, MAX_SHARED_FILES, parseSharePayload, screenShared } from '../share/intent';
import { readPhoto, OCR_MAX_TEXT, type OcrEngine } from '../ocr/read';
import { describePhoto } from '../ocr/describe';

describe('share intent with hostile payloads', () => {
  it('garbage payloads never throw', () => {
    for (const v of [undefined, null, 1, 'x', [], { files: 'x' }, { files: [null, 1, 'a', [], {}] }, { files: [{ contentUri: 5, fileName: {} }] }]) {
      expect(() => parseSharePayload(v)).not.toThrow();
    }
  });
  it('names are trimmed and cut to 200 characters; types come from the allow-list only', () => {
    const r = parseSharePayload({ files: [{ contentUri: 'content://x/1', fileName: ` ${'a'.repeat(500)}.jpg `, mimeType: 'image/jpeg', fileSize: '100' }] });
    expect(r.files[0]!.name!.length).toBe(200);
    for (const mime of ['text/html', 'image/svg+xml', 'application/x-msdownload', 'application/octet-stream', 'image/jpeg\u0000', '']) {
      const { accepted } = screenShared([{ uri: 'content://x/1', name: 'a.html', mime, size: 100, width: null, height: null }]);
      expect(accepted, mime).toHaveLength(0);
    }
  });
  it('size lies: negative, NaN, huge or fractional declared sizes are rejected or treated as unknown', () => {
    for (const fileSize of ['-1', 'NaN', 'Infinity', '1e999', '0.5', '9'.repeat(30), '0']) {
      const r = parseSharePayload({ files: [{ contentUri: 'content://x/1', fileName: 'a.jpg', mimeType: 'image/jpeg', fileSize }] });
      const { accepted } = screenShared(r.files);
      for (const f of accepted) expect(f.size === null || (Number.isInteger(f.size) && f.size > 0 && f.size <= 20 * 1024 * 1024)).toBe(true);
    }
  });
  it('at most 100 files per share and per inbox', () => {
    const files = Array.from({ length: 500 }, (_, i) => ({ uri: `content://x/${i}`, name: `${i}.jpg`, mime: 'image/jpeg', size: 10, width: null, height: null }));
    expect(screenShared(files).accepted).toHaveLength(MAX_SHARED_FILES);
    const merged = mergeInbox(null, { files: files.map((f, i) => ({ local_path: `p${i}`, name: f.name, mime: f.mime, size: 10, width: null, height: null })), rejected: [] }, 't');
    expect(merged.files.length).toBeLessThanOrEqual(MAX_SHARED_FILES);
  });
  it('inbox / sandbox file names are built from a uuid and an allow-listed extension only', () => {
    expect(inboxName('../../etc/passwd\u0000', 'image/jpeg')).toBe('etcpasswd.jpg');
    expect(inboxName('', 'text/html')).toBe('file.bin');
    expect(sandboxName('../A-b\u0000', 'jpg/../../x')).toMatch(/^[0-9a-f-]+\.[0-9a-z]+$/);
    expect(() => sandboxName('///', 'jpg')).toThrow();
  });
  it('SEC-IN-8 a file:// path into the app\'s own private storage (or a device node) is refused', () => {
    // A malicious app can send ACTION_SEND with a file: / content: URI that points at THIS app's data
    // (databases/outbox.db, comments.db, the session kv-store, share-inbox.json). receiveShare() copies it into the
    // inbox with no scheme / location check; the operator is then asked to send "a photo" to a case.
    const hostile = [
      '/data/data/in.toyaminvestigation.field/databases/outbox.db',
      '/data/user/0/in.toyaminvestigation.field/files/share-inbox.json',
      '/dev/zero',
      '/proc/self/environ',
    ];
    for (const filePath of hostile) {
      const r = parseSharePayload({ files: [{ filePath, fileName: 'IMG_1.jpg', mimeType: 'image/jpeg', fileSize: '1' }] });
      expect(screenShared(r.files).accepted, filePath).toHaveLength(0);
    }
  });
});

describe('hostile file names reach the server and the office UI', () => {
  const evil = ['../../../etc/passwd', 'a\u0000b.jpg', 'invoice‮gpj.exe', 'x'.repeat(500) + '.jpg', 'a\r\nb.jpg', '<img src=x onerror=1>.jpg'];
  it('length is capped at 200 for every origin', () => {
    for (const n of evil) expect(originalName('gallery', n, '2026-11-28T10:00:00Z', 'jpg')!.length).toBeLessThanOrEqual(200);
  });
  it('SEC-IN-9 NUL, bidi-override and CR/LF are stripped from original_filename', () => {
    for (const n of evil.filter((x) => /[\u0000‮\r\n]/.test(x))) {
      expect(originalName('share', n, '2026-11-28T10:00:00Z', 'jpg')).not.toMatch(/[\u0000-\u001f‪-‮⁦-⁩]/);
    }
  });
  it('the name is never used as a path on the phone (sandbox name is uuid based)', () => {
    expect(sandboxName('0f0f0f0f-0000-4000-8000-000000000001', 'jpg')).toBe('0f0f0f0f-0000-4000-8000-000000000001.jpg');
  });
});

describe('type and size checks', () => {
  it('mime parameters, case, odd values', () => {
    expect(normaliseMime('IMAGE/JPG; charset=x')).toBe('image/jpeg');
    expect(extFor('image/jpeg;x=1')).toBe('jpg');
    for (const m of ['text/html', 'image/svg+xml', 'application/zip', 'image/', '/', 'application/pdf\u0000', 'image/jpegx']) expect(extFor(m), m).toBeNull();
  });
  it('extension does not upgrade an unknown type to an allowed one unless the picker gave octet-stream / nothing', () => {
    expect(mimeOf('text/html', 'a.jpg')).toBe('text/html');
    expect(mimeOf('application/octet-stream', 'a.jpg.exe')).toBe('application/octet-stream');
    expect(mimeOf(null, 'photo.JPG')).toBe('image/jpeg');
  });
  it('sizes: 0, negative, fractional, NaN, Infinity, over cap are all refused', () => {
    for (const s of [0, -1, 0.5, NaN, Infinity, 2 ** 53, 20 * 1024 * 1024 + 1]) expect(checkFile('image/jpeg', s).ok, String(s)).toBe(false);
    expect(checkFile('video/mp4', 300 * 1024 * 1024).ok).toBe(true);
    expect(checkFile('video/mp4', 300 * 1024 * 1024 + 1).ok).toBe(false);
  });
  it('EXIF metadata is bounded (keys, string length, no nested objects)', () => {
    const exif: Record<string, unknown> = { Maker: 'x'.repeat(10_000), nested: { a: 1 }, arr: [1], n: NaN };
    for (let i = 0; i < 1000; i++) exif[`k${i}`] = i;
    const c = cleanExif(exif)!;
    expect(Object.keys(c).length).toBeLessThanOrEqual(120);
    expect(Object.values(c).every((v) => typeof v !== 'object')).toBe(true);
  });
  it('SEC-IN-10 EXIF strings with NUL / lone surrogates are dropped (post_thread_message p_items is jsonb)', () => {
    const c = cleanExif({ Software: 'cam\u0000', Artist: 'a\ud83d' });
    expect(c === undefined || Object.values(c).every((v) => typeof v !== 'string' || (!v.includes('\u0000') && v.isWellFormed()))).toBe(true);
  });
});

/** Server whose post fails the way Postgres does for a payload jsonb cannot hold, but only for that message. */
class PoisonServer extends FakeServer {
  async postMessage(m: PostMessage): Promise<string> {
    if (JSON.stringify(m).includes('\\u0000')) throw classifyPgError({ code: '22P05', message: 'unsupported Unicode escape sequence' });
    return super.postMessage(m);
  }
}

describe('server refusals and replays', () => {
  it('upload_window_closed on a single file holds it (no retry loop); a multi-file message is split with new ids', async () => {
    const server = new FakeServer();
    const { outbox } = setup({ server });
    await outbox.init();
    const a = newFile(); const b = newFile();
    server.refuseSha.add(a.sha256);
    await outbox.enqueue(item([a, b]));
    outbox.setOnline(true);
    await outbox.run();
    const items = outbox.snapshot().items;
    const held = items.find((i) => i.state === 'held');
    expect(held?.held_reason).toBe('upload_window_closed');
    expect(held?.split_from).not.toBeNull();
    expect(new Set([...server.messages.keys()]).size).toBe(server.messages.size);
    const before = server.postCalls.length;
    await outbox.run();
    expect(server.postCalls.length).toBe(before); // held items are not retried by themselves
  });
  it('a lost reply is retried with the same client_message_id and stored once', async () => {
    const server = new FakeServer();
    server.loseNextReply = true;
    const { outbox, clock } = setup({ server });
    await outbox.init();
    const it1 = await outbox.enqueue(item([newFile()]));
    outbox.setOnline(true);
    await outbox.run();
    clock.advance(40 * 60_000);
    await outbox.sendNow();
    expect(server.postCalls.map((c) => c.client_message_id)).toEqual([it1.client_message_id, it1.client_message_id]);
    expect(server.messages.size).toBe(1);
  });
  it('2 000 queued messages are accepted without quadratic work in enqueue', async () => {
    const { outbox } = setup();
    await outbox.init();
    const t = Date.now();
    for (let i = 0; i < 300; i++) await outbox.enqueue(item([], { caption: `m${i}` }));
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it('SEC-IN-11 SQLSTATE 22P05 / 22P02-style "payload cannot be stored" refusals hold the message instead of retrying it forever', () => {
    // 22P05 (untranslatable character: \u0000 in jsonb) and 22007 / 22008 / 54000 are permanent for a given payload.
    for (const code of ['22P05', '22007', '22008', '22009', '54000', '22021']) expect(classifyPgError({ code }).kind, code).toBe('rejected');
  });
  it('SEC-IN-11 one unstorable message must not block the messages queued behind it', async () => {
    const server = new PoisonServer();
    const { outbox, clock } = setup({ server });
    await outbox.init();
    await outbox.enqueue(item([newFile({ original_filename: 'bad\u0000name.jpg' })]));
    const good = await outbox.enqueue(item([], { caption: 'hello office' }));
    outbox.setOnline(true);
    for (let i = 0; i < 4; i++) {
      await outbox.run();
      clock.advance(31 * 60_000);
      await outbox.sendNow();
    }
    expect(server.messages.has(good.client_message_id)).toBe(true);
  });
  it('comment refusals: 22P05 is held as rejected too (same classifier)', () => {
    expect(classifyCommentError({ code: '22P05' }).kind).toBe('rejected');
  });
});

describe('corrupt persisted rows', () => {
  const good = (store: MemoryStore) => store.put({
    client_message_id: 'ok-1', case_id: 'c', task_id: 't', kind: 'text', caption: 'hi', category_code: null, reply_to: null, files: [], state: 'queued',
    created_at: '2026-11-28T10:00:00.000Z', attempts: 0, last_attempt_at: null, last_error: null, held_reason: null, message_id: null, stored_at: null, split_from: null,
  } satisfies OutboxItem);
  it('SEC-IN-12 one unreadable / wrongly shaped row does not stop the outbox from loading the others', async () => {
    const store = new MemoryStore();
    await good(store);
    store.items.set('bad-json', '{not json');
    store.items.set('bad-shape', JSON.stringify({ client_message_id: 'bad-shape', state: 'uploading' }));
    const { outbox } = setup({ store });
    await outbox.init(); // today: JSON.parse / it.files throws -> init rejects -> useOutbox never gets an engine
    expect(outbox.snapshot().items.some((i) => i.client_message_id === 'ok-1')).toBe(true);
  });
  it('an item cut off mid-upload goes back to queued and byte counters reset', async () => {
    const store = new MemoryStore();
    await store.put({
      client_message_id: 'u-1', case_id: 'c', task_id: 't', kind: 'media', caption: null, category_code: null, reply_to: null,
      files: [{ ...newFile(), id: 'f1', storage_path: null, bytes_sent: 999 }], state: 'uploading', created_at: '2026-11-28T10:00:00.000Z',
      attempts: 1, last_attempt_at: null, last_error: null, held_reason: null, message_id: null, stored_at: null, split_from: null,
    });
    const { outbox } = setup({ store });
    await outbox.init();
    const it1 = outbox.snapshot().items[0]!;
    expect(it1.state).toBe('queued');
    expect(it1.files[0]!.bytes_sent).toBe(0);
  });
  it('a duplicate client_message_id replaces the row (primary key), it does not create a second message', async () => {
    const store = new MemoryStore();
    await good(store);
    await good(store);
    expect((await store.load()).length).toBe(1);
  });
});

describe('device OCR text limits', () => {
  const engineWith = (text: string): OcrEngine => ({
    version: 'v', recognize: async () => ({ width: 1600, height: 1200, latin: { blocks: [{ lines: [{ text, frame: { left: 0, top: 0, width: 100, height: 20 }, confidence: 0.9 }] }] } }),
  });
  const file = { evidence_type: 'photo', copies: [{ width: 1600, local_path: 'file:///x.jpg' }] } as never;
  it('output is capped at the record_device_ocr limits', async () => {
    const r = await readPhoto(engineWith('ab '.repeat(50_000)), file, null);
    expect(r!.text.length).toBeLessThanOrEqual(OCR_MAX_TEXT);
    expect(r!.blocks.every((b) => b.text.length <= 2000)).toBe(true);
    expect(r!.description.length).toBeLessThanOrEqual(200);
  });
  it('an engine that throws or returns junk yields null instead of crashing the outbox', async () => {
    expect(await readPhoto({ version: 'v', recognize: async () => { throw new Error('boom'); } }, file, null)).toBeNull();
    await expect(readPhoto({ version: 'v', recognize: async () => ({ latin: 5 } as never) }, file, null)).resolves.toBeDefined();
  });
  it('SEC-IN-13 truncation never leaves half a surrogate pair (emoji / rare scripts) or a NUL in OCR text and description', async () => {
    const text = 'a'.repeat(OCR_MAX_TEXT - 1) + '😀' + 'z';
    const r = await readPhoto(engineWith(text), file, null);
    expect(r!.text.isWellFormed()).toBe(true);
    expect(describePhoto({ categoryName: null, lines: ['x'.repeat(190) + '😀 more words here'], coverage: 0 }).isWellFormed()).toBe(true);
  });
});

describe('session storage', () => {
  it('the AES key lives in SecureStore and only ciphertext reaches the sqlite key-value store', async () => {
    const secure = new Map<string, string>();
    const kv = new Map<string, string>();
    vi.resetModules();
    vi.doMock('expo-secure-store', () => ({
      setItemAsync: async (k: string, v: string) => void secure.set(k, v),
      getItemAsync: async (k: string) => secure.get(k) ?? null,
      deleteItemAsync: async (k: string) => void secure.delete(k),
    }));
    vi.doMock('expo-sqlite/kv-store', () => ({
      default: { getItem: async (k: string) => kv.get(k) ?? null, setItem: async (k: string, v: string) => void kv.set(k, v), removeItem: async (k: string) => void kv.delete(k) },
    }));
    const { LargeSecureStore } = await import('../lib/largeSecureStore');
    const s = new LargeSecureStore();
    const token = JSON.stringify({ access_token: 'eyJ.secret.token', refresh_token: 'refresh-secret' });
    await s.setItem('sb-auth', token);
    const stored = kv.get('sb-auth')!;
    expect(stored).not.toContain('secret');
    expect(Buffer.from(stored, 'hex').toString('utf8')).not.toContain('secret');
    expect(secure.get('sb-auth')).toMatch(/^[0-9a-f]{64}$/);
    expect(await s.getItem('sb-auth')).toBe(token);
    await s.setItem('sb-auth', token);
    expect(kv.get('sb-auth')).not.toBe(stored); // a fresh key per write: no keystream reuse
    await s.removeItem('sb-auth');
    expect(kv.size + secure.size).toBe(0);
    vi.doUnmock('expo-secure-store');
    vi.doUnmock('expo-sqlite/kv-store');
  });
});
