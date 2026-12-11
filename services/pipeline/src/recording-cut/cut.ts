// D86 piece A: cut one crop [startMs, endMs) out of a recording made of consecutive MediaRecorder parts, without
// re-encoding: samples are copied, only the index (moov) is written new. Output: one non-fragmented MP4 with the
// moov first (faststart): ftyp, moov, mdat.
//
// Timeline: the recording is the parts laid end to end (docs/23 §1); part n starts at `startS` (default: the sum
// of the parts before it, each part's length being its presentation length from the file). Inside the crop, every
// part is mapped onto the output with one shift per part shared by both tracks, so A/V stay in sync inside a part:
//   out(t) = O_n + (t - L_n)     t = the part's own presentation time (after its edit list)
// where L_n is where the part's piece starts and O_n is where the piece lands in the output.
//
// Video can only start at a sync sample (IDR): the crop start moves back to the sync sample at or before it, so up
// to one GOP (~1 s on MediaRecorder) of video before the crop is kept. The audio of that pre-roll is dropped by
// default (the audio track starts at the requested start, delayed by an empty edit), or kept with preRollAudio
// 'keep' (audio from the AAC frame nearest the keyframe). Joins: the last video frame of a part is held until the next part's first frame (or
// trailing frames dropped on overlap); audio stays contiguous, with silent AAC frames inserted for a gap of half a
// frame or more, or trailing frames dropped for an overlap, so the drift at a join stays under half a frame.
//
// Two entry points:
//   planCut(parts, range)  -> CutPlan: only the parts' indexes (moov) are needed; gives the output header bytes
//                             (ftyp + moov + mdat header), its size, and the copy list per part.
//   writeCut(plan, read, sink) streams the output part by part (one part's bytes in memory at a time).
//   cutInMemory(files, range) is the convenience wrapper used by the tests.
import { box, concat, fullBox, mdatHeader, Mp4Error, Writer } from './boxes.ts';
import { audioSpecificConfig, avcParameterSets, parseMp4, ptsS } from './parse.ts';
import type { MovieIndex, TrackIndex, TrackKind } from './parse.ts';
import { parseAsc, silentAacFrame } from './aac.ts';

export interface PartIn {
  index: MovieIndex;
  /** Where the part starts on the recording timeline, seconds. Default: previous start + previous part's length. */
  startS?: number;
}

export interface CropRange { startMs: number; endMs: number }

export interface CutOptions {
  /** Output chunk length in seconds (interleave). Default 0.5 s. */
  interleaveS?: number;
  /**
   * When two parts' decoder configurations differ (avcC / esds bytes): 'error' (default) refuses the cut;
   * 'multi_entry' writes one sample entry per configuration (stsc points each chunk at its entry) and, for H.264,
   * also repeats the new SPS / PPS in-band at the first frame after the switch (valid ISO BMFF, but Chrome 158
   * fails to decode it); 'inband' (H.264 only) keeps one sample entry, renamed avc3, with the first part's avcC and
   * puts the new SPS / PPS in-band at the switch (Chrome 158 plays it). An audio mismatch is always refused then.
   */
  onConfigMismatch?: 'error' | 'multi_entry' | 'inband';
  /**
   * Audio of the video pre-roll (the part between the keyframe and the requested start): 'drop' (default) starts
   * the audio at the requested start (AAC frame nearest it) and delays the audio track with an empty edit, so the
   * extra ≤ 1 s of video plays silent and no speech from before the crop is kept; 'keep' starts the audio at the
   * keyframe with the video.
   */
  preRollAudio?: 'drop' | 'keep';
}

/** One copy instruction for the mdat payload: bytes from a part, or literal bytes (inserted SPS/PPS, silent AAC). */
export type CopyOp = { part: number; offset: number; size: number } | { bytes: Uint8Array };

export interface CutReport {
  requested: { startMs: number; endMs: number };
  /** The output covers [startMs, endMs) of the recording timeline (start moved back to a keyframe for video). */
  startMs: number;
  endMs: number;
  durationMs: number;
  /** How much before the requested start is kept (video keyframe widening + audio frame rounding). */
  preRollMs: number;
  parts: number[];
  video: null | { samples: number; syncSamples: number; droppedAtJoins: number; heldAtJoinsMs: number[]; configs: number; entries: number };
  audio: null | { samples: number; silentFramesInserted: number; framesDroppedAtJoins: number; startDelayMs: number;
                  maxJoinErrorMs: number; entries: number };
  bytes: number;
  notes: string[];
}

export interface CutPlan {
  header: Uint8Array;            // ftyp + moov + mdat header
  mdatPayloadBytes: number;
  totalBytes: number;
  /** Copy ops in output order, grouped per part (parts in ascending order); literal ops belong to the part they precede. */
  ops: Array<{ part: number; ops: CopyOp[] }>;
  report: CutReport;
}

interface OutSample {
  part: number;
  offset: number;     // in the source part, -1 for literal bytes
  size: number;
  literal: Uint8Array | null;
  prefix: Uint8Array | null; // literal bytes copied before the sample (in-band SPS/PPS)
  dts: number;        // output ticks
  cto: number;        // output ticks
  dur: number;        // output ticks (filled in after the join rules)
  sync: boolean;
  entry: number;      // 1-based sample description index
  cfg: number;        // 1-based decoder configuration (= entry unless 'inband' folds them into one entry)
  outPtsS: number;    // output presentation time, seconds (for interleaving)
}

interface OutTrack {
  kind: TrackKind;
  src: TrackIndex;            // first part's track: sample entry, tkhd fields, timescale
  timescale: number;
  entries: Uint8Array[];      // sample entry boxes
  configs: Uint8Array[];      // decoder configuration of each entry
  samples: OutSample[];
  emptyEditS: number;         // presentation delay of the track (empty edit), seconds
  mediaTime: number;          // edit media_time, ticks (first presented time with ctts)
}

const EPS = 1e-6;

/** Recording-timeline start (seconds) of each part. */
export function partStarts(parts: PartIn[]): number[] {
  const out: number[] = [];
  let next = 0;
  for (const p of parts) {
    const s = p.startS ?? next;
    out.push(s);
    next = s + p.index.durationS;
  }
  return out;
}

export function planCut(parts: PartIn[], range: CropRange, opts: CutOptions = {}): CutPlan {
  if (!(range.endMs > range.startMs)) throw new Mp4Error('bad_range', 'end must be after start');
  if (parts.length === 0) throw new Mp4Error('bad_range', 'no parts');
  const S = range.startMs / 1000;
  const E = range.endMs / 1000;
  const interleaveS = opts.interleaveS ?? 0.5;
  const starts = partStarts(parts);
  const used: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (starts[i] < E - EPS && starts[i] + parts[i].index.durationS > S + EPS) used.push(i);
  }
  if (used.length === 0) throw new Mp4Error('bad_range', 'the crop does not overlap the recording');
  for (let k = 1; k < used.length; k++) if (used[k] !== used[k - 1] + 1) throw new Mp4Error('bad_range', 'parts are not consecutive');

  const first = parts[used[0]].index;
  const kinds: TrackKind[] = [];
  if (first.video) kinds.push('video');
  if (first.audio) kinds.push('audio');
  for (const i of used) {
    for (const k of kinds) if (!parts[i].index[k]) throw new Mp4Error('track_mismatch', `part ${i + 1} has no ${k} track`);
    for (const k of ['video', 'audio'] as const) if (parts[i].index[k] && !kinds.includes(k)) throw new Mp4Error('track_mismatch', `part ${i + 1} has an extra ${k} track`);
  }
  const notes: string[] = [];
  for (const i of used) for (const n of parts[i].index.notes) if (!notes.includes(n)) notes.push(n);

  const tracks: OutTrack[] = kinds.map((k) => {
    const src = first[k]!;
    return { kind: k, src, timescale: src.timescale, entries: [src.entries[0]], configs: [src.codecConfig], samples: [], emptyEditS: 0, mediaTime: 0 };
  });
  const video = tracks.find((t) => t.kind === 'video') ?? null;
  const audio = tracks.find((t) => t.kind === 'audio') ?? null;

  // ---- per part: the piece [L_n, end_n) of its own timeline and the output position O_n
  let O = 0;
  let preRollS = 0;
  let outStartS = 0;
  const vStats = { dropped: 0, held: [] as number[] };
  const aStats = { inserted: 0, dropped: 0, startDelayS: 0, maxJoinErrS: 0 };
  let aCursor = 0; // audio output ticks

  for (let u = 0; u < used.length; u++) {
    const pi = used[u];
    const idx = parts[pi].index;
    const localStart = Math.max(S - starts[pi], 0);
    const localEnd = Math.min(E - starts[pi], idx.durationS);
    let L = localStart;
    let vFirst = -1;
    if (idx.video) {
      const t = idx.video;
      // sync sample at or before the start (decode order); the first sync sample if none is before it
      let best = -1;
      let firstSync = -1;
      for (let i = 0; i < t.sampleCount; i++) {
        if (t.sync && !t.sync[i]) continue;
        if (firstSync < 0) firstSync = i;
        if (ptsS(t, i) <= localStart + EPS) best = i;
      }
      vFirst = best >= 0 ? best : firstSync;
      if (vFirst < 0) throw new Mp4Error('no_sync_sample', `part ${pi + 1} has no video sync sample`);
      L = Math.min(localStart, ptsS(t, vFirst));
    }
    if (u === 0) { preRollS = localStart - L; outStartS = starts[pi] + L; }
    const out = (t: number) => O + (t - L);

    // ---- video piece
    if (video && idx.video) {
      const t = idx.video;
      const entry = entryFor(video, t, pi, opts);
      let last = -1;
      for (let i = vFirst; i < t.sampleCount; i++) if (ptsS(t, i) < localEnd - EPS) last = i;
      const scale = video.timescale / t.timescale;
      const pieceSamples: OutSample[] = [];
      for (let i = vFirst; i <= last; i++) {
        if (t.entryIndex[i] !== 1) throw new Mp4Error('unsupported_tables', `part ${pi + 1}: more than one sample entry in a part`);
        const dtsS = t.presentationOffsetS + t.dts[i] / t.timescale;
        pieceSamples.push({
          part: pi, offset: t.offsets[i], size: t.sizes[i], literal: null, prefix: null,
          dts: Math.round(out(dtsS) * video.timescale), cto: Math.round(t.cto[i] * scale), dur: Math.round(t.durations[i] * scale),
          sync: !t.sync || t.sync[i] === 1, entry, cfg: entry, outPtsS: out(ptsS(t, i)),
        });
      }
      if (opts.onConfigMismatch === 'inband') for (const x of pieceSamples) x.entry = 1;
      // join: hold the previous part's last frame until this piece starts, or drop trailing frames on overlap
      if (pieceSamples.length && video.samples.length) {
        const start = pieceSamples[0].dts;
        while (video.samples.length && video.samples[video.samples.length - 1].dts >= start) { video.samples.pop(); vStats.dropped++; }
        const prev = video.samples[video.samples.length - 1];
        if (prev) {
          vStats.held.push(Math.round(((start - prev.dts) - prev.dur) / video.timescale * 1000));
          prev.dur = start - prev.dts;
        }
      }
      for (const s of pieceSamples) video.samples.push(s);
    }

    // ---- audio piece
    if (audio && idx.audio) {
      const t = idx.audio;
      const entry = entryFor(audio, t, pi, opts);
      const scale = audio.timescale / t.timescale;
      const aFrom = u === 0 && (opts.preRollAudio ?? 'drop') === 'drop' ? localStart : L;
      const frames: number[] = [];
      for (let i = 0; i < t.sampleCount; i++) {
        const p = ptsS(t, i);
        const half = t.durations[i] / t.timescale / 2;
        if (p >= aFrom - half - EPS && p + half <= localEnd + EPS) frames.push(i);
      }
      if (frames.length) {
        if (frames.some((i) => t.entryIndex[i] !== 1)) throw new Mp4Error('unsupported_tables', `part ${pi + 1}: more than one sample entry in a part`);
        // ideal position of the piece's first frame in the audio media timeline (after the track's empty edit, if any)
        const ideal = Math.round((out(ptsS(t, frames[0])) - aStats.startDelayS) * audio.timescale);
        const frameTicks = Math.round(t.durations[frames[0]] * scale) || 1;
        if (audio.samples.length === 0) {
          // the track starts later than the video (e.g. MediaRecorder's audio empty edit): delay it with an empty edit;
          // under half a frame early or late it simply starts at 0
          if (ideal >= frameTicks / 2) aStats.startDelayS = ideal / audio.timescale;
          aCursor = 0;
        } else {
          let diff = ideal - aCursor;
          if (diff <= -frameTicks / 2) {
            const k = Math.min(Math.round(-diff / frameTicks), audio.samples.length);
            for (let d = 0; d < k; d++) { const s = audio.samples.pop()!; aCursor -= s.dur; aStats.dropped++; }
            diff = ideal - aCursor;
          } else if (diff >= frameTicks / 2) {
            const silent = silentFor(audio.configs[entry - 1]);
            const k = Math.round(diff / frameTicks);
            if (silent) {
              for (let d = 0; d < k; d++) {
                audio.samples.push({ part: pi, offset: -1, size: silent.length, literal: silent, prefix: null, dts: aCursor, cto: 0,
                  dur: frameTicks, sync: true, entry, cfg: entry, outPtsS: aCursor / audio.timescale });
                aCursor += frameTicks;
                aStats.inserted++;
              }
            } else {
              const prev = audio.samples[audio.samples.length - 1];
              prev.dur += diff; aCursor += diff;
              notes.push(`audio gap of ${Math.round(diff / audio.timescale * 1000)} ms at part ${pi + 1} kept as a longer frame (no silent frame for this AAC config)`);
            }
            diff = ideal - aCursor;
          }
          aStats.maxJoinErrS = Math.max(aStats.maxJoinErrS, Math.abs(diff) / audio.timescale);
        }
        for (const i of frames) {
          const dur = Math.round(t.durations[i] * scale);
          audio.samples.push({ part: pi, offset: t.offsets[i], size: t.sizes[i], literal: null, prefix: null, dts: aCursor, cto: 0, dur,
            sync: !t.sync || t.sync[i] === 1, entry, cfg: entry, outPtsS: aStats.startDelayS + aCursor / audio.timescale });
          aCursor += dur;
        }
      }
    }
    O += localEnd - L;
  }
  const totalS = O;

  // ---- finish the video track: first frame at 0, last frame clipped to the end, edit for composition offsets
  if (video) {
    const vs = video.samples;
    if (vs.length === 0) throw new Mp4Error('empty_crop', 'no video frame in the crop');
    if (video.configs.length > 1) {
      // decoder configuration changes inside the file: every keyframe carries its SPS / PPS in-band, so a decoder
      // switches at the join and is set back right after a seek (Chrome keeps the last in-band SPS across a seek)
      for (const x of vs) if (x.sync) x.prefix = inbandParameterSets(video.configs[x.cfg - 1]);
    }
    const base = vs[0].dts;
    if (base !== 0) for (const s of vs) s.dts -= base; // (only with rounding; L is the first frame's pts)
    let minPts = Infinity;
    for (const s of vs) minPts = Math.min(minPts, s.dts + s.cto);
    video.mediaTime = minPts > 0 ? minPts : 0;
    const last = vs[vs.length - 1];
    const endTicks = Math.round(totalS * video.timescale) + video.mediaTime;
    last.dur = Math.max(1, Math.min(last.dur, endTicks - last.dts));
    for (let i = 0; i + 1 < vs.length; i++) {
      const d = vs[i + 1].dts - vs[i].dts;
      if (d < 1) throw new Mp4Error('bad_timing', 'video decode times are not increasing');
      vs[i].dur = d;
    }
  }
  if (audio) {
    if (audio.samples.length === 0) throw new Mp4Error('empty_crop', 'no audio frame in the crop');
    audio.emptyEditS = aStats.startDelayS;
  }

  // ---- chunks: per part, per track, at most interleaveS of output time; then ordered by time
  interface Chunk { track: OutTrack; part: number; first: number; count: number; startS: number; bytes: number; entry: number }
  const chunks: Chunk[] = [];
  for (const tr of tracks) {
    let cur: Chunk | null = null;
    tr.samples.forEach((s, i) => {
      const size = s.size + (s.prefix ? s.prefix.length : 0);
      if (!cur || cur.part !== s.part || cur.entry !== s.entry || s.outPtsS - cur.startS >= interleaveS - EPS) {
        cur = { track: tr, part: s.part, first: i, count: 0, startS: s.outPtsS, bytes: 0, entry: s.entry };
        chunks.push(cur);
      }
      cur.count++;
      cur.bytes += size;
    });
  }
  chunks.sort((a, b) => a.part - b.part || a.startS - b.startS || (a.track.kind === 'video' ? 0 : 1) - (b.track.kind === 'video' ? 0 : 1));
  let payload = 0;
  for (const c of chunks) payload += c.bytes;

  const ftyp = ftypBox(first, kinds);
  const durMovieMs = (t: OutTrack) => Math.round((t.emptyEditS + mediaDurationTicks(t) / t.timescale) * 1000);
  // moov size does not depend on the offset values: build once with zeros, then with the real offsets
  const useCo64 = ftyp.length + payload + 16 + 64 * 1024 + 1024 * chunks.length > 0xffffffff;
  const chunkOffsets = new Map<Chunk, number>();
  const build = () => moovBox(tracks, chunks, chunkOffsets, useCo64, durMovieMs);
  const moovSize = build().length;
  const mdatHead = mdatHeader(payload);
  let at = ftyp.length + moovSize + mdatHead.length;
  for (const c of chunks) { chunkOffsets.set(c, at); at += c.bytes; }
  const moov = build();
  if (moov.length !== moovSize) throw new Mp4Error('internal', 'moov size changed');
  const header = concat([ftyp, moov, mdatHead]);

  // ---- copy ops, grouped per part; adjacent ranges of the same part merged
  const ops: Array<{ part: number; ops: CopyOp[] }> = [];
  for (const c of chunks) {
    let group = ops[ops.length - 1];
    if (!group || group.part !== c.part) { group = { part: c.part, ops: [] }; ops.push(group); }
    for (let i = c.first; i < c.first + c.count; i++) {
      const s = c.track.samples[i];
      if (s.prefix) group.ops.push({ bytes: s.prefix });
      if (s.literal) { group.ops.push({ bytes: s.literal }); continue; }
      const prev = group.ops[group.ops.length - 1];
      if (prev && 'part' in prev && prev.offset + prev.size === s.offset) prev.size += s.size;
      else group.ops.push({ part: s.part, offset: s.offset, size: s.size });
    }
  }

  const durationMs = Math.round(totalS * 1000);
  const report: CutReport = {
    requested: { startMs: range.startMs, endMs: range.endMs },
    startMs: Math.round(outStartS * 1000),
    endMs: Math.round(outStartS * 1000) + durationMs,
    durationMs,
    preRollMs: Math.round(preRollS * 1000),
    parts: used.map((i) => i + 1),
    video: video ? { samples: video.samples.length, syncSamples: video.samples.filter((s) => s.sync).length,
      droppedAtJoins: vStats.dropped, heldAtJoinsMs: vStats.held, configs: video.configs.length,
      entries: opts.onConfigMismatch === 'inband' ? 1 : video.entries.length } : null,
    audio: audio ? { samples: audio.samples.length, silentFramesInserted: aStats.inserted, framesDroppedAtJoins: aStats.dropped,
      startDelayMs: Math.round(aStats.startDelayS * 1000), maxJoinErrorMs: Math.round(aStats.maxJoinErrS * 1000 * 10) / 10,
      entries: audio.entries.length } : null,
    bytes: header.length + payload,
    notes,
  };
  if (ops.length && ops[0].part !== used[0]) throw new Mp4Error('internal', 'ops do not start with the first part');
  return { header, mdatPayloadBytes: payload, totalBytes: header.length + payload, ops, report };
}

/**
 * Stream the output: header first, then each part's copy ops. `read(part)` returns the part's whole file (or any
 * object whose subarray(offset, offset+size) gives the bytes); only one part is asked for at a time, in order.
 */
export async function writeCut(
  plan: CutPlan,
  read: (part: number) => Promise<Uint8Array> | Uint8Array,
  sink: (chunk: Uint8Array) => Promise<void> | void,
): Promise<number> {
  let n = 0;
  await sink(plan.header);
  n += plan.header.length;
  for (const group of plan.ops) {
    const bytes = await read(group.part);
    for (const op of group.ops) {
      const chunk = 'bytes' in op ? op.bytes : bytes.subarray(op.offset, op.offset + op.size);
      if (!('bytes' in op) && chunk.length !== op.size) throw new Mp4Error('short_read', `part ${group.part + 1} is shorter than its index`);
      await sink(chunk);
      n += chunk.length;
    }
  }
  if (n !== plan.totalBytes) throw new Mp4Error('internal', `wrote ${n} of ${plan.totalBytes} bytes`);
  return n;
}

/** Parse every part, plan the crop, write it into one buffer. For tests and small crops. */
export async function cutInMemory(files: Uint8Array[], range: CropRange, opts: CutOptions & { startsS?: number[] } = {}):
  Promise<{ bytes: Uint8Array; report: CutReport }> {
  const parts: PartIn[] = files.map((f, i) => ({ index: parseMp4(f), startS: opts.startsS?.[i] }));
  const plan = planCut(parts, range, opts);
  const out = new Uint8Array(plan.totalBytes);
  let at = 0;
  await writeCut(plan, (i) => files[i], (c) => { out.set(c, at); at += c.length; });
  return { bytes: out, report: plan.report };
}

// ------------------------------------------------------------------ helpers

function entryFor(tr: OutTrack, t: TrackIndex, part: number, opts: CutOptions): number {
  for (let k = 0; k < tr.configs.length; k++) {
    if (sameBytes(tr.configs[k], t.codecConfig) && sameEntryHead(tr.entries[k], t.entries[0])) return k + 1;
  }
  if ((opts.onConfigMismatch ?? 'error') === 'error') {
    throw new Mp4Error('codec_config_mismatch', `part ${part + 1}: ${tr.kind} decoder configuration differs from the first part's`);
  }
  if (opts.onConfigMismatch === 'inband' && tr.kind === 'audio') {
    throw new Mp4Error('codec_config_mismatch', `part ${part + 1}: audio decoder configuration differs (AAC cannot switch in-band)`);
  }
  if (tr.kind === 'audio') {
    const a = parseAsc(audioSpecificConfig(tr.configs[0]) ?? new Uint8Array());
    const b = parseAsc(audioSpecificConfig(t.codecConfig) ?? new Uint8Array());
    if (!a || !b || a.sampleRate !== b.sampleRate) throw new Mp4Error('codec_config_mismatch', `part ${part + 1}: audio sample rate differs`);
  }
  if (t.timescale !== tr.timescale && tr.kind === 'audio') throw new Mp4Error('codec_config_mismatch', `part ${part + 1}: audio timescale differs`);
  tr.entries.push(t.entries[0]);
  tr.configs.push(t.codecConfig);
  return tr.entries.length;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Same sample entry apart from its child boxes (width / height / channel count / sample rate fields). */
function sameEntryHead(a: Uint8Array, b: Uint8Array): boolean {
  const n = a[4] === 0x61 && a[5] === 0x76 ? 86 : 36; // 'av..' visual entry header vs audio entry header
  return sameBytes(a.subarray(4, n), b.subarray(4, n));
}

function inbandParameterSets(avcC: Uint8Array): Uint8Array {
  const { lengthSize, sps, pps } = avcParameterSets(avcC);
  const w = new Writer();
  for (const nal of [...sps, ...pps]) {
    for (let k = lengthSize - 1; k >= 0; k--) w.u8((nal.length >> (8 * k)) & 0xff);
    w.bytes(nal);
  }
  return w.done();
}

function silentFor(esdsBody: Uint8Array): Uint8Array | null {
  const asc = audioSpecificConfig(esdsBody);
  const cfg = asc ? parseAsc(asc) : null;
  return cfg ? silentAacFrame(cfg) : null;
}

function mediaDurationTicks(t: OutTrack): number {
  const s = t.samples;
  if (!s.length) return 0;
  let end = 0;
  for (const x of s) end = Math.max(end, x.dts + x.cto + x.dur);
  return end - t.mediaTime;
}

function ftypBox(first: MovieIndex, kinds: TrackKind[]): Uint8Array {
  const major = first.brands.major || (kinds.includes('video') ? 'mp42' : 'M4A ');
  const compat = first.brands.compatible.length ? first.brands.compatible : ['isom', 'mp42'];
  const w = new Writer().str(major).u32(0);
  for (const c of compat) w.str(c.padEnd(4, ' ').slice(0, 4));
  return box('ftyp', w.done());
}

function moovBox(tracks: OutTrack[], chunks: Array<{ track: OutTrack; count: number; entry: number }>, offsets: Map<any, number>,
  co64: boolean, durMovieMs: (t: OutTrack) => number): Uint8Array {
  const movieTs = 1000;
  const movieDur = Math.max(...tracks.map(durMovieMs));
  const big = movieDur > 0xffffffff;
  const mvhd = (() => {
    const w = new Writer();
    if (big) w.u64(0).u64(0).u32(movieTs).u64(movieDur); else w.u32(0).u32(0).u32(movieTs).u32(movieDur);
    w.u32(0x00010000).u16(0x0100).zeros(10);
    for (const m of [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000]) w.u32(m);
    w.zeros(24).u32(tracks.length + 1);
    return fullBox('mvhd', big ? 1 : 0, 0, w.done());
  })();
  const traks = tracks.map((t, ti) => trakBox(t, ti + 1, chunks.filter((c) => c.track === t), offsets, co64, durMovieMs(t), movieTs));
  return box('moov', mvhd, ...traks);
}

function trakBox(t: OutTrack, id: number, chunks: Array<{ count: number; entry: number }>, offsets: Map<any, number>, co64: boolean,
  durMovie: number, movieTs: number): Uint8Array {
  const mediaDur = mediaDurationTicks(t);
  const big = durMovie > 0xffffffff || mediaDur > 0xffffffff;
  const v = t.kind === 'video';
  const tkhd = (() => {
    const w = new Writer();
    if (big) w.u64(0).u64(0).u32(id).u32(0).u64(durMovie); else w.u32(0).u32(0).u32(id).u32(0).u32(durMovie);
    w.zeros(8).i16(t.src.tkhd.layer).i16(t.src.tkhd.alternateGroup).i16(v ? 0 : 0x0100).u16(0).bytes(t.src.tkhd.matrix);
    w.u32(v ? t.src.tkhd.width : 0).u32(v ? t.src.tkhd.height : 0);
    return fullBox('tkhd', big ? 1 : 0, 3, w.done());
  })();
  const edits: Uint8Array[] = [];
  if (t.emptyEditS > 0 || t.mediaTime > 0) {
    const w = new Writer();
    const n = (t.emptyEditS > 0 ? 1 : 0) + 1;
    w.u32(n);
    if (t.emptyEditS > 0) w.u32(Math.round(t.emptyEditS * movieTs)).i32(-1).u32(0x00010000);
    w.u32(Math.round(mediaDur / t.timescale * movieTs)).i32(t.mediaTime).u32(0x00010000);
    edits.push(box('edts', fullBox('elst', 0, 0, w.done())));
  }
  const mdhd = (() => {
    const w = new Writer();
    if (big) w.u64(0).u64(0).u32(t.timescale).u64(mediaDur); else w.u32(0).u32(0).u32(t.timescale).u32(mediaDur);
    w.u16(t.src.language).u16(0);
    return fullBox('mdhd', big ? 1 : 0, 0, w.done());
  })();
  const name = t.src.handlerName || (v ? 'VideoHandle' : 'SoundHandle');
  const hdlr = fullBox('hdlr', 0, 0, new Writer().u32(0).str(v ? 'vide' : 'soun').zeros(12).str(name).u8(0).done());
  const mhd = v ? fullBox('vmhd', 0, 1, new Writer().zeros(8).done()) : fullBox('smhd', 0, 0, new Writer().zeros(4).done());
  const dinf = box('dinf', fullBox('dref', 0, 0, new Writer().u32(1).done(), fullBox('url ', 0, 1)));
  const stbl = box('stbl', ...sampleTables(t, chunks, offsets, co64));
  const minf = box('minf', mhd, dinf, stbl);
  return box('trak', tkhd, ...edits, box('mdia', mdhd, hdlr, minf));
}

function sampleTables(t: OutTrack, chunks: Array<{ count: number; entry: number }>, offsets: Map<any, number>, co64: boolean): Uint8Array[] {
  const s = t.samples;
  const used = new Set(s.map((x) => x.entry));
  let entries = t.entries;
  if (used.size === 1 && t.entries.length > 1) {
    // 'inband': one entry for every sample; avc3 says parameter sets may change in-band
    const e = t.entries[0].slice();
    if (t.kind === 'video') e.set([0x61, 0x76, 0x63, 0x33], 4);
    entries = [e];
  }
  const stsd = fullBox('stsd', 0, 0, new Writer().u32(entries.length).done(), ...entries);
  // stts (run-length)
  const stts = new Writer();
  let runs = 0;
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j < s.length && s[j].dur === s[i].dur) j++;
    stts.u32(j - i).u32(s[i].dur);
    runs++;
    i = j;
  }
  const out: Uint8Array[] = [stsd, fullBox('stts', 0, 0, new Writer().u32(runs).done(), stts.done())];
  if (s.some((x) => x.cto !== 0)) {
    const w = new Writer();
    let n = 0;
    const neg = s.some((x) => x.cto < 0);
    for (let i = 0; i < s.length;) {
      let j = i;
      while (j < s.length && s[j].cto === s[i].cto) j++;
      w.u32(j - i);
      if (neg) w.i32(s[i].cto); else w.u32(s[i].cto);
      n++;
      i = j;
    }
    out.push(fullBox('ctts', neg ? 1 : 0, 0, new Writer().u32(n).done(), w.done()));
  }
  if (s.some((x) => !x.sync)) {
    const w = new Writer();
    let n = 0;
    s.forEach((x, i) => { if (x.sync) { w.u32(i + 1); n++; } });
    out.push(fullBox('stss', 0, 0, new Writer().u32(n).done(), w.done()));
  }
  const stsz = new Writer().u32(0).u32(s.length);
  for (const x of s) stsz.u32(x.size + (x.prefix ? x.prefix.length : 0));
  out.push(fullBox('stsz', 0, 0, stsz.done()));
  const stsc = new Writer();
  let scN = 0;
  let prev: { count: number; entry: number } | null = null;
  chunks.forEach((c, k) => {
    if (prev && prev.count === c.count && prev.entry === c.entry) return;
    stsc.u32(k + 1).u32(c.count).u32(c.entry);
    scN++;
    prev = c;
  });
  out.push(fullBox('stsc', 0, 0, new Writer().u32(scN).done(), stsc.done()));
  const co = new Writer().u32(chunks.length);
  for (const c of chunks) { const o = offsets.get(c) ?? 0; if (co64) co.u64(o); else co.u32(o); }
  out.push(fullBox(co64 ? 'co64' : 'stco', 0, 0, co.done()));
  return out;
}
