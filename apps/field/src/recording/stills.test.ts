import { describe, expect, it } from 'vitest';
import type { PlayerPart } from './player';
import { END_INSET_MS, LINK_TTL_MS, STILL_CACHE, StillFrames, stillRequest, type Still } from './stills';

const parts: PlayerPart[] = [
  { part: 2, duration_ms: 30_000, local: null, evidence_id: 'ev-2' },
  { part: 1, duration_ms: 60_000, local: 'file:///p1.mp4', evidence_id: 'ev-1' },
];

describe('stillRequest', () => {
  it('finds the part and the offset in it; local file first', () => {
    expect(stillRequest(parts, 12_345)).toEqual({ key: 'file:///p1.mp4@123', local: 'file:///p1.mp4', evidence_id: 'ev-1', offset_ms: 12_345 });
    expect(stillRequest(parts, 70_000)).toMatchObject({ local: null, evidence_id: 'ev-2', offset_ms: 10_000, key: 'ev:ev-2@100' });
  });

  it('stays a little inside the end of a part (last frame, not past the file)', () => {
    expect(stillRequest(parts, 90_000)!.offset_ms).toBe(30_000 - END_INSET_MS);
    expect(stillRequest(parts, 59_990)!.offset_ms).toBe(60_000 - END_INSET_MS);
  });

  it('nothing to show from: no parts, or a part with neither a file nor a server id', () => {
    expect(stillRequest([], 0)).toBeNull();
    expect(stillRequest([{ part: 1, duration_ms: 5_000, local: null, evidence_id: null }], 100)).toBeNull();
  });

  it('a file of unknown length: the frame at the start', () => {
    expect(stillRequest([{ part: 1, duration_ms: 0, local: 'file:///v.mp4', evidence_id: null }], 9_000)).toMatchObject({ offset_ms: 0 });
  });
});

function setup() {
  const grabs: string[] = [];
  const removed: string[] = [];
  const links: string[] = [];
  let clock = 0;
  let fail = false;
  let n = 0;
  const stills = new StillFrames({
    grab: async (uri, at): Promise<Still> => {
      grabs.push(`${uri}@${at}`);
      if (fail) throw new Error('bad');
      return { uri: `file:///still-${++n}.jpg`, width: 720, height: 1280 };
    },
    link: async (id) => { links.push(id); return `https://r2/${id}?t=${links.length}`; },
    remove: (u) => removed.push(u),
    now: () => clock,
  });
  return { stills, grabs, removed, links, tick: (ms: number) => { clock += ms; }, failNext: (v: boolean) => { fail = v; } };
}

describe('StillFrames', () => {
  it('makes a frame once per part and tenth of a second; the same request again is the cached frame', async () => {
    const { stills, grabs } = setup();
    const a = await stills.get(stillRequest(parts, 1_000)!);
    const b = await stills.get(stillRequest(parts, 1_040)!);
    expect(a).toEqual(b);
    expect(grabs).toEqual(['file:///p1.mp4@1000']);
    expect(stills.peek(stillRequest(parts, 1_000)!)).toEqual(a);
  });

  it('two requests at once for the same frame share the work', async () => {
    const { stills, grabs } = setup();
    const r = stillRequest(parts, 5_000)!;
    const [a, b] = await Promise.all([stills.get(r), stills.get(r)]);
    expect(a).toEqual(b);
    expect(grabs).toHaveLength(1);
  });

  it('a server part goes through a link, reused for a few minutes, then fetched again', async () => {
    const { stills, grabs, links, tick } = setup();
    await stills.get(stillRequest(parts, 61_000)!);
    await stills.get(stillRequest(parts, 65_000)!);
    expect(links).toEqual(['ev-2']);
    tick(LINK_TTL_MS + 1);
    await stills.get(stillRequest(parts, 70_000)!);
    expect(links).toEqual(['ev-2', 'ev-2']);
    expect(grabs[0]).toBe('https://r2/ev-2?t=1@1000');
  });

  it('a failed frame gives null, is not cached and drops the link', async () => {
    const { stills, links, failNext } = setup();
    failNext(true);
    expect(await stills.get(stillRequest(parts, 61_000)!)).toBeNull();
    failNext(false);
    expect(await stills.get(stillRequest(parts, 61_000)!)).not.toBeNull();
    expect(links).toEqual(['ev-2', 'ev-2']);
  });

  it('keeps the newest frames and deletes the files of the ones it lets go', async () => {
    const { stills, removed } = setup();
    for (let i = 0; i < STILL_CACHE + 2; i++) await stills.get(stillRequest(parts, i * 1_000)!);
    expect(removed).toEqual(['file:///still-1.jpg', 'file:///still-2.jpg']);
    stills.clear();
    expect(removed).toHaveLength(STILL_CACHE + 2);
  });

  it('latest(): only the newest request of one place gets its frame (fast ±1 s taps)', async () => {
    const { stills } = setup();
    const get = stills.latest();
    const first = get(stillRequest(parts, 1_000)!);
    const second = get(stillRequest(parts, 2_000)!);
    expect(await first).toBeNull();
    expect(await second).not.toBeNull();
  });
});
