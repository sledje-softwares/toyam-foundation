import { describe, expect, it } from 'vitest';
import {
  ackPlan, acksToSend, NOT_CONFIRMED_TEXT, openSmsAlerts, parseSenders, parseSmsAlerts, smsAlertView, smsBannerText,
  UNKNOWN_SENDER_TEXT, type SmsAlert,
} from './alerts';

const now = new Date('2026-12-14T05:14:00Z'); // 10:44 IST
const RECEIVED = Date.parse('2026-12-14T05:11:00Z'); // 10:41 IST
const SOS = '33333333-3333-4333-8333-333333333333';

const raw = {
  ringId: 'sms:7f3a9c2e', shortId: '7f3a9c2e', from: '+919999900001',
  body: 'TOYAM SOS 7f3a9c2e 18.52043,73.85674 a12 b64 t0510Z', receivedAt: RECEIVED, arrivedAt: RECEIVED + 2_000,
  feName: 'Feroz Khan', profileId: 'p1', unknownSender: false, sosId: null, forwardedAt: null, outcome: null,
  acknowledged: false, ackQueued: false, ackNote: null, ackLocalAt: null, ackSentAt: null,
};
const alert = (o: Partial<SmsAlert> = {}): SmsAlert => ({ ...parseSmsAlerts([raw])[0]!, ...o });

describe('native SMS queue', () => {
  it('reads the native list, newest first; bad entries dropped; only uuid server ids', () => {
    const list = parseSmsAlerts([
      raw,
      { ...raw, shortId: 'aaaaaaaa', arrivedAt: RECEIVED + 60_000, sosId: 'not-a-uuid' },
      { ...raw, shortId: 'XYZ' },
      { shortId: 'bbbbbbbb' },
      null,
    ]);
    expect(list.map((a) => a.ringId)).toEqual(['sms:aaaaaaaa', 'sms:7f3a9c2e']);
    expect(list[0]!.sosId).toBeNull();
    expect(parseSmsAlerts('x')).toEqual([]);
  });

  it('FE list from sos_sms_senders(): valid E.164 only', () => {
    expect(parseSenders([
      { profile_id: 'p1', fe_name: 'Feroz Khan', e164: '+919999900001' },
      { profile_id: 'p2', fe_name: 'No phone', e164: '9999900002' },
    ])).toEqual([{ profile_id: 'p1', fe_name: 'Feroz Khan', e164: '+919999900001' }]);
    expect(parseSenders(null)).toBeNull();
  });

  it('Home lists SMS alerts not linked and not answered, from the last day', () => {
    const list = [
      alert(),
      alert({ shortId: 'aaaaaaaa', ringId: 'sms:aaaaaaaa', sosId: SOS }),
      alert({ shortId: 'bbbbbbbb', ringId: 'sms:bbbbbbbb', ackQueued: true }),
      alert({ shortId: 'cccccccc', ringId: 'sms:cccccccc', arrivedAt: now.getTime() - 25 * 3_600_000 }),
    ];
    expect(openSmsAlerts(list, now.getTime()).map((a) => a.shortId)).toEqual(['7f3a9c2e']);
  });

  it('queued acknowledgements: forward first, then acknowledge the linked SOS; not raised → drop', () => {
    const queued = alert({ ackQueued: true, ackNote: 'Calling him now' });
    expect(acksToSend([queued, alert(), alert({ ackQueued: true, ackSentAt: 1 })])).toEqual([queued]);
    expect(ackPlan(queued)).toEqual({ kind: 'forward' });
    expect(ackPlan({ ...queued, forwardedAt: 1, sosId: SOS })).toEqual({ kind: 'acknowledge', sosId: SOS });
    expect(ackPlan({ ...queued, forwardedAt: 1, outcome: 'unknown_sender' })).toEqual({ kind: 'drop' });
  });
});

describe('SMS-only alert screen', () => {
  it('who, when, by SMS, call, the one location from the SMS, not yet confirmed', () => {
    const v = smsAlertView(alert(), 'orchestrator', now);
    expect(v.title).toBe('SOS · Feroz Khan');
    expect(v.unknownSender).toBe(false);
    expect(v.received).toBe('Received by SMS 10:41 · 3 min ago');
    expect(v.call).toEqual({ label: 'Call Feroz', url: 'tel:+919999900001' });
    expect(v.location).toMatchObject({
      latest: true, accuracy: '± 12 m', battery: 'Battery 64 %', label: 'From the SMS', when: '10:40 · 4 min ago',
      mapsUrl: 'https://www.google.com/maps?q=18.520430,73.856740',
    });
    expect(v.noLocation).toBeNull();
    expect(v.server).toBe(NOT_CONFIRMED_TEXT);
    expect(v.bottom).toEqual({ kind: 'acknowledge' });
  });

  it('unknown sender: says so, call the sender', () => {
    const v = smsAlertView(alert({ unknownSender: true, feName: null }), 'office', now);
    expect(v.title).toBe(`SOS · ${UNKNOWN_SENDER_TEXT}`);
    expect(v.call?.label).toBe('Call the sender');
    expect(v.bottom).toEqual({ kind: 'office', text: 'Ringing until an orchestrator acknowledges.' });
  });

  it('no fix in the SMS; the server refused the sender after the forward', () => {
    const v = smsAlertView(alert({ body: 'TOYAM SOS 7f3a9c2e nofix b20', forwardedAt: 1, outcome: 'unknown_sender' }), 'admin', now);
    expect(v.location).toBeNull();
    expect(v.noLocation).toMatch(/No location in the SMS/);
    expect(v.battery).toBe('Battery 20 %');
    expect(v.server).toMatch(/does not know this number/);
  });

  it('acknowledged on this phone offline: queued, then sent', () => {
    const at = Date.parse('2026-12-14T05:13:00Z');
    expect(smsAlertView(alert({ ackQueued: true, ackLocalAt: at, ackNote: 'Calling him now' }), 'orchestrator', now).bottom).toEqual({
      kind: 'acknowledged', text: 'Acknowledged on this phone at 10:43', note: 'Calling him now',
      sync: 'Will be sent to the office when this phone is online.',
    });
    expect(smsAlertView(alert({ ackQueued: true, ackLocalAt: at, ackSentAt: at + 1 }), 'orchestrator', now).bottom)
      .toMatchObject({ sync: 'Sent to the office.' });
  });

  it('Home banner', () => {
    expect(smsBannerText(alert(), now)).toEqual({
      title: 'SOS · Feroz Khan', line: 'Received by SMS 10:41 · not yet confirmed by the server',
    });
  });
});
