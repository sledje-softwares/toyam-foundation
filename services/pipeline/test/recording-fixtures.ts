// D86 piece A test helper: a small MP4 muxer that writes files the way Android's MPEG4Writer (MediaRecorder) does,
// so the cutter is tested on that layout: ftyp mp42/isom, moov at the end (or at the front in reserved space),
// ~1 s interleaved chunks, stco, video timescale 90000 with frame-time jitter, audio timescale = sample rate,
// an empty edit on the track that starts later, a 90° rotation matrix, user data (udta / meta) in moov.
// Also builds synthetic tracks (B-frame ctts, co64) that MediaRecorder may write on some phones.
import { BitWriter, silentIcs } from '../src/recording-cut/aac.ts';
import { box, concat, fullBox, Writer } from '../src/recording-cut/boxes.ts';

export interface FxSample { data: Uint8Array; dts: number; dur: number; cto?: number; sync: boolean }
export interface FxTrack {
  kind: 'video' | 'audio';
  timescale: number;
  samples: FxSample[];
  entry: Uint8Array;               // sample entry box (avc1 / mp4a)
  emptyEditMs?: number;            // the track starts this much later than the movie (MPEG4Writer start offset)
  mediaTime?: number;              // elst media_time (ticks), e.g. first composition offset with B-frames
  width?: number; height?: number;
  rotate90?: boolean;
}
export interface MuxOptions { moovAtFront?: boolean; interleaveS?: number; co64?: boolean; udta?: boolean; ctts1?: boolean }

export const ROTATE_90 = [0, 0x00010000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000];
export const IDENTITY = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

export function avc1Entry(avcC: Uint8Array, width: number, height: number): Uint8Array {
  const w = new Writer();
  w.zeros(6).u16(1);                    // SampleEntry: reserved, data_reference_index
  w.u16(0).u16(0).zeros(12);            // pre_defined, reserved, pre_defined[3]
  w.u16(width).u16(height).u32(0x00480000).u32(0x00480000).u32(0).u16(1);
  w.u8(0).zeros(31);                    // compressorname (empty)
  w.u16(0x18).i16(-1);
  return box('avc1', w.done(), box('avcC', avcC));
}

export function mp4aEntry(asc: Uint8Array, channels: number, sampleRate: number): Uint8Array {
  const w = new Writer();
  w.zeros(6).u16(1).u16(0).u16(0).u32(0).u16(channels).u16(16).u16(0).u16(0).u32(sampleRate * 65536);
  // esds: ES_Descriptor(3) { ES_ID, flags, DecoderConfigDescriptor(4) { 0x40 AAC, stream 0x15, ..., DSI(5) }, SL(6) }
  const dsi = concat([new Uint8Array([5, asc.length]), asc]);
  const dcd = concat([new Uint8Array([4, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, 0, 0x01, 0xf4, 0x00, 0, 0x01, 0xf4, 0x00]), dsi]);
  const sl = new Uint8Array([6, 1, 2]);
  const es = concat([new Uint8Array([3, 3 + dcd.length + sl.length, 0, 1, 0]), dcd, sl]);
  return box('mp4a', w.done(), fullBox('esds', 0, 0, es));
}

/** AudioSpecificConfig for AAC-LC. */
export function ascLc(sampleRate: number, channels: number): Uint8Array {
  const idx = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(sampleRate);
  const bits = (2 << 11) | (idx << 7) | (channels << 3);
  return new Uint8Array([bits >> 8, bits & 0xff]);
}

/** A raw AAC-LC mono frame of silence padded with a fill element to about `size` bytes (varied sample sizes). */
export function paddedSilentMonoFrame(size: number): Uint8Array {
  const w = new BitWriter();
  w.put(0, 3); w.put(0, 4); silentIcs(w);
  const fixedBits = 29 + 3 + 4 + 3;
  let cnt = Math.max(1, Math.floor((size * 8 - fixedBits) / 8));
  if (cnt >= 15) cnt = Math.max(15, Math.floor((size * 8 - fixedBits - 8) / 8));
  w.put(6, 3);
  if (cnt >= 15) { w.put(15, 4); w.put(cnt - 14, 8); } else { w.put(cnt, 4); }
  w.put(0, 4); w.put(0, 4);
  for (let k = 1; k < cnt; k++) w.put(0xa5, 8);
  w.put(7, 3);
  return w.done();
}

/** `seconds` of mono silent AAC frames at `rate` with sizes varying 6..60 bytes (seeded). */
export function aacTrack(seconds: number, rate = 44100, seed = 1): FxTrack {
  const n = Math.floor(seconds * rate / 1024);
  const samples: FxSample[] = [];
  let r = seed;
  for (let i = 0; i < n; i++) {
    r = (r * 1103515245 + 12345) & 0x7fffffff;
    samples.push({ data: paddedSilentMonoFrame(6 + (r % 55)), dts: i * 1024, dur: 1024, sync: true });
  }
  return { kind: 'audio', timescale: rate, samples, entry: mp4aEntry(ascLc(rate, 1), 1, rate) };
}

/** Video samples (payload bytes + key flags) at `fps` on a 90 kHz clock with ±1 tick jitter like camera timestamps. */
export function videoTrack(frames: Array<{ data: Uint8Array; key: boolean }>, avcC: Uint8Array, width: number, height: number, fps = 30): FxTrack {
  const base = 90000 / fps;
  const samples: FxSample[] = [];
  let t = 0;
  frames.forEach((f, i) => {
    const dur = Math.round(base) + (i % 3 === 0 ? 1 : i % 3 === 1 ? -1 : 0);
    samples.push({ data: f.data, dts: t, dur, sync: f.key });
    t += dur;
  });
  return { kind: 'video', timescale: 90000, samples, entry: avc1Entry(avcC, width, height), width, height, rotate90: true };
}

/** Write an MP4 laid out like MediaRecorder's output. */
export function muxRecorderStyle(tracks: FxTrack[], o: MuxOptions = {}): Uint8Array {
  const interleave = o.interleaveS ?? 1;
  // chunks: per track, ~interleave seconds; ordered by start time (MPEG4Writer interleaves by time)
  interface C { t: number; first: number; count: number; startS: number; size: number }
  const chunks: C[] = [];
  tracks.forEach((tr, ti) => {
    let cur: C | null = null;
    tr.samples.forEach((s, i) => {
      const st = s.dts / tr.timescale + (tr.emptyEditMs ?? 0) / 1000;
      if (!cur || st - cur.startS >= interleave) { cur = { t: ti, first: i, count: 0, startS: st, size: 0 }; chunks.push(cur); }
      cur.count++;
      cur.size += s.data.length;
    });
  });
  chunks.sort((a, b) => a.startS - b.startS || a.t - b.t);
  const ftyp = box('ftyp', new Writer().str('mp42').u32(0).str('isom').str('mp42').done());
  const payload = chunks.reduce((a, c) => a + c.size, 0);
  const offsets = new Map<C, number>();
  const moovFor = () => moov(tracks, chunks, offsets, o);
  const moovLen = moovFor().length;
  const reserved = o.moovAtFront ? moovLen + 64 : 0; // MPEG4Writer reserves room for moov after ftyp
  let at = ftyp.length + (o.moovAtFront ? reserved : 0) + 8;
  for (const c of chunks) { offsets.set(c, at); at += c.size; }
  const mv = moovFor();
  const mdat = new Writer(8 + payload).u32(8 + payload).str('mdat');
  for (const c of chunks) for (let i = c.first; i < c.first + c.count; i++) mdat.bytes(tracks[c.t].samples[i].data);
  if (o.moovAtFront) {
    const free = box('free', new Uint8Array(reserved - mv.length - 8));
    return concat([ftyp, mv, free, mdat.done()]);
  }
  return concat([ftyp, mdat.done(), mv]);
}

function moov(tracks: FxTrack[], chunks: Array<{ t: number; first: number; count: number }>, offsets: Map<any, number>, o: MuxOptions): Uint8Array {
  const durS = Math.max(...tracks.map((tr) => (tr.emptyEditMs ?? 0) / 1000 + tr.samples.reduce((a, s) => a + s.dur, 0) / tr.timescale - (tr.mediaTime ?? 0) / tr.timescale));
  const mvhd = new Writer().u32(0).u32(0).u32(1000).u32(Math.round(durS * 1000)).u32(0x00010000).u16(0x0100).zeros(10);
  for (const m of IDENTITY) mvhd.u32(m);
  mvhd.zeros(24).u32(tracks.length + 1);
  const parts: Uint8Array[] = [fullBox('mvhd', 0, 0, mvhd.done())];
  tracks.forEach((tr, ti) => {
    const id = ti + 1;
    const mediaDur = tr.samples.reduce((a, s) => a + s.dur, 0);
    const editMs = (tr.emptyEditMs ?? 0) + Math.round((mediaDur - (tr.mediaTime ?? 0)) / tr.timescale * 1000);
    const tk = new Writer().u32(0).u32(0).u32(id).u32(0).u32(editMs).zeros(8).i16(0).i16(0).i16(tr.kind === 'audio' ? 0x0100 : 0).u16(0);
    for (const m of tr.rotate90 ? ROTATE_90 : IDENTITY) tk.u32(m);
    tk.u32((tr.width ?? 0) << 16).u32((tr.height ?? 0) << 16);
    const trak: Uint8Array[] = [fullBox('tkhd', 0, 7, tk.done())];
    if (tr.emptyEditMs || tr.mediaTime) {
      const e = new Writer();
      e.u32((tr.emptyEditMs ? 1 : 0) + 1);
      if (tr.emptyEditMs) e.u32(tr.emptyEditMs).i32(-1).u32(0x00010000);
      e.u32(Math.round((mediaDur - (tr.mediaTime ?? 0)) / tr.timescale * 1000)).i32(tr.mediaTime ?? 0).u32(0x00010000);
      trak.push(box('edts', fullBox('elst', 0, 0, e.done())));
    }
    const mdhd = fullBox('mdhd', 0, 0, new Writer().u32(0).u32(0).u32(tr.timescale).u32(mediaDur).u16(0x55c4).u16(0).done());
    const hdlr = fullBox('hdlr', 0, 0, new Writer().u32(0).str(tr.kind === 'video' ? 'vide' : 'soun').zeros(12).str(tr.kind === 'video' ? 'VideoHandle' : 'SoundHandle').u8(0).done());
    const s = tr.samples;
    const stts = new Writer(); let runs = 0;
    for (let i = 0; i < s.length;) { let j = i; while (j < s.length && s[j].dur === s[i].dur) j++; stts.u32(j - i).u32(s[i].dur); runs++; i = j; }
    const tables: Uint8Array[] = [
      fullBox('stsd', 0, 0, new Writer().u32(1).done(), tr.entry),
      fullBox('stts', 0, 0, new Writer().u32(runs).done(), stts.done()),
    ];
    if (s.some((x) => x.cto)) {
      const c = new Writer(); let n = 0;
      for (let i = 0; i < s.length;) { let j = i; while (j < s.length && (s[j].cto ?? 0) === (s[i].cto ?? 0)) j++; c.u32(j - i).i32(s[i].cto ?? 0); n++; i = j; }
      tables.push(fullBox('ctts', o.ctts1 ? 1 : 0, 0, new Writer().u32(n).done(), c.done()));
    }
    if (tr.kind === 'video') {
      const ss = new Writer(); let n = 0;
      s.forEach((x, i) => { if (x.sync) { ss.u32(i + 1); n++; } });
      tables.push(fullBox('stss', 0, 0, new Writer().u32(n).done(), ss.done()));
    }
    const sz = new Writer().u32(0).u32(s.length); for (const x of s) sz.u32(x.data.length);
    tables.push(fullBox('stsz', 0, 0, sz.done()));
    const mine = chunks.filter((c) => c.t === ti);
    const sc = new Writer(); let scn = 0; let prev = -1;
    mine.forEach((c, k) => { if (c.count !== prev) { sc.u32(k + 1).u32(c.count).u32(1); scn++; prev = c.count; } });
    tables.push(fullBox('stsc', 0, 0, new Writer().u32(scn).done(), sc.done()));
    const co = new Writer().u32(mine.length);
    for (const c of mine) { const off = offsets.get(c) ?? 0; if (o.co64) co.u64(off); else co.u32(off); }
    tables.push(fullBox(o.co64 ? 'co64' : 'stco', 0, 0, co.done()));
    const mhd = tr.kind === 'video' ? fullBox('vmhd', 0, 1, new Uint8Array(8)) : fullBox('smhd', 0, 0, new Uint8Array(4));
    const dinf = box('dinf', fullBox('dref', 0, 0, new Writer().u32(1).done(), fullBox('url ', 0, 1)));
    trak.push(box('mdia', mdhd, hdlr, box('minf', mhd, dinf, box('stbl', ...tables))));
    parts.push(box('trak', ...trak));
  });
  if (o.udta ?? true) {
    // MPEG4Writer: moov/udta and moov/meta (mdta keys: com.android.version, com.android.capture.fps)
    parts.push(box('udta', box('©xyz', new Writer().u16(0).u16(0x15c7).str('+00.0000+000.0000/').done())));
  }
  return box('moov', ...parts);
}

/** Decode the base64 H.264 dump produced by tools/gen-h264.mjs. */
export function fromB64(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'base64'));
}
