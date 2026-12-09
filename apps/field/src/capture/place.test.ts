// D79: place names, picker / file EXIF GPS, place lookup retry before upload, EXIF on copies, time source.
import { describe, expect, it } from 'vitest';
import { exifApp1, withExif } from '../../../../supabase/functions/_shared/location/exif-write.ts';
import { readJpegExifLocation } from '../../../../supabase/functions/_shared/location/exif.ts';
import { locationLine } from '../../../../supabase/functions/_shared/location/line.ts';
import { item, newFile, setup } from '../outbox/fakes.test-helpers';
import { MAX_PLACE_TRIES } from '../outbox/types';
import { copyExif, type CopyEngine, makeCopies } from './copies';
import { pickCaptureTimeWithSource } from './exif';
import { gpsFromExifTags, makePlaceLookup, mergeFileExif, placeFromAddress } from './place';

describe('placeFromAddress', () => {
  it('locality and city, deduplicated; sub-region when no city; state as the last resort', () => {
    expect(placeFromAddress({ district: 'Hazratganj', city: 'Lucknow', region: 'Uttar Pradesh' })).toBe('Hazratganj, Lucknow');
    expect(placeFromAddress({ district: 'Lucknow', city: 'lucknow' })).toBe('Lucknow');
    expect(placeFromAddress({ district: null, city: null, subregion: 'Barabanki', region: 'Uttar Pradesh' })).toBe('Barabanki');
    expect(placeFromAddress({ region: 'Uttar Pradesh' })).toBe('Uttar Pradesh');
    expect(placeFromAddress({})).toBeNull();
    expect(placeFromAddress(null)).toBeNull();
  });
});

describe('makePlaceLookup', () => {
  it('caches per ~110 m and never throws', async () => {
    let calls = 0;
    const look = makePlaceLookup(async () => { calls++; return [{ district: 'Hazratganj', city: 'Lucknow' }]; }, 1000);
    expect(await look(26.84671, 80.94621)).toBe('Hazratganj, Lucknow');
    expect(await look(26.84679, 80.94629)).toBe('Hazratganj, Lucknow');
    expect(calls).toBe(1);
    const bad = makePlaceLookup(async () => { throw new Error('offline'); }, 1000);
    expect(await bad(1, 2)).toBeNull();
    const empty = makePlaceLookup(async () => [], 1000);
    expect(await empty(1, 2)).toBeNull();
  });
  it('gives up after the time limit', async () => {
    const slow = makePlaceLookup(() => new Promise(() => {}), 10);
    expect(await slow(1, 2)).toBeNull();
  });
});

describe('gpsFromExifTags (image picker EXIF)', () => {
  it('reads decimal, rational strings and arrays with references', () => {
    expect(gpsFromExifTags({ GPSLatitude: 26.8467, GPSLongitude: 80.9462 })).toEqual({ latitude: 26.8467, longitude: 80.9462, accuracy_m: null });
    expect(gpsFromExifTags({ GPSLatitude: 33.5, GPSLatitudeRef: 'S', GPSLongitude: 70.25, GPSLongitudeRef: 'W' })).toEqual({ latitude: -33.5, longitude: -70.25, accuracy_m: null });
    expect(gpsFromExifTags({ GPSLatitude: '26/1,30/1,0/1', GPSLatitudeRef: 'N', GPSLongitude: [80, 15, 0], GPSLongitudeRef: 'E' })).toEqual({ latitude: 26.5, longitude: 80.25, accuracy_m: null });
  });
  it('none for missing, redacted (0,0) or unreadable values', () => {
    expect(gpsFromExifTags(null)).toBeNull();
    expect(gpsFromExifTags({ GPSLatitude: 0, GPSLongitude: 0 })).toBeNull();
    expect(gpsFromExifTags({ GPSLatitude: 'north', GPSLongitude: 2 })).toBeNull();
    expect(gpsFromExifTags({ GPSLatitude: 95, GPSLongitude: 2 })).toBeNull();
  });
});

describe('mergeFileExif', () => {
  const file = { latitude: 19.07, longitude: 72.87, dateTime: '2026:12:07 14:32:05', offset: '+05:30' };
  it('file EXIF fills what the picker lacked', () => {
    expect(mergeFileExif(null, file)).toEqual({
      exif: { DateTimeOriginal: '2026:12:07 14:32:05', OffsetTimeOriginal: '+05:30' },
      gps: { latitude: 19.07, longitude: 72.87, accuracy_m: null },
    });
  });
  it('the picker wins when it has GPS and a date', () => {
    const r = mergeFileExif({ DateTime: '2026:01:01 10:00:00', GPSLatitude: 1, GPSLongitude: 2 }, file);
    expect(r.gps).toEqual({ latitude: 1, longitude: 2, accuracy_m: null });
    expect(r.exif).toEqual({ DateTime: '2026:01:01 10:00:00', GPSLatitude: 1, GPSLongitude: 2 });
  });
  it('nothing anywhere: no EXIF, no GPS', () => {
    expect(mergeFileExif(null, null)).toEqual({ exif: null, gps: null });
  });
});

describe('pickCaptureTimeWithSource', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  it('exif, then file time, then received', () => {
    expect(pickCaptureTimeWithSource({ DateTimeOriginal: '2026:12:07 14:32:05', OffsetTimeOriginal: '+05:30' }, null, now, -330))
      .toEqual({ iso: '2026-12-07T09:02:05.000Z', source: 'exif' });
    expect(pickCaptureTimeWithSource(null, Date.parse('2026-12-06T00:00:00Z'), now, -330).source).toBe('file');
    expect(pickCaptureTimeWithSource(null, null, now, -330)).toEqual({ iso: new Date(now).toISOString(), source: 'received' });
  });
});

describe('copies carry GPS + time EXIF (D79)', () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda, 0x00, 0x02, 0x12, 0x34, 0xff, 0xd9]);
  it('copyExif: camera shot with GPS and shutter time', () => {
    const app1 = copyExif({ local_path: 'x', mime_type: 'image/jpeg', evidence_type: 'photo', capture_source: 'camera', gps: { latitude: 26.8467, longitude: 80.9462, accuracy_m: 5 }, device_captured_at: '2026-12-07T09:02:00Z', capture_time_source: 'shutter' });
    const r = readJpegExifLocation(withExif(jpeg, app1)!);
    expect(r.latitude).toBeCloseTo(26.8467, 5);
    expect(r.dateTime).toBe('2026:12:07 14:32:00');
  });
  it('copyExif: a gallery file with a file-time only gets no date', () => {
    const app1 = copyExif({ local_path: 'x', mime_type: 'image/jpeg', evidence_type: 'photo', capture_source: 'gallery', gps: null, device_captured_at: '2026-12-07T09:02:00Z', capture_time_source: 'file' });
    expect(readJpegExifLocation(withExif(jpeg, app1)!)).toEqual({ latitude: null, longitude: null, dateTime: null, offset: null });
  });
  it('makeCopies stamps each copy before hashing it', async () => {
    const order: string[] = [];
    let n = 0;
    const engine: CopyEngine = {
      async open() {
        return { width: 2048, height: 1536, async save() { n++; return { uri: `file:///cache/t${n}.jpg`, width: 1024, height: 768 }; } };
      },
      async sha256(uri) { order.push(`hash ${uri}`); return 'a'.repeat(64); },
      async fileSize(uri) { order.push(`size ${uri}`); return 1000; },
      async adopt(_uri, name) { return `file:///sandbox/${name}`; },
      async remove() {},
      async stampExif(uri, app1) { order.push(`stamp ${uri} ${app1[0] === 0xff && app1[1] === 0xe1}`); },
    };
    const copies = await makeCopies(engine, { local_path: 'o', mime_type: 'image/jpeg', evidence_type: 'photo', capture_source: 'camera', gps: null }, 'f1');
    expect(copies).toHaveLength(2);
    expect(order.slice(0, 3)).toEqual(['stamp file:///cache/t1.jpg true', 'size file:///cache/t1.jpg', 'hash file:///cache/t1.jpg']);
  });
  it('a failed stamp keeps the copy', async () => {
    const engine: CopyEngine = {
      async open() { return { width: 100, height: 100, async save() { return { uri: 'file:///cache/t.jpg', width: 100, height: 100 }; } }; },
      async sha256() { return 'b'.repeat(64); },
      async fileSize() { return 500; },
      async adopt(_u, name) { return `file:///sandbox/${name}`; },
      async remove() {},
      async stampExif() { throw new Error('disk'); },
    };
    expect(await makeCopies(engine, { local_path: 'o', mime_type: 'image/jpeg', evidence_type: 'photo' }, 'f2')).toHaveLength(2);
  });
});

describe('outbox: place lookup before upload (D79)', () => {
  it('a missing place is looked up before posting and sent with the file', async () => {
    const asked: string[] = [];
    const { outbox, server } = setup({ lookupPlace: async (la, lo) => { asked.push(`${la},${lo}`); return 'Hazratganj, Lucknow'; } });
    await outbox.init();
    await outbox.enqueue(item([newFile({ capture_time_source: 'shutter' }), newFile({ gps: null, capture_source: 'gallery', capture_time_source: 'file' })]));
    outbox.setOnline(true);
    await outbox.run();
    const post = server.postCalls[0]!;
    expect(asked).toEqual(['19.07,72.87']);
    expect(post.items[0]!.capture_place).toBe('Hazratganj, Lucknow');
    expect(post.items[0]!.capture_time_source).toBe('shutter');
    expect(post.items[1]!.capture_place).toBeUndefined();
    expect(post.items[1]!.capture_time_source).toBe('file');
  });
  it('a place found at capture is not looked up again; old items send neither key', async () => {
    let calls = 0;
    const { outbox, server } = setup({ lookupPlace: async () => { calls++; return 'X'; } });
    await outbox.init();
    await outbox.enqueue(item([newFile({ capture_place: 'Gomti Nagar, Lucknow' })]));
    outbox.setOnline(true);
    await outbox.run();
    expect(calls).toBe(0);
    expect(server.postCalls[0]!.items[0]!.capture_place).toBe('Gomti Nagar, Lucknow');
    expect(server.postCalls[0]!.items[0]!.capture_time_source).toBeUndefined();
  });
  it('no answer: counted, and after MAX_PLACE_TRIES the file goes with coordinates only', async () => {
    let calls = 0;
    const { outbox, server } = setup({ lookupPlace: async () => { calls++; return null; } });
    await outbox.init();
    await outbox.enqueue(item([newFile({ place_tries: MAX_PLACE_TRIES - 1 })]));
    outbox.setOnline(true);
    await outbox.run();
    expect(calls).toBe(1);
    expect(server.postCalls[0]!.items[0]!.capture_place).toBeUndefined();
    expect(server.postCalls[0]!.items[0]!.latitude).toBe(19.07);
  });
  it('the line shown on the phone before sending uses the same rules', () => {
    expect(locationLine({ capture_source: 'camera', evidence_type: 'photo', latitude: 19.07, longitude: 72.87, capture_place: 'Bandra, Mumbai', capture_time_source: 'shutter', device_captured_at: '2026-11-14T09:00:00.000Z' }))
      .toBe('19.0700, 72.8700 · Bandra, Mumbai · 14 Nov 2026, 14:30');
  });
});
