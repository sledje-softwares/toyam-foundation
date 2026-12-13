import { describe, expect, it } from 'vitest';
import { CHUNK, ChunkedStore, safeKey, split, type KeyValue } from './chunkedStore';

function fake(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItemAsync: async (k) => data.get(k) ?? null,
    setItemAsync: async (k, v) => { data.set(k, v); },
    deleteItemAsync: async (k) => { data.delete(k); },
  };
}

describe('ChunkedStore', () => {
  it('round-trips a value bigger than one chunk', async () => {
    const kv = fake();
    const store = new ChunkedStore(kv);
    const big = 'x'.repeat(CHUNK * 2 + 10);
    await store.setItem('sb-abc-auth-token', big);
    expect(await store.getItem('sb-abc-auth-token')).toBe(big);
    expect(kv.data.get('sb-abc-auth-token')).toBe('3');
  });
  it('removes leftover chunks when a value shrinks, and on remove', async () => {
    const kv = fake();
    const store = new ChunkedStore(kv);
    await store.setItem('k', 'y'.repeat(CHUNK * 3));
    await store.setItem('k', 'short');
    expect(kv.data.has('k.1')).toBe(false);
    expect(await store.getItem('k')).toBe('short');
    await store.removeItem('k');
    expect(kv.data.size).toBe(0);
  });
  it('a missing chunk reads as no value', async () => {
    const kv = fake();
    const store = new ChunkedStore(kv);
    await store.setItem('k', 'z'.repeat(CHUNK + 1));
    kv.data.delete('k.1');
    expect(await store.getItem('k')).toBeNull();
    expect(await store.getItem('never')).toBeNull();
  });
  it('keys are made SecureStore-safe; empty values work', async () => {
    expect(safeKey('sb:a/b c')).toBe('sb_a_b_c');
    expect(split('')).toEqual(['']);
    const store = new ChunkedStore(fake());
    await store.setItem('e', '');
    expect(await store.getItem('e')).toBe('');
  });
});
