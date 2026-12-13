import { describe, expect, it } from 'vitest';
import { firstName, mapsUrl, parsePayload, payloadForRing, telUrl } from './payload';
import type { Sos } from './types';

const ID = '7f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';

describe('parsePayload (FCM data, strings)', () => {
  it('reads a sos_ring message', () => {
    expect(parsePayload({
      type: 'sos_ring', sos_id: ID.toUpperCase(), fe_name: ' Feroz Khan ', raised_at: '2026-12-13T10:41:05+05:30',
      lat: '18.5204', lon: '73.8567', accuracy_m: '12',
    })).toEqual({
      type: 'sos_ring', sosId: ID, feName: 'Feroz Khan', raisedAt: '2026-12-13T10:41:05+05:30',
      lat: 18.5204, lon: 73.8567, accuracyM: 12,
    });
  });
  it('a stop message needs only the id', () => {
    expect(parsePayload({ type: 'sos_stop', sos_id: ID })).toMatchObject({ type: 'sos_stop', sosId: ID, lat: null });
  });
  it('refuses a missing or non-uuid id', () => {
    expect(parsePayload({ type: 'sos_ring' })).toBeNull();
    expect(parsePayload({ type: 'sos_ring', sos_id: '42' })).toBeNull();
    expect(parsePayload(null)).toBeNull();
  });
  it('drops half or impossible coordinates and negative accuracy; unknown type is null', () => {
    expect(parsePayload({ sos_id: ID, lat: '18.5', lon: '' })).toMatchObject({ lat: null, lon: null });
    expect(parsePayload({ sos_id: ID, lat: '95', lon: '73' })).toMatchObject({ lat: null, lon: null });
    expect(parsePayload({ sos_id: ID, accuracy_m: '-3', type: 'other' })).toMatchObject({ accuracyM: null, type: null });
  });
});

describe('payloadForRing', () => {
  const sos: Sos = {
    id: ID, profileId: null, feName: 'Feroz Khan', fePhone: null, raisedAt: '2026-12-13T05:11:00Z', batteryPct: null,
    acknowledgedAt: null, acknowledgedByName: null, ackNote: null,
    locations: [{ key: 'a', recordedAt: '2026-12-13T05:12:00Z', lat: 18.5, lon: 73.8, accuracyM: 12, mocked: false, batteryPct: 40, source: 'update' }],
  };
  it('carries the latest location as strings (same shape as a push)', () => {
    expect(payloadForRing(sos)).toEqual({
      sos_id: ID, fe_name: 'Feroz Khan', raised_at: '2026-12-13T05:11:00Z', lat: '18.5', lon: '73.8', accuracy_m: '12',
    });
    expect(payloadForRing({ ...sos, locations: [] })).toEqual({ sos_id: ID, fe_name: 'Feroz Khan', raised_at: '2026-12-13T05:11:00Z' });
  });
});

describe('links', () => {
  it('Google Maps link', () => {
    expect(mapsUrl(18.5204, 73.8567)).toBe('https://www.google.com/maps?q=18.520400,73.856700');
  });
  it('tel link keeps digits and a leading +', () => {
    expect(telUrl('+91 98765-43210')).toBe('tel:+919876543210');
    expect(telUrl('098765 43210')).toBe('tel:09876543210');
    expect(telUrl('')).toBeNull();
    expect(telUrl('n/a')).toBeNull();
    expect(telUrl(null)).toBeNull();
  });
  it('first name', () => {
    expect(firstName('Feroz Khan')).toBe('Feroz');
    expect(firstName('  Rahul ')).toBe('Rahul');
  });
});
