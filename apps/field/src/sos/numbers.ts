// D90 decision 11 (docs/26-sos.md "Contracts for decision 11"): the SOS SMS goes to up to two numbers set by an admin.
// The phone reads them with sos_sms_numbers() (signed-in JWT; at every app start / foreground when online and at Start
// duty), keeps them on the phone (secure store, survives restart) and hands them to the native SOS sender.
// EXPO_PUBLIC_SOS_SMS_NUMBER stays as a build-time fallback, used only when nothing is cached.
// The screens never show the numbers themselves: only "SMS backup on (2 numbers)". Pure: tested in sos.test.ts.
import type { SmsBackup } from './types';
import type { SmsResult } from './native';

/** At most two SOS SMS numbers (slots 1 and 2). */
export const MAX_SMS_NUMBERS = 2;

/** Same rule as the server's check on sos_sms_numbers.e164. */
const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * Rows of sos_sms_numbers() → E.164 numbers in slot order, valid only, no duplicates, at most 2. null when the answer
 * cannot be read at all (then the cache is kept). An empty list is a real answer: the admin set no numbers.
 */
export function parseSmsNumbers(data: unknown): string[] | null {
  if (!Array.isArray(data)) return null;
  const rows = data
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({ slot: typeof r.slot === 'number' ? r.slot : Number(r.slot), e164: typeof r.e164 === 'string' ? r.e164.trim() : '' }))
    .filter((r) => E164.test(r.e164))
    .sort((a, b) => (Number.isFinite(a.slot) ? a.slot : 99) - (Number.isFinite(b.slot) ? b.slot : 99));
  const out: string[] = [];
  for (const r of rows) if (!out.includes(r.e164) && out.length < MAX_SMS_NUMBERS) out.push(r.e164);
  return out;
}

export interface NumbersCache {
  numbers: string[];
  /** epoch ms of the server answer */
  at: number;
}

export function encodeNumbersCache(numbers: readonly string[], at: number): string {
  return JSON.stringify({ v: 1, numbers: numbers.slice(0, MAX_SMS_NUMBERS), at });
}

/** null when nothing (readable) is cached. */
export function decodeNumbersCache(raw: string | null | undefined): NumbersCache | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { numbers?: unknown; at?: unknown };
    if (!Array.isArray(o.numbers)) return null;
    const numbers = o.numbers.filter((n): n is string => typeof n === 'string' && E164.test(n)).slice(0, MAX_SMS_NUMBERS);
    return { numbers, at: typeof o.at === 'number' ? o.at : 0 };
  } catch {
    return null;
  }
}

/**
 * The numbers an SOS SMS goes to: the cached server numbers when there are any, else the build-time fallback
 * (EXPO_PUBLIC_SOS_SMS_NUMBER), else none (SMS path off).
 */
export function effectiveSmsNumbers(cached: readonly string[] | null | undefined, fallback: string | null | undefined): string[] {
  if (cached && cached.length > 0) return cached.slice(0, MAX_SMS_NUMBERS);
  const f = (fallback ?? '').trim();
  return f ? [f] : [];
}

/**
 * One SMS round = one SMS to each number. The round counts as sent when at least one number's SMS was taken by the
 * mobile network (same rule as SosSender.kt); otherwise the first refusal reason, or "failed".
 */
export function roundResult(results: readonly SmsResult[]): SmsResult {
  if (results.includes('sent')) return 'sent';
  if (results.length > 0 && results.every((r) => r === 'no_permission')) return 'no_permission';
  if (results.length > 0 && results.every((r) => r === 'unavailable')) return 'unavailable';
  return 'failed';
}

/** "SMS backup on (2 numbers)" — the only place the screens say where the SMS goes (never the numbers). */
export function smsBackupLine(backup: SmsBackup, count: number): string | null {
  if (backup !== 'on' || count <= 0) return null;
  return `SMS backup on (${count} ${count === 1 ? 'number' : 'numbers'})`;
}
