// D86 piece A: the MP4 cutter (services/pipeline/src/recording-cut) on MediaRecorder-style parts. Fixtures in
// test/fixtures/recording: H.264 Baseline frames from Chrome's WebCodecs (128x96, 30 fps, keyframe every 30 frames,
// 3 s per part) + silent AAC-LC mono 44.1 kHz frames of varied sizes, laid out like MPEG4Writer (moov at the end or
// in front, 1 s chunks, empty edits, 90° matrix, udta). Independent check: GStreamer's qtdemux (when installed)
// demuxes every output and gives the running times of both tracks. Chrome decode checks: tools/verify-chrome.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { cutInMemory, locateMoov, parseMoov, parseMp4, planCut, ptsS, writeCut } from '../src/recording-cut/index.ts';
import type { MovieIndex, TrackIndex } from '../src/recording-cut/index.ts';
import { children, Mp4Error } from '../src/recording-cut/boxes.ts';
import { parseAsc, silentAacFrame } from '../src/recording-cut/aac.ts';
import { aacTrack, ascLc, avc1Entry, mp4aEntry, muxRecorderStyle, ROTATE_90, videoTrack } from './recording-fixtures.ts';
import type { FxTrack } from './recording-fixtures.ts';

const FX = fileURLToPath(new URL('./fixtures/recording/', import.meta.url));
const load = (name: string) => new Uint8Array(readFileSync(join(FX, name)));
const video = [1, 2, 3].map((n) => load(`video-part${n}.mp4`));
const audio = [1, 2, 3].map((n) => load(`audio-part${n}.m4a`));
const other = load('video-other-config.mp4');
const hasGst = spawnSync('gst-launch-1.0', ['--version']).status === 0;

/** Payload bytes of sample i of a track. */
const sampleBytes = (file: Uint8Array, t: TrackIndex, i: number) => file.subarray(t.offsets[i], t.offsets[i] + t.sizes[i]);
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Every output sample (except inserted silence / in-band parameter sets) equals some source sample, in order. */
function assertSamplesCopied(out: Uint8Array, parts: Uint8Array[], kind: 'video' | 'audio', skipLiteral = true) {
  const o = parseMp4(out)[kind]!;
  const srcs: Uint8Array[] = [];
  for (const p of parts) { const t = parseMp4(p)[kind]!; for (let i = 0; i < t.sampleCount; i++) srcs.push(sampleBytes(p, t, i)); }
  let j = 0;
  for (let i = 0; i < o.sampleCount; i++) {
    const b = sampleBytes(out, o, i);
    let k = j;
    while (k < srcs.length && !eq(srcs[k], b)) k++;
    if (k === srcs.length) { if (skipLiteral) continue; assert.fail(`${kind} sample ${i} not found in the sources`); }
    j = k + 1;
  }
}

/** Box order and index consistency of an output file. */
function assertWellFormed(out: Uint8Array): MovieIndex {
  const top = children(out, 0, out.length).map((b) => b.type);
  assert.deepEqual(top, ['ftyp', 'moov', 'mdat'], 'faststart order');
  const m = parseMp4(out);
  const mdat = m.mdat[0];
  for (const t of m.tracks) {
    for (let i = 0; i < t.sampleCount; i++) {
      assert.ok(t.offsets[i] >= mdat.start && t.offsets[i] + t.sizes[i] <= mdat.end, `${t.kind} sample ${i} inside mdat`);
      if (i) assert.ok(t.dts[i] > t.dts[i - 1], 'dts increasing');
    }
  }
  // mdat bytes are exactly the samples (no gaps, no overlaps)
  const total = m.tracks.reduce((a, t) => a + t.sizes.reduce((x, y) => x + y, 0), 0);
  assert.equal(total, mdat.end - mdat.start);
  return m;
}

/** Durations in mvhd / tkhd / mdhd agree with the sample tables (ms, ±1). */
function assertDurations(out: Uint8Array, expectMs: number) {
  const m = parseMp4(out);
  assert.ok(m.duration >= expectMs - 2 && m.duration <= expectMs + 12, `mvhd ${m.duration} vs ${expectMs}`); // last AAC frame: up to half a frame past the end
  for (const t of m.tracks) {
    const sum = t.durations.reduce((a, b) => a + b, 0);
    assert.equal(t.mediaDuration, sum, `${t.kind} mdhd = sum of stts`);
  }
}

// ---------------------------------------------------------------- qtdemux (independent demuxer)

interface GstPad { count: number; firstRunS: number; lastEndRunS: number }
/**
 * Demux with qtdemux into fakesinks and read basesink's debug log: one "chain_unlocked … got times" line per buffer
 * and the configured segments (qtdemux turns edit lists into segments), so times are running times.
 * (gst-launch -v last-message notifications are lossy, so they are not used.)
 */
function gstDemux(bytes: Uint8Array): Record<string, GstPad> {
  const dir = mkdtempSync(join(tmpdir(), 'reccut-'));
  try {
    const f = join(dir, 'x.mp4');
    writeFileSync(f, bytes);
    const m = parseMp4(bytes);
    const args = ['filesrc', `location=${f}`, '!', 'qtdemux', 'name=d'];
    if (m.video) args.push('d.video_0', '!', 'queue', '!', 'fakesink', 'name=v');
    if (m.audio) args.push('d.audio_0', '!', 'queue', '!', 'fakesink', 'name=a');
    const r = spawnSync('gst-launch-1.0', args, {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GST_DEBUG: 'basesink:6', GST_DEBUG_NO_COLOR: '1' },
    });
    assert.equal(r.status, 0, r.stderr.slice(-2000));
    const t = (s: string) => { const [h, mm, rest] = s.split(':'); return +h * 3600 + +mm * 60 + +rest; };
    const pads: Record<string, GstPad & { base: number; start: number }> = {};
    for (const line of r.stderr.split('\n')) {
      const pad = /:<(v|a)> /.exec(line)?.[1];
      if (!pad) continue;
      const p = (pads[pad] ??= { count: 0, firstRunS: NaN, lastEndRunS: 0, base: 0, start: 0 });
      const seg = /configured segment time segment start=([\d:.]+),.* base=([\d:.]+)/.exec(line);
      if (seg) { p.start = t(seg[1]); p.base = t(seg[2]); continue; }
      const buf = /gst_base_sink_chain_unlocked:<.> got times start: ([\d:.]+), end: ([\d:.]+)/.exec(line);
      if (!buf) continue;
      const run = p.base + t(buf[1]) - p.start;
      if (p.count === 0) p.firstRunS = run;
      p.count++;
      p.lastEndRunS = Math.max(p.lastEndRunS, p.base + t(buf[2]) - p.start);
    }
    return pads;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- the fixtures themselves

test('fixtures parse as MediaRecorder-style parts (edits, rotation, moov front / back, user data)', () => {
  const [p1, p2, p3] = video.map(parseMp4);
  for (const p of [p1, p2, p3]) {
    assert.equal(p.video!.codec, 'avc1');
    assert.equal(p.audio!.codec, 'mp4a');
    assert.equal(p.video!.sampleCount, 90);
    assert.equal(p.video!.timescale, 90000);
    assert.equal(p.audio!.timescale, 44100);
    assert.deepEqual([...p.video!.sync!].map((x, i) => x ? i : -1).filter((i) => i >= 0), [0, 30, 60]);
    assert.ok(p.notes.some((n) => n.includes('user data')));
    const mx = new DataView(p.video!.tkhd.matrix.buffer, p.video!.tkhd.matrix.byteOffset, 36);
    assert.deepEqual([...Array(9).keys()].map((k) => mx.getUint32(4 * k)), ROTATE_90);
  }
  assert.equal(p1.audio!.presentationOffsetS, 0.04);
  assert.equal(p2.video!.presentationOffsetS, 0.02);
  assert.ok(p2.moov.start < p2.mdat[0].start, 'part 2 has moov in front');
  assert.ok(p1.moov.start > p1.mdat[0].start, 'part 1 has moov at the end');
  assert.ok(Math.abs(p1.durationS - 3.0354) < 0.001);
  // same encoder settings -> identical avcC / esds across separate encoder sessions (Chrome OpenH264 here)
  assert.ok(eq(p1.video!.codecConfig, p2.video!.codecConfig) && eq(p2.video!.codecConfig, p3.video!.codecConfig));
  assert.ok(eq(p1.audio!.codecConfig, p3.audio!.codecConfig));
  assert.ok(!eq(parseMp4(other).video!.codecConfig, p1.video!.codecConfig));
});

// ---------------------------------------------------------------- cut inside one part

test('cut inside one part: start moves back to the keyframe, samples copied byte for byte, faststart', async () => {
  const { bytes, report } = await cutInMemory(video, { startMs: 1500, endMs: 2500 });
  const m = assertWellFormed(bytes);
  assert.equal(report.startMs, 1000);
  assert.equal(report.preRollMs, 500);
  assert.equal(report.endMs, 2500);
  assert.deepEqual(report.parts, [1]);
  assert.equal(m.video!.sampleCount, 45);                   // frames 30..74
  assert.equal(m.video!.sync![0], 1);
  assert.equal(report.video!.syncSamples, 2);                // frames 30 and 60
  assert.ok(eq(sampleBytes(bytes, m.video!, 0), sampleBytes(video[0], parseMp4(video[0]).video!, 30)));
  assertSamplesCopied(bytes, [video[0]], 'video', false);
  assertSamplesCopied(bytes, [video[0]], 'audio', false);
  assertDurations(bytes, 1500);
  assert.ok(eq(m.video!.tkhd.matrix, parseMp4(video[0]).video!.tkhd.matrix), 'rotation kept');
  assert.equal(m.video!.tkhd.width, 128 << 16);
  assert.equal(m.notes.length, 0, 'no udta / meta copied');
  // default: the audio of the pre-roll is dropped; the audio track starts at the requested start (empty edit)
  assert.ok(Math.abs(m.audio!.presentationOffsetS - 0.5) < 0.0117, `${m.audio!.presentationOffsetS}`);
  assert.ok(Math.abs(m.audio!.sampleCount * 1024 / 44100 - 1.0) < 0.0233);
  assert.equal(report.audio!.startDelayMs, Math.round(m.audio!.presentationOffsetS * 1000));
});

test('preRollAudio keep: the audio starts at the keyframe with the video', async () => {
  const { bytes } = await cutInMemory(video, { startMs: 1500, endMs: 2500 }, { preRollAudio: 'keep' });
  const m = assertWellFormed(bytes);
  assert.ok(Math.abs(ptsS(m.audio!, 0) - ptsS(m.video!, 0)) < 0.0117);
  assert.ok(Math.abs(m.audio!.sampleCount * 1024 / 44100 - 1.5) < 0.0233);
  assertSamplesCopied(bytes, [video[0]], 'audio', false);
});

test('crop starting exactly on a keyframe keeps nothing before it', async () => {
  const { report } = await cutInMemory(video, { startMs: 1000, endMs: 1900 });
  assert.equal(report.preRollMs, 0);
  assert.equal(report.video!.samples, 27);
});

test('crop starting just after a keyframe keeps almost a whole GOP before it (worst case ~1 s)', async () => {
  const { report } = await cutInMemory(video, { startMs: 1990, endMs: 2500 });
  assert.equal(report.startMs, 1000);
  assert.equal(report.preRollMs, 990);
});

// ---------------------------------------------------------------- across parts

test('crop spanning 3 parts: one file, joins in sync, nothing re-encoded', async () => {
  const { bytes, report } = await cutInMemory(video, { startMs: 1500, endMs: 7700 });
  const m = assertWellFormed(bytes);
  assert.deepEqual(report.parts, [1, 2, 3]);
  assert.equal(report.startMs, 1000);
  assert.equal(report.durationMs, 7700 - 1000);
  // frames: part 1 30..89 (60), part 2 all 90, part 3 up to local 1.645 s -> frames 0..49 (50)
  assert.equal(m.video!.sampleCount, 60 + 90 + 50);
  assert.equal(report.video!.entries, 1);
  assert.ok(report.audio!.maxJoinErrorMs <= 11.7, `join error ${report.audio!.maxJoinErrorMs} ms`);
  assertSamplesCopied(bytes, video, 'video', false);
  assertSamplesCopied(bytes, video, 'audio', true);
  assertDurations(bytes, 6700);
  // part 2's first frame lands where the recording timeline puts it: 3.0354 + 0.02 (its edit) - 1.0
  const p2first = 60;
  assert.ok(Math.abs(ptsS(m.video!, p2first) - (3.0354 + 0.02 - 1.0)) < 0.001);
  assert.equal(m.video!.sync![p2first], 1);
});

test('crop spanning 2 parts, starting in the middle of part 2', async () => {
  const { bytes, report } = await cutInMemory(video, { startMs: 4200, endMs: 7000 });
  assertWellFormed(bytes);
  assert.deepEqual(report.parts, [2, 3]);
  // part 2 starts at 3.0354; local 1.1646 -> keyframe at local 0.02 + 1.0 = 1.02 -> recording 4.0554
  assert.equal(report.startMs, 4055);
  assert.ok(report.preRollMs >= 140 && report.preRollMs <= 150);
  assertDurations(bytes, report.durationMs);
});

test('audio-only parts: exact cut at AAC frame boundaries, join across parts', async () => {
  const { bytes, report } = await cutInMemory(audio, { startMs: 1234, endMs: 5000 });
  const m = assertWellFormed(bytes);
  assert.equal(m.video, null);
  assert.equal(report.preRollMs, 0);
  assert.equal(report.startMs, 1234);
  assert.deepEqual(report.parts, [1, 2]);
  const seconds = m.audio!.sampleCount * 1024 / 44100;
  assert.ok(Math.abs(seconds - 3.766) < 0.024, `${seconds}`);
  assertSamplesCopied(bytes, audio, 'audio', false);
  assertDurations(bytes, Math.round(m.audio!.mediaDuration / 44.1));
});

// ---------------------------------------------------------------- streaming = in memory

test('writeCut streams part by part (one part in memory at a time) and gives the same bytes', async () => {
  const parts = video.map((f) => ({ index: parseMp4(f) }));
  const plan = planCut(parts, { startMs: 1500, endMs: 7700 });
  const asked: number[] = [];
  const chunks: Uint8Array[] = [];
  await writeCut(plan, (i) => { asked.push(i); return video[i]; }, (c) => { chunks.push(c.slice()); });
  assert.deepEqual(asked, [0, 1, 2]);
  const streamed = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let at = 0;
  for (const c of chunks) { streamed.set(c, at); at += c.length; }
  const { bytes } = await cutInMemory(video, { startMs: 1500, endMs: 7700 });
  assert.ok(eq(streamed, bytes));
  assert.equal(plan.totalBytes, bytes.length);
  assert.equal(plan.header.length + plan.mdatPayloadBytes, bytes.length);
});

test('locateMoov finds the index from a 64 KB head (moov in front or after mdat), parseMoov reads it alone', () => {
  for (const f of [video[0], video[1], audio[1]]) {
    const r = locateMoov(f.subarray(0, Math.min(f.length, 64 * 1024)), f.length)!;
    const full = parseMp4(f);
    assert.deepEqual(r, full.moov);
    const alone = parseMoov(f.slice(r.start, r.end));
    assert.equal(alone.durationS, full.durationS);
    assert.deepEqual([...alone.tracks[0].offsets], [...full.tracks[0].offsets]);
  }
  // a head that ends inside mdat: moov is taken to be the rest of the file after it
  const r = locateMoov(video[0].subarray(0, 100), video[0].length)!;
  assert.deepEqual(r, parseMp4(video[0]).moov);
});

// ---------------------------------------------------------------- decoder configuration

test('parts with a different decoder configuration are refused by default', async () => {
  await assert.rejects(cutInMemory([video[0], other], { startMs: 2000, endMs: 4000 }), (e: Mp4Error) => e.code === 'codec_config_mismatch');
});

test('multi_entry: two sample entries, stsc switches, SPS/PPS repeated in-band at the switch', async () => {
  const { bytes, report } = await cutInMemory([video[0], other], { startMs: 2000, endMs: 4000 }, { onConfigMismatch: 'multi_entry' });
  const m = assertWellFormed(bytes);
  assert.equal(report.video!.entries, 2);
  assert.equal(m.video!.entries.length, 2);
  const firstOfPart2 = [...m.video!.entryIndex].indexOf(2);
  assert.ok(firstOfPart2 > 0);
  const s = sampleBytes(bytes, m.video!, firstOfPart2);
  assert.equal(s[4] & 0x1f, 7, 'first NAL of the switch frame is an SPS');
  assert.equal(report.audio!.entries, 1, 'same AAC config: one entry');
  // every keyframe carries its SPS / PPS in-band (a seek back must reset the decoder: Chrome keeps the last SPS)
  for (let i = 0; i < m.video!.sampleCount; i++) if (m.video!.sync![i]) assert.equal(sampleBytes(bytes, m.video!, i)[4] & 0x1f, 7);
});

test('inband: one avc3 sample entry, new SPS/PPS in-band; an AAC mismatch is refused', async () => {
  const { bytes, report } = await cutInMemory([video[0], other], { startMs: 2000, endMs: 4800 }, { onConfigMismatch: 'inband' });
  const m = assertWellFormed(bytes);
  assert.equal(m.video!.codec, 'avc3');
  assert.equal(m.video!.entries.length, 1);
  assert.deepEqual(report.video!.configs, 2);
  assert.ok([...m.video!.entryIndex].every((e) => e === 1));
  const firstOther = 30; // part 1 frames 60..89, then the other part
  assert.equal(m.video!.sync![firstOther], 1);
  const sps = sampleBytes(bytes, m.video!, firstOther).subarray(4, 4 + 16);
  const otherSps = parseMp4(other).video!.codecConfig.subarray(8, 8 + 16);
  assert.ok(eq(sps, otherSps), 'the other part\'s SPS in-band at the switch');
  // AAC config changed (stereo AudioSpecificConfig) -> refused: AAC has no in-band configuration
  const t = aacTrack(3);
  t.entry = mp4aEntry(ascLc(44100, 2), 2, 44100);
  const changed = muxRecorderStyle([t]);
  await assert.rejects(cutInMemory([audio[0], changed], { startMs: 2000, endMs: 4000 }, { onConfigMismatch: 'inband' }),
    (e: Mp4Error) => e.code === 'codec_config_mismatch');
});

// ---------------------------------------------------------------- B-frames, co64, ctts v1 (synthetic tables)

function bframeTrack(): FxTrack {
  // decode order I P B B P B B ... with ctts (phones whose encoder uses B-frames; MPEG4Writer writes ctts and an
  // edit with media_time = the first composition offset). Display order per GOP of 30: I0 B2 B3 P1 B5 B6 P4 ...
  // up to position 27, then 28 and 29 as plain P-frames.
  const frames: FxTrack['samples'] = [];
  const d = 3000;
  for (let i = 0; i < 90; i++) {
    const g = i % 30;
    const kind = g === 0 ? 'I' : g >= 28 ? 'P' : (g - 1) % 3 === 0 ? 'P' : 'B';
    const disp = g === 0 || g >= 28 ? g : kind === 'P' ? g + 2 : g - 1;
    frames.push({ data: new Uint8Array([0, 0, 0, 2, kind === 'I' ? 0x65 : 0x41, i]), dts: i * d, dur: d, cto: (disp - g + 1) * d, sync: kind === 'I' });
  }
  const avcC = parseMp4(video[0]).video!.codecConfig;
  return { kind: 'video', timescale: 90000, samples: frames, entry: avc1Entry(avcC, 128, 96), mediaTime: d };
}

test('B-frames (ctts + edit list media_time): keyframe snap, composition offsets kept, first frame shown at 0', async () => {
  const part = muxRecorderStyle([bframeTrack(), aacTrack(3)], { co64: true, ctts1: true });
  const idx = parseMp4(part);
  assert.equal(idx.video!.presentationOffsetS, -3000 / 90000);
  const { bytes, report } = await cutInMemory([part, part], { startMs: 1500, endMs: 4000 });
  const m = assertWellFormed(bytes);
  assert.equal(report.preRollMs, 500);
  assert.ok(m.video!.cto.some((x) => x !== 0), 'ctts written');
  // first presented frame (min pts) at 0 thanks to the edit
  let minPts = Infinity;
  for (let i = 0; i < m.video!.sampleCount; i++) minPts = Math.min(minPts, ptsS(m.video!, i));
  assert.ok(Math.abs(minPts) < 1e-6, `min pts ${minPts}`);
  assert.equal(m.video!.sync![0], 1);
  // every frame shown before the crop end is in the file, decode order is a prefix (no B-frame without its refs)
  const ids = [...Array(m.video!.sampleCount).keys()].map((i) => sampleBytes(bytes, m.video!, i)[5]);
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i] === (ids[i - 1] + 1) % 90 || ids[i] === 0);
});

// ---------------------------------------------------------------- silent AAC

test('silent AAC frames are built for mono / stereo LC only', () => {
  assert.equal(silentAacFrame({ objectType: 2, sampleRate: 44100, channels: 1, frameSamples: 1024 })!.length, 4);
  assert.equal(silentAacFrame({ objectType: 2, sampleRate: 48000, channels: 2, frameSamples: 1024 })!.length, 7);
  assert.equal(silentAacFrame({ objectType: 5, sampleRate: 48000, channels: 2, frameSamples: 1024 }), null);
  assert.deepEqual(parseAsc(new Uint8Array([0x12, 0x08])), { objectType: 2, sampleRate: 44100, channels: 1, frameSamples: 1024 });
});

/** The video frames of a fixture part (payload + key flag). */
function framesOf(file: Uint8Array) {
  const t = parseMp4(file).video!;
  return [...Array(t.sampleCount).keys()].map((i) => ({ data: sampleBytes(file, t, i).slice(), key: t.sync![i] === 1 }));
}

test('a part whose audio ends before its video: the gap at the join is filled with silent AAC frames', async () => {
  const avcC = parseMp4(video[0]).video!.codecConfig;
  const p1 = muxRecorderStyle([videoTrack(framesOf(video[0]), avcC, 128, 96), aacTrack(2.9, 44100, 7)]);
  const p2 = muxRecorderStyle([videoTrack(framesOf(video[1]), avcC, 128, 96), aacTrack(3, 44100, 8)]);
  const i1 = parseMp4(p1);
  const gapS = i1.durationS - i1.audio!.sampleCount * 1024 / 44100;
  const { bytes, report } = await cutInMemory([p1, p2], { startMs: 2000, endMs: 4500 });
  assert.equal(report.audio!.silentFramesInserted, Math.round(gapS / (1024 / 44100)));
  assert.ok(report.audio!.silentFramesInserted >= 4);
  assert.ok(report.audio!.maxJoinErrorMs <= 11.7);
  const m = assertWellFormed(bytes);
  // audio and video end together (within one AAC frame)
  const vEnd = ptsS(m.video!, m.video!.sampleCount - 1) + m.video!.durations[m.video!.sampleCount - 1] / 90000;
  const aEnd = m.audio!.sampleCount * 1024 / 44100;
  assert.ok(Math.abs(vEnd - aEnd) < 0.0233, `${vEnd} vs ${aEnd}`);
  if (hasGst) assert.equal(gstDemux(bytes).a.count, m.audio!.sampleCount);
});

// ---------------------------------------------------------------- refusals

test('refuses what it does not understand', async () => {
  await assert.rejects(cutInMemory(video, { startMs: 20000, endMs: 21000 }), (e: Mp4Error) => e.code === 'bad_range');
  await assert.rejects(cutInMemory(video, { startMs: 2000, endMs: 2000 }), (e: Mp4Error) => e.code === 'bad_range');
  await assert.rejects(cutInMemory([video[0], audio[1]], { startMs: 2000, endMs: 4000 }), (e: Mp4Error) => e.code === 'track_mismatch');
  const truncated = video[0].slice(0, 5000); // moov at the end: cut off (recording not finalised)
  assert.throws(() => parseMp4(truncated), (e: Mp4Error) => e instanceof Mp4Error);
  const frag = new Uint8Array([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66]);
  assert.throws(() => parseMp4(frag), (e: Mp4Error) => e.code === 'fragmented');
});

// ---------------------------------------------------------------- independent demuxer

test('GStreamer qtdemux reads every output: sample counts, A/V start and end together', { skip: !hasGst && 'gst-launch-1.0 not installed' }, async () => {
  const cases = [
    { files: video, range: { startMs: 1500, endMs: 2500 } },
    { files: video, range: { startMs: 1500, endMs: 7700 } },
    { files: video, range: { startMs: 4200, endMs: 7000 } },
    { files: audio, range: { startMs: 1234, endMs: 5000 } },
  ];
  for (const c of cases) {
    const { bytes, report } = await cutInMemory(c.files, c.range);
    const m = parseMp4(bytes);
    const g = gstDemux(bytes);
    if (m.video) {
      assert.equal(g.v.count, m.video.sampleCount);
      assert.ok(Math.abs(g.v.firstRunS) < 0.001, `video starts at ${g.v.firstRunS}`);
    }
    assert.equal(g.a.count, m.audio!.sampleCount);
    if (m.video) {
      // the audio starts at the requested start (pre-roll audio dropped), the video at the keyframe before it
      assert.ok(Math.abs(g.a.firstRunS - (g.v.firstRunS + report.preRollMs / 1000)) < 0.0117, `A/V start ${g.a.firstRunS} vs ${g.v.firstRunS}`);
      assert.ok(Math.abs(g.a.lastEndRunS - g.v.lastEndRunS) < 0.03, `A/V end ${g.a.lastEndRunS} vs ${g.v.lastEndRunS}`);
    }
    assert.ok(Math.abs(Math.max(g.a.lastEndRunS, g.v?.lastEndRunS ?? 0) - report.durationMs / 1000) < 0.03);
  }
});

test('GStreamer honours the audio empty edit when the audio starts later than the video', { skip: !hasGst && 'gst-launch-1.0 not installed' }, async () => {
  // part 1 audio starts 40 ms after its video; a crop from 0 keeps that offset as an empty edit
  const { bytes, report } = await cutInMemory(video, { startMs: 0, endMs: 1000 });
  assert.equal(report.audio!.startDelayMs, 40);
  const g = gstDemux(bytes);
  assert.ok(Math.abs(g.a.firstRunS - 0.04) < 0.002, `audio starts at ${g.a.firstRunS}`);
});
