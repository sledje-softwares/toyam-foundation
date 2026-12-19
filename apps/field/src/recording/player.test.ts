import { describe, expect, it } from 'vitest';
import { PLAYER_TEXT, SequencePlayer, type PlayerEngine, type PlayerPart } from './player';

class FakeEngine implements PlayerEngine {
  log: string[] = [];
  pos = 0;
  failLoad = new Set<string>();
  private ended: (() => void)[] = [];
  async load(uri: string) {
    this.log.push(`load ${uri}`);
    if (this.failLoad.has(uri)) throw new Error('bad');
    this.pos = 0;
    return { duration_ms: 1 };
  }
  play() { this.log.push('play'); }
  pause() { this.log.push('pause'); }
  async seek(ms: number) { this.log.push(`seek ${ms}`); this.pos = ms; }
  position() { return this.pos; }
  release() { this.log.push('release'); }
  onEnded(cb: () => void) { this.ended.push(cb); return () => {}; }
  end() { for (const cb of this.ended) cb(); }
}

const parts: PlayerPart[] = [
  { part: 2, duration_ms: 30_000, local: null, evidence_id: 'ev-2' },
  { part: 1, duration_ms: 60_000, local: 'file:///p1.m4a', evidence_id: 'ev-1' },
];

function setup(linkOk = true) {
  const engine = new FakeEngine();
  let tick: (() => void) | null = null;
  const links: string[] = [];
  const player = new SequencePlayer({
    engine, link: async (id) => { links.push(id); return linkOk ? `https://r2/${id}` : null; },
    every: (_ms, fn) => { tick = fn; return () => { tick = null; }; },
  });
  return { engine, player, links, tick: () => tick?.() };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('sequence player', () => {
  it('plays from a timeline position: the right part, the offset inside it', async () => {
    const { engine, player } = setup();
    await player.play('rec:a', parts, 70_000);
    expect(engine.log).toEqual(['pause', 'load https://r2/ev-2', 'seek 10000', 'play']);
    expect(player.snapshot()).toMatchObject({ owner: 'rec:a', playing: true, position_ms: 70_000, total_ms: 90_000 });
  });

  it('prefers the local file; moves on to the next part at the end of one; stops at the end', async () => {
    const { engine, player, links } = setup();
    await player.play('rec:a', parts);
    expect(engine.log).toContain('load file:///p1.m4a');
    engine.end();
    await settle();
    expect(links).toEqual(['ev-2']);
    expect(player.snapshot()).toMatchObject({ playing: true, position_ms: 60_000 });
    engine.end();
    await settle();
    expect(player.snapshot()).toMatchObject({ playing: false, position_ms: 90_000 });
  });

  it('polls the position and stops at the end of a range (a crop)', async () => {
    const { engine, player, tick } = setup();
    await player.play('rec:a', parts, 5_000, 8_000);
    engine.pos = 7_000;
    tick();
    expect(player.snapshot().position_ms).toBe(7_000);
    engine.pos = 8_100;
    tick();
    expect(player.snapshot()).toMatchObject({ playing: false, position_ms: 8_000, range: { start_ms: 5_000, end_ms: 8_000 } });
  });

  it('a part not on the phone and no link: says it needs a connection', async () => {
    const { player } = setup(false);
    await player.play('crop', parts, 61_000);
    expect(player.snapshot()).toMatchObject({ playing: false, problem: PLAYER_TEXT.needsConnection });
  });

  it('a file that will not open: says so', async () => {
    const { engine, player } = setup();
    engine.failLoad.add('file:///p1.m4a');
    await player.play('crop', parts, 0);
    expect(player.snapshot().problem).toBe(PLAYER_TEXT.cannotPlay);
  });

  it('pause / resume / seek / stop; a new owner takes over', async () => {
    const { engine, player } = setup();
    await player.play('rec:a', parts, 0);
    engine.pos = 4_000;
    player.pause();
    expect(player.snapshot()).toMatchObject({ playing: false, position_ms: 4_000 });
    await player.seek(20_000);
    expect(player.snapshot().position_ms).toBe(20_000);
    await player.resume();
    expect(player.snapshot()).toMatchObject({ playing: true, position_ms: 20_000 });
    await player.play('rec:b', parts, 0);
    expect(player.owns('rec:a')).toBe(false);
    player.stop('rec:a'); // not the owner: nothing happens
    expect(player.owns('rec:b')).toBe(true);
    player.stop('rec:b');
    expect(player.snapshot().owner).toBeNull();
    expect(engine.log).toContain('release');
  });

  it('a single video of unknown length takes the length of the loaded file (timeline and position work)', async () => {
    const { engine, player } = setup();
    engine.load = async (uri: string) => { engine.log.push(`load ${uri}`); engine.pos = 0; return { duration_ms: 42_000 }; };
    await player.play('file:v', [{ part: 1, duration_ms: 0, local: 'file:///v.mp4', evidence_id: null }], 0);
    expect(player.snapshot()).toMatchObject({ playing: true, total_ms: 42_000 });
    player.pause();
    await player.seek(30_000);
    expect(player.snapshot().position_ms).toBe(30_000);
    await player.resume();
    expect(engine.log.slice(-2)).toEqual(['seek 30000', 'play']);
  });

  it('moving: false at Play, a seek and a pause; true once the position advanced (the video picture is live)', async () => {
    const { engine, player, tick } = setup();
    await player.play('rec:a', parts, 1_000);
    expect(player.snapshot()).toMatchObject({ playing: true, moving: false });
    engine.pos = 1_050;
    tick();
    expect(player.snapshot().moving).toBe(false);
    engine.pos = 1_300;
    tick();
    expect(player.snapshot().moving).toBe(true);
    await player.seek(20_000);
    expect(player.snapshot()).toMatchObject({ playing: true, moving: false, position_ms: 20_000 });
    player.pause();
    expect(player.snapshot().moving).toBe(false);
  });
});
