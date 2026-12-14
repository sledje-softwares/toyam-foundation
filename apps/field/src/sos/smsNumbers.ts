// D90 decision 11 adapter (thin, untested here: the rules are pure in ./numbers.ts). Keeps the SOS SMS numbers the
// server gave (sos_sms_numbers(), signed-in JWT) in the secure store, so they survive a restart and work offline, and
// tells the providers when they change. Kept across sign-out (firm numbers, not the user's; a cold start offline
// must still have them). Server name used: RPC `sos_sms_numbers` → rows {slot, e164, label}.
import { secretStore } from '../lib/secretStore';
import { supabase } from '../lib/supabase';
import { decodeNumbersCache, effectiveSmsNumbers, encodeNumbersCache, parseSmsNumbers } from './numbers';

export const SOS_SMS_NUMBERS_RPC = 'sos_sms_numbers';
const CACHE_KEY = 'toyam.field.sos_sms_numbers';
/** Build-time fallback, used only when nothing is cached. */
export const FALLBACK_SMS_NUMBER = (process.env.EXPO_PUBLIC_SOS_SMS_NUMBER ?? '').trim();

let cached: string[] | null = null;
let loaded = false;
const listeners = new Set<(numbers: string[]) => void>();

const effective = () => effectiveSmsNumbers(cached, FALLBACK_SMS_NUMBER);
const emit = () => { const n = effective(); listeners.forEach((l) => l(n)); };

/** The numbers an SOS SMS goes to now (cache read first). */
export async function currentSmsNumbers(): Promise<string[]> {
  if (!loaded) {
    loaded = true;
    const c = decodeNumbersCache(await secretStore.getItem(CACHE_KEY).catch(() => null));
    if (c && cached === null) cached = c.numbers;
  }
  return effective();
}

async function store(numbers: string[] | null): Promise<void> {
  if (!numbers) return;
  const changed = JSON.stringify(numbers) !== JSON.stringify(cached);
  cached = numbers;
  await secretStore.setItem(CACHE_KEY, encodeNumbersCache(numbers, Date.now())).catch(() => {});
  if (changed) emit();
}

/**
 * Ask the server (online, signed in). A failed call (offline, RPC missing on an older server) keeps the cache.
 * Returns the numbers in use afterwards.
 */
export async function refreshSmsNumbers(timeoutMs = 8_000): Promise<string[]> {
  await currentSmsNumbers();
  try {
    // weak signal must not hold up Start duty: after the timeout the cache is used (the answer still lands later)
    const call = Promise.resolve(supabase.rpc(SOS_SMS_NUMBERS_RPC));
    const res = await Promise.race([call, new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
    if (!res) {
      void call.then(({ data, error }) => (error ? undefined : store(parseSmsNumbers(data))), () => {});
      return effective();
    }
    const { data, error } = res;
    await store(error ? null : parseSmsNumbers(data));
  } catch {
    // keep the cache
  }
  return effective();
}

export function onSmsNumbers(cb: (numbers: string[]) => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
