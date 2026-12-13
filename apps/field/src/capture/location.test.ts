// D88: fresh / precise fixes only, mock flag, network token client, outbox payload keys.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { item, newFile, setup } from '../outbox/fakes.test-helpers';
import { toPostMessage } from '../outbox/outbox';
import type { OutboxItem } from '../outbox/types';
import { fixForShot, fixFrom, isUsableFix, MAX_FIX_ACCURACY_M, MAX_FIX_AGE_MS } from './fix';
import { createGeoTokenClient } from './geoToken';
import { gpsFrom } from './item';

const NOW = 1_800_000_000_000;
const loc = (over: Record<string, unknown> = {}, coords: Record<string, unknown> = {}) => ({
  coords: { latitude: 19.07, longitude: 72.87, accuracy: 20, ...coords }, timestamp: NOW - 1000, ...over,
});

describe('gpsFrom with mocked', () => {
  it('adds mocked only when given; old callers unchanged', () => {
    expect(gpsFrom({ latitude: 1, longitude: 2, accuracy: 4.4 }, true)).toEqual({ latitude: 1, longitude: 2, accuracy_m: 4, mocked: true });
    expect(gpsFrom({ latitude: 1, longitude: 2, accuracy: 4.4 })).toEqual({ latitude: 1, longitude: 2, accuracy_m: 4 });
  });
});

describe('fixFrom / isUsableFix / fixForShot', () => {
  it('keeps the top-level mocked flag and the timestamp', () => {
    expect(fixFrom(loc({ mocked: true }))).toEqual({ gps: { latitude: 19.07, longitude: 72.87, accuracy_m: 20, mocked: true }, timestamp: NOW - 1000 });
    expect(fixFrom(loc())!.gps).not.toHaveProperty('mocked');
    expect(fixFrom(null)).toBeNull();
    expect(fixFrom(loc({}, { latitude: NaN }))).toBeNull();
    expect(fixFrom(loc({ timestamp: undefined }))).toBeNull();
  });
  it('age limit 120 s', () => {
    expect(isUsableFix(fixFrom(loc({ timestamp: NOW - MAX_FIX_AGE_MS })), NOW)).toBe(true);
    expect(isUsableFix(fixFrom(loc({ timestamp: NOW - MAX_FIX_AGE_MS - 1 })), NOW)).toBe(false);
    expect(isUsableFix(fixFrom(loc({ timestamp: NOW + MAX_FIX_AGE_MS + 5000 })), NOW)).toBe(false);
  });
  it('accuracy limit 100 m; unknown is rough', () => {
    expect(isUsableFix(fixFrom(loc({}, { accuracy: MAX_FIX_ACCURACY_M })), NOW)).toBe(true);
    expect(isUsableFix(fixFrom(loc({}, { accuracy: 101 })), NOW)).toBe(false);
    expect(isUsableFix(fixFrom(loc({}, { accuracy: null })), NOW)).toBe(false);
    expect(isUsableFix(null, NOW)).toBe(false);
  });
  it('a shot gets the fix and its mock flag, or nothing', () => {
    expect(fixForShot(fixFrom(loc({ mocked: true })), NOW)).toMatchObject({ mocked: true, gps: { latitude: 19.07 } });
    expect(fixForShot(fixFrom(loc({ mocked: false })), NOW).mocked).toBe(false);
    expect(fixForShot(fixFrom(loc({ timestamp: NOW - 500_000, mocked: true })), NOW)).toEqual({ gps: null, mocked: false });
  });
});

describe('geo token client', () => {
  afterEach(() => vi.useRealTimers());
  const ok = (token: string) => async () => ({ ok: true, json: async () => ({ token }) });

  it('fetches /api/geo and offers the token for 5 minutes', async () => {
    let t = 1000;
    const urls: string[] = [];
    const c = createGeoTokenClient({ baseUrl: 'https://web.example/', now: () => t, fetch: async (u) => { urls.push(u); return ok('tok.sig')(); } });
    expect(c.current()).toBeNull();
    expect(await c.refresh()).toBe(true);
    expect(urls).toEqual(['https://web.example/api/geo']);
    t += 300_000;
    expect(c.current()).toBe('tok.sig');
    t += 1;
    expect(c.current()).toBeNull();
  });
  it('503, network error, bad body and missing url mean no token and never throw', async () => {
    const now = () => 1;
    expect(await createGeoTokenClient({ baseUrl: 'https://w', now, fetch: async () => ({ ok: false, json: async () => ({}) }) }).refresh()).toBe(false);
    expect(await createGeoTokenClient({ baseUrl: 'https://w', now, fetch: async () => { throw new Error('offline'); } }).refresh()).toBe(false);
    expect(await createGeoTokenClient({ baseUrl: 'https://w', now, fetch: async () => ({ ok: true, json: async () => ({ token: 5 }) }) }).refresh()).toBe(false);
    expect(await createGeoTokenClient({ baseUrl: 'https://w', now, fetch: async () => ({ ok: true, json: async () => { throw new Error('x'); } }) }).refresh()).toBe(false);
    const never = vi.fn();
    const off = createGeoTokenClient({ baseUrl: undefined, now, fetch: never });
    expect(await off.refresh()).toBe(false);
    expect(never).not.toHaveBeenCalled();
  });
  it('a failed refresh keeps the older token until it is too old', async () => {
    let t = 0;
    let fail = false;
    const c = createGeoTokenClient({ baseUrl: 'https://w', now: () => t, fetch: async () => { if (fail) throw new Error('x'); return ok('a.b')(); } });
    await c.refresh();
    fail = true; t = 120_000;
    expect(await c.refresh()).toBe(false);
    expect(c.current()).toBe('a.b');
  });
  it('aborts after the timeout', async () => {
    vi.useFakeTimers();
    const c = createGeoTokenClient({
      baseUrl: 'https://w', now: () => 0, timeoutMs: 5000,
      fetch: (_u, init) => new Promise((_res, rej) => { init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))); }),
    });
    const p = c.refresh();
    await vi.advanceTimersByTimeAsync(5001);
    expect(await p).toBe(false);
  });
});

describe('post payload keys (D88)', () => {
  const asItem = (files: ReturnType<typeof newFile>[]) => ({
    client_message_id: 'c', case_id: 'case-1', task_id: 't', kind: 'media', caption: null, category_code: null, reply_to: null,
    files: files.map((f, i) => ({ ...f, id: `f${i}`, storage_path: `cases/x/${i}.jpg`, bytes_sent: 0 })),
    state: 'uploading', created_at: '', attempts: 0, last_attempt_at: null, last_error: null, held_reason: null, message_id: null, stored_at: null, split_from: null,
  }) as unknown as OutboxItem;

  it('sends location_mocked: true and geo_token for a camera shot, nothing otherwise', () => {
    const m = toPostMessage(asItem([
      newFile({ location_mocked: true, geo_token: 'p.s' }),
      newFile({ location_mocked: false }),
      newFile(),
      newFile({ capture_source: 'gallery', location_mocked: true, geo_token: 'p.s' }),
    ]));
    expect(m.items[0]).toMatchObject({ location_mocked: true, geo_token: 'p.s' });
    expect(m.items[1]).not.toHaveProperty('location_mocked');
    expect(m.items[1]).not.toHaveProperty('geo_token');
    expect(m.items[2]).not.toHaveProperty('location_mocked');
    expect(m.items[3]).not.toHaveProperty('location_mocked');
    expect(m.items[3]).not.toHaveProperty('geo_token');
  });

  it('survives the store and posts through the outbox', async () => {
    const { outbox, server } = setup();
    await outbox.init();
    outbox.setOnline(true);
    await outbox.enqueue(item([newFile({ location_mocked: true, geo_token: 'p.s' })]));
    await outbox.run();
    expect(server.postCalls[0]!.items[0]).toMatchObject({ location_mocked: true, geo_token: 'p.s' });
  });
});
