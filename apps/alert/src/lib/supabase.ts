import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';
import { ChunkedStore } from './chunkedStore';
import { env } from './env';

// Anon / publishable key only. Never put a service-role key in this app (CLAUDE.md rule 4).
export const supabase = createClient(env.url, env.anonKey, {
  auth: {
    storage: new ChunkedStore(SecureStore),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

// Refresh tokens only while the app is in the foreground.
AppState.addEventListener('change', (s) => {
  if (s === 'active') void supabase.auth.startAutoRefresh();
  else void supabase.auth.stopAutoRefresh();
});
