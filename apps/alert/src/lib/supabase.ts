import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';
import { ChunkedStore } from './chunkedStore';
import { env } from './env';
import { parseStoredSession, sessionStorageKey } from './storedSession';

const storage = new ChunkedStore(SecureStore);
const storageKey = sessionStorageKey(env.url);

// Anon / publishable key only. Never put a service-role key in this app (CLAUDE.md rule 4).
export const supabase = createClient(env.url, env.anonKey, {
  auth: {
    storage,
    storageKey,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

/** The stored session without the refresh getSession() insists on (src/lib/storedSession.ts). */
export const readStoredSession = async () => parseStoredSession(await storage.getItem(storageKey).catch(() => null));

// Refresh tokens only while the app is in the foreground.
AppState.addEventListener('change', (s) => {
  if (s === 'active') void supabase.auth.startAutoRefresh();
  else void supabase.auth.stopAutoRefresh();
});
