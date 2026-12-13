// Build-time settings (apps/alert/.env, EXPO_PUBLIC_* only). The native alarm needs the same URL and anon key to call
// alert-device without JS (setCredential).
export const env = {
  url: (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, ''),
  anonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
};
