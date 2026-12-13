// Supabase auth storage on expo-secure-store (Android Keystore). SecureStore values should stay under ~2 KB and a
// session is bigger, so a value is split into chunks: `<key>` holds the chunk count, `<key>.<i>` the parts. (The field
// app uses aes-js + expo-sqlite for this; Toyam Alert keeps its dependencies to the minimum.) The chunking is pure and
// tested in chunkedStore.test.ts against a fake store.

export interface KeyValue {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export const CHUNK = 1800;
const MAX_CHUNKS = 64;

/** SecureStore keys allow [A-Za-z0-9._-] only */
export function safeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function split(value: string, size = CHUNK): string[] {
  const parts: string[] = [];
  for (let i = 0; i < value.length; i += size) parts.push(value.slice(i, i + size));
  return parts.length ? parts : [''];
}

export class ChunkedStore {
  private kv: KeyValue;

  constructor(kv: KeyValue) {
    this.kv = kv;
  }

  async getItem(key: string): Promise<string | null> {
    const k = safeKey(key);
    const countText = await this.kv.getItemAsync(k);
    const count = Number(countText);
    if (!countText || !Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) return null;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const p = await this.kv.getItemAsync(`${k}.${i}`);
      if (p === null) return null; // torn write: treat as signed out
      parts.push(p);
    }
    return parts.join('');
  }

  async setItem(key: string, value: string): Promise<void> {
    const k = safeKey(key);
    const parts = split(value);
    if (parts.length > MAX_CHUNKS) throw new Error('value too large for secure storage');
    const old = Number(await this.kv.getItemAsync(k)) || 0;
    for (let i = 0; i < parts.length; i++) await this.kv.setItemAsync(`${k}.${i}`, parts[i]!);
    await this.kv.setItemAsync(k, String(parts.length));
    for (let i = parts.length; i < Math.min(old, MAX_CHUNKS); i++) await this.kv.deleteItemAsync(`${k}.${i}`);
  }

  async removeItem(key: string): Promise<void> {
    const k = safeKey(key);
    const count = Math.min(Number(await this.kv.getItemAsync(k)) || 0, MAX_CHUNKS);
    await this.kv.deleteItemAsync(k);
    for (let i = 0; i < count; i++) await this.kv.deleteItemAsync(`${k}.${i}`);
  }
}
