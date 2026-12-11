import { describe, expect, it } from 'vitest';
import {
  addCrop, clock, CROP_MAX_MS, cropRangeText, cropsForServer, cropsProblem, cropTitle, keptLine, keptMs, locate, nudgeCrop, parseCrops,
  partsComplete, partsInRange, partsOutsideCrops, placeParts, removeCrop, renameCrop, sameCrops, setCropItem, sortCrops, totalMs, type Crop,
} from './timeline';

const c = (s: number, e: number, over: Partial<Crop> = {}): Crop => ({ start_ms: s, end_ms: e, name: null, checklist_item_id: null, ...over });
const parts = [{ part: 2, duration_ms: 30_000 }, { part: 1, duration_ms: 60_000 }, { part: 3, duration_ms: 15_000 }];

describe('timeline', () => {
  it('lays parts end to end by part number', () => {
    const p = placeParts(parts);
    expect(p.map((x) => [x.part, x.start_ms])).toEqual([[1, 0], [2, 60_000], [3, 90_000]]);
    expect(totalMs(parts)).toBe(105_000);
  });

  it('finds the part and offset of a position (past the end: the last part)', () => {
    const p = placeParts(parts);
    expect(locate(p, 0)).toEqual({ index: 0, offset_ms: 0 });
    expect(locate(p, 60_000)).toEqual({ index: 1, offset_ms: 0 });
    expect(locate(p, 95_500)).toEqual({ index: 2, offset_ms: 5_500 });
    expect(locate(p, 999_999)).toEqual({ index: 2, offset_ms: 15_000 });
    expect(locate([], 0)).toBeNull();
  });

  it('knows when parts are 1..n', () => {
    expect(partsComplete(parts)).toBe(true);
    expect(partsComplete([{ part: 1 }, { part: 3 }])).toBe(false);
    expect(partsComplete([{ part: 2 }])).toBe(false);
    expect(partsComplete([])).toBe(false);
  });

  it('parts a range touches, and parts outside every crop (partly cut parts stay)', () => {
    const p = placeParts(parts);
    expect(partsInRange(p, 50_000, 61_000).map((x) => x.part)).toEqual([1, 2]);
    expect(partsInRange(p, 60_000, 90_000).map((x) => x.part)).toEqual([2]);
    expect(partsOutsideCrops(p, [c(10_000, 20_000)])).toEqual([2, 3]);
    expect(partsOutsideCrops(p, [c(59_000, 61_000), c(100_000, 101_000)])).toEqual([]);
  });
});

describe('crop rules (mirror private.recording_crops_problem)', () => {
  const total = 120_000;
  it('accepts a sorted list of 1..20 non-overlapping crops of 1 s..10 min inside the recording; touching is fine', () => {
    expect(cropsProblem([c(0, 1_000), c(1_000, 5_000)], total)).toBeNull();
    expect(cropsProblem([c(10_000, 20_000), c(0, 5_000)], total)).toBeNull(); // checked in time order
  });
  it('refuses count, length, overlap, outside, names and items', () => {
    expect(cropsProblem([], total)?.code).toBe('crops_count');
    expect(cropsProblem(Array.from({ length: 21 }, (_, i) => c(i * 2_000, i * 2_000 + 1_000)), 1_000_000)?.code).toBe('crops_count');
    expect(cropsProblem([c(0, 999)], total)?.code).toBe('crop_too_short');
    expect(cropsProblem([c(0, CROP_MAX_MS + 1)], 2_000_000)?.code).toBe('crop_too_long');
    expect(cropsProblem([c(0, CROP_MAX_MS)], 2_000_000)).toBeNull();
    expect(cropsProblem([c(110_000, 120_001)], total)?.code).toBe('crop_outside_recording');
    expect(cropsProblem([c(0, 5_000), c(4_999, 9_000)], total)).toMatchObject({ code: 'crops_overlap', crop: 2 });
    expect(cropsProblem([c(0, 5_000, { name: 'x'.repeat(81) })], total)?.code).toBe('crop_name_too_long');
    expect(cropsProblem([c(0, 5_000, { name: `  ${'x'.repeat(80)}  ` })], total)).toBeNull();
    expect(cropsProblem([c(0, 5_000, { name: 'a\u0007b' })], total)?.code).toBe('crops_invalid');
    expect(cropsProblem([c(0, 5_000, { checklist_item_id: 'i-2' })], total, new Set(['i-1']))?.code).toBe('crop_item_not_on_task');
    expect(cropsProblem([c(0, 5_000, { checklist_item_id: 'i-2' })], total, null)).toBeNull();
    expect(cropsProblem([c(0.5, 5_000)], total)?.code).toBe('crops_invalid');
  });

  it('sends exactly the four keys, sorted, names normalised, ids lower case', () => {
    expect(cropsForServer([c(5_000, 9_000, { name: '  Driver   statement ', checklist_item_id: 'ABC' }), c(0, 1_000, { name: '   ' })])).toEqual([
      { start_ms: 0, end_ms: 1_000, name: null, checklist_item_id: null },
      { start_ms: 5_000, end_ms: 9_000, name: 'Driver statement', checklist_item_id: 'abc' },
    ]);
  });

  it('reads the server list, skipping broken entries', () => {
    expect(parseCrops([{ start_ms: 5, end_ms: 2 }, { start_ms: 3000, end_ms: 4000, name: 'A' }, null, { start_ms: 0, end_ms: 1000 }])).toEqual([
      c(0, 1000), c(3000, 4000, { name: 'A' }),
    ]);
    expect(parseCrops('x')).toBeNull();
  });
});

describe('editing', () => {
  const total = 300_000;
  it('Start here / End here adds a crop (backwards marks turned round) and keeps the list sorted', () => {
    const r = addCrop([c(100_000, 110_000)], { start_ms: 30_000 }, 10_000, total, 'item-1');
    expect(r).toEqual({ ok: true, crops: [c(10_000, 30_000, { checklist_item_id: 'item-1' }), c(100_000, 110_000)], index: 0 });
  });
  it('refuses a crop that is too short, too long or overlaps (list unchanged)', () => {
    expect(addCrop([], { start_ms: 1_000 }, 1_500, total, null)).toMatchObject({ ok: false });
    expect(addCrop([], { start_ms: 0 }, CROP_MAX_MS + 1_000, 2_000_000, null)).toMatchObject({ ok: false });
    expect(addCrop([c(10_000, 20_000)], { start_ms: 15_000 }, 25_000, total, null)).toMatchObject({ ok: false, text: expect.stringContaining('crop 1') });
    expect(addCrop([], { start_ms: 290_000 }, 400_000, total, null)).toMatchObject({ ok: true, crops: [c(290_000, 300_000)] });
  });
  it('±1 s moves an edge, never past a neighbour, the recording or under 1 s', () => {
    const list = [c(10_000, 20_000), c(25_000, 30_000)];
    expect(nudgeCrop(list, 0, 'end', 1_000, total)).toMatchObject({ ok: true, crops: [c(10_000, 21_000), c(25_000, 30_000)] });
    expect(nudgeCrop([c(10_000, 24_500), c(25_000, 30_000)], 0, 'end', 1_000, total)).toMatchObject({ ok: true, crops: [c(10_000, 25_000), c(25_000, 30_000)] });
    expect(nudgeCrop(list, 1, 'start', -10_000, total)).toMatchObject({ ok: true, crops: [c(10_000, 20_000), c(20_000, 30_000)] });
    expect(nudgeCrop([c(0, 5_000)], 0, 'start', -1_000, total)).toMatchObject({ ok: true, crops: [c(0, 5_000)] });
    expect(nudgeCrop([c(0, 1_000)], 0, 'end', -1_000, total)).toMatchObject({ ok: true, crops: [c(0, 1_000)] });
    expect(nudgeCrop(list, 5, 'end', 1_000, total)).toMatchObject({ ok: false });
  });
  it('remove, rename, item, compare', () => {
    const list = [c(10_000, 20_000), c(0, 5_000)];
    expect(removeCrop(list, 0)).toEqual([c(10_000, 20_000)]);
    expect(renameCrop(list, 1, 'Spot')[1]!.name).toBe('Spot');
    expect(setCropItem(list, 0, 'i')[0]!.checklist_item_id).toBe('i');
    expect(sameCrops(list, sortCrops(list))).toBe(true);
    expect(sameCrops(list, [c(0, 5_000)])).toBe(false);
    expect(sameCrops(null, null)).toBe(true);
  });
});

describe('text', () => {
  it('clock, lengths and titles', () => {
    expect(clock(7_900)).toBe('0:07');
    expect(clock(87_000)).toBe('1:27');
    expect(clock(3_723_000)).toBe('1:02:03');
    expect(clock(-5)).toBe('0:00');
    expect(cropRangeText(c(133_000, 220_000))).toBe('2:13 – 3:40 · 1:27');
    expect(cropTitle(c(0, 1, { name: ' Driver ' }), 0)).toBe('Driver');
    expect(cropTitle(c(0, 1), 1)).toBe('Crop 2');
    expect(keptMs([c(0, 1_000), c(2_000, 4_000)])).toBe(3_000);
    expect(keptLine([c(0, 130_000), c(200_000, 320_000)], 465_000)).toBe('2 crops · 4:10 kept of 7:45');
  });
});
