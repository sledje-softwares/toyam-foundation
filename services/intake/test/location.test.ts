import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cleanPlace, formatCoords, formatIstStamp, knownCaptureTime, locationLine, locationParts, mapsUrl,
} from '../../../supabase/functions/_shared/location/line.ts';
import { attachmentLocation, dmsToDegrees, exifTimeToIso, findExifTiff, readJpegExifLocation } from '../../../supabase/functions/_shared/location/exif.ts';
import { exifApp1, exifLocalTime, withExif } from '../../../supabase/functions/_shared/location/exif-write.ts';

// A tiny JPEG structure: SOI, JFIF APP0, a DQT-like segment, SOS with two bytes of "data", EOI.
const APP0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
const DQT = [0xff, 0xdb, 0x00, 0x04, 0x00, 0x00];
const SCAN = [0xff, 0xda, 0x00, 0x02, 0x12, 0x34, 0xff, 0xd9];
const jpeg = (...segs: number[][]) => Uint8Array.from([0xff, 0xd8, ...segs.flat()]);

describe('D79 location line', () => {
  it('formats coordinates to 4 decimals and refuses missing, out-of-range and 0,0', () => {
    assert.equal(formatCoords(26.846712, 80.946188), '26.8467, 80.9462');
    assert.equal(formatCoords(-33.8688, 151.2093), '-33.8688, 151.2093');
    assert.equal(formatCoords(0, 0), null);
    assert.equal(formatCoords(91, 10), null);
    assert.equal(formatCoords(null, 10), null);
    assert.equal(formatCoords(Number.NaN, 10), null);
  });

  it('formats the time in IST as dd Mon yyyy, HH:mm', () => {
    assert.equal(formatIstStamp('2026-12-07T09:02:00Z'), '07 Dec 2026, 14:32');
    assert.equal(formatIstStamp('2026-12-31T20:00:00Z'), '01 Jan 2027, 01:30');
    assert.equal(formatIstStamp('not a date'), null);
    assert.equal(formatIstStamp(null), null);
  });

  it('builds the full line for a camera photo with a place', () => {
    assert.equal(
      locationLine({ capture_source: 'camera', evidence_type: 'photo', latitude: 26.8467, longitude: 80.9462, capture_place: 'Hazratganj, Lucknow', capture_time_source: 'shutter', device_captured_at: '2026-12-07T09:02:00Z' }),
      '26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32',
    );
  });

  it('older APK camera rows (no place, no time source) show coordinates + time', () => {
    assert.equal(
      locationLine({ capture_source: 'camera', evidence_type: 'photo', latitude: 26.8467, longitude: 80.9462, device_captured_at: '2026-12-07T09:02:00Z' }),
      '26.8467, 80.9462 · 07 Dec 2026, 14:32',
    );
  });

  it('a camera photo without a fix says No location + time', () => {
    assert.equal(
      locationLine({ capture_source: 'camera', evidence_type: 'photo', latitude: null, longitude: null, capture_time_source: 'shutter', device_captured_at: '2026-12-07T09:02:00Z' }),
      'No location · 07 Dec 2026, 14:32',
    );
  });

  it('a gallery file shows its time only when it came from EXIF', () => {
    const base = { capture_source: 'gallery', evidence_type: 'photo', latitude: null, longitude: null, device_captured_at: '2026-12-07T09:02:00Z' };
    assert.equal(locationLine({ ...base, capture_time_source: 'exif' }), 'No location · 07 Dec 2026, 14:32');
    assert.equal(locationLine({ ...base, capture_time_source: 'file' }), 'No location');
    assert.equal(locationLine({ ...base, capture_time_source: null }), 'No location');
  });

  it('a place without coordinates is never shown', () => {
    assert.equal(locationParts({ capture_source: 'gallery', latitude: null, longitude: null, capture_place: 'Lucknow' })?.place, null);
  });

  it('a PDF compiled from photos (D83) has no line: its pages carry their own', () => {
    assert.equal(locationLine({ capture_source: 'compiled_pdf', evidence_type: 'document', latitude: null, longitude: null }), null);
  });

  it('insurer attachments: a line only with GPS', () => {
    assert.equal(locationLine({ capture_source: 'email_attachment', evidence_type: 'photo', latitude: null, longitude: null }), null);
    assert.equal(
      locationLine({ capture_source: 'email_attachment', evidence_type: 'photo', latitude: 19.07, longitude: 72.87, capture_time_source: 'exif', device_captured_at: '2026-12-07T09:02:00Z' }),
      '19.0700, 72.8700 · 07 Dec 2026, 14:32',
    );
  });

  it('notes get no line; a video uses its own creation time', () => {
    assert.equal(locationLine({ capture_source: 'camera', evidence_type: 'note' }), null);
    assert.equal(knownCaptureTime({ capture_source: 'gallery', evidence_type: 'video', capture_time_source: 'file', media_recorded_at: '2026-12-07T09:02:00Z' }), '2026-12-07T09:02:00Z');
  });

  it('cleans places: controls, spaces, length', () => {
    assert.equal(cleanPlace('  Hazratganj,\n Lucknow  '), 'Hazratganj, Lucknow');
    assert.equal(cleanPlace('   '), null);
    assert.equal(cleanPlace(42), null);
    assert.equal(cleanPlace('x'.repeat(300))?.length, 160);
  });

  it('maps link only for valid coordinates', () => {
    assert.equal(mapsUrl(26.8467, 80.9462), 'https://www.google.com/maps/search/?api=1&query=26.846700,80.946200');
    assert.equal(mapsUrl(0, 0), null);
  });
});

describe('D79 EXIF read / write', () => {
  it('round-trips GPS and time through the writer and the reader', () => {
    const out = withExif(jpeg(APP0, DQT, SCAN), exifApp1({ latitude: 26.846712, longitude: 80.946188, capturedAt: '2026-12-07T09:02:05Z', offsetMin: 330 }))!;
    assert.ok(out);
    const r = readJpegExifLocation(out);
    assert.ok(Math.abs(r.latitude! - 26.846712) < 1e-6);
    assert.ok(Math.abs(r.longitude! - 80.946188) < 1e-6);
    assert.equal(r.dateTime, '2026:12:07 14:32:05');
    assert.equal(r.offset, '+05:30');
    assert.equal(exifTimeToIso(r.dateTime, r.offset, 0, Date.parse('2027-01-01')), '2026-12-07T09:02:05.000Z');
  });

  it('writes south / west as negative and keeps APP0 first, the scan untouched', () => {
    const src = jpeg(APP0, DQT, SCAN);
    const out = withExif(src, exifApp1({ latitude: -33.8688, longitude: -70.6693 }))!;
    const r = readJpegExifLocation(out);
    assert.ok(r.latitude! < 0 && r.longitude! < 0);
    assert.equal(r.dateTime, null);
    assert.deepEqual([...out.subarray(2, 2 + APP0.length)], APP0);
    assert.deepEqual([...out.subarray(out.length - SCAN.length)], SCAN);
    assert.ok(findExifTiff(out) > 2 + APP0.length);
  });

  it('replaces an existing EXIF block instead of adding a second one', () => {
    const once = withExif(jpeg(APP0, DQT, SCAN), exifApp1({ latitude: 10, longitude: 20 }))!;
    const twice = withExif(once, exifApp1({ latitude: 11, longitude: 21 }))!;
    assert.equal(readJpegExifLocation(twice).latitude, 11);
    let n = 0;
    for (let i = 0; i + 9 < twice.length; i++) if (twice[i] === 0xff && twice[i + 1] === 0xe1) n++;
    assert.equal(n, 1);
  });

  it('writes Orientation 1 (copies are upright pixels)', () => {
    const out = withExif(jpeg(DQT, SCAN), exifApp1({}))!;
    const tiff = findExifTiff(out);
    // IFD0 at 8: count (2) then the first entry: tag 0x0112, SHORT, 1, value 1
    assert.deepEqual([...out.subarray(tiff + 10, tiff + 20)], [0x12, 0x01, 3, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('no GPS, 0,0 and non-JPEG input', () => {
    assert.deepEqual(readJpegExifLocation(jpeg(APP0, SCAN)), { latitude: null, longitude: null, dateTime: null, offset: null });
    const zero = withExif(jpeg(SCAN), exifApp1({ latitude: 0, longitude: 0, capturedAt: '2026-12-07T09:02:05Z' }))!;
    assert.equal(readJpegExifLocation(zero).latitude, null);
    assert.equal(readJpegExifLocation(zero).dateTime, '2026:12:07 14:32:05');
    assert.equal(withExif(Uint8Array.from([1, 2, 3, 4]), exifApp1({})), null);
    assert.deepEqual(readJpegExifLocation(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00])).latitude, null);
  });

  it('reads a big-endian (Motorola) EXIF block', () => {
    // MM header, IFD0 with one GPS pointer, GPS IFD with N 10° 30' 0" / E 76° 15' 0"
    const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
    const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    const ifd0 = [...be16(1), ...be16(0x8825), ...be16(4), ...be32(1), ...be32(26), ...be32(0)]; // 8..26
    const gpsAt = 26;
    const dataAt = gpsAt + 2 + 4 * 12 + 4;
    const gps = [
      ...be16(4),
      ...be16(1), ...be16(2), ...be32(2), 0x4e, 0, 0, 0,
      ...be16(2), ...be16(5), ...be32(3), ...be32(dataAt),
      ...be16(3), ...be16(2), ...be32(2), 0x45, 0, 0, 0,
      ...be16(4), ...be16(5), ...be32(3), ...be32(dataAt + 24),
      ...be32(0),
      ...be32(10), ...be32(1), ...be32(30), ...be32(1), ...be32(0), ...be32(1),
      ...be32(76), ...be32(1), ...be32(15), ...be32(1), ...be32(0), ...be32(1),
    ];
    const tiff = [0x4d, 0x4d, 0, 42, ...be32(8), ...ifd0, ...gps];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const app1 = [0xff, 0xe1, ...be16(body.length + 2), ...body];
    const r = readJpegExifLocation(jpeg(app1, SCAN));
    assert.equal(r.latitude, 10.5);
    assert.equal(r.longitude, 76.25);
  });

  it('dmsToDegrees and exifLocalTime edge cases', () => {
    assert.equal(dmsToDegrees([91, 0, 0], 'N', 90), null);
    assert.equal(dmsToDegrees([1, 30, 0], 'w', 180), -1.5);
    assert.equal(exifLocalTime('2026-12-07T20:00:00Z', 330)?.dateTime, '2026:12:08 01:30:00');
    assert.equal(exifLocalTime('2026-12-07T20:00:00Z', -300)?.offset, '-05:00');
    assert.equal(exifTimeToIso('1999:01:01 00:00:00', null, 330, Date.now()), null);
    assert.equal(exifTimeToIso('2026:12:07 14:32:05', null, 330, Date.parse('2027-01-01')), '2026-12-07T09:02:05.000Z');
  });
});

describe('D79 insurer attachment location', () => {
  const sha = 'ab'.repeat(32);
  it('JPEG with GPS and a zone-less time: IST', () => {
    const img = withExif(jpeg(APP0, SCAN), exifApp1({ latitude: 28.6139, longitude: 77.209, capturedAt: '2026-12-06T08:00:00Z', offsetMin: 330 }))!;
    // drop the offset tag effect: the writer always writes one, so this checks the offset path; zone-less is covered by exifTimeToIso
    const loc = attachmentLocation(sha, 'image/jpeg', img, Date.parse('2027-01-01'));
    assert.ok(loc && Math.abs(loc.latitude - 28.6139) < 1e-6);
    assert.equal(loc?.takenAt, '2026-12-06T08:00:00.000Z');
  });
  it('no GPS, not a JPEG, bad hash: null', () => {
    const noGps = withExif(jpeg(SCAN), exifApp1({ capturedAt: '2026-12-06T08:00:00Z' }))!;
    assert.equal(attachmentLocation(sha, 'image/jpeg', noGps, Date.now()), null);
    const img = withExif(jpeg(SCAN), exifApp1({ latitude: 1, longitude: 2 }))!;
    assert.equal(attachmentLocation(sha, 'application/pdf', img, Date.now()), null);
    assert.equal(attachmentLocation('XYZ', 'image/jpeg', img, Date.now()), null);
    assert.equal(attachmentLocation(sha, 'image/JPEG', img, Date.now())?.takenAt, null);
  });
});
