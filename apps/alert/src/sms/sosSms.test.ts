import { beforeAll, describe, expect, it } from 'vitest';
import {
  isSmsRingId, isSosSms, localShortId, normalisePhone, parseSosSms, shortOfRingId, smsRingId, type ParsedSosSms,
} from './sosSms';

// The server's own parser (supabase/functions/_shared/sos/sms.ts), loaded at run time by path so `tsc` of this app
// does not type-check server files. The phone's copy (this file's subject, and SosSmsParser.kt line for line) must
// read every example exactly as the server does.
interface ServerSms {
  parseSosSms(text: string, receivedAt: Date): ParsedSosSms;
  normaliseIndianPhone(phone: string | null | undefined): string | null;
  formatSosSms(p: { shortId: string; lat?: number; lon?: number; accuracy_m?: number; battery_pct?: number; fixAt?: Date }): string;
}
const SERVER = new URL('../../../../supabase/functions/_shared/sos/', import.meta.url).pathname;
let server: ServerSms;
beforeAll(async () => {
  server = (await import(/* @vite-ignore */ `${SERVER}sms.ts`)) as ServerSms;
});

const RECEIVED = new Date('2026-12-14T04:45:30Z'); // 10:15 IST

/** Every shape the field app sends, plus what a person might type or a phone might mangle. */
const EXAMPLES: string[] = [
  'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0441Z',
  'TOYAM SOS 7f3a9c2e nofix b64',
  'TOYAM SOS 7f3a9c2e nofix',
  'TOYAM SOS 7f3a9c2e -33.86882,151.20929 a5 b100 t2350Z',
  'toyam sos 7F3A9C2E 18.52043, 73.85674 A12 B64 T0441z',
  '  TOYAM   SOS   7f3a9c2e   18.52043 ,73.85674   a12  ',
  'TOYAM SOS',
  'TOYAM SOS help me',
  'TOYAM SOS 7f3a9c2e 91.00000,73.85674 a12',
  'TOYAM SOS 7f3a9c2e 18.52043,73.85674 b120 t2599Z',
  'TOYAM SOS 7f3a9c2e b64 18.52043,73.85674 t0441Z a12m',
  'TOYAM SOS 7f3a9c2e 18.52043,73.85674 nofix a12',
  'TOYAM SOS 7f3a9c2e 18.5,73.8 19.1,72.9',
  'TOYAM SOS 7f3a9c2 18.52043,73.85674',
  'TOYAM SOSX 7f3a9c2e',
  'Your OTP is 123456. TOYAM SOS',
  'Hello from the bank',
  '',
  'TOYAM SOS\n7f3a9c2e\n18.52043,73.85674\na12 b64 t0441Z',
  'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0450Z',
];

describe('SOS SMS parser (copy of the server parser)', () => {
  it.each(EXAMPLES)('reads %j exactly as the server does', (text) => {
    expect(parseSosSms(text, RECEIVED)).toEqual(server.parseSosSms(text, RECEIVED));
    expect(isSosSms(text)).toBe(server.parseSosSms(text, RECEIVED).isSos);
  });

  it('reads what the field app writes (the server formatter)', () => {
    const fixAt = new Date('2026-12-14T04:41:00Z');
    const text = server.formatSosSms({ shortId: '7f3a9c2e', lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 64, fixAt });
    expect(parseSosSms(text, RECEIVED)).toEqual({
      isSos: true, shortId: '7f3a9c2e', noFix: false, battery_pct: 64,
      location: { lat: 18.52043, lon: 73.85674, accuracy_m: 12, battery_pct: 64, recorded_at: '2026-12-14T04:41:00.000Z' },
    });
  });

  it('a fix time after the receive time (beyond 10 min of skew) is yesterday', () => {
    const p = parseSosSms('TOYAM SOS 7f3a9c2e 18.5,73.8 t2350Z', RECEIVED);
    expect(p.location?.recorded_at).toBe('2026-12-13T23:50:00.000Z');
    expect(parseSosSms('TOYAM SOS 7f3a9c2e 18.5,73.8 t0450Z', RECEIVED).location?.recorded_at).toBe('2026-12-14T04:50:00.000Z');
  });

  it('no location without coordinates, or with "nofix"; the battery is kept', () => {
    expect(parseSosSms('TOYAM SOS 7f3a9c2e nofix b64', RECEIVED)).toMatchObject({ noFix: true, location: null, battery_pct: 64 });
    expect(parseSosSms('TOYAM SOS help', RECEIVED)).toMatchObject({ isSos: true, shortId: null, location: null });
  });
});

describe('phone numbers (sender matching)', () => {
  const NUMBERS = ['+919999900001', '9999900001', '09999900001', '919999900001', '0091 99999 00001', '(999) 990-0001',
    '+1 555 0100', 'ABCD-BANK', '', '12345', '+0123456789'];
  it.each(NUMBERS)('normalises %j like the server', (n) => {
    expect(normalisePhone(n)).toBe(server.normaliseIndianPhone(n));
  });
  it('Indian mobile forms all give one E.164', () => {
    expect(new Set(['9999900001', '09999900001', '919999900001', '+91 99999-00001'].map(normalisePhone))).toEqual(new Set(['+919999900001']));
  });
});

describe('ring ids', () => {
  it('"sms:<short id>" until linked', () => {
    expect(smsRingId('7F3A9C2E')).toBe('sms:7f3a9c2e');
    expect(isSmsRingId('sms:7f3a9c2e')).toBe(true);
    expect(isSmsRingId('11111111-1111-4111-8111-111111111111')).toBe(false);
    expect(isSmsRingId('sms:7f3a9c2')).toBe(false);
    expect(shortOfRingId('sms:7f3a9c2e')).toBe('7f3a9c2e');
    expect(shortOfRingId('7f3a9c2e')).toBeNull();
  });

  it('an SMS without a short id gets a stable one from sender, text and minute (SosSmsParser.localShortId)', async () => {
    const { createHash } = await import('node:crypto');
    const digest = async (t: string) => {
      const buf = createHash('sha256').update(t, 'utf8').digest();
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    };
    const p = parseSosSms('TOYAM SOS help', RECEIVED);
    const a = await localShortId(p, '9999900001', 'TOYAM SOS help', RECEIVED.getTime(), digest);
    const b = await localShortId(p, '+919999900001', 'TOYAM SOS help', RECEIVED.getTime() + 20_000, digest);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(b).toBe(a); // same sender, same text, same minute
    expect(await localShortId(p, '9999900001', 'TOYAM SOS help', RECEIVED.getTime() + 60_000, digest)).not.toBe(a);
    const withShort = parseSosSms('TOYAM SOS 7f3a9c2e nofix', RECEIVED);
    expect(await localShortId(withShort, '9999900001', 'x', 0, digest)).toBe('7f3a9c2e');
  });
});
